import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'fake-indexeddb/auto';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

function setupBrowserGlobals() {
  const localStorage = createMemoryStorage();
  const sessionStorage = createMemoryStorage();
  const listeners = new Map();

  const windowObj = {
    location: { origin: 'http://localhost:5173', pathname: '/projects', search: '', hash: '' },
    localStorage,
    sessionStorage,
    history: {
      pushState: () => {},
      replaceState: () => {},
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const handlers = listeners.get(event.type);
      if (handlers) {
        for (const fn of handlers) fn(event);
      }
      return true;
    },
  };

  Object.defineProperty(globalThis, 'window', { value: windowObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: sessionStorage, configurable: true, writable: true });
  if (typeof globalThis.CustomEvent === 'undefined') {
    globalThis.CustomEvent = class CustomEvent extends Event {
      constructor(type, params = {}) {
        super(type);
        this.detail = params.detail;
      }
    };
  }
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

function walkFiles(dir, exts) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      results.push(...walkFiles(fullPath, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath);
    }
  }
  return results;
}

test('1. Standalone boundary & exclusions', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  const forbiddenDeps = [
    '@webcontainer/api',
    'xterm',
    'xterm-addon-fit',
    'e2b',
    'isomorphic-git',
    '@isomorphic-git/lightning-fs',
    'astro',
    '@lmnr-ai/lmnr',
  ];
  for (const dep of forbiddenDeps) {
    assert.equal(allDeps[dep], undefined, `Excluded dependency present: ${dep}`);
  }
  assert.ok(allDeps['monaco-editor'], 'monaco-editor dependency must be explicitly declared');
  assert.ok(allDeps['esbuild-wasm'], 'esbuild-wasm dependency must be present');
  assert.ok(allDeps['@vue/compiler-sfc'], '@vue/compiler-sfc dependency must be present');

  assert.equal(
    fs.existsSync(path.join(ROOT, 'src/services/templates')),
    false,
    'Ready-made website templates directory must not exist in standalone',
  );
  assert.equal(
    fs.existsSync(path.join(ROOT, 'src/services/webcontainer')),
    false,
    'WebContainer service must not exist in standalone',
  );
  assert.equal(
    fs.existsSync(path.join(ROOT, 'src/components/vscode')),
    false,
    'VSCode components must not exist in standalone',
  );

  const sourceFiles = walkFiles(path.join(ROOT, 'src'), ['.ts', '.tsx', '.css']);
  for (const file of sourceFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    assert.doesNotMatch(
      content,
      /from\s+['"]\.\.\/\.\.\/\.\./,
      `Found parent-escaping import in ${rel}`,
    );
    assert.doesNotMatch(
      content,
      /VITE_SUPABASE_/,
      `Found parent VITE_SUPABASE_* reference in ${rel}`,
    );
    assert.doesNotMatch(
      content,
      /apps\/marketing/,
      `Found apps/marketing reference in ${rel}`,
    );
  }
});

test('2. Template catalog exclusion & basic coding starters', async () => {
  const { enhancedTemplateService } = await viteServer.ssrLoadModule(
    '/src/services/enhancedTemplateService.ts',
  );
  const templates = enhancedTemplateService.getAllTemplatesMetadata();
  const ids = templates.map((t) => t.id).sort();
  assert.deepEqual(ids, [
    'starter-blank',
    'starter-hello-world',
    'starter-react',
    'starter-vue',
  ]);
  const reactStarter = await enhancedTemplateService.getTemplateById('starter-react');
  assert.ok(reactStarter && 'files' in reactStarter && reactStarter.files.length > 0);
});

test('3. Supabase isolation & offline guest IndexedDB persistence', async () => {
  const supabaseMod = await viteServer.ssrLoadModule('/src/services/auth/supabaseClient.ts');
  assert.equal(supabaseMod.isSupabaseConfigured(), false);
  assert.equal(supabaseMod.getSupabaseClient(), null);
  assert.equal(supabaseMod.SUPABASE_AUTH_STORAGE_KEY, 'static_editor_supabase_auth_v1');

  const cloudMod = await viteServer.ssrLoadModule('/src/services/projects/cloudProjectService.ts');
  assert.equal(cloudMod.CLOUD_STORAGE_BUCKET, 'static-editor-projects');

  const db = await viteServer.ssrLoadModule('/src/services/projects/projectDatabase.ts');
  assert.equal(db.STORAGE_WARNING_EVENT, 'static-editor:storage-warning');

  const created = await db.createProject({
    name: 'Guest Smoke Project',
    editorStyle: 'plain',
    projectType: 'plain',
    files: [
      { path: 'index.html', content: '<h1>Hi</h1>', language: 'html' },
      { path: 'style.css', content: 'h1 { color: teal; }', language: 'css' },
      { path: 'script.js', content: 'console.log("ok")', language: 'javascript' },
    ],
  });
  assert.ok(created && created.id);
  const list = await db.listProjects();
  assert.ok(list.some((p) => p.id === created.id));
  const files = await db.readProjectFiles(created.id);
  assert.equal(files.length, 3);

  const edited = [
    ...files.slice(0, 2),
    { path: 'script.js', content: 'console.log("updated")', language: 'javascript' },
  ];
  const saved = await db.saveProjectFiles(created.id, edited);
  assert.equal(saved.persisted, true);
  const reloaded = await db.readProjectFiles(created.id);
  assert.equal(reloaded.find((f) => f.path === 'script.js')?.content, 'console.log("updated")');

  const deleted = await db.deleteProject(created.id);
  assert.equal(deleted, true);
});

test('4. Core file editing, autosave snapshots, export/import & theme switching', async () => {
  const filesMod = await viteServer.ssrLoadModule('/src/types/files.ts');
  const reactProj = filesMod.createProjectOfType('react');
  assert.equal(reactProj.projectType, 'react');
  const updated = filesMod.setFileContent(reactProj, 'src/Extra.jsx', 'export const X = () => null;');
  assert.ok(updated.files.some((f) => f.path === 'src/Extra.jsx'));
  const renamed = filesMod.renameFile(updated, 'src/Extra.jsx', 'src/Renamed.jsx');
  assert.ok(renamed.files.some((f) => f.path === 'src/Renamed.jsx'));
  const removed = filesMod.deleteFile(renamed, 'src/Renamed.jsx');
  assert.equal(removed.files.some((f) => f.path === 'src/Renamed.jsx'), false);

  const archiveMod = await viteServer.ssrLoadModule('/src/services/projectArchiveService.ts');
  const htmlBundle = archiveMod.buildStandaloneHtml(reactProj, { projectName: 'Test App' });
  assert.match(htmlBundle, /<!DOCTYPE html>/i);
  const zipBlob = await archiveMod.createZipBlob(reactProj, { projectName: 'Test App' });
  assert.ok(zipBlob.size > 0);

  const importMod = await viteServer.ssrLoadModule('/src/services/projectImportService.ts');
  assert.equal(importMod.inferProjectType(['App.jsx', 'main.jsx']), 'react');
  assert.equal(importMod.inferProjectType(['App.vue', 'main.js']), 'vue');
  assert.equal(importMod.inferProjectType(['index.html', 'style.css']), 'plain');

  const { snapshotService } = await viteServer.ssrLoadModule('/src/services/snapshotService.ts');
  const snap = snapshotService.createSnapshot('Checkpoint 1', {
    project: reactProj,
    openPaths: ['src/App.jsx'],
    activePath: 'src/App.jsx',
    externalLibraries: [],
    settings: { autoSaveEnabled: true, theme: 'dark', editorFontSize: 14 },
  });
  assert.ok(snap && snap.id);
  assert.equal(snap.name, 'Checkpoint 1');
  assert.ok(localStorage.getItem('static_editor_snapshots'));

  const themeMod = await viteServer.ssrLoadModule('/src/utils/monacoTheme.ts');
  assert.equal(themeMod.monacoThemeFor(true), themeMod.GB_CODER_MONACO_THEME);
  assert.equal(themeMod.monacoThemeFor(false), themeMod.GB_CODER_MONACO_THEME_LIGHT);
  assert.notEqual(themeMod.monacoThemeFor(false), themeMod.monacoThemeFor(true));

  const routesMod = await viteServer.ssrLoadModule('/src/utils/appRoutes.ts');
  assert.equal(routesMod.parseAppRoute('/').kind, 'dashboard');
  assert.equal(routesMod.parseAppRoute('/projects').kind, 'dashboard');
  assert.equal(routesMod.parseAppRoute('/projects/new').kind, 'new');
  assert.equal(routesMod.parseAppRoute('/projects/abc-123/editor').kind, 'editor');
  assert.equal(routesMod.parseAppRoute('/auth/callback').kind, 'auth-callback');
  assert.equal(routesMod.isPreviewPopoutPath('/preview-popout'), true);
});

test('5. Security controls: sandbox isolation, scoped console bridge, BYOK-only AI, credential crypto & redaction', async () => {
  // 5a. All preview surfaces enforce sandbox="allow-scripts" without allow-same-origin
  const previewFiles = [
    'src/components/PreviewPanel.tsx',
    'src/components/PreviewSharePage.tsx',
    'src/pages/MobileStandalonePreview.tsx',
    'src/components/preview/LivePreviewPopoutPage.tsx',
  ];
  for (const rel of previewFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /sandbox=["']allow-scripts["']/, `${rel} must use sandbox="allow-scripts"`);
    assert.doesNotMatch(src, /allow-same-origin/, `${rel} must never grant allow-same-origin`);
  }

  // 5b. Console bridge channel & storage shim
  const bridgeMod = await viteServer.ssrLoadModule('/src/services/consoleBridge.ts');
  assert.equal(bridgeMod.CONSOLE_BRIDGE_CHANNEL, 'static-editor-preview-bridge');
  assert.match(bridgeMod.PREVIEW_STORAGE_SHIM_SCRIPT, /localStorage/);
  const mockFrameWindow = { name: 'preview-frame' };
  assert.equal(
    bridgeMod.parseBridgeMessage(
      { source: mockFrameWindow, origin: 'null', data: { channel: 'untrusted-channel', kind: 'console' } },
      mockFrameWindow,
    ),
    null,
  );
  assert.equal(
    bridgeMod.parseBridgeMessage(
      { source: mockFrameWindow, origin: 'https://evil.example', data: { channel: 'static-editor-preview-bridge', kind: 'heartbeat', runId: 'run-1' } },
      mockFrameWindow,
    ),
    null,
  );
  const validMsg = bridgeMod.parseBridgeMessage(
    {
      source: mockFrameWindow,
      origin: 'null',
      data: {
        channel: 'static-editor-preview-bridge',
        kind: 'console',
        runId: 'run-1',
        level: 'info',
        origin: 'console',
        args: [{ kind: 'string', value: 'hello' }],
        stack: [],
        timestamp: Date.now(),
        seq: 1,
        groupDepth: 0,
      },
    },
    mockFrameWindow,
  );
  assert.ok(validMsg && validMsg.kind === 'console');

  // 5c. BYOK-only API enforcement
  const byokMod = await import(new URL('../api/_byok-key.js', import.meta.url).href);
  assert.equal(byokMod.readUserApiKey('').ok, false);
  assert.equal(byokMod.readUserApiKey('short').ok, false);
  assert.equal(byokMod.readUserApiKey('bad key\n123').ok, false);
  const validByok = byokMod.readUserApiKey('user-provided-key-123');
  assert.equal(validByok.ok, true);
  assert.equal(validByok.key, 'user-provided-key-123');

  const aiSource = fs.readFileSync(path.join(ROOT, 'api/ai.js'), 'utf8');
  assert.match(aiSource, /readUserApiKey/);
  const inlineSource = fs.readFileSync(path.join(ROOT, 'api/ai/inline-completion.js'), 'utf8');
  assert.match(inlineSource, /readUserApiKey/);

  // 5d. External library HTTPS safety
  const { externalLibraryService } = await viteServer.ssrLoadModule('/src/services/externalLibraryService.ts');
  externalLibraryService.clearAll();
  externalLibraryService.addLibrary({ name: 'Bad JS', url: 'javascript:alert(1)', type: 'js' });
  externalLibraryService.addLibrary({ name: 'HTTP Lib', url: 'http://insecure.example.com/lib.js', type: 'js' });
  externalLibraryService.addLibrary({ name: 'Good Lib', url: 'https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js', type: 'js' });
  const injectedHtml = externalLibraryService.generateInjectionHTML();
  assert.doesNotMatch(injectedHtml, /javascript:/);
  assert.doesNotMatch(injectedHtml, /http:\/\/insecure/);
  assert.match(injectedHtml, /https:\/\/cdn\.jsdelivr\.net\/npm\/lodash@4\.17\.21\/lodash\.min\.js/);
  externalLibraryService.clearAll();

  // 5e. Credential AES-GCM encryption & output redaction
  const credMod = await viteServer.ssrLoadModule('/src/services/credentialStore.ts');
  const savedCred = await credMod.saveCredential('github', 'ghp_secretTokenValue1234567890', true);
  assert.equal(savedCred.sessionOnly, false);
  const rawStoredCred = localStorage.getItem('static_editor_cred_v1:github');
  assert.ok(rawStoredCred && !rawStoredCred.includes('ghp_secretTokenValue1234567890'));
  const readBack = await credMod.readCredential('github');
  assert.equal(readBack, 'ghp_secretTokenValue1234567890');
  credMod.forgetCredential('github');

  const { outputLogService } = await viteServer.ssrLoadModule('/src/services/logging/outputLogService.ts');
  outputLogService.clearLogs();
  outputLogService.appendLog('system', 'info', 'Authorization: Bearer super_secret_token_999 AIzaSyDummyKeyValue1234567890123456789012');
  const latestLog = outputLogService.getLogs().at(-1);
  assert.ok(latestLog);
  assert.doesNotMatch(latestLog.message, /super_secret_token_999/);
  assert.doesNotMatch(latestLog.message, /AIzaSyDummyKeyValue/);

  // 5f. Phase 03 storage shim injection & clean namespace storage keys
  const rawDoc = '<!DOCTYPE html><html><head><title>Popout</title></head><body><h1>Pop</h1></body></html>';
  const shimmed = bridgeMod.injectPreviewStorageShim(rawDoc);
  assert.match(shimmed, /__static_editor_storage_probe__/);
  // Idempotent: calling twice does not duplicate the shim
  const doubleShimmed = bridgeMod.injectPreviewStorageShim(shimmed);
  assert.equal(doubleShimmed, shimmed);

  const templateModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/TemplateSelectorModal.tsx'), 'utf8');
  assert.match(templateModalSrc, /PREVIEW_STORAGE_SHIM_SCRIPT/);
  const popoutSrc = fs.readFileSync(path.join(ROOT, 'src/components/preview/LivePreviewPopoutPage.tsx'), 'utf8');
  assert.match(popoutSrc, /injectPreviewStorageShim/);

  const sidebarSrc = fs.readFileSync(path.join(ROOT, 'src/components/AppSidebar.tsx'), 'utf8');
  assert.match(sidebarSrc, /static-editor-sidebar-expanded/);
  assert.doesNotMatch(sidebarSrc, /gb-coder-sidebar-expanded/);

  const tourSrc = fs.readFileSync(path.join(ROOT, 'src/components/WelcomeTourModal.tsx'), 'utf8');
  assert.match(tourSrc, /static_editor_onboarded/);
  assert.doesNotMatch(tourSrc, /gbcoder_onboarded/);

  const errLogSrc = fs.readFileSync(path.join(ROOT, 'src/services/errorLogging.ts'), 'utf8');
  assert.match(errLogSrc, /static-editor-error-logs/);
  assert.doesNotMatch(errLogSrc, /gb-coder-error-logs/);

  const mobileModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/MobilePreviewModal.tsx'), 'utf8');
  assert.match(mobileModalSrc, /\}, \[isOpen, getController\]\);/);

  const mobileServiceSrc = fs.readFileSync(path.join(ROOT, 'src/services/mobilePreviewService.ts'), 'utf8');
  assert.match(mobileServiceSrc, /if \(this\.disposed\)\s*\{\s*void deletePreviewSession\(session\.id\)/);

  const bundleHookSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/useProjectBundle.ts'), 'utf8');
  assert.match(bundleHookSrc, /bundleState\.projectType === project\.projectType/);
});
