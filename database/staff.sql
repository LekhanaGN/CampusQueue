-- CampusQueue – Phase 7: Staff Dashboard and Queue Operations
-- Run this migration once in the Supabase SQL Editor.

BEGIN;

-- Ensure queue timestamps exist. These commands do not recreate or delete data.
ALTER TABLE public.queue
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

-- Prevent a second currently serving token for the same service and date.
-- Existing duplicates must be resolved manually; this migration does not
-- delete or modify queue records.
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

-- Remove unrestricted direct student updates. Cancellation is provided by
-- secure RPC functions in the queue and appointment migrations.
DROP POLICY IF EXISTS "Students update own queue entries" ON public.queue;
DROP POLICY IF EXISTS "Students can update their own appointments" ON public.appointments;

-- Staff may view their own service assignments.
DROP POLICY IF EXISTS "Staff read own service assignments" ON public.staff_services;
CREATE POLICY "Staff read own service assignments"
ON public.staff_services
FOR SELECT
TO authenticated
USING (
    staff_id = auth.uid()
    AND EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = auth.uid()
          AND role = 'staff'
    )
);

-- Staff may view assigned services, including inactive services.
DROP POLICY IF EXISTS "Staff read assigned services" ON public.services;
CREATE POLICY "Staff read assigned services"
ON public.services
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.staff_services ss
        JOIN public.profiles staff ON staff.id = ss.staff_id
        WHERE ss.service_id = services.id
          AND ss.staff_id = auth.uid()
          AND staff.role = 'staff'
    )
);

-- Staff may view queue entries only for services assigned to them.
DROP POLICY IF EXISTS "Staff read assigned service queue" ON public.queue;
CREATE POLICY "Staff read assigned service queue"
ON public.queue
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.staff_services ss
        JOIN public.profiles staff ON staff.id = ss.staff_id
        WHERE ss.staff_id = auth.uid()
          AND ss.service_id = queue.service_id
          AND staff.role = 'staff'
    )
);

-- Staff may view appointments whose slot belongs to an assigned service.
DROP POLICY IF EXISTS "Staff read assigned service appointments" ON public.appointments;
CREATE POLICY "Staff read assigned service appointments"
ON public.appointments
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.time_slots ts
        JOIN public.staff_services ss ON ss.service_id = ts.service_id
        JOIN public.profiles staff ON staff.id = ss.staff_id
        WHERE ts.id = appointments.slot_id
          AND ss.staff_id = auth.uid()
          AND staff.role = 'staff'
    )
);

-- Staff may view the names of students connected to their assigned services.
DROP POLICY IF EXISTS "Staff view assigned student profiles" ON public.profiles;
CREATE POLICY "Staff view assigned student profiles"
ON public.profiles
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.queue q
        JOIN public.staff_services ss ON ss.service_id = q.service_id
        JOIN public.profiles staff ON staff.id = ss.staff_id
        WHERE q.student_id = profiles.id
          AND ss.staff_id = auth.uid()
          AND staff.role = 'staff'
    )
    OR EXISTS (
        SELECT 1
        FROM public.appointments a
        JOIN public.time_slots ts ON ts.id = a.slot_id
        JOIN public.staff_services ss ON ss.service_id = ts.service_id
        JOIN public.profiles staff ON staff.id = ss.staff_id
        WHERE a.student_id = profiles.id
          AND ss.staff_id = auth.uid()
          AND staff.role = 'staff'
    )
);

-- Internal authorization check reused by staff RPC functions.
CREATE OR REPLACE FUNCTION public.staff_is_assigned_service(
    p_service_id INT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
BEGIN
    IF v_staff_id IS NULL THEN
        RETURN FALSE;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = v_staff_id
          AND role = 'staff'
    ) THEN
        RETURN FALSE;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.staff_services
        WHERE staff_id = v_staff_id
          AND service_id = p_service_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.staff_is_assigned_service(INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.staff_is_assigned_service(INT) TO authenticated;

-- Dashboard totals for the authenticated staff member.
CREATE OR REPLACE FUNCTION public.get_staff_dashboard(
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
    v_assigned_count INT;
    v_appointment_count INT;
    v_waiting_count INT;
    v_serving_count INT;
    v_completed_count INT;
BEGIN
    IF v_staff_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Only staff can access the staff dashboard';
    END IF;

    SELECT COUNT(*)
    INTO v_assigned_count
    FROM public.staff_services
    WHERE staff_id = v_staff_id;

    SELECT COUNT(*)
    INTO v_appointment_count
    FROM public.appointments a
    JOIN public.time_slots ts ON ts.id = a.slot_id
    JOIN public.staff_services ss ON ss.service_id = ts.service_id
    WHERE ss.staff_id = v_staff_id
      AND (ts.start_time AT TIME ZONE 'UTC')::DATE = p_date;

    SELECT COUNT(*)
    INTO v_waiting_count
    FROM public.queue q
    JOIN public.staff_services ss ON ss.service_id = q.service_id
    WHERE ss.staff_id = v_staff_id
      AND q.queue_date = p_date
      AND q.status = 'waiting';

    SELECT COUNT(*)
    INTO v_serving_count
    FROM public.queue q
    JOIN public.staff_services ss ON ss.service_id = q.service_id
    WHERE ss.staff_id = v_staff_id
      AND q.queue_date = p_date
      AND q.status = 'serving';

    SELECT COUNT(*)
    INTO v_completed_count
    FROM public.queue q
    JOIN public.staff_services ss ON ss.service_id = q.service_id
    WHERE ss.staff_id = v_staff_id
      AND q.queue_date = p_date
      AND q.status = 'completed';

    RETURN json_build_object(
        'assigned_services', v_assigned_count,
        'appointments_today', v_appointment_count,
        'waiting_students', v_waiting_count,
        'serving_students', v_serving_count,
        'completed_tokens_today', v_completed_count
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_staff_dashboard(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_staff_dashboard(DATE) TO authenticated;

-- Assigned services with queue and appointment totals.
CREATE OR REPLACE FUNCTION public.get_staff_services(
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
BEGIN
    IF v_staff_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Only staff can access assigned services';
    END IF;

    RETURN COALESCE(
        (
            SELECT json_agg(service_row ORDER BY service_row->>'name')
            FROM (
                SELECT json_build_object(
                    'id', s.id,
                    'name', s.name,
                    'description', s.description,
                    'avg_service_time', s.avg_service_time,
                    'is_active', s.is_active,
                    'waiting_count', (
                        SELECT COUNT(*)
                        FROM public.queue q
                        WHERE q.service_id = s.id
                          AND q.queue_date = p_date
                          AND q.status = 'waiting'
                    ),
                    'serving_token', (
                        SELECT token_number
                        FROM public.queue q
                        WHERE q.service_id = s.id
                          AND q.queue_date = p_date
                          AND q.status = 'serving'
                        ORDER BY q.started_at ASC NULLS LAST, q.created_at ASC, q.id ASC
                        LIMIT 1
                    ),
                    'appointment_count', (
                        SELECT COUNT(*)
                        FROM public.appointments a
                        JOIN public.time_slots ts ON ts.id = a.slot_id
                        WHERE ts.service_id = s.id
                          AND (ts.start_time AT TIME ZONE 'UTC')::DATE = p_date
                    )
                ) AS service_row
                FROM public.services s
                JOIN public.staff_services ss ON ss.service_id = s.id
                WHERE ss.staff_id = v_staff_id
            ) service_rows
        ),
        '[]'::JSON
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_staff_services(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_staff_services(DATE) TO authenticated;

-- Ordered queue status for one assigned service.
CREATE OR REPLACE FUNCTION public.get_staff_queue(
    p_service_id INT,
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
    v_service RECORD;
    v_serving RECORD;
    v_waiting JSON;
BEGIN
    IF v_staff_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Only staff can access staff queues';
    END IF;

    IF NOT public.staff_is_assigned_service(p_service_id) THEN
        RAISE EXCEPTION 'Service is not assigned to this staff member';
    END IF;

    SELECT id, name, description, avg_service_time
    INTO v_service
    FROM public.services
    WHERE id = p_service_id;

    IF v_service IS NULL THEN
        RAISE EXCEPTION 'Service not found';
    END IF;

    SELECT q.id, q.student_id, q.token_number, q.status,
           q.created_at, q.started_at, q.completed_at,
           p.full_name
    INTO v_serving
    FROM public.queue q
    LEFT JOIN public.profiles p ON p.id = q.student_id
    WHERE q.service_id = p_service_id
      AND q.queue_date = p_date
      AND q.status = 'serving'
    ORDER BY q.started_at ASC NULLS LAST, q.created_at ASC, q.id ASC
    LIMIT 1;

    SELECT COALESCE(
        json_agg(waiting_row ORDER BY
            (waiting_row->>'queue_position')::INT),
        '[]'::JSON
    )
    INTO v_waiting
    FROM (
        SELECT json_build_object(
            'id', q.id,
            'student_id', q.student_id,
            'student_name', COALESCE(p.full_name, 'Unknown Student'),
            'token_number', q.token_number,
            'joining_time', q.created_at,
            'status', q.status,
            'queue_position',
                ROW_NUMBER() OVER (
                    ORDER BY q.created_at ASC, q.id ASC
                )
        ) AS waiting_row
        FROM public.queue q
        LEFT JOIN public.profiles p ON p.id = q.student_id
        WHERE q.service_id = p_service_id
          AND q.queue_date = p_date
          AND q.status = 'waiting'
        ORDER BY q.created_at ASC, q.id ASC
    ) waiting_rows;

    RETURN json_build_object(
        'service', json_build_object(
            'id', v_service.id,
            'name', v_service.name,
            'description', v_service.description,
            'avg_service_time', v_service.avg_service_time
        ),
        'queue_date', p_date,
        'serving', CASE WHEN v_serving IS NULL THEN NULL ELSE json_build_object(
            'id', v_serving.id,
            'student_id', v_serving.student_id,
            'student_name', COALESCE(v_serving.full_name, 'Unknown Student'),
            'token_number', v_serving.token_number,
            'status', v_serving.status,
            'started_at', v_serving.started_at,
            'joining_time', v_serving.created_at
        ) END,
        'waiting', v_waiting,
        'waiting_count', json_array_length(v_waiting)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_staff_queue(INT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_staff_queue(INT, DATE) TO authenticated;

-- Appointments for assigned services with optional service, date and status filters.
CREATE OR REPLACE FUNCTION public.get_staff_appointments(
    p_service_id INT DEFAULT NULL,
    p_date DATE DEFAULT NULL,
    p_status TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
BEGIN
    IF v_staff_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Only staff can access staff appointments';
    END IF;

    IF p_service_id IS NOT NULL
       AND NOT public.staff_is_assigned_service(p_service_id) THEN
        RAISE EXCEPTION 'Service is not assigned to this staff member';
    END IF;

    IF p_status IS NOT NULL
       AND p_status NOT IN ('booked', 'completed', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid appointment status';
    END IF;

    RETURN COALESCE(
        (
            SELECT json_agg(appointment_row ORDER BY
                (appointment_row->>'appointment_start')::TIMESTAMPTZ ASC)
            FROM (
                SELECT json_build_object(
                    'id', a.id,
                    'student_id', a.student_id,
                    'student_name', COALESCE(p.full_name, 'Unknown Student'),
                    'service_id', s.id,
                    'service_name', s.name,
                    'appointment_start', ts.start_time,
                    'appointment_end', ts.end_time,
                    'status', a.status,
                    'created_at', a.created_at
                ) AS appointment_row
                FROM public.appointments a
                JOIN public.time_slots ts ON ts.id = a.slot_id
                JOIN public.services s ON s.id = ts.service_id
                JOIN public.staff_services ss ON ss.service_id = s.id
                LEFT JOIN public.profiles p ON p.id = a.student_id
                WHERE ss.staff_id = v_staff_id
                  AND (p_service_id IS NULL OR s.id = p_service_id)
                  AND (p_date IS NULL OR (ts.start_time AT TIME ZONE 'UTC')::DATE = p_date)
                  AND (p_status IS NULL OR a.status = p_status)
            ) appointment_rows
        ),
        '[]'::JSON
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_staff_appointments(INT, DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_staff_appointments(INT, DATE, TEXT) TO authenticated;

-- Call the earliest waiting token for an assigned service.
CREATE OR REPLACE FUNCTION public.call_next_staff_queue(
    p_service_id INT,
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
    v_token public.queue;
BEGIN
    IF v_staff_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Only staff can call queue tokens';
    END IF;

    IF NOT public.staff_is_assigned_service(p_service_id) THEN
        RAISE EXCEPTION 'Service is not assigned to this staff member';
    END IF;

    IF p_date < CURRENT_DATE THEN
        RAISE EXCEPTION 'Cannot operate a past queue date';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext(p_service_id::TEXT || '_' || p_date::TEXT)
    );

    IF EXISTS (
        SELECT 1
        FROM public.queue
        WHERE service_id = p_service_id
          AND queue_date = p_date
          AND status = 'serving'
    ) THEN
        RAISE EXCEPTION 'A token is already being served';
    END IF;

    SELECT *
    INTO v_token
    FROM public.queue
    WHERE service_id = p_service_id
      AND queue_date = p_date
      AND status = 'waiting'
    ORDER BY created_at ASC, id ASC
    FOR UPDATE
    LIMIT 1;

    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Queue is empty';
    END IF;

    UPDATE public.queue
    SET status = 'serving',
        started_at = NOW()
    WHERE id = v_token.id
      AND status = 'waiting'
    RETURNING * INTO v_token;

    RETURN json_build_object(
        'id', v_token.id,
        'service_id', v_token.service_id,
        'student_id', v_token.student_id,
        'token_number', v_token.token_number,
        'status', v_token.status,
        'started_at', v_token.started_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.call_next_staff_queue(INT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.call_next_staff_queue(INT, DATE) TO authenticated;

-- Complete a currently serving token.
CREATE OR REPLACE FUNCTION public.complete_staff_queue_token(
    p_queue_id BIGINT
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
    v_token public.queue;
    v_service_id INT;
    v_queue_date DATE;
BEGIN
    IF v_staff_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Only staff can complete queue tokens';
    END IF;

    SELECT service_id, queue_date
    INTO v_service_id, v_queue_date
    FROM public.queue
    WHERE id = p_queue_id;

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
    FOR UPDATE;

    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Queue token not found';
    END IF;

    IF NOT public.staff_is_assigned_service(v_token.service_id) THEN
        RAISE EXCEPTION 'Queue token belongs to an unassigned service';
    END IF;

    IF v_token.status <> 'serving' THEN
        RAISE EXCEPTION 'Only a serving token can be completed';
    END IF;

    UPDATE public.queue
    SET status = 'completed',
        completed_at = NOW()
    WHERE id = v_token.id
      AND status = 'serving'
    RETURNING * INTO v_token;

    RETURN json_build_object(
        'id', v_token.id,
        'service_id', v_token.service_id,
        'token_number', v_token.token_number,
        'status', v_token.status,
        'completed_at', v_token.completed_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_staff_queue_token(BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_staff_queue_token(BIGINT) TO authenticated;

-- Skip a currently serving token while preserving it for reporting.
CREATE OR REPLACE FUNCTION public.skip_staff_queue_token(
    p_queue_id BIGINT
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_staff_id UUID := auth.uid();
    v_token public.queue;
    v_service_id INT;
    v_queue_date DATE;
BEGIN
    IF v_staff_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Only staff can skip queue tokens';
    END IF;

    SELECT service_id, queue_date
    INTO v_service_id, v_queue_date
    FROM public.queue
    WHERE id = p_queue_id;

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
    FOR UPDATE;

    IF v_token IS NULL THEN
        RAISE EXCEPTION 'Queue token not found';
    END IF;

    IF NOT public.staff_is_assigned_service(v_token.service_id) THEN
        RAISE EXCEPTION 'Queue token belongs to an unassigned service';
    END IF;

    IF v_token.status <> 'serving' THEN
        RAISE EXCEPTION 'Only a serving token can be skipped';
    END IF;

    UPDATE public.queue
    SET status = 'skipped',
        completed_at = NOW()
    WHERE id = v_token.id
      AND status = 'serving'
    RETURNING * INTO v_token;

    RETURN json_build_object(
        'id', v_token.id,
        'service_id', v_token.service_id,
        'token_number', v_token.token_number,
        'status', v_token.status,
        'completed_at', v_token.completed_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.skip_staff_queue_token(BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.skip_staff_queue_token(BIGINT) TO authenticated;

COMMIT;
