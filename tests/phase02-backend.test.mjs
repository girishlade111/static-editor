import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'fake-indexeddb/auto';
import { createServer } from 'vite';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key(i) {
      return Array.from(store.keys())[i] ?? null;
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(String(k), String(v));
    },
    removeItem(k) {
      store.delete(String(k));
    },
    clear() {
      store.clear();
    },
  };
}

function setupBrowserGlobals() {
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  const windowObj = {
    location: {
      origin: 'https://static-editor.example.test',
      href: 'https://static-editor.example.test/projects',
      pathname: '/projects',
      search: '',
      hash: '',
    },
    localStorage,
    sessionStorage,
    history: {
      pushState: (_s, _t, next) => {
        if (typeof next === 'string') {
          windowObj.location.pathname = next.split('?')[0];
        }
      },
      replaceState: (_s, _t, next) => {
        if (typeof next === 'string') {
          const [p, s] = next.split('?');
          windowObj.location.pathname = p;
          windowObj.location.search = s ? `?${s}` : '';
          windowObj.location.href = `${windowObj.location.origin}${next}`;
        }
      },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  Object.defineProperty(globalThis, 'window', { value: windowObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: sessionStorage, configurable: true, writable: true });
}

setupBrowserGlobals();

let viteServer;

test.before(async () => {
  viteServer = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
  });
});

test.after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

/**
 * In-memory mock Supabase client enforcing row-level ownership (`owner_id` / `user_id`)
 * and storage folder isolation (`<auth.uid()>/...` inside `static-editor-projects`),
 * allowing synthetic multi-user RLS tests without live credentials.
 */
function createRlsMockSupabase() {
  const db = {
    profiles: new Map(),
    user_preferences: new Map(),
    cloud_projects: new Map(),
  };
  const storage = new Map(); // bucket -> Map<path, string>
  storage.set('static-editor-projects', new Map());

  let activeSession = null;
  let transientFailures = 0;

  const setActiveUser = (userId, options = {}) => {
    if (!userId) {
      activeSession = null;
      return;
    }
    activeSession = {
      access_token: `token-${userId}`,
      refresh_token: `refresh-${userId}`,
      expires_at: options.expiresAt ?? Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: userId,
        email: `${userId}@example.test`,
        user_metadata: { user_name: `gh_${userId}`, full_name: `User ${userId}` },
      },
    };
  };

  const client = {
    __setTransientFailures(n) {
      transientFailures = n;
    },
    auth: {
      async getSession() {
        return { data: { session: activeSession }, error: null };
      },
      async refreshSession() {
        if (!activeSession || activeSession.refresh_token === 'invalid') {
          return { data: { session: null }, error: { message: 'Invalid refresh token' } };
        }
        activeSession = {
          ...activeSession,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        };
        return { data: { session: activeSession }, error: null };
      },
      async exchangeCodeForSession(code) {
        if (code === 'expired-code') {
          return { data: { session: null }, error: { message: 'Code expired' } };
        }
        setActiveUser('user-a');
        return { data: { session: activeSession }, error: null };
      },
      async signOut() {
        activeSession = null;
        return { error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
    from(table) {
      const state = {
        op: 'select',
        payload: null,
        filters: [],
      };
      const execute = async () => {
        if (transientFailures > 0) {
          transientFailures -= 1;
          return { data: null, error: { message: '503 temporary network timeout' } };
        }
        const uid = activeSession?.user?.id ?? null;
        if (!uid) {
          return { data: null, error: { message: 'new row violates row-level security policy (anon)' } };
        }
        const rows = db[table];
        if (!rows) {
          return { data: null, error: { message: `Unknown table ${table}` } };
        }

        const ownerCol = table === 'cloud_projects' ? 'owner_id' : table === 'user_preferences' ? 'user_id' : 'id';
        const matches = (row) =>
          row[ownerCol] === uid && state.filters.every(([col, val]) => row[col] === val);

        if (state.op === 'insert') {
          const item = {
            ...state.payload,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            last_synced_at: new Date().toISOString(),
          };
          if (item[ownerCol] !== uid) {
            return { data: null, error: { message: 'new row violates row-level security policy' } };
          }
          rows.set(item.id || item[ownerCol], item);
          return { data: item, error: null };
        }

        if (state.op === 'upsert') {
          const key = state.payload.id || state.payload[ownerCol];
          if (state.payload[ownerCol] !== uid) {
            return { data: null, error: { message: 'new row violates row-level security policy' } };
          }
          const existing = rows.get(key) || {};
          const merged = {
            ...existing,
            ...state.payload,
            updated_at: new Date().toISOString(),
          };
          rows.set(key, merged);
          return { data: merged, error: null };
        }

        if (state.op === 'update') {
          const matched = Array.from(rows.values()).filter(matches);
          if (matched.length === 0) {
            return { data: [], error: null };
          }
          const updatedRows = matched.map((row) => {
            const next = { ...row, ...state.payload, updated_at: new Date().toISOString() };
            rows.set(next.id || next[ownerCol], next);
            return next;
          });
          return { data: updatedRows, error: null };
        }

        if (state.op === 'delete') {
          for (const [k, row] of rows.entries()) {
            if (matches(row)) rows.delete(k);
          }
          return { data: null, error: null };
        }

        // select
        const list = Array.from(rows.values()).filter(matches);
        return { data: list, error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        insert(payload) {
          state.op = 'insert';
          state.payload = payload;
          return builder;
        },
        upsert(payload) {
          state.op = 'upsert';
          state.payload = payload;
          return builder;
        },
        update(payload) {
          state.op = 'update';
          state.payload = payload;
          return builder;
        },
        delete() {
          state.op = 'delete';
          return builder;
        },
        eq(col, val) {
          state.filters.push([col, val]);
          return builder;
        },
        order() {
          return builder;
        },
        async maybeSingle() {
          const res = await execute();
          if (res.error) return res;
          const item = Array.isArray(res.data) ? res.data[0] ?? null : res.data;
          return { data: item, error: null };
        },
        async single() {
          const res = await execute();
          if (res.error) return res;
          const item = Array.isArray(res.data) ? res.data[0] : res.data;
          if (!item) return { data: null, error: { message: 'Row not found' } };
          return { data: item, error: null };
        },
        then(resolve, reject) {
          return execute().then(resolve, reject);
        },
      };
      return builder;
    },
    storage: {
      from(bucketName) {
        const bucket = storage.get(bucketName);
        return {
          async upload(objectPath, blob) {
            if (transientFailures > 0) {
              transientFailures -= 1;
              return { error: { message: '503 network timeout' } };
            }
            const uid = activeSession?.user?.id;
            if (!bucket || !uid || !objectPath.startsWith(`${uid}/`)) {
              return { error: { message: 'new row violates row-level security policy' } };
            }
            const text = typeof blob.text === 'function' ? await blob.text() : String(blob);
            bucket.set(objectPath, text);
            return { data: { path: objectPath }, error: null };
          },
          async download(objectPath) {
            if (transientFailures > 0) {
              transientFailures -= 1;
              return { data: null, error: { message: '503 network timeout' } };
            }
            const uid = activeSession?.user?.id;
            if (!bucket || !uid || !objectPath.startsWith(`${uid}/`)) {
              return { data: null, error: { message: 'Object not found or RLS denied' } };
            }
            const text = bucket.get(objectPath);
            if (text === undefined) {
              return { data: null, error: { message: 'Object not found' } };
            }
            return {
              data: {
                async text() {
                  return text;
                },
              },
              error: null,
            };
          },
          async remove(paths) {
            const uid = activeSession?.user?.id;
            if (!bucket || !uid) return { error: { message: 'Unauthorized' } };
            for (const p of paths) {
              if (p.startsWith(`${uid}/`)) bucket.delete(p);
            }
            return { data: null, error: null };
          },
        };
      },
    },
  };

  return { client, setActiveUser, storage, db };
}

test('1. Independent Supabase migrations, RLS policies & Edge Functions structure', () => {
  const configToml = fs.readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');
  assert.match(configToml, /project_id\s*=\s*"static-editor"/);
  assert.match(configToml, /\[functions\.github-app-auth\]/);
  assert.match(configToml, /\[functions\.github-app-git-proxy\]/);

  const m1 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/20261210000001_static_editor_profiles_and_preferences.sql'),
    'utf8',
  );
  const m2 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/20261210000002_static_editor_cloud_projects_and_storage.sql'),
    'utf8',
  );
  const m3 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/20261210000003_static_editor_github_app_authorizations.sql'),
    'utf8',
  );

  // Profiles, preferences, RLS, revocations, no AI keys in user_preferences
  assert.match(m1, /CREATE TABLE IF NOT EXISTS public\.profiles/);
  assert.match(m1, /CREATE TABLE IF NOT EXISTS public\.user_preferences/);
  assert.doesNotMatch(m1, /api_key|inception_api_key|atria_api_key|nvidia_api_key/i);
  assert.match(m1, /REVOKE ALL ON public\.profiles FROM anon/);
  assert.match(m1, /REVOKE ALL ON public\.user_preferences FROM anon/);
  assert.match(m1, /REVOKE EXECUTE ON FUNCTION public\.handle_new_user\(\) FROM PUBLIC, anon, authenticated/);

  // Cloud projects & private storage bucket 'static-editor-projects', zero IDE 'vscode' references
  assert.match(m2, /CREATE TABLE IF NOT EXISTS public\.cloud_projects/);
  assert.match(m2, /CHECK \(editor_style IN \('plain'\)\)/);
  assert.doesNotMatch(m2, /'vscode'/);
  assert.doesNotMatch(m2, /gb-coder-projects/);
  assert.match(m2, /'static-editor-projects'/);
  assert.match(m2, /public,\s*file_size_limit[\s\S]*false/);
  assert.match(m2, /\(storage\.foldername\(name\)\)\[1\]\s*=\s*auth\.uid\(\)::text/);

  // GitHub App auth & OAuth state
  assert.match(m3, /CREATE TABLE IF NOT EXISTS public\.github_app_authorizations/);
  assert.match(m3, /CREATE TABLE IF NOT EXISTS public\.github_app_oauth_states/);
  assert.match(m3, /CREATE OR REPLACE FUNCTION public\.get_my_github_app_connection/);

  // Edge Functions: standalone origin & zero GB Coder domain leakage
  const authFn = fs.readFileSync(path.join(ROOT, 'supabase/functions/github-app-auth/index.ts'), 'utf8');
  const proxyFn = fs.readFileSync(path.join(ROOT, 'supabase/functions/github-app-git-proxy/index.ts'), 'utf8');
  assert.match(authFn, /STATIC_EDITOR_APP_ORIGIN/);
  assert.doesNotMatch(authFn, /code\.ladestack\.in/);
  assert.doesNotMatch(authFn, /GB-Coder-App/);
  assert.match(proxyFn, /ROUTE_RULES/);
  assert.match(proxyFn, /parseEncryptionKey/);
  assert.doesNotMatch(proxyFn, /GB-Coder-IDE/);
});

test('2. Auth lifecycle: guest mode, PKCE redirect validation, dedup, expired session & local preservation', async () => {
  const sb = await viteServer.ssrLoadModule('/src/services/auth/supabaseClient.ts');
  const auth = await viteServer.ssrLoadModule('/src/services/auth/authService.ts');
  const dbMod = await viteServer.ssrLoadModule('/src/services/projects/projectDatabase.ts');

  sb._resetSupabaseClient();
  auth._resetCodeExchangeState();

  // Unconfigured Guest Mode
  assert.equal(sb.isSupabaseConfigured(), false);
  const unconfSignIn = await auth.signInWithGitHub({ returnPath: '/projects' });
  assert.match(unconfSignIn.error || '', /VITE_STATIC_EDITOR_SUPABASE/);
  const guestProject = await dbMod.createProject({
    name: 'Local Guest Preserved',
    editorStyle: 'plain',
    projectType: 'plain',
    files: [{ path: 'index.html', content: '<p>guest</p>', language: 'html' }],
  });
  assert.ok(guestProject && guestProject.id);

  // Open Redirect validation
  assert.equal(auth.sanitizeReturnPath('//evil.example/steal'), '/projects');
  assert.equal(auth.sanitizeReturnPath('https://evil.example'), '/projects');
  assert.equal(auth.sanitizeReturnPath('javascript:alert(1)'), '/projects');
  assert.equal(auth.sanitizeReturnPath('/projects/../../etc/passwd'), '/projects');
  assert.equal(auth.sanitizeReturnPath('/projects/abc-1/editor'), '/projects/abc-1/editor');
  assert.equal(
    auth.getAuthCallbackUrl('https://static-editor.example.test'),
    'https://static-editor.example.test/auth/callback',
  );

  // Mock Supabase Auth PKCE exchange, dedup, expired session refresh & fallback
  const { client, setActiveUser } = createRlsMockSupabase();
  sb._setMockSupabaseClient(client);

  window.location.href = 'https://static-editor.example.test/auth/callback?code=pkce-code-1&state=s1';
  const [r1, r2] = await Promise.all([
    auth.exchangeCallbackCode('pkce-code-1', '/projects'),
    auth.exchangeCallbackCode('pkce-code-1', '/projects'),
  ]);
  assert.equal(r1.error, null);
  assert.equal(r1.session?.user?.id, 'user-a');
  assert.equal(r2.session?.user?.id, 'user-a');
  assert.equal(window.location.search, '');

  // Expired session with valid refresh recovers
  setActiveUser('user-a', { expiresAt: Math.floor(Date.now() / 1000) - 60 });
  const refreshedSession = await auth.getCurrentSession();
  assert.ok(refreshedSession && refreshedSession.expires_at > Math.floor(Date.now() / 1000));

  // Expired session with failed refresh degrades cleanly to null
  setActiveUser('user-a', { expiresAt: Math.floor(Date.now() / 1000) - 60 });
  const currentS = await client.auth.getSession();
  currentS.data.session.refresh_token = 'invalid';
  const deadSession = await auth.getCurrentSession();
  assert.equal(deadSession, null);

  // Sign-out preserves local IndexedDB projects
  setActiveUser('user-a');
  const signOutRes = await auth.signOutUser();
  assert.equal(signOutRes.error, null);
  const localProjectsAfterSignOut = await dbMod.listProjects();
  assert.ok(localProjectsAfterSignOut.some((p) => p.id === guestProject.id));

  await dbMod.deleteProject(guestProject.id);
  sb._resetSupabaseClient();
});

test('3. Cloud CRUD, synthetic cross-user RLS denial, optimistic conflict, retry & cloud backup/restore', async () => {
  const sb = await viteServer.ssrLoadModule('/src/services/auth/supabaseClient.ts');
  const cloud = await viteServer.ssrLoadModule('/src/services/projects/cloudProjectService.ts');
  const prefs = await viteServer.ssrLoadModule('/src/services/auth/preferencesSyncService.ts');

  sb._resetSupabaseClient();

  // Unconfigured errors are controlled and non-destructive
  await assert.rejects(
    () =>
      cloud.createCloudProject({
        name: 'No Cloud',
        project_type: 'plain',
        files: [],
      }),
    (err) => err.code === 'UNCONFIGURED',
  );
  assert.equal(await prefs.loadCloudPreferences(), null);

  const { client, setActiveUser } = createRlsMockSupabase();
  sb._setMockSupabaseClient(client);

  // User A creates, reads, updates, renames, backs up & restores cloud projects
  setActiveUser('user-a');
  const created = await cloud.createCloudProject({
    name: 'Portfolio Site',
    project_type: 'react',
    files: [{ path: 'src/App.jsx', content: 'export default () => <h1>Hello</h1>', language: 'jsx' }],
  });
  assert.equal(created.owner_id, 'user-a');
  assert.equal(created.editor_style, 'plain');
  assert.ok(created.storage_path.startsWith(`user-a/${created.id}/`));

  const loaded = await cloud.loadCloudProjectFiles(created.storage_path);
  assert.equal(loaded.files.length, 1);

  // Transient failure is retried automatically
  client.__setTransientFailures(1);
  const updated = await cloud.saveProjectToCloud(
    created.id,
    [{ path: 'src/App.jsx', content: 'export default () => <h1>Updated</h1>', language: 'jsx' }],
    { expectedRevision: 1 },
  );
  assert.equal(updated.cloud_revision, 2);

  // Stale expectedRevision rejects with CloudSyncConflictError
  await assert.rejects(
    () =>
      cloud.saveProjectToCloud(created.id, [], { expectedRevision: 1 }),
    (err) => err instanceof cloud.CloudSyncConflictError && err.currentRevision === 2,
  );

  // Rename
  const renamed = await cloud.renameCloudProject(created.id, 'Portfolio v2', 2);
  assert.equal(renamed.name, 'Portfolio v2');

  // Cloud Backup & Restore
  const backupBundle = await cloud.exportCloudBackupBundle();
  assert.equal(backupBundle.format, 'static-editor-cloud-backup');
  assert.equal(backupBundle.projects.length, 1);

  // Synthetic Cross-User RLS & Storage Denial (User B vs User A)
  setActiveUser('user-b');
  const userBProjects = await cloud.listCloudProjects();
  assert.equal(userBProjects.length, 0);
  await assert.rejects(
    () => cloud.loadCloudProjectFiles(created.storage_path),
    (err) => err.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () => cloud.renameCloudProject(created.id, 'Hijacked'),
    (err) => err.code === 'NOT_FOUND',
  );
  assert.equal(await cloud.deleteCloudProject(created.id, created.storage_path), false);

  // User A can restore backup copy & delete
  setActiveUser('user-a');
  const restoreSummary = await cloud.restoreCloudBackupBundle(backupBundle);
  assert.equal(restoreSummary.restoredCount, 1);
  assert.equal(await cloud.deleteCloudProject(created.id, created.storage_path), true);

  // Preferences sync strips all BYOK AI API keys
  const sanitized = prefs.sanitizePreferencesForCloud('user-a', {
    editorFontFamily: 'JetBrains Mono',
    editorFontSize: 16,
    theme: 'light',
    autoRunJS: true,
    previewDelay: 300,
    voiceFeedback: false,
    voiceContinuous: false,
    voiceLanguage: 'en-US',
    inlineCopilotEnabled: false,
    aiProvider: 'inception',
    inceptionApiKey: 'secret-should-never-sync',
    atriaApiKey: 'secret-2',
    nvidiaApiKey: 'secret-3',
  });
  assert.equal('inceptionApiKey' in sanitized, false);
  assert.equal('atriaApiKey' in sanitized, false);
  assert.equal('nvidiaApiKey' in sanitized, false);

  const prefSave = await prefs.saveCloudPreferences({
    editorFontFamily: 'Fira Code',
    editorFontSize: 15,
    theme: 'light',
    autoRunJS: false,
    previewDelay: 450,
    voiceFeedback: false,
    voiceContinuous: false,
    voiceLanguage: 'en-US',
    inlineCopilotEnabled: false,
    aiProvider: 'atria',
    inceptionApiKey: 'must-stay-local-only',
  }, 'dark');
  assert.equal(prefSave.saved, true);
  const loadedPrefs = await prefs.loadCloudPreferences();
  assert.equal(loadedPrefs?.editorFontFamily, 'Fira Code');
  assert.equal(loadedPrefs?.editorFontSize, 15);
  assert.equal(loadedPrefs?.theme, 'dark');
  assert.equal(loadedPrefs?.aiProvider, 'atria');

  sb._resetSupabaseClient();
});

test('4. Redis isolation, share/mobile preview validation, legacy URL removal & BYOK preservation', async () => {
  const redisHelpers = require('../api/_redis.js');
  const sessionStore = require('../api/preview/_session-store.js');
  const previewHandler = require('../api/preview.js');
  const syncHandler = require('../api/preview/sync.js');

  const prevUrl = process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_URL;
  const prevToken = process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_TOKEN;
  const prevPrefix = process.env.STATIC_EDITOR_REDIS_PREFIX;
  const prevLegacyUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevLegacyToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  try {
    process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_URL = 'https://standalone-redis.example.test';
    process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_TOKEN = 'standalone-token';
    process.env.UPSTASH_REDIS_REST_URL = 'https://legacy-gb-coder-redis.example.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'legacy-token';
    process.env.STATIC_EDITOR_REDIS_PREFIX = 'static-editor:';

    const creds = redisHelpers.getRedisCredentials();
    assert.equal(creds?.url, 'https://standalone-redis.example.test');
    assert.equal(redisHelpers.shareStorageKey('AbCd1234'), 'static-editor:share:AbCd1234');
    assert.equal(redisHelpers.shareRateLimitKey('127.0.0.1'), 'static-editor:ratelimit:share:127.0.0.1');
    assert.equal(redisHelpers.mobilePreviewPrefix(), 'static-editor:mbprev:');
    assert.equal(redisHelpers.isValidShareId('AbCd1234'), true);
    assert.equal(redisHelpers.isValidShareId('../bad!!'), false);

    // Generic/legacy UPSTASH_REDIS_REST_* must NEVER be used as fallback
    delete process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_URL;
    delete process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_TOKEN;
    assert.equal(redisHelpers.getRedisCredentials(), null);

    // Unconfigured Redis: share/preview fail closed with 503 while mobile LAN session works in memory
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    const resState = { status: 0, jsonBody: null, headers: {} };
    const mockRes = {
      setHeader(k, v) {
        resState.headers[k] = v;
      },
      status(code) {
        resState.status = code;
        return this;
      },
      json(body) {
        resState.jsonBody = body;
        return body;
      },
      end(body) {
        resState.jsonBody = body ? JSON.parse(body) : null;
      },
    };

    await previewHandler({ method: 'GET', headers: {}, query: { id: 'AbCd1234' } }, mockRes);
    assert.equal(resState.status, 503);

    // Mobile LAN sync without Redis works in memory with durable: false and validates session id
    await syncHandler(
      { method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' }, body: { document: '<h1>Preview</h1>' } },
      mockRes,
    );
    assert.equal(resState.status, 200);
    assert.equal(resState.jsonBody.durable, false);
    assert.equal(sessionStore.isValidSessionId(resState.jsonBody.id), true);

    const createdSessionId = resState.jsonBody.id;
    await syncHandler(
      { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' }, query: { id: createdSessionId } },
      mockRes,
    );
    assert.equal(resState.status, 200);
    assert.equal(resState.jsonBody.document, '<h1>Preview</h1>');

    await syncHandler(
      { method: 'DELETE', headers: {}, socket: { remoteAddress: '127.0.0.1' }, query: { id: createdSessionId } },
      mockRes,
    );
    assert.equal(resState.status, 200);

    // Reject malformed session id
    await syncHandler(
      { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' }, query: { id: 'bad-id' } },
      mockRes,
    );
    assert.equal(resState.status, 400);
  } finally {
    process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_URL = prevUrl;
    process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_TOKEN = prevToken;
    process.env.STATIC_EDITOR_REDIS_PREFIX = prevPrefix;
    process.env.UPSTASH_REDIS_REST_URL = prevLegacyUrl;
    process.env.UPSTASH_REDIS_REST_TOKEN = prevLegacyToken;
  }

  // ShareExportService: zero gb-coder.vercel.app links, origin-aware URLs
  const shareService = await viteServer.ssrLoadModule('/src/services/shareExportService.ts');
  const readme = shareService.shareExportService.generateReadme('demo-app');
  assert.doesNotMatch(readme, /gb-coder\.vercel\.app/i);
  assert.match(readme, /https:\/\/static-editor\.example\.test/);

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return { id: 'Ab12Cd34', url: '/preview/Ab12Cd34' };
      },
    });
    const shared = await shareService.generatePreviewShareURL('<h1>Hi</h1>', '', '');
    assert.equal(shared.url, 'https://static-editor.example.test/preview/Ab12Cd34');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
