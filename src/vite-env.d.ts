/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_STATIC_EDITOR_SUPABASE_URL?: string;
  readonly VITE_STATIC_EDITOR_SUPABASE_PUBLISHABLE_KEY?: string;
  readonly VITE_STATIC_EDITOR_SUPABASE_ANON_KEY?: string;
  readonly VITE_STATIC_EDITOR_GITHUB_APP_NAME?: string;
  readonly VITE_STATIC_EDITOR_GITHUB_APP_CLIENT_ID?: string;
  readonly VITE_PUBLIC_ORIGIN?: string;
  readonly VITE_ENABLE_AI_SUGGESTIONS?: string;
  readonly VITE_ENABLE_EXTERNAL_LIBRARIES?: string;
  readonly VITE_DEV_PORT?: string;
  readonly VITE_GA4_MEASUREMENT_ID?: string;
  readonly VITE_VERCEL_ANALYTICS_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
