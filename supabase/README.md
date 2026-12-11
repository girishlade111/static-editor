# Standalone Static Editor Supabase & Backend Setup

This directory (`standalone/static-editor/`) is self-contained and isolated from GB Coder.
Guest Mode (local editing, preview, bundling, IndexedDB projects, import/export, snapshots) works with zero Supabase or Redis credentials.

## 1. Create an Independent Supabase Project

1. Create a new free-tier Supabase project dedicated to Static Editor.
2. Do not link or reuse GB Coder's Supabase project or storage bucket.

## 2. Apply Versioned Migrations

Link your standalone Supabase CLI session inside `standalone/static-editor/` and push migrations:

```bash
cd standalone/static-editor
npx supabase login
npx supabase link --project-ref <your-standalone-project-ref>
npx supabase db push
```

Migrations included under `supabase/migrations/`:
- `20261210000001_static_editor_profiles_and_preferences.sql`: `private` schema, hardened `public.profiles` (`repair_my_profile()` RPC), and `public.user_preferences`.
- `20261210000002_static_editor_cloud_projects_and_storage.sql`: `public.cloud_projects` (`editor_style = 'plain'`) and private bucket `static-editor-projects` with owner folder RLS.
- `20261210000003_static_editor_github_app_authorizations.sql`: `public.github_app_authorizations`, `public.github_app_oauth_states`, and `get_my_github_app_connection()` RPC.

## 3. Configure Authentication & Storage

1. In Supabase Dashboard -> Authentication -> URL Configuration:
   - Site URL: `https://<your-standalone-domain>` (or `http://localhost:5173` for dev)
   - Redirect URLs: `https://<your-standalone-domain>/auth/callback` and `http://localhost:5173/auth/callback`
2. Enable GitHub OAuth provider in Authentication -> Providers using your standalone OAuth client credentials.

## 4. Deploy Optional GitHub App Edge Functions & Server Secrets

Set server-only secrets (never expose these in `VITE_*` variables):

```bash
npx supabase secrets set \
  STATIC_EDITOR_APP_ORIGIN="https://<your-standalone-domain>" \
  GITHUB_APP_CLIENT_ID="<github-app-client-id>" \
  GITHUB_APP_CLIENT_SECRET="<github-app-client-secret>" \
  GITHUB_APP_ENCRYPTION_KEY="<64-char-hex-key>"

npx supabase functions deploy github-app-auth --no-verify-jwt
npx supabase functions deploy github-app-git-proxy
```

Set the GitHub App callback URL to:
`https://<your-standalone-project-ref>.supabase.co/functions/v1/github-app-auth?action=callback`

## 5. Independent Upstash Redis (Share Links & Cloud Mobile Preview)

Set `STATIC_EDITOR_UPSTASH_REDIS_REST_URL`, `STATIC_EDITOR_UPSTASH_REDIS_REST_TOKEN`, and `STATIC_EDITOR_REDIS_PREFIX=static-editor:` in your deployment environment. LAN mobile preview works without Redis.
