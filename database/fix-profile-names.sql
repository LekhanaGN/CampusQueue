-- ============================================================
-- CampusQueue – Profile Name Sync & Self-Update RPC
-- Safe, non-destructive migration for Supabase SQL Editor.
-- ============================================================

BEGIN;

-- 1. Update handle_new_user() so future users never default to 'User'
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_name TEXT;
BEGIN
    v_name := NULLIF(BTRIM(COALESCE(
        NEW.raw_user_meta_data->>'full_name',
        NEW.raw_user_meta_data->>'name',
        NEW.raw_user_meta_data->>'display_name',
        ''
    )), '');

    IF v_name IS NULL THEN
        v_name := COALESCE(
            NULLIF(INITCAP(REGEXP_REPLACE(SPLIT_PART(COALESCE(NEW.email, ''), '@', 1), '[._-]+', ' ', 'g')), ''),
            'Student'
        );
    END IF;

    INSERT INTO public.profiles (id, full_name, role)
    VALUES (NEW.id, v_name, 'student')
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$$;

-- 2. Backfill ONLY rows where full_name is blank or the placeholder 'User'
UPDATE public.profiles p
SET full_name = COALESCE(
    NULLIF(BTRIM(u.raw_user_meta_data->>'full_name'), ''),
    NULLIF(BTRIM(u.raw_user_meta_data->>'name'), ''),
    NULLIF(BTRIM(u.raw_user_meta_data->>'display_name'), ''),
    NULLIF(INITCAP(REGEXP_REPLACE(SPLIT_PART(COALESCE(u.email, ''), '@', 1), '[._-]+', ' ', 'g')), ''),
    p.full_name
)
FROM auth.users u
WHERE u.id = p.id
  AND LOWER(BTRIM(COALESCE(p.full_name, ''))) IN ('', 'user');

-- 3. Allow authenticated users to update ONLY their own full_name (never role)
CREATE OR REPLACE FUNCTION public.update_my_profile(
    p_full_name TEXT
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_clean_name TEXT := BTRIM(COALESCE(p_full_name, ''));
    v_profile public.profiles;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF CHAR_LENGTH(v_clean_name) < 2 OR CHAR_LENGTH(v_clean_name) > 100 THEN
        RAISE EXCEPTION 'Full name must be between 2 and 100 characters';
    END IF;

    UPDATE public.profiles
    SET full_name = v_clean_name
    WHERE id = v_user_id
    RETURNING * INTO v_profile;

    IF v_profile IS NULL THEN
        RAISE EXCEPTION 'Profile not found';
    END IF;

    RETURN v_profile;
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_profile(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_my_profile(TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
