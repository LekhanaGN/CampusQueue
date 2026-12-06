-- ============================================================
-- CampusQueue – Combined Idempotent Repair Migration
-- Restores missing Phase 5 (Appointment) & Phase 6 (Queue)
-- RPCs, RLS policies, sample time_slots, and ensures every
-- auth.users account has a matching profiles row.
--
-- Safe to run on an existing database (non-destructive).
-- Paste into Supabase Dashboard → SQL Editor → New Query → RUN.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. Ensure user profile trigger is conflict-safe & backfill
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.profiles (id, full_name, role)
    VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data->>'full_name', 'User'),
        'student'
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$$;

INSERT INTO public.profiles (id, full_name, role)
SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', 'User'),
    'student'
FROM auth.users u
ON CONFLICT (id) DO NOTHING;

-- ------------------------------------------------------------
-- 2. Phase 5: Time slots & Appointments RLS + RPCs
-- ------------------------------------------------------------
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

CREATE UNIQUE INDEX IF NOT EXISTS unique_active_student_slot
ON public.appointments (student_id, slot_id)
WHERE status = 'booked';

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

-- ------------------------------------------------------------
-- 3. Phase 6: Queue RLS + RPCs
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "Students read own queue entries" ON public.queue;
CREATE POLICY "Students read own queue entries"
ON public.queue
FOR SELECT
TO authenticated
USING (student_id = auth.uid());

DROP POLICY IF EXISTS "Students insert own queue entries" ON public.queue;
CREATE POLICY "Students insert own queue entries"
ON public.queue
FOR INSERT
TO authenticated
WITH CHECK (student_id = auth.uid());

CREATE UNIQUE INDEX IF NOT EXISTS unique_active_queue_token
ON public.queue (student_id, service_id, queue_date)
WHERE status IN ('waiting', 'serving');

CREATE OR REPLACE FUNCTION public.book_queue_token(
    p_service_id INT,
    p_date       DATE DEFAULT CURRENT_DATE
)
RETURNS public.queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_student_id     UUID := auth.uid();
    v_student_role   TEXT;
    v_service_exists BOOLEAN;
    v_next_token     INT;
    v_new_row        public.queue;
BEGIN
    IF v_student_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT role INTO v_student_role
      FROM public.profiles
     WHERE id = v_student_id;

    IF v_student_role IS DISTINCT FROM 'student' THEN
        RAISE EXCEPTION 'Only students can join the queue';
    END IF;

    SELECT EXISTS(
        SELECT 1 FROM public.services
         WHERE id = p_service_id AND is_active = TRUE
    ) INTO v_service_exists;

    IF NOT v_service_exists THEN
        RAISE EXCEPTION 'Service not found or inactive';
    END IF;

    IF p_date < CURRENT_DATE THEN
        RAISE EXCEPTION 'Cannot join queue for a past date';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext(p_service_id::TEXT || '_' || p_date::TEXT)
    );

    IF EXISTS (
        SELECT 1
        FROM public.queue
        WHERE student_id = v_student_id
          AND service_id = p_service_id
          AND queue_date = p_date
          AND status IN ('waiting', 'serving')
    ) THEN
        RAISE EXCEPTION 'You already have an active token in this service queue';
    END IF;

    SELECT COALESCE(MAX(token_number), 0) + 1
      INTO v_next_token
      FROM public.queue
     WHERE service_id = p_service_id
       AND queue_date = p_date;

    INSERT INTO public.queue (student_id, service_id, token_number, queue_date, status, created_at)
    VALUES (v_student_id, p_service_id, v_next_token, p_date, 'waiting', NOW())
    RETURNING * INTO v_new_row;

    RETURN v_new_row;
END;
$$;

REVOKE ALL ON FUNCTION public.book_queue_token(INT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.book_queue_token(INT, DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_queue_status(
    p_service_id INT,
    p_date       DATE DEFAULT CURRENT_DATE
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_student_id    UUID := auth.uid();
    v_avg_time      INT;
    v_serving_token INT;
    v_waiting_count INT;
    v_my_token      RECORD;
    v_my_position   INT;
    v_wait_ahead    INT;
BEGIN
    SELECT avg_service_time INTO v_avg_time
      FROM public.services
     WHERE id = p_service_id;

    v_avg_time := COALESCE(v_avg_time, 5);

    SELECT token_number INTO v_serving_token
      FROM public.queue
     WHERE service_id = p_service_id
       AND queue_date = p_date
       AND status = 'serving'
     ORDER BY started_at ASC NULLS LAST, created_at ASC, id ASC
     LIMIT 1;

    SELECT COUNT(*) INTO v_waiting_count
      FROM public.queue
     WHERE service_id = p_service_id
       AND queue_date = p_date
       AND status = 'waiting';

    SELECT id, token_number, status, created_at
      INTO v_my_token
      FROM public.queue
     WHERE service_id = p_service_id
       AND queue_date = p_date
       AND student_id = v_student_id
       AND status IN ('waiting', 'serving')
     ORDER BY created_at ASC, id ASC
     LIMIT 1;

    IF v_my_token IS NOT NULL THEN
        SELECT COUNT(*) INTO v_wait_ahead
          FROM public.queue
         WHERE service_id = p_service_id
           AND queue_date = p_date
           AND status = 'waiting'
           AND (created_at, id) < (v_my_token.created_at, v_my_token.id);

        IF v_my_token.status = 'serving' THEN
            v_my_position := 0;
        ELSE
            v_my_position := v_wait_ahead + 1;
        END IF;
    END IF;

    RETURN json_build_object(
        'serving_token',          v_serving_token,
        'waiting_count',          v_waiting_count,
        'avg_service_time',       v_avg_time,
        'my_token_id',            CASE WHEN v_my_token IS NOT NULL THEN v_my_token.id END,
        'my_token_number',        CASE WHEN v_my_token IS NOT NULL THEN v_my_token.token_number END,
        'my_token_status',        CASE WHEN v_my_token IS NOT NULL THEN v_my_token.status END,
        'my_position',            v_my_position,
        'estimated_wait_minutes', CASE
                                    WHEN v_my_token IS NULL THEN NULL
                                    WHEN v_my_token.status = 'serving' THEN 0
                                    ELSE (v_wait_ahead + CASE WHEN v_serving_token IS NOT NULL THEN 1 ELSE 0 END) * v_avg_time
                                  END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_queue_status(INT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_queue_status(INT, DATE) TO authenticated;

-- Reload PostgREST schema cache so new RPCs are immediately visible
NOTIFY pgrst, 'reload schema';

COMMIT;
