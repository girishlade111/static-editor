import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface ApiServerResponse {
  statusCode?: number;
  headersSent?: boolean;
  setHeader: (name: string, value: string) => void;
  status?: (code: number) => ApiServerResponse;
  json?: (data: unknown) => ApiServerResponse;
  send?: (data: unknown) => ApiServerResponse;
  end: (chunk?: string | Buffer) => void;
}

interface ApiServerRequest {
  method?: string;
  url?: string;
  body?: unknown;
  query?: Record<string, string>;
  [Symbol.asyncIterator]?: () => AsyncIterableIterator<Buffer | string>;
}

const SAFE_API_ROUTE = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const MAX_API_BODY_BYTES = 10 * 1024 * 1024;

const isLoopbackPeer = (address: string | undefined): boolean => {
  if (!address) return false;
  const normalized = address.startsWith('::ffff:') ? address.slice(7) : address;
  return normalized === '127.0.0.1' || normalized === '::1' || /^127\./.test(normalized);
};

function localApiPlugin(): Plugin {
  return {
    name: 'local-api-handler',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) {
          return next();
        }

        if (!isLoopbackPeer(req.socket.remoteAddress)) {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: 'The local API is only reachable from the machine running it.' }));
          return;
        }

        const urlPath = req.url.split('?')[0];
        const route = decodeURIComponent(urlPath.replace(/^\/api\//, ''));

        if (!SAFE_API_ROUTE.test(route)) {
          return next();
        }

        const searchDirs = [path.resolve(__dirname, 'api'), path.resolve(__dirname, 'dev-api')];

        let handlerFile: string | undefined;
        for (const dir of searchDirs) {
          const candidateFile = path.resolve(dir, `${route}.js`);
          if (!candidateFile.startsWith(dir + path.sep)) continue;
          if (fs.existsSync(candidateFile)) {
            handlerFile = candidateFile;
            break;
          }
        }

        if (!handlerFile) {
          return next();
        }

        try {
          const apiRes = res as unknown as ApiServerResponse;
          if (!apiRes.status) {
            apiRes.status = function (code: number) {
              this.statusCode = code;
              return this;
            };
          }
          if (!apiRes.json) {
            apiRes.json = function (data: unknown) {
              if (!this.headersSent) {
                this.setHeader('Content-Type', 'application/json');
              }
              this.end(JSON.stringify(data));
              return this;
            };
          }
          if (!apiRes.send) {
            apiRes.send = function (data: unknown) {
              this.end(typeof data === 'string' ? data : JSON.stringify(data));
              return this;
            };
          }

          const apiReq = req as unknown as ApiServerRequest;

          if (['POST', 'PUT', 'PATCH'].includes(req.method || '')) {
            if (!apiReq.body) {
              const declared = Number(req.headers['content-length'] ?? 0);
              if (declared > MAX_API_BODY_BYTES) {
                res.statusCode = 413;
                res.end(JSON.stringify({ error: 'Request body too large.' }));
                return;
              }

              const chunks: Buffer[] = [];
              let size = 0;
              for await (const chunk of req) {
                const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                size += buffer.length;
                if (size > MAX_API_BODY_BYTES) {
                  res.statusCode = 413;
                  res.end(JSON.stringify({ error: 'Request body too large.' }));
                  return;
                }
                chunks.push(buffer);
              }

              const bodyStr = Buffer.concat(chunks).toString('utf-8');
              try {
                apiReq.body = bodyStr ? JSON.parse(bodyStr) : {};
              } catch {
                apiReq.body = bodyStr;
              }
            }
          }

          if (!apiReq.query && req.url.includes('?')) {
            const searchParams = new URL(req.url, 'http://localhost').searchParams;
            const queryObj: Record<string, string> = {};
            searchParams.forEach((val, key) => { queryObj[key] = val; });
            apiReq.query = queryObj;
          }

          const resolvedPath = require.resolve(handlerFile);
          delete require.cache[resolvedPath];
          const handler = require(resolvedPath);
          const fn = typeof handler === 'function' ? handler : handler.default || handler;
          await fn(apiReq, apiRes);
        } catch (err: unknown) {
          console.error(`[local-api-handler] error on ${urlPath}:`, err);
          if (!res.headersSent) {
            const { wantsStatusHtml, sendStatusPage } = require('./api/_lib/status-response.cjs');
            if (wantsStatusHtml(req)) { sendStatusPage(res, 500); return; }
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Internal Server Error' }));
          }
        }
      });
    },
  };
}

const appBase = process.env.VITE_BASE_PATH || '/';
const outDir = process.env.VITE_OUT_DIR || 'dist';

export default defineConfig({
  base: appBase,
  plugins: [
    localApiPlugin(),
    react({
      exclude: [],
    }),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.ico',
        'favicon-16x16.png',
        'favicon-32x32.png',
        'apple-touch-icon.png',
        'android-chrome-192x192.png',
        'android-chrome-512x512.png',
        'favicon.svg',
        'robots.txt',
        'gbcoder-logo.png',
      ],
      manifest: {
        name: 'Static Editor',
        short_name: 'Static Editor',
        description: 'Standalone browser code editor for HTML, CSS, JavaScript, TypeScript, React, and Vue',
        theme_color: '#1e1e1e',
        background_color: '#1e1e1e',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/favicon.ico',
            sizes: '64x64 32x32 24x24 16x16',
            type: 'image/x-icon',
          },
          {
            src: '/android-chrome-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/android-chrome-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,jpeg,jpg}'],
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/.*/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'cdn-jsdelivr-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
          {
            urlPattern: /^https:\/\/unpkg\.com\/.*/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'unpkg-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'images-cache',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
            },
          },
        ],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'lucide-react',
    ],
    exclude: [
      '@monaco-editor/react',
      'monaco-editor',
    ],
    esbuildOptions: {
      target: 'esnext',
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'esnext',
    minify: 'esbuild',
    sourcemap: false,
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes('@monaco-editor')) return 'monaco-react';
          if (id.includes('monaco-editor')) return undefined;
          if (id.includes('node_modules') && id.includes('typescript')) {
            return 'typescript-compiler';
          }
          if (id.includes('@vue/compiler-sfc') || id.includes('@vue/compiler-')) {
            return 'vue-compiler';
          }
          if (id.includes('node_modules')) {
            if (/node_modules[\\/]qrcode\.react[\\/]/.test(id)) {
              return undefined;
            }
            if (id.includes('react') || id.includes('react-dom') || id.includes('scheduler')) {
              return 'react-core';
            }
            if (id.includes('lucide-react')) {
              return 'ui-icons';
            }
            if (id.includes('@vercel') || id.includes('web-vitals')) {
              return 'analytics';
            }
            if (id.includes('axios')) {
              return 'http-client';
            }
            if (id.includes('diff') || id.includes('react-diff-viewer')) {
              return 'diff-tools';
            }
            if (id.includes('prettier')) {
              return 'formatter';
            }
          }
          return undefined;
        },
      },
    },
    chunkSizeWarningLimit: 500,
    commonjsOptions: {
      include: [/node_modules/],
    },
  },
  esbuild: {
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
    legalComments: 'none',
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    hmr: process.env.DISABLE_HMR !== 'true',
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
  },
  preview: {
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
    port: 4173,
  },
});
