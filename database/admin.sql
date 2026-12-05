-- CampusQueue – Phase 9: Admin Dashboard
-- Run after schema.sql, auth.sql, appointments.sql, queue.sql,
-- security-hardening.sql and staff.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN FALSE;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = auth.uid()
          AND role = 'admin'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Admin read policies
DROP POLICY IF EXISTS "Admin read all profiles" ON public.profiles;
CREATE POLICY "Admin read all profiles"
ON public.profiles FOR SELECT TO authenticated
USING (public.is_admin());

DROP POLICY IF EXISTS "Admin read staff assignments" ON public.staff_services;
CREATE POLICY "Admin read staff assignments"
ON public.staff_services FOR SELECT TO authenticated
USING (public.is_admin());

DROP POLICY IF EXISTS "Admin read all services" ON public.services;
CREATE POLICY "Admin read all services"
ON public.services FOR SELECT TO authenticated
USING (public.is_admin());

DROP POLICY IF EXISTS "Admin read all time slots" ON public.time_slots;
CREATE POLICY "Admin read all time slots"
ON public.time_slots FOR SELECT TO authenticated
USING (public.is_admin());

DROP POLICY IF EXISTS "Admin read all appointments" ON public.appointments;
CREATE POLICY "Admin read all appointments"
ON public.appointments FOR SELECT TO authenticated
USING (public.is_admin());

DROP POLICY IF EXISTS "Admin read all queue entries" ON public.queue;
CREATE POLICY "Admin read all queue entries"
ON public.queue FOR SELECT TO authenticated
USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.admin_overview(
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_students BIGINT;
    v_staff BIGINT;
    v_services BIGINT;
    v_appointments BIGINT;
    v_queue_tokens BIGINT;
    v_waiting BIGINT;
    v_completed BIGINT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    SELECT COUNT(*) INTO v_students FROM public.profiles WHERE role = 'student';
    SELECT COUNT(*) INTO v_staff FROM public.profiles WHERE role = 'staff';
    SELECT COUNT(*) INTO v_services FROM public.services WHERE is_active = TRUE;
    SELECT COUNT(*) INTO v_appointments
    FROM public.appointments a
    JOIN public.time_slots ts ON ts.id = a.slot_id
    WHERE (ts.start_time AT TIME ZONE 'UTC')::DATE = p_date;
    SELECT COUNT(*) INTO v_queue_tokens
    FROM public.queue WHERE queue_date = p_date;
    SELECT COUNT(*) INTO v_waiting
    FROM public.queue WHERE queue_date = p_date AND status = 'waiting';
    SELECT COUNT(*) INTO v_completed
    FROM public.queue WHERE queue_date = p_date AND status = 'completed';

    RETURN json_build_object(
        'total_students', v_students,
        'total_staff', v_staff,
        'active_services', v_services,
        'appointments_today', v_appointments,
        'queue_tokens_today', v_queue_tokens,
        'waiting_students', v_waiting,
        'completed_services', v_completed
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_overview(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_overview(DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_students(
    p_search TEXT DEFAULT NULL,
    p_limit INT DEFAULT 50,
    p_offset INT DEFAULT 0
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
    v_offset INT := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    RETURN COALESCE((
        SELECT json_agg(student_row ORDER BY (student_row->>'created_at')::TIMESTAMPTZ DESC)
        FROM (
            SELECT json_build_object(
                'id', p.id,
                'full_name', p.full_name,
                'role', p.role,
                'created_at', p.created_at
            ) AS student_row
            FROM public.profiles p
            WHERE p.role = 'student'
              AND (p_search IS NULL OR p.full_name ILIKE '%' || p_search || '%')
            ORDER BY p.created_at DESC
            LIMIT v_limit OFFSET v_offset
        ) rows
    ), '[]'::JSON);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_students(TEXT, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_students(TEXT, INT, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_staff(
    p_search TEXT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    RETURN COALESCE((
        SELECT json_agg(staff_row ORDER BY (staff_row->>'full_name') ASC)
        FROM (
            SELECT json_build_object(
                'id', p.id,
                'full_name', p.full_name,
                'role', p.role,
                'created_at', p.created_at,
                'services', COALESCE((
                    SELECT json_agg(json_build_object(
                        'id', s.id,
                        'name', s.name,
                        'is_active', s.is_active
                    ) ORDER BY s.name)
                    FROM public.staff_services ss
                    JOIN public.services s ON s.id = ss.service_id
                    WHERE ss.staff_id = p.id
                ), '[]'::JSON)
            ) AS staff_row
            FROM public.profiles p
            WHERE p.role = 'staff'
              AND (p_search IS NULL OR p.full_name ILIKE '%' || p_search || '%')
        ) rows
    ), '[]'::JSON);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_staff(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_staff(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_services()
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;

    RETURN COALESCE((
        SELECT json_agg(service_row ORDER BY (service_row->>'name') ASC)
        FROM (
            SELECT json_build_object(
                'id', s.id,
                'name', s.name,
                'description', s.description,
                'avg_service_time', s.avg_service_time,
                'is_active', s.is_active,
                'assigned_staff_count', (
                    SELECT COUNT(*) FROM public.staff_services ss
                    WHERE ss.service_id = s.id
                )
            ) AS service_row
            FROM public.services s
        ) rows
    ), '[]'::JSON);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_services() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_services() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_appointments(
    p_service_id INT DEFAULT NULL,
    p_date DATE DEFAULT NULL,
    p_status TEXT DEFAULT NULL,
    p_limit INT DEFAULT 100,
    p_offset INT DEFAULT 0
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
    v_offset INT := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    IF p_status IS NOT NULL AND p_status NOT IN ('booked', 'completed', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid appointment status';
    END IF;

    RETURN COALESCE((
        SELECT json_agg(row_value ORDER BY (row_value->>'appointment_start')::TIMESTAMPTZ DESC)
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
            ) AS row_value
            FROM public.appointments a
            JOIN public.time_slots ts ON ts.id = a.slot_id
            JOIN public.services s ON s.id = ts.service_id
            LEFT JOIN public.profiles p ON p.id = a.student_id
            WHERE (p_service_id IS NULL OR s.id = p_service_id)
              AND (p_date IS NULL OR (ts.start_time AT TIME ZONE 'UTC')::DATE = p_date)
              AND (p_status IS NULL OR a.status = p_status)
            ORDER BY ts.start_time DESC
            LIMIT v_limit OFFSET v_offset
        ) rows
    ), '[]'::JSON);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_appointments(INT, DATE, TEXT, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_appointments(INT, DATE, TEXT, INT, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_queues(
    p_service_id INT DEFAULT NULL,
    p_date DATE DEFAULT NULL,
    p_status TEXT DEFAULT NULL,
    p_limit INT DEFAULT 200,
    p_offset INT DEFAULT 0
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);
    v_offset INT := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    IF p_status IS NOT NULL AND p_status NOT IN
        ('waiting', 'serving', 'completed', 'skipped', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid queue status';
    END IF;

    RETURN COALESCE((
        SELECT json_agg(row_value ORDER BY
            (row_value->>'queue_date')::DATE DESC,
            (row_value->>'token_number')::INT ASC)
        FROM (
            SELECT json_build_object(
                'id', q.id,
                'student_id', q.student_id,
                'student_name', COALESCE(p.full_name, 'Unknown Student'),
                'service_id', s.id,
                'service_name', s.name,
                'token_number', q.token_number,
                'queue_date', q.queue_date,
                'status', q.status,
                'created_at', q.created_at,
                'started_at', q.started_at,
                'completed_at', q.completed_at
            ) AS row_value
            FROM public.queue q
            JOIN public.services s ON s.id = q.service_id
            LEFT JOIN public.profiles p ON p.id = q.student_id
            WHERE (p_service_id IS NULL OR q.service_id = p_service_id)
              AND (p_date IS NULL OR q.queue_date = p_date)
              AND (p_status IS NULL OR q.status = p_status)
            ORDER BY q.queue_date DESC, q.token_number ASC
            LIMIT v_limit OFFSET v_offset
        ) rows
    ), '[]'::JSON);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_queues(INT, DATE, TEXT, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_queues(INT, DATE, TEXT, INT, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_create_service(
    p_name TEXT,
    p_description TEXT,
    p_avg_service_time INT
)
RETURNS public.services
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_service public.services;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    IF COALESCE(BTRIM(p_name), '') = '' THEN
        RAISE EXCEPTION 'Service name is required';
    END IF;
    IF COALESCE(p_avg_service_time, 0) <= 0 THEN
        RAISE EXCEPTION 'Average service time must be positive';
    END IF;

    INSERT INTO public.services (name, description, avg_service_time, is_active)
    VALUES (BTRIM(p_name), NULLIF(BTRIM(p_description), ''), p_avg_service_time, TRUE)
    RETURNING * INTO v_service;
    RETURN v_service;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_service(TEXT, TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_create_service(TEXT, TEXT, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_service(
    p_service_id INT,
    p_name TEXT,
    p_description TEXT,
    p_avg_service_time INT,
    p_is_active BOOLEAN
)
RETURNS public.services
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_service public.services;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    IF COALESCE(BTRIM(p_name), '') = '' THEN
        RAISE EXCEPTION 'Service name is required';
    END IF;
    IF COALESCE(p_avg_service_time, 0) <= 0 THEN
        RAISE EXCEPTION 'Average service time must be positive';
    END IF;

    UPDATE public.services
    SET name = BTRIM(p_name),
        description = NULLIF(BTRIM(p_description), ''),
        avg_service_time = p_avg_service_time,
        is_active = COALESCE(p_is_active, is_active)
    WHERE id = p_service_id
    RETURNING * INTO v_service;

    IF v_service IS NULL THEN
        RAISE EXCEPTION 'Service not found';
    END IF;
    RETURN v_service;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_service(INT, TEXT, TEXT, INT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_service(INT, TEXT, TEXT, INT, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_assign_staff(
    p_staff_id UUID,
    p_service_id INT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = p_staff_id AND role = 'staff'
    ) THEN
        RAISE EXCEPTION 'Valid staff account required';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.services WHERE id = p_service_id
    ) THEN
        RAISE EXCEPTION 'Service not found';
    END IF;

    INSERT INTO public.staff_services (staff_id, service_id)
    VALUES (p_staff_id, p_service_id)
    ON CONFLICT (staff_id, service_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_assign_staff(UUID, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_assign_staff(UUID, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_remove_staff_assignment(
    p_staff_id UUID,
    p_service_id INT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    DELETE FROM public.staff_services
    WHERE staff_id = p_staff_id AND service_id = p_service_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_remove_staff_assignment(UUID, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_remove_staff_assignment(UUID, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_staff_role(
    p_user_id UUID,
    p_role TEXT
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_profile public.profiles;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    IF p_role NOT IN ('student', 'staff') THEN
        RAISE EXCEPTION 'Only student or staff roles can be assigned here';
    END IF;

    UPDATE public.profiles
    SET role = p_role
    WHERE id = p_user_id
    RETURNING * INTO v_profile;

    IF v_profile IS NULL THEN
        RAISE EXCEPTION 'User profile not found';
    END IF;
    IF p_role = 'student' THEN
        DELETE FROM public.staff_services WHERE staff_id = p_user_id;
    END IF;
    RETURN v_profile;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_staff_role(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_staff_role(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_analytics(
    p_from DATE DEFAULT (CURRENT_DATE - 6),
    p_to DATE DEFAULT CURRENT_DATE,
    p_service_id INT DEFAULT NULL
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_wait_minutes NUMERIC;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Admin access required';
    END IF;
    IF p_from > p_to THEN
        RAISE EXCEPTION 'From date cannot be after to date';
    END IF;

    SELECT COALESCE(AVG(
        EXTRACT(EPOCH FROM (started_at - created_at)) / 60
    ), 0)
    INTO v_wait_minutes
    FROM public.queue
    WHERE queue_date BETWEEN p_from AND p_to
      AND (p_service_id IS NULL OR service_id = p_service_id)
      AND started_at IS NOT NULL;

    RETURN json_build_object(
        'date_from', p_from,
        'date_to', p_to,
        'weekly_queue', COALESCE((
            SELECT json_agg(row_value ORDER BY (row_value->>'queue_date')::DATE)
            FROM (
                SELECT json_build_object(
                    'queue_date', queue_date,
                    'count', COUNT(*)
                ) AS row_value
                FROM public.queue
                WHERE queue_date BETWEEN p_from AND p_to
                  AND (p_service_id IS NULL OR service_id = p_service_id)
                GROUP BY queue_date
            ) rows
        ), '[]'::JSON),
        'appointment_status', COALESCE((
            SELECT json_agg(json_build_object('status', status, 'count', count))
            FROM (
                SELECT a.status, COUNT(*) AS count
                FROM public.appointments a
                JOIN public.time_slots ts ON ts.id = a.slot_id
                WHERE (ts.start_time AT TIME ZONE 'UTC')::DATE BETWEEN p_from AND p_to
                  AND (p_service_id IS NULL OR ts.service_id = p_service_id)
                GROUP BY a.status
            ) rows
        ), '[]'::JSON),
        'queue_status', COALESCE((
            SELECT json_agg(json_build_object('status', status, 'count', count))
            FROM (
                SELECT q.status, COUNT(*) AS count
                FROM public.queue q
                WHERE q.queue_date BETWEEN p_from AND p_to
                  AND (p_service_id IS NULL OR q.service_id = p_service_id)
                GROUP BY q.status
            ) rows
        ), '[]'::JSON),
        'service_usage', COALESCE((
            SELECT json_agg(json_build_object('service_name', service_name, 'count', count)
                            ORDER BY count DESC)
            FROM (
                SELECT s.name AS service_name, COUNT(*) AS count
                FROM public.queue q
                JOIN public.services s ON s.id = q.service_id
                WHERE q.queue_date BETWEEN p_from AND p_to
                  AND (p_service_id IS NULL OR q.service_id = p_service_id)
                GROUP BY s.name
            ) rows
        ), '[]'::JSON),
        'average_wait_minutes', ROUND(v_wait_minutes, 1)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_analytics(DATE, DATE, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_analytics(DATE, DATE, INT) TO authenticated;

COMMIT;
