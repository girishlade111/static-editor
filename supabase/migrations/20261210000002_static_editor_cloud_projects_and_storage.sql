-- ============================================================================
-- STANDALONE STATIC EDITOR — PHASE 02: CLOUD PROJECTS & STORAGE ISOLATION
-- ============================================================================
-- Migration: 20261210000002_static_editor_cloud_projects_and_storage.sql
-- Creates:
-- 1. public.cloud_projects (Static Editor only: editor_style = 'plain',
--    project_type IN ('plain', 'react', 'vue')).
-- 2. Private storage bucket 'static-editor-projects' with strict folder-based
--    ownership RLS policies (<auth.uid()>/<project_id>/revisions/<rev>.json).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.cloud_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) >= 1 AND char_length(name) <= 100),
  description TEXT DEFAULT '' NOT NULL,
  project_type TEXT NOT NULL CHECK (project_type IN ('plain', 'react', 'vue')),
  editor_style TEXT NOT NULL DEFAULT 'plain' CHECK (editor_style IN ('plain')),
  source_provider TEXT NOT NULL DEFAULT 'local' CHECK (source_provider IN ('local', 'github')),
  source_repo_full_name TEXT,
  source_repo_id BIGINT,
  source_branch TEXT,
  cloud_revision INTEGER NOT NULL DEFAULT 1 CHECK (cloud_revision >= 1),
  storage_path TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  entry TEXT,
  created_at TIMESTAMPTZ DEFAULT pg_catalog.timezone('utc'::text, pg_catalog.now()) NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT pg_catalog.timezone('utc'::text, pg_catalog.now()) NOT NULL,
  last_synced_at TIMESTAMPTZ DEFAULT pg_catalog.timezone('utc'::text, pg_catalog.now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS cloud_projects_owner_id_idx ON public.cloud_projects(owner_id);
CREATE INDEX IF NOT EXISTS cloud_projects_owner_updated_idx ON public.cloud_projects(owner_id, updated_at DESC);

DROP TRIGGER IF EXISTS on_cloud_projects_updated ON public.cloud_projects;
CREATE TRIGGER on_cloud_projects_updated
  BEFORE UPDATE ON public.cloud_projects
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_profiles_updated_at();

ALTER TABLE public.cloud_projects ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.cloud_projects FROM PUBLIC;
REVOKE ALL ON public.cloud_projects FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cloud_projects TO authenticated;
GRANT ALL ON public.cloud_projects TO service_role;

DROP POLICY IF EXISTS "Users can view own cloud projects" ON public.cloud_projects;
CREATE POLICY "Users can view own cloud projects"
  ON public.cloud_projects
  FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Users can insert own cloud projects" ON public.cloud_projects;
CREATE POLICY "Users can insert own cloud projects"
  ON public.cloud_projects
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Users can update own cloud projects" ON public.cloud_projects;
CREATE POLICY "Users can update own cloud projects"
  ON public.cloud_projects
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Users can delete own cloud projects" ON public.cloud_projects;
CREATE POLICY "Users can delete own cloud projects"
  ON public.cloud_projects
  FOR DELETE
  TO authenticated
  USING (auth.uid() = owner_id);

-- ----------------------------------------------------------------------------
-- PRIVATE STORAGE BUCKET: static-editor-projects
-- ----------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'static-editor-projects',
  'static-editor-projects',
  false,
  52428800,
  ARRAY['application/json', 'application/zip', 'application/octet-stream', 'text/plain']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 52428800,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Static editor users read own objects" ON storage.objects;
CREATE POLICY "Static editor users read own objects"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'static-editor-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Static editor users upload own objects" ON storage.objects;
CREATE POLICY "Static editor users upload own objects"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'static-editor-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Static editor users update own objects" ON storage.objects;
CREATE POLICY "Static editor users update own objects"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'static-editor-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'static-editor-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Static editor users delete own objects" ON storage.objects;
CREATE POLICY "Static editor users delete own objects"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'static-editor-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
