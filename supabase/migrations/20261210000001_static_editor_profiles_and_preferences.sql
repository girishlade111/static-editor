-- ============================================================================
-- STANDALONE STATIC EDITOR — PHASE 02: PROFILES, PREFERENCES & RLS HARDENING
-- ============================================================================
-- Migration: 20261210000001_static_editor_profiles_and_preferences.sql
-- Independent schema for user profiles and user preferences.
-- Excludes all GB Coder Full-Stack IDE structures.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- PART 1: ISOLATED PRIVATE SCHEMA (NOT EXPOSED TO POSTGREST)
-- ----------------------------------------------------------------------------

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon;
REVOKE ALL ON SCHEMA private FROM authenticated;
GRANT USAGE ON SCHEMA private TO service_role;
GRANT USAGE ON SCHEMA private TO postgres;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA private TO supabase_auth_admin';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- PART 2: USER PROFILES WITH COLUMN-LEVEL LEAST PRIVILEGE
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT,
  avatar_url TEXT,
  github_username TEXT,
  email TEXT,
  created_at TIMESTAMPTZ DEFAULT pg_catalog.timezone('utc'::text, pg_catalog.now()) NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT pg_catalog.timezone('utc'::text, pg_catalog.now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS profiles_github_username_idx ON public.profiles(github_username);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.profiles FROM PUBLIC;
REVOKE ALL ON public.profiles FROM anon;
REVOKE ALL ON public.profiles FROM authenticated;

GRANT SELECT ON public.profiles TO authenticated;
GRANT INSERT (id, display_name, avatar_url) ON public.profiles TO authenticated;
GRANT UPDATE (display_name, avatar_url) ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
CREATE POLICY "Users can view own profile"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
CREATE POLICY "Users can insert own profile"
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE OR REPLACE FUNCTION public.handle_profiles_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_profiles_updated ON public.profiles;
CREATE TRIGGER on_profiles_updated
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_profiles_updated_at();

CREATE OR REPLACE FUNCTION public.protect_immutable_profile_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'Cannot modify profile id (immutable primary key)';
  END IF;
  IF NEW.github_username IS DISTINCT FROM OLD.github_username AND OLD.github_username IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot modify github_username; managed by identity provider';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email AND OLD.email IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot modify email; managed by identity provider';
  END IF;
  IF NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Cannot modify created_at timestamp';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_immutable_profile_fields ON public.profiles;
CREATE TRIGGER trg_protect_immutable_profile_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_immutable_profile_fields();

CREATE OR REPLACE FUNCTION public.sync_trusted_profile_metadata()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_email pg_catalog.text;
  v_meta jsonb;
BEGIN
  NEW.created_at := pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
  NEW.updated_at := pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());

  SELECT u.email, u.raw_user_meta_data
  INTO v_user_email, v_meta
  FROM auth.users u
  WHERE u.id = NEW.id;

  IF v_user_email IS NOT NULL THEN
    NEW.email := v_user_email;
  END IF;

  IF v_meta IS NOT NULL THEN
    NEW.github_username := COALESCE(
      v_meta->>'user_name',
      v_meta->>'preferred_username'
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_trusted_profile_metadata ON public.profiles;
CREATE TRIGGER trg_sync_trusted_profile_metadata
  BEFORE INSERT ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_trusted_profile_metadata();

REVOKE EXECUTE ON FUNCTION public.sync_trusted_profile_metadata() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_trusted_profile_metadata() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (
    id,
    display_name,
    avatar_url,
    github_username,
    email,
    created_at,
    updated_at
  )
  VALUES (
    NEW.id,
    COALESCE(
      NEW.raw_user_meta_data->>'full_name',
      NEW.raw_user_meta_data->>'name',
      NEW.raw_user_meta_data->>'user_name',
      NEW.raw_user_meta_data->>'preferred_username',
      pg_catalog.split_part(NEW.email, '@', 1),
      'Static Editor User'
    ),
    COALESCE(
      NEW.raw_user_meta_data->>'avatar_url',
      NEW.raw_user_meta_data->>'picture'
    ),
    COALESCE(
      NEW.raw_user_meta_data->>'user_name',
      NEW.raw_user_meta_data->>'preferred_username'
    ),
    NEW.email,
    pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now()),
    pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now())
  )
  ON CONFLICT (id) DO UPDATE SET
    display_name = COALESCE(public.profiles.display_name, EXCLUDED.display_name),
    avatar_url = COALESCE(public.profiles.avatar_url, EXCLUDED.avatar_url),
    github_username = COALESCE(public.profiles.github_username, EXCLUDED.github_username),
    email = COALESCE(public.profiles.email, EXCLUDED.email),
    updated_at = pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING 'handle_new_user notice for %: % (SQLSTATE: %)', NEW.id, SQLERRM, SQLSTATE;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role, postgres;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.handle_new_user() TO supabase_auth_admin';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.repair_my_profile()
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid pg_catalog.uuid := auth.uid();
  v_user auth.users%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF FOUND THEN
    RETURN v_profile;
  END IF;

  SELECT * INTO v_user FROM auth.users WHERE id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User account not found';
  END IF;

  INSERT INTO public.profiles (
    id, display_name, avatar_url, github_username, email, created_at, updated_at
  ) VALUES (
    v_uid,
    COALESCE(
      v_user.raw_user_meta_data->>'full_name',
      v_user.raw_user_meta_data->>'name',
      v_user.raw_user_meta_data->>'user_name',
      v_user.raw_user_meta_data->>'preferred_username',
      pg_catalog.split_part(v_user.email, '@', 1),
      'Static Editor User'
    ),
    COALESCE(
      v_user.raw_user_meta_data->>'avatar_url',
      v_user.raw_user_meta_data->>'picture'
    ),
    COALESCE(
      v_user.raw_user_meta_data->>'user_name',
      v_user.raw_user_meta_data->>'preferred_username'
    ),
    v_user.email,
    pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now()),
    pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now())
  )
  RETURNING * INTO v_profile;

  RETURN v_profile;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.repair_my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.repair_my_profile() TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- PART 3: USER PREFERENCES (NO API KEYS / SECRETS PERMITTED)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  editor_font_family TEXT NOT NULL DEFAULT 'JetBrains Mono'
    CHECK (editor_font_family IN ('JetBrains Mono', 'Fira Code', 'Monaco', 'Consolas', 'Default')),
  editor_font_size INTEGER NOT NULL DEFAULT 14 CHECK (editor_font_size BETWEEN 10 AND 32),
  theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark')),
  auto_run_js BOOLEAN NOT NULL DEFAULT true,
  preview_delay INTEGER NOT NULL DEFAULT 300 CHECK (preview_delay BETWEEN 0 AND 5000),
  voice_feedback BOOLEAN NOT NULL DEFAULT false,
  voice_continuous BOOLEAN NOT NULL DEFAULT false,
  voice_language TEXT NOT NULL DEFAULT 'en-US',
  inline_copilot_enabled BOOLEAN NOT NULL DEFAULT false,
  ai_provider TEXT NOT NULL DEFAULT 'inception' CHECK (ai_provider IN ('inception', 'atria', 'nvidia')),
  updated_at TIMESTAMPTZ DEFAULT pg_catalog.timezone('utc'::text, pg_catalog.now()) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT pg_catalog.timezone('utc'::text, pg_catalog.now()) NOT NULL
);

DROP TRIGGER IF EXISTS on_user_preferences_updated ON public.user_preferences;
CREATE TRIGGER on_user_preferences_updated
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_profiles_updated_at();

ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.user_preferences FROM PUBLIC;
REVOKE ALL ON public.user_preferences FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_preferences TO authenticated;
GRANT ALL ON public.user_preferences TO service_role;

DROP POLICY IF EXISTS "Users can view own preferences" ON public.user_preferences;
CREATE POLICY "Users can view own preferences"
  ON public.user_preferences
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own preferences" ON public.user_preferences;
CREATE POLICY "Users can insert own preferences"
  ON public.user_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own preferences" ON public.user_preferences;
CREATE POLICY "Users can update own preferences"
  ON public.user_preferences
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own preferences" ON public.user_preferences;
CREATE POLICY "Users can delete own preferences"
  ON public.user_preferences
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
