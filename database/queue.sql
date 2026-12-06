-- ============================================================
-- CampusQueue – Phase 6: Queue Management
-- Migration: RLS policies, partial unique index, and RPCs
--
-- Run this script once against your Supabase project using the
-- SQL editor (Dashboard → SQL Editor → New Query).
-- ============================================================

BEGIN;

-- ----------------------------------------------------------------
-- 1. ROW LEVEL SECURITY POLICIES for the `queue` table
-- ----------------------------------------------------------------

-- Students may read only their own queue entries
DROP POLICY IF EXISTS "Students read own queue entries" ON public.queue;
CREATE POLICY "Students read own queue entries"
ON public.queue
FOR SELECT
TO authenticated
USING (student_id = auth.uid());

-- Students may insert a queue entry only for themselves
DROP POLICY IF EXISTS "Students insert own queue entries" ON public.queue;
CREATE POLICY "Students insert own queue entries"
ON public.queue
FOR INSERT
TO authenticated
WITH CHECK (student_id = auth.uid());

-- Students do not receive a direct UPDATE policy. Cancellation is handled
-- only by the cancel_queue_token RPC below.
DROP POLICY IF EXISTS "Students update own queue entries" ON public.queue;

-- ----------------------------------------------------------------
-- 2. PARTIAL UNIQUE INDEX – prevents duplicate active tokens
--    A student cannot join the same service queue twice on the
--    same date while still waiting or being served.
-- ----------------------------------------------------------------

CREATE UNIQUE INDEX IF NOT EXISTS unique_active_queue_token
  ON public.queue (student_id, service_id, queue_date)
  WHERE status IN ('waiting', 'serving');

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

-- ----------------------------------------------------------------
-- 3. RPC: book_queue_token
--    Atomically assigns the next sequential token number to the
--    calling student for the given service on the given date.
--    Uses advisory lock to prevent two concurrent calls from
--    receiving the same token number.
--
--    Parameters:
--      p_service_id  INT   – ID of the service queue to join
--      p_date        DATE  – Queue date (defaults to today)
--
--    Returns: the inserted queue row
--    Security: SECURITY DEFINER so the function can bypass RLS
--              for the token number calculation, but student_id
--              is always set to auth.uid() – never a parameter.
-- ----------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.book_queue_token(
    p_service_id INT,
    p_date       DATE DEFAULT CURRENT_DATE
)
RETURNS public.queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_student_id    UUID;
    v_student_role  TEXT;
    v_service_exists BOOLEAN;
    v_next_token    INT;
    v_new_row       public.queue;
BEGIN
    -- Identify and validate the calling student
    v_student_id := auth.uid();
    IF v_student_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT role INTO v_student_role
      FROM public.profiles
     WHERE id = v_student_id;

    IF v_student_role IS DISTINCT FROM 'student' THEN
        RAISE EXCEPTION 'Only students can join the queue';
    END IF;

    -- Validate service exists and is active
    SELECT EXISTS(
        SELECT 1 FROM public.services
         WHERE id = p_service_id AND is_active = TRUE
    ) INTO v_service_exists;

    IF NOT v_service_exists THEN
        RAISE EXCEPTION 'Service not found or inactive';
    END IF;

    -- Prevent joining a past date queue
    IF p_date < CURRENT_DATE THEN
        RAISE EXCEPTION 'Cannot join queue for a past date';
    END IF;

    -- Use an advisory lock keyed on (service_id, date) to serialize
    -- concurrent token number assignments for the same service/date
    PERFORM pg_advisory_xact_lock(
        hashtext(p_service_id::TEXT || '_' || p_date::TEXT)
    );

    -- Prevent duplicate active tokens with a friendly message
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

    -- Determine next token number (sequential per service per date)
    SELECT COALESCE(MAX(token_number), 0) + 1
      INTO v_next_token
      FROM public.queue
     WHERE service_id = p_service_id
       AND queue_date  = p_date;

    -- Insert the new queue entry (unique partial index enforces no duplicate active token)
    INSERT INTO public.queue (student_id, service_id, token_number, queue_date, status, created_at)
    VALUES (v_student_id, p_service_id, v_next_token, p_date, 'waiting', NOW())
    RETURNING * INTO v_new_row;

    RETURN v_new_row;
END;
$$;

REVOKE ALL ON FUNCTION public.book_queue_token(INT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.book_queue_token(INT, DATE) TO authenticated;

-- ----------------------------------------------------------------
-- 4. RPC: get_queue_status
--    Returns the current state of a service queue for a given
--    date including the serving token, all waiting entries in
--    FIFO order, and the calling student's own token (if any).
--
--    Returns a JSON object so the backend can shape the response.
-- ----------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_queue_status(
    p_service_id INT,
    p_date       DATE DEFAULT CURRENT_DATE
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_student_id    UUID;
    v_avg_time      INT;
    v_serving_token INT;
    v_waiting_count INT;
    v_my_token      RECORD;
    v_my_position   INT;
    v_wait_ahead    INT;
    v_result        JSON;
BEGIN
    v_student_id := auth.uid();

    -- Get the average service time for wait estimation
    SELECT avg_service_time INTO v_avg_time
      FROM public.services
     WHERE id = p_service_id;

    v_avg_time := COALESCE(v_avg_time, 5);

    -- Current serving token for this service/date
    SELECT token_number INTO v_serving_token
      FROM public.queue
     WHERE service_id = p_service_id
       AND queue_date  = p_date
       AND status      = 'serving'
     ORDER BY created_at ASC, id ASC
     LIMIT 1;

    -- Count of waiting entries
    SELECT COUNT(*) INTO v_waiting_count
      FROM public.queue
     WHERE service_id = p_service_id
       AND queue_date  = p_date
       AND status      = 'waiting';

    -- Student's own active token (waiting or serving)
    SELECT id, token_number, status, created_at
      INTO v_my_token
      FROM public.queue
     WHERE service_id  = p_service_id
       AND queue_date   = p_date
       AND student_id   = v_student_id
       AND status IN ('waiting', 'serving')
     ORDER BY created_at ASC
     LIMIT 1;

    -- Calculate student's FIFO position and estimated wait
    IF v_my_token IS NOT NULL THEN
        SELECT COUNT(*) INTO v_wait_ahead
          FROM public.queue
         WHERE service_id  = p_service_id
           AND queue_date   = p_date
           AND status       = 'waiting'
           AND (created_at, id) < (v_my_token.created_at, v_my_token.id);

        IF v_my_token.status = 'serving' THEN
            v_my_position := 0;
        ELSE
            v_my_position := v_wait_ahead + 1;
        END IF;
    END IF;

    v_result := json_build_object(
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

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_queue_status(INT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_queue_status(INT, DATE) TO authenticated;

-- Secure cancellation for the authenticated student. The advisory lock makes
-- cancellation serialize with queue joining and staff Call Next operations.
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

COMMIT;

-- ============================================================
-- Instructions
-- ============================================================
-- 1. Open Supabase Dashboard → SQL Editor → New Query
-- 2. Paste the contents of this file and click RUN
-- 3. Confirm no errors are shown in the output panel
-- 4. The queue table, RPCs, and policies are now live
-- ============================================================
