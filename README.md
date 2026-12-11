# Static Editor

A browser-native code playground for HTML, CSS, JavaScript, TypeScript, React, and Vue — with a Monaco-powered IDE, a live preview sandbox, an in-browser bundler, project management, AI assistance (BYOK), GitHub sync, and shareable previews.

Everything core runs client-side. Open the app, edit, and preview — no account, no backend, no build server required.

---

## Table of Contents

- [Highlights](#highlights)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Available Scripts](#available-scripts)
- [Project Structure](#project-structure)
- [How It Works](#how-it-works)
- [Backend: Serverless API](#backend-serverless-api)
- [Supabase Backend (Optional)](#supabase-backend-optional)
- [GitHub Integration](#github-integration)
- [Deployment](#deployment)
- [Testing](#testing)
- [Security Notes](#security-notes)
- [License](#license)

---

## Highlights

**Editor**
- Monaco editor with multi-file tabs, in-editor diff views, search & replace, and format-on-demand (Prettier).
- Language support for HTML, CSS, JavaScript, TypeScript, JSX/TSX, Markdown, and CSS-in-JS strings.
- Selection-aware AI actions: inline completion, explain, refactor, generate — results are shown as a reviewable diff before they touch the file.
- Full keyboard-driven workflow (`Ctrl/Cmd + K` command palette, `?` shortcut cheat-sheet).

**Preview & Runtime**
- Sandboxed iframe preview with hot reload on save.
- In-browser bundling for React/TSX/JSX via `esbuild-wasm`; Vue SFC compilation via `@vue/compiler-sfc`.
- Auto-refreshing dependency resolution for common npm packages (`packageResolver`, `npm` service) plus manual external library injection.
- Console bridge that captures logs, warnings, errors, and thrown values from the preview frame and renders them in a structured value tree.
- Mobile preview: QR-code pairing for LAN preview and a cloud preview session for remote devices.
- Pop-out preview window for a second screen.

**Projects & Persistence**
- Local-first project store backed by IndexedDB — projects work offline with no credentials.
- Project dashboard, templates gallery, import (file drop, zip, GitHub), and archive export (zip of all files).
- Snapshots and code history: per-file revision timeline with restore and diff.
- Autosave with status indicator, plus session recovery after a crash/reload.

**Collaboration & Delivery**
- GitHub App integration: create repositories, push projects, browse and import existing repos — without handing a token to the browser tab.
- Share links for read-only previews (backed by Redis when configured).
- Deploy flows for static hosting targets.

**Personalization**
- Themes, accent color picker, code font settings, editor preferences synced to your account (or stored locally).
- Optional voice command panel for hands-free editor operations.
- Snippet library, extensions marketplace view, and a dependency manager panel.

**Platform**
- Installable PWA (service worker + web manifest) with offline shell.
- Guest Mode by default; cloud features are opt-in and degrade gracefully when unconfigured.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                       Browser (Vite SPA)                     │
│                                                              │
│  React 18 + TypeScript                                       │
│   ├── Monaco editor (multi-file workspace)                   │
│   ├── IndexedDB project store (local-first, offline)          │
│   ├── esbuild-wasm bundler + Vue SFC compiler                │
│   ├── sandboxed iframe preview + console bridge               │
│   └── Supabase JS client (optional auth / cloud projects)     │
└───────────────┬──────────────────────────────┬───────────────┘
                │                              │
        /api/* (serverless)            Supabase (optional)
                │                              │
   ┌────────────▼───────────┐      ┌───────────▼──────────────┐
   │ AI proxy (BYOK)        │      │ Auth (GitHub OAuth)      │
   │ Inline completion      │      │ cloud_projects + storage │
   │ Share / preview store  │      │ Edge functions (GitHub   │
   │ Health endpoint        │      │ App auth + git proxy)    │
   └────────────┬───────────┘      └──────────────────────────┘
                │
        Upstash Redis (optional: share links, cloud mobile preview)
```

Design rules:
- **Local-first.** Guest Mode must work with zero environment variables. Cloud features are additive.
- **Keys never leave the machine in plaintext form.** AI calls are proxied server-side; user keys are supplied at runtime (BYOK) and forwarded per-request.
- **Server secrets stay server-side.** `SUPABASE_SERVICE_ROLE_KEY`, GitHub App secrets, and Redis tokens are never exposed to `VITE_*` variables.

---

## Tech Stack

| Layer | Choice |
| --- | --- |
| UI | React 18, TypeScript 5.5, Tailwind CSS 3.4, lucide-react, `@vscode/codicons` |
| Editor | `monaco-editor` 0.52 + `@monaco-editor/react` |
| Build tool | Vite 5, `@vitejs/plugin-react`, `vite-plugin-pwa` |
| Bundling in-browser | `esbuild-wasm`, `@vue/compiler-sfc` |
| Diffing | `diff`, `react-diff-viewer-continued` |
| State / storage | React hooks + IndexedDB, `localStorage`, optional Supabase |
| Auth | Supabase Auth with GitHub OAuth |
| Backend (optional) | Vercel Serverless Functions (`api/`), Supabase Edge Functions |
| Cache / share store | Upstash Redis REST |
| AI | Provider-agnostic proxy; user-supplied keys (BYOK) |
| Formatting | Prettier |
| Testing | `node --test` (built-in test runner) |
| Analytics | `@vercel/analytics`, `react-ga4`, `web-vitals` |

---

## Getting Started

### Prerequisites

- **Node.js 18+** (20 LTS recommended)
- **npm** (or pnpm/yarn — the lockfile is npm)
- Optional: a Supabase project, an Upstash Redis database, a GitHub App — only needed for cloud features

### Install & run

```bash
git clone https://github.com/girishlade111/static-editor.git
cd static-editor
npm install
cp .env.example .env     # optional — Guest Mode works with an empty .env
npm run dev
```

The dev server starts on `http://localhost:5173` and serves the app **and** the `/api/*` routes from a local middleware layer in `vite.config.ts`. The local API refuses non-loopback peers, so nothing on your LAN can hit your dev API surface.

### First run

The editor opens in **Guest Mode**. No sign-in required:

1. Pick a template or start a blank project.
2. Edit any file in the Monaco pane; the preview updates on save.
3. Projects persist to IndexedDB in your browser.

Sign in with GitHub only if you want cloud projects, synced preferences, or repo push.

---

## Environment Variables

All variables are optional. Copy `.env.example` to `.env` and fill only what you need.

### Client (exposed to the bundle — public keys only)

| Variable | Purpose |
| --- | --- |
| `VITE_STATIC_EDITOR_SUPABASE_URL` | Supabase project URL |
| `VITE_STATIC_EDITOR_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key |
| `VITE_STATIC_EDITOR_SUPABASE_ANON_KEY` | Legacy anon key fallback |
| `VITE_STATIC_EDITOR_GITHUB_APP_NAME` | GitHub App slug (optional) |
| `VITE_STATIC_EDITOR_GITHUB_APP_CLIENT_ID` | GitHub App client id (optional) |
| `VITE_PUBLIC_ORIGIN` | Origin used for share / QR links |
| `VITE_BASE_PATH` | Base path (defaults to `/`) |
| `VITE_ENABLE_AI_SUGGESTIONS` | Toggle inline AI suggestions |
| `VITE_ENABLE_EXTERNAL_LIBRARIES` | Toggle external library panel |
| `VITE_GA4_MEASUREMENT_ID` | Google Analytics 4 measurement id |
| `VITE_VERCEL_ANALYTICS_ID` | Vercel Analytics id |

### Server (never prefix with `VITE_`)

| Variable | Purpose |
| --- | --- |
| `INCEPTION_BASE_URL`, `INCEPTION_MODEL` | AI provider endpoint/model override |
| `ATRIA_BASE_URL`, `ATRIA_MODEL` | Secondary AI provider override |
| `NVIDIA_BASE_URL`, `NVIDIA_MODEL` | NVIDIA NIM provider override |
| `STATIC_EDITOR_UPSTASH_REDIS_REST_URL` | Redis REST URL (share links, cloud mobile preview) |
| `STATIC_EDITOR_UPSTASH_REDIS_REST_TOKEN` | Redis REST token |
| `STATIC_EDITOR_REDIS_PREFIX` | Keyspace prefix (default `static-editor:`) |
| `PUBLIC_ORIGIN` | Server-side public origin for generated links |

### Supabase Edge Function secrets

```bash
npx supabase secrets set \
  STATIC_EDITOR_APP_ORIGIN="https://your-domain" \
  GITHUB_APP_CLIENT_ID="<client-id>" \
  GITHUB_APP_CLIENT_SECRET="<client-secret>" \
  GITHUB_APP_ENCRYPTION_KEY="<64-char-hex-or-44-char-base64-aes256-key>"
```

Full backend setup walkthrough: [`supabase/README.md`](supabase/README.md).

---

## Available Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server with local `/api` middleware |
| `npm run build` | Type-safe production build into `dist/` |
| `npm run preview` | Serve the built bundle locally |
| `npm run typecheck` | `tsc --noEmit` over the app project |
| `npm run lint` | ESLint over the repo |
| `npm test` | Node test runner over `tests/*.test.mjs` |

---

## Project Structure

```
.
├── api/                          # Vercel serverless functions
│   ├── ai.js                     # Main AI proxy (BYOK)
│   ├── ai/inline-completion.js   # Fast inline completion endpoint
│   ├── preview/                  # Preview session store + LAN sync
│   ├── share.js                  # Share-link create/read
│   ├── health.js                 # Health check
│   ├── _byok-key.js              # BYOK key extraction/validation
│   ├── _client-ip.js             # Client IP resolution + rate-limit identity
│   ├── _redis.js                 # Upstash Redis client wrapper
│   └── _lib/                     # Status pages, shared response helpers
│
├── dev-api/                      # Dev-only API shims
├── public/                       # Static assets, PWA manifest, service worker, robots, sitemap
├── src/
│   ├── App.tsx                   # Root shell + routing
│   ├── main.tsx                  # Entry point
│   ├── components/               # Feature UI (editor, panes, modals, pages)
│   │   ├── auth/                 # Sign-in callback, account menu, profile
│   │   ├── Console/              # Console tabs, value tree, validator
│   │   ├── github/               # Repo creation + repo browser
│   │   ├── history/              # Code history pages
│   │   ├── pages/                # About, docs, contact, legal pages
│   │   ├── preview/              # Pop-out preview page
│   │   ├── projects/             # Dashboard, new project, backup/restore
│   │   └── ui/                   # Shared primitives (tooltips, loaders, toasts)
│   ├── features/auth/            # Auth context + hook
│   ├── hooks/                    # Autosave, shortcuts, file workspace, history, etc.
│   ├── pages/                    # Route-level pages (mobile standalone preview)
│   ├── services/                 # Business logic (see below)
│   ├── types/                    # Shared TypeScript types
│   └── utils/                    # Routing, Monaco helpers, SEO, export helpers
│
├── supabase/
│   ├── functions/                # Edge functions (GitHub App auth, git proxy)
│   ├── migrations/               # Versioned SQL migrations
│   └── README.md                 # Backend setup guide
│
├── tests/                        # Node test-runner suites
├── vite.config.ts                # Vite config + local API middleware + PWA
├── vercel.json                   # Rewrites, function timeouts, COOP/COEP headers
├── tailwind.config.js
└── .env.example
```

### Notable services

| Service | Responsibility |
| --- | --- |
| `bundlerService` | Compiles TS/JSX/TSX and Vue SFCs in-browser with esbuild-wasm |
| `packageResolver` / `npm` | Resolves and loads npm dependencies for the preview runtime |
| `consoleBridge` | Streams preview console output back to the editor UI |
| `githubSyncService` | Repo creation, push, browse, import via GitHub App |
| `deployService` | Static deployment flows |
| `shareLinkService` / `shareExportService` | Share links, export bundles, screenshots |
| `snapshotService` / `sessionDataService` | Snapshots, session recovery, history |
| `projectStore` / `projectArchiveService` | IndexedDB project persistence and zip archives |
| `validationService` | Real-time syntax and structure validation |
| `securityService` | CSP/injection guards for the preview sandbox |
| `inlineCopilotService` | Selection-scoped AI actions with diff review |
| `voiceCommandService` / `voiceIntentRegistry` | Voice command parsing and dispatch |

---

## How It Works

### Edit → preview loop

1. Files live in an in-memory workspace (`useFileWorkspace`) backed by IndexedDB.
2. On save, the relevant entry file is passed to the bundler:
   - `.ts`, `.tsx`, `.jsx` → `esbuild-wasm`
   - `.vue` → `@vue/compiler-sfc`
   - plain HTML/CSS/JS → assembled directly
3. The bundle is injected into a sandboxed iframe. A bridge script forwards `console.*`, errors, and unhandled rejections back to the parent.
4. The preview panel renders the frame; the console panel renders the captured events as a navigable value tree.

### Local-first storage

`projectStore` writes projects to IndexedDB so the editor is fully usable offline. Supabase-backed cloud projects are an opt-in layer on top; the UI falls back to local when the client is unconfigured.

### AI with BYOK

No AI keys ship in this repository or in the bundle. The user supplies a provider key in Settings; requests go to `/api/ai`, which validates the key, forwards it upstream, and streams the response back. Provider base URLs and models are configurable server-side. If the proxy is unreachable, AI features disable themselves and the rest of the editor keeps working.

### Routing

Client-side routing is hand-rolled in `src/utils/appRoutes.ts` (no router dependency):

| Path | View |
| --- | --- |
| `/`, `/projects` | Project dashboard |
| `/projects/new` | New project |
| `/projects/:id` | Project detail |
| `/projects/:id/editor` | Editor workspace |
| `/editor` | Legacy single-file editor |
| `/auth/callback` | OAuth callback |
| `/account` | Account settings |
| `/preview-popout` | Standalone preview window |

`vercel.json` rewrites unknown paths to `index.html` so deep links survive a hard refresh.

---

## Backend: Serverless API

`api/` contains Vercel-style functions. The same handlers are mounted locally by a middleware in `vite.config.ts`, so `npm run dev` exercises real API code.

| Route | Purpose |
| --- | --- |
| `POST /api/ai` | Main AI proxy; `maxDuration` 120s |
| `POST /api/ai/inline-completion` | Low-latency completion; `maxDuration` 30s |
| `POST /api/share` | Create a share link |
| `GET /api/preview/*` | Preview session store and LAN sync |
| `GET /api/health` | Liveness probe |

Hardening already in place:
- Local dev API bound to loopback only (non-loopback peers get `403`).
- Route names validated against a strict pattern before dispatch.
- Request bodies capped at 10 MB.
- Secrets read from server env only; never echoed to the client.

---

## Supabase Backend (Optional)

Skip this entirely if you only want local editing.

1. Create a dedicated Supabase project (do not reuse another app's project or bucket).
2. Push migrations:

   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   ```

   Migrations provision:
   - `private` schema, hardened `public.profiles`, `public.user_preferences`
   - `public.cloud_projects` and a private `static-editor-projects` storage bucket with owner-folder RLS
   - `public.github_app_authorizations`, `public.github_app_oauth_states`, and the `get_my_github_app_connection()` RPC

3. In **Authentication → URL Configuration**, set:
   - Site URL: `https://<your-domain>` (or `http://localhost:5173`)
   - Redirect URLs: `https://<your-domain>/auth/callback`, `http://localhost:5173/auth/callback`
4. Enable the GitHub OAuth provider with your own OAuth app credentials.
5. Deploy edge functions if you want in-app GitHub repo creation:

   ```bash
   npx supabase functions deploy github-app-auth --no-verify-jwt
   npx supabase functions deploy github-app-git-proxy
   ```

   Set the GitHub App callback URL to
   `https://<project-ref>.supabase.co/functions/v1/github-app-auth?action=callback`.

6. Configure Upstash Redis if you want persistent share links and cloud mobile preview. LAN mobile preview works without it.

---

## GitHub Integration

Two independent paths, both optional:

- **OAuth sign-in (Supabase)** — identifies the user and links their account to cloud projects.
- **GitHub App (Edge Functions)** — scoped, short-lived installation tokens issued server-side. The browser never receives a long-lived token. `github-app-encryption-key` is used to encrypt stored authorizations at rest (AES-256).

The in-app UI can create a repo, commit the current project, and import an existing repo as a new project.

---

## Deployment

### Vercel (recommended — `api/` functions are first-class)

```bash
npm i -g vercel
vercel            # preview deploy
vercel --prod     # production deploy
```

`vercel.json` already configures:
- Vite framework preset, build command `npm run build`, output `dist`
- Extended `maxDuration` for AI routes
- SPA rewrites for `/preview/*`, `/mpreview/*`, `/preview-popout`, and unknown paths
- `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (required for the wasm bundler to run with `SharedArrayBuffer`)

Add environment variables in the Vercel dashboard. Only `VITE_*` values reach the browser.

### Any static host

`npm run build` emits a self-contained `dist/`. Serve it with SPA fallback to `index.html` and the two COOP/COEP headers above. Serverless features (`/api/*`) require a separate host or will simply be unavailable — the UI degrades to local-only mode.

---

## Testing

```bash
npm test        # node --test tests/*.test.mjs
npm run lint
npm run typecheck
```

| Suite | Covers |
| --- | --- |
| `tests/standalone.test.mjs` | Standalone routing, storage, and service behavior |
| `tests/phase02-backend.test.mjs` | API handlers, Redis shim, share/preview flows |

---

## Security Notes

- **No secrets in the repo.** `.env` is ignored; only `.env.example` is committed. Never put a service-role key, GitHub App secret, or Redis token into a `VITE_*` variable — anything prefixed `VITE_` is compiled into the client bundle.
- **BYOK.** AI credentials are supplied by the user at runtime and forwarded per-request; they are not persisted server-side.
- **Sandboxed preview.** User code runs in a sandboxed iframe, not in the editor origin. `securityService` guards the injected markup.
- **Loopback-only dev API.** The local `/api` middleware rejects non-loopback peers.
- **Scoped GitHub tokens.** GitHub App installation tokens are minted server-side and expire quickly.

Found a vulnerability? Open a private security advisory rather than a public issue.

---

## License

No license file is currently included. Until one is added, all rights are reserved by the author. If you intend to reuse this code, open an issue to discuss licensing.

---

Built for fast, dependency-free browser coding — and it stays usable when every backend you configured goes dark.
