-- CampusQueue – Security hardening upgrade
-- Run once on an existing database after the Phase 5 and Phase 6 migrations
-- and before staff.sql. This migration does not delete or recreate records.

BEGIN;

-- Remove direct UPDATE permissions for students.
DROP POLICY IF EXISTS "Students update own queue entries" ON public.queue;
DROP POLICY IF EXISTS "Students can update their own appointments" ON public.appointments;

-- Queue cancellation through a staff-safe advisory lock.
CREATE OR REPLACE FUNCTION public.cancel_queue_token(
    p_queue_id BIGINT
)
RETURNS public.queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_student_id UUID := auth.uid();
    v_role TEXT;
    v_token public.queue;
    v_service_id INT;
    v_queue_date DATE;
BEGIN
    IF v_student_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT role INTO v_role
    FROM public.profiles
    WHERE id = v_student_id;

    IF v_role IS DISTINCT FROM 'student' THEN
        RAISE EXCEPTION 'Only students can cancel queue tokens';
    END IF;

    SELECT service_id, queue_date
    INTO v_service_id, v_queue_date
    FROM public.queue
    WHERE id = p_queue_id
      AND student_id = v_student_id;

    IF v_service_id IS NULL THEN
        RAISE EXCEPTION 'Queue token not found';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext(v_service_id::TEXT || '_' || v_queue_date::TEXT)
    );

    SELECT *
    INTO v_token
    FROM public.queue
    WHERE id = p_queue_id
      AND student_id = v_student_id
    FOR UPDATE;

    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Queue token not found';
    END IF;

    IF v_token.status = 'serving' THEN
        RAISE EXCEPTION 'Cannot cancel a token that is currently being served';
    END IF;

    IF v_token.status <> 'waiting' THEN
        RAISE EXCEPTION 'Token is not waiting';
    END IF;

    UPDATE public.queue
    SET status = 'cancelled'
    WHERE id = v_token.id
      AND student_id = v_student_id
      AND status = 'waiting'
    RETURNING * INTO v_token;

    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Queue token could not be cancelled';
    END IF;

    RETURN v_token;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_queue_token(BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_queue_token(BIGINT) TO authenticated;

-- Appointment cancellation through a student-only RPC.
CREATE OR REPLACE FUNCTION public.cancel_appointment(
    p_appointment_id INT
)
RETURNS public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_student_id UUID := auth.uid();
    v_role TEXT;
    v_appointment public.appointments;
BEGIN
    IF v_student_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT role INTO v_role
    FROM public.profiles
    WHERE id = v_student_id;

    IF v_role IS DISTINCT FROM 'student' THEN
        RAISE EXCEPTION 'Only students can cancel appointments';
    END IF;

    SELECT *
    INTO v_appointment
    FROM public.appointments
    WHERE id = p_appointment_id
      AND student_id = v_student_id
    FOR UPDATE;

    IF v_appointment IS NULL THEN
        RAISE EXCEPTION 'Appointment not found';
    END IF;

    IF v_appointment.status = 'cancelled' THEN
        RAISE EXCEPTION 'Appointment is already cancelled';
    END IF;

    IF v_appointment.status = 'completed' THEN
        RAISE EXCEPTION 'Completed appointments cannot be cancelled';
    END IF;

    UPDATE public.appointments
    SET status = 'cancelled'
    WHERE id = v_appointment.id
      AND student_id = v_student_id
      AND status = 'booked'
    RETURNING * INTO v_appointment;

    IF v_appointment IS NULL THEN
        RAISE EXCEPTION 'Appointment cannot be cancelled';
    END IF;

    RETURN v_appointment;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_appointment(INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_appointment(INT) TO authenticated;

ALTER TABLE public.queue
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

-- Add the extra serving-token safeguard only if existing data is compatible.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.queue
        WHERE status = 'serving'
        GROUP BY service_id, queue_date
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Cannot add serving-token unique index: duplicate serving rows exist';
    END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS unique_serving_queue_token
ON public.queue (service_id, queue_date)
WHERE status = 'serving';

COMMIT;
