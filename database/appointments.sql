-- CampusQueue Phase 5: Appointment Management SQL Setup
-- Run this script in the Supabase SQL Editor.

-- 1. Row Level Security policies for time_slots and appointments
DROP POLICY IF EXISTS "Authenticated users can view time slots" ON public.time_slots;
CREATE POLICY "Authenticated users can view time slots"
ON public.time_slots
FOR SELECT
TO authenticated
USING (true);

DROP POLICY IF EXISTS "Students can view their own appointments" ON public.appointments;
CREATE POLICY "Students can view their own appointments"
ON public.appointments
FOR SELECT
TO authenticated
USING (auth.uid() = student_id);

DROP POLICY IF EXISTS "Students can create their own appointments" ON public.appointments;
CREATE POLICY "Students can create their own appointments"
ON public.appointments
FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = student_id);

-- Students do not receive a direct UPDATE policy. Cancellation is handled
-- only by the cancel_appointment RPC below.
DROP POLICY IF EXISTS "Students can update their own appointments" ON public.appointments;

-- 2. Prevent a student from holding duplicate active ('booked') appointments for the same slot
CREATE UNIQUE INDEX IF NOT EXISTS unique_active_student_slot
ON public.appointments (student_id, slot_id)
WHERE status = 'booked';

-- 3. Fetch slots for a service and date along with accurate remaining capacity
CREATE OR REPLACE FUNCTION public.get_service_slots(
    p_service_id INT,
    p_date DATE
)
RETURNS TABLE (
    id INT,
    service_id INT,
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    capacity INT,
    booked_count BIGINT,
    remaining_capacity INT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        ts.id,
        ts.service_id,
        ts.start_time,
        ts.end_time,
        ts.capacity,
        COUNT(a.id) AS booked_count,
        GREATEST(ts.capacity - COUNT(a.id)::INT, 0) AS remaining_capacity
    FROM public.time_slots ts
    INNER JOIN public.services s ON s.id = ts.service_id
    LEFT JOIN public.appointments a
        ON a.slot_id = ts.id AND a.status = 'booked'
    WHERE ts.service_id = p_service_id
      AND s.is_active = TRUE
      AND (ts.start_time AT TIME ZONE 'UTC')::DATE = p_date
    GROUP BY ts.id, ts.service_id, ts.start_time, ts.end_time, ts.capacity
    ORDER BY ts.start_time ASC;
$$;

REVOKE ALL ON FUNCTION public.get_service_slots(INT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_service_slots(INT, DATE) TO authenticated;

-- 4. Atomic booking function using row-level locking to enforce slot capacity safely
CREATE OR REPLACE FUNCTION public.book_appointment(
    p_service_id INT,
    p_slot_id INT
)
RETURNS public.appointments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_role TEXT;
    v_slot RECORD;
    v_booked_count INT;
    v_appointment public.appointments;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT role INTO v_role
    FROM public.profiles
    WHERE id = v_user_id;

    IF v_role IS DISTINCT FROM 'student' THEN
        RAISE EXCEPTION 'Only students can book appointments';
    END IF;

    -- Lock the slot row so concurrent booking requests cannot exceed capacity
    SELECT ts.id, ts.service_id, ts.start_time, ts.capacity, s.is_active
    INTO v_slot
    FROM public.time_slots ts
    INNER JOIN public.services s ON s.id = ts.service_id
    WHERE ts.id = p_slot_id
    FOR UPDATE OF ts;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected time slot not found';
    END IF;

    IF v_slot.service_id <> p_service_id OR v_slot.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'Selected slot does not belong to an active service';
    END IF;

    IF v_slot.start_time <= NOW() THEN
        RAISE EXCEPTION 'Cannot book a past time slot';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.appointments
        WHERE student_id = v_user_id
          AND slot_id = p_slot_id
          AND status = 'booked'
    ) THEN
        RAISE EXCEPTION 'You have already booked this time slot';
    END IF;

    SELECT COUNT(*)::INT INTO v_booked_count
    FROM public.appointments
    WHERE slot_id = p_slot_id
      AND status = 'booked';

    IF v_booked_count >= v_slot.capacity THEN
        RAISE EXCEPTION 'This time slot is full';
    END IF;

    INSERT INTO public.appointments (student_id, slot_id, status)
    VALUES (v_user_id, p_slot_id, 'booked')
    RETURNING * INTO v_appointment;

    RETURN v_appointment;
END;
$$;

REVOKE ALL ON FUNCTION public.book_appointment(INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.book_appointment(INT, INT) TO authenticated;

-- Secure cancellation for the authenticated student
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

-- 5. Optional sample future time_slots seed for testing (safe to re-run)
-- Generates morning & afternoon slots for the next 5 days across active services
INSERT INTO public.time_slots (service_id, start_time, end_time, capacity)
SELECT
    s.id,
    (CURRENT_DATE + d.day_offset + t.slot_hour * INTERVAL '1 hour')::TIMESTAMPTZ,
    (CURRENT_DATE + d.day_offset + t.slot_hour * INTERVAL '1 hour' + INTERVAL '30 minutes')::TIMESTAMPTZ,
    5
FROM public.services s
CROSS JOIN (VALUES (0), (1), (2), (3), (4), (5), (6)) AS d(day_offset)
CROSS JOIN (VALUES (9), (10), (11), (14), (15)) AS t(slot_hour)
WHERE s.is_active = TRUE
ON CONFLICT (service_id, start_time) DO NOTHING;

