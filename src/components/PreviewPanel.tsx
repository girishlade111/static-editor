import React, { useEffect, useMemo, useRef, useState, useCallback, forwardRef, useImperativeHandle } from 'react';
import toast from 'react-hot-toast';
import { RefreshCw, ExternalLink, Monitor, Tablet, Smartphone, Maximize2, X, Play, Eye, Package, RotateCcw, Laptop, ChevronDown, ZoomIn, Smartphone as MobileIcon, ShieldAlert, QrCode } from 'lucide-react';
import { JSEditorMode } from '../types';
import { MOUNT_ELEMENT_ID, ProjectType } from '../types/files';
import { externalLibraryService } from '../services/externalLibraryService';
import {
  CONSOLE_BRIDGE_CHANNEL,
  StackMappingContext,
  buildConsoleBridgeScript,
  mapStackFrame,
  parseBridgeMessage,
  PREVIEW_STORAGE_SHIM_SCRIPT,
} from '../services/consoleBridge';
import type { ConsoleMessage, ResolvedStackFrame } from '../types/consoleFeed';
import type { CustomInjection } from '../services/customInjectionService';
import { livePreviewChannel } from '../services/preview/livePreviewChannel';
import { lazyWithRecovery } from '../utils/loadChunk';

/*
 * Loaded on demand. The QR generator and the whole LAN/Cloud modal are only
 * reachable from one toolbar button, so neither belongs in first paint -- the
 * same reasoning that keeps `PreviewSharePage` out of the entry chunk.
 */
const MobilePreviewModal = lazyWithRecovery(() => import('./MobilePreviewModal'), 'Mobile preview');

export type DeviceType = 'mobile' | 'tablet' | 'laptop' | 'desktop' | 'full';

export interface DevicePreset {
  id: DeviceType;
  name: string;
  width: number | '100%';
  height: number | '100%';
  icon: React.ElementType;
}

const DEVICE_PRESETS: DevicePreset[] = [
  { id: 'mobile', name: 'Mobile', width: 375, height: 667, icon: Smartphone },
  { id: 'tablet', name: 'Tablet', width: 768, height: 1024, icon: Tablet },
  { id: 'laptop', name: 'Laptop', width: 1024, height: 768, icon: Laptop },
  { id: 'desktop', name: 'Desktop', width: 1440, height: 900, icon: Monitor },
  { id: 'full', name: 'Full Width', width: '100%', height: '100%', icon: Maximize2 },
];

interface PreviewPanelProps {
  html: string;
  css: string;
  javascript: string;
  jsEditorMode?: JSEditorMode;
  /** Receives every captured console call, with stack frames already resolved. */
  onConsoleMessage: (message: Omit<ConsoleMessage, 'id' | 'count'>) => void;
  /**
   * Fired when a fresh preview document reports itself live. Browser devtools
   * clear on navigation, and the console feed follows the same rule.
   */
  onPreviewReset?: () => void;
  autoRunJS?: boolean;
  previewDelay?: number;
  /**
   * Multi-file project mode. `plain` (the default) keeps the original
   * html/css/javascript pipeline completely untouched.
   */
  projectType?: ProjectType;
  /** Pre-bundled IIFE for react/vue projects. Ignored in plain mode. */
  bundledCode?: string;
  /** CSS collected from the module graph for react/vue projects. */
  bundledCss?: string;
  /** Bare specifier -> CDN URL, rendered as an import map. */
  importMap?: Record<string, string>;
  /** True while CDN packages are being resolved for the first time. */
  isResolvingPackages?: boolean;
  /** Custom Code Injections */
  customInjections?: CustomInjection[];
  /** Registers an imperative JS evaluator targeting the live preview iframe for the Console REPL. */
  onRegisterEvaluator?: (evaluator: ((code: string) => boolean) | null) => void;
}

/**
 * Lazily transpile TypeScript/TSX code using a dynamic import of the
 * TypeScript compiler. This keeps the 3.5 MB compiler out of the
 * critical-ui bundle and only loads it when actually needed.
 */
async function transpileTypeScript(code: string): Promise<{ code: string; compilationError: string | null }> {
  try {
    const ts = await import('typescript');
    const result = ts.transpileModule(code, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2015,
        jsx: ts.JsxEmit.React,
      },
      reportDiagnostics: true,
    });

    const errorDiagnostic = result.diagnostics?.find(
      (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error
    );

    if (errorDiagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(errorDiagnostic.messageText, '\n'));
    }

    return {
      code: result.outputText,
      compilationError: null,
    };
  } catch (error) {
    return {
      code,
      compilationError: error instanceof Error ? error.message : 'Unknown TypeScript compilation error',
    };
  }
}

const PreviewPanel = forwardRef<HTMLDivElement, PreviewPanelProps>(({
  html,
  css,
  javascript,
  jsEditorMode = 'javascript',
  onConsoleMessage,
  onPreviewReset,
  autoRunJS = true,
  previewDelay = 300,
  projectType = 'plain',
  bundledCode = '',
  bundledCss = '',
  importMap = {},
  isResolvingPackages = false,
  customInjections = [],
  onRegisterEvaluator,
}, ref) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  /** Monotonic run counter, and the id of the document currently mounted. */
  const runCounterRef = useRef(0);
  const currentRunIdRef = useRef<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [viewMode, setViewMode] = useState<'normal' | 'fullscreen'>('normal');
  const [devicePreset, setDevicePreset] = useState<DeviceType>(() => {
    try { return (localStorage.getItem('static_editor_device_preset') as DeviceType) || 'full'; }
    catch { return 'full'; }
  });
  const [isPortrait, setIsPortrait] = useState(true);
  const [scale, setScale] = useState(1);
  const [showDeviceMenu, setShowDeviceMenu] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isMobileUA, setIsMobileUA] = useState(false);
  /** React/Vue projects render a bundled module graph instead of raw files. */
  const isFrameworkProject = projectType !== 'plain';
  // Drives the "nothing to preview yet" placeholder. Purely presentational —
  // the iframe still renders as normal underneath.
  const isProjectEmpty = isFrameworkProject
    ? !bundledCode.trim()
    : !html.trim() && !css.trim() && !javascript.trim();
  const [manualRunTrigger, setManualRunTrigger] = useState(0);
  // Holds the transpiled JS when using TS/TSX mode
  const [transpiledJs, setTranspiledJs] = useState<string>(javascript);
  // Drives the QR mobile-preview dialog, which publishes `previewContent` to a phone.
  const [isMobilePreviewOpen, setIsMobilePreviewOpen] = useState(false);
  const [compilationError, setCompilationError] = useState<string | null>(null);
  // Holds the generated preview content to avoid recalculating on every render
  const [previewContent, setPreviewContent] = useState<string>('');
  
  // Heartbeat & Safe Mode state
  const [isFrozen, setIsFrozen] = useState(false);
  const [safeMode, setSafeMode] = useState(false);
  const heartbeatTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  /*
   * Consecutive-miss counter. A single missed heartbeat can happen on a slow
   * machine or heavy React re-render — it must not be treated as a crash.
   * Two consecutive misses at 10 s each (= 20 s of total silence) are a
   * reliable signal that the preview has actually locked up.
   */
  const missedHeartbeatsRef = useRef(0);

  const resetHeartbeat = useCallback(() => {
    if (heartbeatTimeoutRef.current) clearTimeout(heartbeatTimeoutRef.current);
    missedHeartbeatsRef.current = 0;
    setIsFrozen(false);
    heartbeatTimeoutRef.current = setTimeout(() => {
      // If we don't receive a heartbeat for 10 seconds and it's not currently loading/empty
      if (!isLoading && !isProjectEmpty && iframeRef.current?.contentWindow) {
        missedHeartbeatsRef.current += 1;
        // Require 2 consecutive misses before declaring the preview frozen, so
        // a single slow render on a loaded machine doesn't trigger a false positive.
        if (missedHeartbeatsRef.current >= 2) {
          setIsFrozen(true);
          // Do NOT zero srcdoc here — that destroys the console bridge listener.
          // Show a user-visible banner instead (rendered below in JSX).
        } else {
          // Schedule another check window before giving up.
          heartbeatTimeoutRef.current = setTimeout(() => {
            if (!isLoading && !isProjectEmpty && iframeRef.current?.contentWindow) {
              missedHeartbeatsRef.current += 1;
              if (missedHeartbeatsRef.current >= 2) setIsFrozen(true);
            }
          }, 10000);
        }
      }
    }, 10000);
  }, [isLoading, isProjectEmpty]);

  useEffect(() => {
    // Clear heartbeat on unmount
    return () => {
      if (heartbeatTimeoutRef.current) clearTimeout(heartbeatTimeoutRef.current);
    };
  }, []);

  // Expose the container div to parent components via ref
  useImperativeHandle(ref, () => {
    const container = document.getElementById('preview-container');
    return container as HTMLDivElement;
  });

  // Expose interactive REPL evaluation against the live sandboxed preview iframe
  useEffect(() => {
    if (!onRegisterEvaluator) return;
    const evaluateInPreview = (code: string): boolean => {
      const target = iframeRef.current?.contentWindow;
      const runId = currentRunIdRef.current;
      if (!target || !runId) return false;
      target.postMessage(
        {
          channel: CONSOLE_BRIDGE_CHANNEL,
          kind: 'eval',
          runId,
          code,
        },
        '*',
      );
      return true;
    };
    onRegisterEvaluator(evaluateInPreview);
    return () => onRegisterEvaluator(null);
  }, [onRegisterEvaluator]);

  // Transpile TypeScript/TSX asynchronously when needed
  const shouldTranspile = jsEditorMode === 'typescript' || jsEditorMode === 'tsx';

  useEffect(() => {
    if (isFrameworkProject) return;
    if (!shouldTranspile) {
      setTranspiledJs(javascript);
      setCompilationError(null);
      return;
    }

    let cancelled = false;
    transpileTypeScript(javascript).then((result) => {
      if (!cancelled) {
        setTranspiledJs(result.code);
        setCompilationError(result.compilationError);
      }
    });

    return () => { cancelled = true; };
  }, [javascript, shouldTranspile, isFrameworkProject]);

  // Sanitize code input to prevent XSS attacks (CSS only - HTML runs in sandboxed iframe)
  const sanitizeCode = (code: string, language: string): string => {
    if (language === 'css') {
      return code
        .replace(/expression\s*\(/gi, '')
        .replace(/behavior\s*:/gi, '')
        .replace(/-moz-binding\s*:/gi, '');
    }
    return code;
  };

  const escapeScriptContent = (code: string): string => {
    return code.replace(/<\/script/gi, '<\\/script');
  };

  const generatePreviewContent = useCallback((runId: string) => {
    /*
     * Framework projects substitute the bundler's output for the three raw
     * files: the markup becomes a mount point, the styles are the CSS collected
     * out of the module graph, and the script is the already-compiled IIFE
     * (so neither Babel nor the TypeScript transpiler is involved).
     * Plain mode falls through to the original values unchanged.
     */
    const effectiveHtml = isFrameworkProject
      ? `<div id="${MOUNT_ELEMENT_ID[projectType as Exclude<ProjectType, 'plain'>]}"></div>`
      : html;
    const effectiveCss = isFrameworkProject ? bundledCss : css;

    const activeInjections = (customInjections || []).filter((i: CustomInjection) => i.enabled);
    
    // Process inline injections
    const inlineCssInjections = activeInjections.filter((i: CustomInjection) => i.type === 'css' && i.target === 'inline');
    const inlineJsInjections = activeInjections.filter((i: CustomInjection) => i.type === 'js' && i.target === 'inline');
    
    const inlineCss = inlineCssInjections.map((i: CustomInjection) => i.code).join('\n\n');
    const inlineJs = inlineJsInjections.map((i: CustomInjection) => i.code).join('\n\n');

    const sanitizedCss = sanitizeCode(effectiveCss + (inlineCss ? '\n/* Custom Injections */\n' + inlineCss : ''), 'css');
    const usesBabel = !isFrameworkProject && (jsEditorMode === 'jsx' || jsEditorMode === 'tsx');
    const executableJavascript = (isFrameworkProject ? bundledCode : transpiledJs) + (inlineJs ? '\n// Custom Injections\n' + inlineJs : '');
    const safeJavascript = escapeScriptContent(executableJavascript);
    const compiledJavaScriptString = JSON.stringify(executableJavascript);
    const compilationWarningScript = compilationError
      ? `
        console.warn('TypeScript compilation error — running raw code');
        console.error(${JSON.stringify(compilationError)});
      `
      : '';
    const jsxRuntimeScripts = usesBabel
      ? `
    <script src="https://unpkg.com/react@18/umd/react.development.js"></script>
    <script src="https://unpkg.com/react-dom@18/umd/react-dom.development.js"></script>
    <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>`
      : '';
    const userCodeScript = usesBabel
      ? `<script type="text/babel">
${safeJavascript}
</script>`
      : '';

    // Get external libraries - NOTE: externalLibraryService.getLibraries() is not a
    // reactive dependency of this useCallback. Library changes are propagated via the
    // 'external-libraries-updated' event listener effect which calls refreshPreviewRef.
    // Do not remove that event listener without adding externalLibraries to deps.
    const externalLibraries = externalLibraryService.getLibraries();
    const externalLibsHTML = externalLibraryService.generateInjectionHTML();

    /*
     * Import map: resolves every bare specifier in the bundle (the framework
     * runtime, the JSX runtime and any npm package) to a CDN URL.
     *
     * One map for everything is what guarantees a single shared React/Vue
     * instance — CDN packages are fetched with esm.sh's `?external=react`, so
     * their own `react` import lands on this same entry rather than a second copy.
     */
    const importMapHTML =
      isFrameworkProject && Object.keys(importMap).length > 0
        ? `    <script type="importmap">${JSON.stringify({ imports: importMap })}</script>`
        : '';

    /*
     * The bundle is an ES module, so it must run as `type="module"`. Module
     * scripts are deferred, which conveniently means the mount node in <body>
     * already exists and the classic console-bridge script has already installed
     * its console overrides before any user code runs.
     */
    const moduleScript = isFrameworkProject
      ? `<script type="module">
${safeJavascript}
</script>`
      : '';

    // Process tag injections
    const renderInjections = (injections: CustomInjection[]) => {
      return injections.map((inj: CustomInjection) => {
        if (inj.type === 'css') return `<style>\n${inj.code}\n</style>`;
        if (inj.type === 'js') return `<script>\n${inj.code}\n</script>`;
        return inj.code;
      }).join('\n');
    };

    const headInjections = renderInjections(activeInjections.filter((i: CustomInjection) => i.target === 'head'));
    const beforeBodyInjections = renderInjections(activeInjections.filter((i: CustomInjection) => i.target === 'before-body'));
    const afterBodyInjections = renderInjections(activeInjections.filter((i: CustomInjection) => i.target === 'after-body'));

    const mockUAScript = isMobileUA
      ? `<script>
          Object.defineProperty(navigator, 'userAgent', {
            get: function () { return 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1'; }
          });
          Object.defineProperty(navigator, 'maxTouchPoints', { get: function () { return 5; } });
         </script>`
      : '';

    const heartbeatScript = safeMode ? '' : `<script>
      setInterval(() => {
        window.parent.postMessage({ channel: 'static-editor-preview-bridge', kind: 'heartbeat', runId: ${JSON.stringify(runId)} }, '*');
      }, 2000);
    </script>`;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0${isMobileUA ? ', maximum-scale=1.0, user-scalable=0' : ''}">
    <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline' 'unsafe-eval' https: http:; object-src 'none';">
    <title>Preview</title>
    ${PREVIEW_STORAGE_SHIM_SCRIPT}
    <script>${buildConsoleBridgeScript(runId)}</script>
    ${mockUAScript}
    ${heartbeatScript}
    ${externalLibsHTML}
    ${jsxRuntimeScripts}
${importMapHTML}
    ${headInjections}
    <style>
        body { 
            margin: 0; 
            padding: 16px; 
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: white;
            color: #333;
        }
        ${sanitizedCss}
    </style>
</head>
<body>
    ${beforeBodyInjections}
    ${effectiveHtml}
    <script>
        // External Libraries Loading Indicator
        if (${externalLibraries.length} > 0) {
        }
        ${compilationWarningScript}
        
        // Wait for external libraries to load before executing user code
        const waitForLibraries = () => {
            return new Promise((resolve) => {
                if (window.document.readyState === 'complete') {
                    resolve();
                } else {
                    window.addEventListener('load', resolve);
                }
            });
        };
        
        // Execute user code after libraries are loaded
        const executeUserCode = async () => {
            try {
                // Wait for external libraries to load
                await waitForLibraries();
                
                // Limit execution time to prevent infinite loops
                const startTime = Date.now();
                const MAX_EXECUTION_TIME = 5000; // 5 seconds
                
                const checkTimeout = () => {
                    if (Date.now() - startTime > MAX_EXECUTION_TIME) {
                        throw new Error('Script execution timeout');
                    }
                };
                
                ${usesBabel || isFrameworkProject
                  ? `// User code runs from a separate script tag below${isFrameworkProject
                      ? ' (an ES module, so it cannot be eval\'d).'
                      : ' (Babel).'}`
                  : `
                // Execute sanitized JavaScript
                const sanitizedJs = ${compiledJavaScriptString};
                eval(sanitizedJs);
                `}
                
                if (${externalLibraries.length} > 0) {
                }
                
            } catch (error) {
                // Re-thrown through console.error so the bridge captures the
                // real Error object, and with it a mappable stack trace.
                console.error(error);
            }
        };
        
        // Start execution when DOM is ready
        ${safeMode ? 'console.warn("Running in Safe Mode: JavaScript execution is disabled.");' : `
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', executeUserCode);
        } else {
            executeUserCode();
        }`}
    </script>
    ${safeMode ? '' : userCodeScript}
    ${safeMode ? '' : moduleScript}
    ${afterBodyInjections}
</body>
</html>`;
  }, [html, css, transpiledJs, compilationError, jsEditorMode, isFrameworkProject, projectType, bundledCode, bundledCss, importMap, isMobileUA, customInjections, safeMode]);

  const refreshPreview = useCallback(() => {
    if (iframeRef.current) {
      setIsLoading(true);
      /*
       * Each document gets its own run id. Messages tagged with a superseded id
       * are discarded, so a slow log from the previous preview cannot appear
       * beneath the output of the one that replaced it.
       */
      runCounterRef.current += 1;
      const runId = `run-${runCounterRef.current}`;
      currentRunIdRef.current = runId;
      const content = generatePreviewContent(runId);
      setPreviewContent(content);
      
      // Throttle iframe refreshes to max 1 per 300ms visually
      if (iframeRef.current) {
         iframeRef.current.srcdoc = content;
         resetHeartbeat();
      }
      setTimeout(() => setIsLoading(false), 300);
    }
  }, [generatePreviewContent, resetHeartbeat]);

  // Use a ref for refreshPreview to avoid dependency issues in event-listener effects
  const refreshPreviewRef = useRef(refreshPreview);
  useEffect(() => {
    refreshPreviewRef.current = refreshPreview;
  }, [refreshPreview]);

  // Refresh preview with throttle (max 1 per previewDelay ms) - HTML/CSS always update, JS only if autoRunJS is true
  const jsForPreview = javascript;
  const isInitialMount = useRef(true);
  const lastRunTime = useRef<number>(0);
  const pendingTimeout = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      refreshPreviewRef.current();
      lastRunTime.current = Date.now();
      return;
    }

    const now = Date.now();
    const timeSinceLastRun = now - lastRunTime.current;

    if (pendingTimeout.current) {
      clearTimeout(pendingTimeout.current);
      pendingTimeout.current = null;
    }

    if (timeSinceLastRun >= previewDelay) {
      refreshPreviewRef.current();
      lastRunTime.current = now;
    } else {
      pendingTimeout.current = setTimeout(() => {
        refreshPreviewRef.current();
        lastRunTime.current = Date.now();
      }, previewDelay - timeSinceLastRun);
    }

    return () => {
      if (pendingTimeout.current) clearTimeout(pendingTimeout.current);
    };
  }, [html, css, jsForPreview, jsEditorMode, previewDelay, manualRunTrigger, transpiledJs, bundledCode, bundledCss, projectType, importMap, isMobileUA]);

  // Refresh preview when external libraries change
  useEffect(() => {
    const handleExternalLibrariesChange = () => {
      refreshPreviewRef.current();
    };

    window.addEventListener('storage', handleExternalLibrariesChange);
    window.addEventListener('external-libraries-updated', handleExternalLibrariesChange);

    return () => {
      window.removeEventListener('storage', handleExternalLibrariesChange);
      window.removeEventListener('external-libraries-updated', handleExternalLibrariesChange);
    };
  }, []);

  /*
   * Stack frames arrive as engine text (`at foo (about:srcdoc:12:5)`) and are
   * resolved here, where the shape of the generated document is known.
   *
   * Plain projects run the user's JS through `eval`, so engines report it
   * against `<anonymous>` with script-relative line numbers -- those map
   * directly onto the JS editor. Babel and bundled module output cannot be
   * mapped without source maps, so their frames stay unlinked rather than
   * pointing at a line that has nothing to do with the error.
   */
  const stackContext = useMemo<StackMappingContext>(
    () => ({
      userScriptStartLine: null,
      userScriptIsEvaluated: !isFrameworkProject && jsEditorMode !== 'jsx' && jsEditorMode !== 'tsx',
      scriptFile: 'javascript',
    }),
    [isFrameworkProject, jsEditorMode],
  );

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      // Scoped to this iframe: a bare `window` listener also caught messages
      // from unrelated frames and from other panels' preview documents.
      const message = parseBridgeMessage(event, iframeRef.current?.contentWindow ?? null);
      if (!message || message.runId !== currentRunIdRef.current) return;

      if (message.kind === 'heartbeat') {
        resetHeartbeat();
        return;
      }

      if (message.kind === 'lifecycle') {
        onPreviewReset?.();
        return;
      }

      /*
       * `console.error(err)` carries no call-site stack of its own -- the useful
       * frames belong to the Error that was passed in. Hoist them so the row
       * gets clickable frames instead of burying them inside the argument.
       */
      const errorArgument = message.args.find(
        (arg): arg is Extract<typeof arg, { kind: 'error' }> =>
          arg.kind === 'error' && arg.stack.length > 0,
      );

      /*
       * An explicit Error's own trace beats the call site of the `console.error`
       * that reported it: the former points at where the failure happened, the
       * latter only at the bridge's interceptor.
       */
      const rawFrames = errorArgument ? errorArgument.stack : message.stack;

      const stack: ResolvedStackFrame[] = rawFrames.map((frame) => ({
        frame,
        location: mapStackFrame(frame, stackContext),
      }));

      /*
       * Keep the trace only when at least one frame resolves to a user file, or
       * when the message is an uncaught failure where the trace is the point.
       * Otherwise a plain `console.error('oops')` would trail several lines of
       * unclickable internal frames.
       */
      const hasMappedFrame = stack.some((entry) => entry.location !== null);
      const keepStack = hasMappedFrame || message.origin !== 'console';

      onConsoleMessage({
        level: message.level,
        origin: message.origin,
        args: message.args,
        stack: keepStack ? stack : [],
        timestamp: message.timestamp,
        groupDepth: message.groupDepth,
      });
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onConsoleMessage, onPreviewReset, resetHeartbeat, stackContext]);

  // Handle ESC key to exit fullscreen
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && viewMode === 'fullscreen') {
        setViewMode('normal');
      }
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [viewMode]);

  useEffect(() => {
    if (previewContent) {
      livePreviewChannel.broadcastCode(previewContent, '', '');
    }
  }, [previewContent]);

  const openInNewTab = () => {
    try {
      const content = generatePreviewContent('external');
      livePreviewChannel.broadcastCode(content, '', '');
      const newWin = window.open('/preview-popout', '_blank', 'noopener,noreferrer');
      if (!newWin && typeof window !== 'undefined') {
        toast.error('Popup window was blocked by browser. Please allow popups for this site.');
      }
    } catch (err) {
      console.error('[OpenInNewTab] Failed to open new tab:', err);
      toast.error('Could not open preview in new tab.');
    }
  };

  const handleViewModeChange = (mode: 'fullscreen' | 'normal') => {
    setViewMode(mode);
  };

  const getContainerWidth = () => {
    const preset = DEVICE_PRESETS.find(p => p.id === devicePreset);
    if (!preset || preset.width === '100%') return '100%';
    return isPortrait ? `${preset.width}px` : `${preset.height}px`;
  };

  const getContainerHeight = () => {
    const preset = DEVICE_PRESETS.find(p => p.id === devicePreset);
    if (!preset || preset.height === '100%') return '100%';
    return isPortrait ? `${preset.height}px` : `${preset.width}px`;
  };

  useEffect(() => {
    const preset = DEVICE_PRESETS.find(p => p.id === devicePreset);
    if (!preset || preset.width === '100%') {
      setScale(1);
      return;
    }

    const observer = new ResizeObserver((entries) => {
      if (!entries[0]) return;
      const { width, height } = entries[0].contentRect;
      const deviceW = isPortrait ? (preset.width as number) : (preset.height as number);
      const deviceH = isPortrait ? (preset.height as number) : (preset.width as number);
      
      const scaleX = Math.min(1, (width - 32) / deviceW);
      const scaleY = Math.min(1, (height - 32) / deviceH);
      setScale(Math.min(scaleX, scaleY));
    });

    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [devicePreset, isPortrait]);

  const handleDeviceChange = (deviceId: DeviceType) => {
    setDevicePreset(deviceId);
    setShowDeviceMenu(false);
    try {
      localStorage.setItem('static_editor_device_preset', deviceId);
    } catch {
      // storage quota or disabled
    }
  };

  // Render preview content (used in both normal and fullscreen modes)
  const renderPreviewContent = () => (
    <>
      <div className={`${viewMode === 'fullscreen' ? 'bg-surface-overlay' : 'bg-surface-base'} px-4 py-2 border-b border-stroke-subtle flex items-center justify-between`}>
        <h2 className="font-sans text-sm font-medium text-content-secondary">Live Preview</h2>
        <div className="flex items-center gap-3">
          {/* View Mode Toggles */}
          {/* Device Simulator Toggles */}
          <div className="relative">
            <button
              onClick={() => setShowDeviceMenu(!showDeviceMenu)}
              className="flex items-center gap-2 px-3 py-1.5 border border-stroke-subtle rounded bg-surface-overlay text-content-secondary hover:text-content-primary hover:bg-surface-hover transition-colors text-sm"
            >
              {(() => {
                const preset = DEVICE_PRESETS.find(p => p.id === devicePreset);
                const Icon = preset?.icon || Maximize2;
                return <Icon className="w-4 h-4" />;
              })()}
              <span>{DEVICE_PRESETS.find(p => p.id === devicePreset)?.name}</span>
              <ChevronDown className="w-4 h-4 text-content-muted" />
            </button>
            
            {showDeviceMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowDeviceMenu(false)}></div>
                <div className="absolute top-full right-0 mt-1 w-48 bg-surface-overlay border border-stroke-subtle rounded-lg shadow-xl z-50 overflow-hidden">
                  {DEVICE_PRESETS.map(preset => {
                    const Icon = preset.icon;
                    return (
                      <button
                        key={preset.id}
                        onClick={() => handleDeviceChange(preset.id)}
                        className={`w-full flex items-center justify-between px-4 py-2 text-sm text-left transition-colors ${
                          devicePreset === preset.id ? 'bg-accent-subtle text-accent' : 'text-content-secondary hover:bg-surface-hover'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Icon className="w-4 h-4" />
                          {preset.name}
                        </div>
                        {preset.width !== '100%' && (
                          <span className="text-xs text-content-muted">{isPortrait ? preset.width : preset.height}×{isPortrait ? preset.height : preset.width}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {devicePreset !== 'full' && (
            <button
              onClick={() => setIsPortrait(!isPortrait)}
              className="p-1.5 border border-stroke-subtle rounded bg-surface-overlay text-content-muted hover:text-content-primary hover:bg-surface-hover transition-colors"
              title="Rotate Device"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}

          {scale < 1 && (
            <div className="flex items-center gap-1 text-xs text-content-muted font-mono bg-surface-overlay px-2 py-1 rounded border border-stroke-subtle" title="Auto-scaled to fit">
              <ZoomIn className="w-3 h-3" />
              {Math.round(scale * 100)}%
            </div>
          )}

          {/* Divider */}
          <div className="w-px h-6 bg-surface-hover"></div>

          {/* Existing Controls */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsMobileUA(!isMobileUA)}
              className={`p-1.5 rounded transition-colors flex items-center gap-1 text-xs font-semibold ${isMobileUA ? 'bg-accent-subtle text-accent border border-accent' : 'bg-surface-overlay text-content-muted hover:text-content-primary hover:bg-surface-hover border border-stroke-subtle'}`}
              title="Toggle Mobile User Agent"
            >
              <MobileIcon className="w-3.5 h-3.5" /> UA
            </button>
            {viewMode !== 'fullscreen' && (
              <button
                onClick={() => handleViewModeChange('fullscreen')}
                className="p-1.5 hover:bg-surface-hover rounded text-content-muted hover:text-content-primary transition-colors"
                title="Fullscreen Mode"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={refreshPreview}
              className="p-1.5 hover:bg-surface-hover rounded text-content-muted hover:text-content-primary transition-colors"
              title="Refresh Preview"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
            {/* Manual Run JS Button - only shown when auto-run is disabled */}
            {!autoRunJS && (
              <button
                onClick={() => setManualRunTrigger(prev => prev + 1)}
                className="p-1.5 hover:bg-surface-hover rounded text-success hover:text-success transition-colors"
                title="Run JavaScript"
              >
                <Play className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={openInNewTab}
              className="p-1.5 hover:bg-surface-hover rounded text-content-muted hover:text-content-primary transition-colors"
              title="Open in New Tab"
              data-testid="normal-preview-open-new-tab-btn"
            >
              <ExternalLink className="w-4 h-4" />
            </button>
            <button
              onClick={() => setIsMobilePreviewOpen(true)}
              className="p-1.5 hover:bg-surface-hover rounded text-content-muted hover:text-content-primary transition-colors"
              title="Test on Mobile via QR Code — scan with your phone camera to test responsive design live"
              aria-label="Test on Mobile via QR Code"
            >
              <QrCode className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
      <div 
        ref={containerRef}
        className={`relative ${viewMode === 'fullscreen' ? 'h-full' : 'h-full'} flex items-center justify-center overflow-auto bg-surface-canvas py-4`}
      >
        {isResolvingPackages && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-surface-canvas/90 px-6 text-center">
            <Package className="h-6 w-6 animate-pulse text-accent" />
            <p className="text-sm font-medium text-content-secondary">Fetching packages from CDN…</p>
            <p className="text-xs text-content-muted">
              First time only — resolved packages are cached for this session.
            </p>
          </div>
        )}

        {isFrozen && !safeMode && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-black/80 px-6 text-center backdrop-blur-sm">
            <ShieldAlert className="h-10 w-10 text-red-500 mb-2" />
            <h3 className="text-lg font-bold text-content-primary">Preview stopped responding</h3>
            <p className="text-sm text-content-secondary max-w-sm mb-4">
              We detected a possible infinite loop or heavy script that froze the preview. The preview has been paused to keep the editor responsive.
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  setIsFrozen(false);
                  refreshPreviewRef.current();
                }}
                className="px-4 py-2 bg-surface-hover hover:bg-active-overlay text-content-primary rounded-lg transition-colors text-sm font-medium"
              >
                Reload Preview
              </button>
              <button
                onClick={() => {
                  setSafeMode(true);
                  setIsFrozen(false);
                  refreshPreviewRef.current();
                }}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-content-primary rounded-lg transition-colors text-sm font-medium"
              >
                Edit in Safe Mode
              </button>
            </div>
          </div>
        )}

        {safeMode && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 bg-amber-500/90 text-black px-3 py-1.5 rounded-md shadow-lg flex items-center gap-2 text-xs font-bold">
            <ShieldAlert className="w-4 h-4" />
            SAFE MODE: JS Disabled
            <button 
              onClick={() => {
                setSafeMode(false);
                refreshPreviewRef.current();
              }}
              className="ml-2 px-2 py-0.5 bg-black/20 hover:bg-black/30 rounded transition-colors"
            >
              Resume JS
            </button>
          </div>
        )}

        {isLoading && !isResolvingPackages && !isFrozen && (
          <div className="absolute inset-0 bg-surface-canvas/75 flex items-center justify-center z-10">
            <RefreshCw className="w-6 h-6 text-accent animate-spin" />
          </div>
        )}

        {/*
          Placeholder for a genuinely blank project. Sits above the iframe but
          stays click-through so it never interferes with the preview.
        */}
        {isProjectEmpty && (
          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="rounded-lg border border-stroke-subtle bg-surface-raised p-3">
              <Eye className="h-6 w-6 text-content-muted" />
            </div>
            <p className="text-sm font-medium text-content-secondary">
              Start typing to build your project
            </p>
            <p className="text-xs text-content-muted">
              Your live preview will appear here as you type
            </p>
          </div>
        )}
        
        {html.length > 500000 && !isProjectEmpty && (
          <div className="absolute bottom-2 right-2 z-20 bg-amber-500 text-black px-3 py-1.5 rounded-md shadow-lg flex items-center gap-2 text-xs font-bold opacity-75 hover:opacity-100 transition-opacity">
            Large HTML detected — preview may be slower
          </div>
        )}

        {/* Frozen preview banner — shown after 2 consecutive 10 s heartbeat misses.
            Visible to the user; does NOT zero srcdoc (that would destroy the
            console bridge listener). The user can dismiss or reload. */}
        {isFrozen && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 rounded-lg border border-warning bg-surface-base px-4 py-2 text-sm text-warning shadow-lg backdrop-blur-sm">
            <span>Preview may have frozen.</span>
            <button
              onClick={() => {
                setIsFrozen(false);
                missedHeartbeatsRef.current = 0;
                // Force a full reload by toggling the content.
                if (iframeRef.current) {
                  const saved = iframeRef.current.srcdoc;
                  iframeRef.current.srcdoc = '';
                  requestAnimationFrame(() => {
                    if (iframeRef.current) iframeRef.current.srcdoc = saved;
                  });
                }
              }}
              className="ml-1 rounded bg-amber-500/20 px-2 py-0.5 text-xs font-medium text-amber-200 hover:bg-amber-500/40 transition-colors"
            >
              Reload
            </button>
            <button
              onClick={() => { setIsFrozen(false); missedHeartbeatsRef.current = 0; }}
              className="ml-1 text-amber-400/60 hover:text-amber-200 transition-colors text-xs"
              aria-label="Dismiss frozen warning"
            >
              ✕
            </button>
          </div>
        )}

        <div
          id="preview-container"
          className="transition-all duration-300 ease-in-out relative flex-shrink-0"
          style={{
            width: getContainerWidth(),
            height: getContainerHeight(),
            maxWidth: devicePreset === 'full' ? '100%' : 'none',
            transform: scale < 1 ? `scale(${scale})` : 'none',
            transformOrigin: 'center center',
            borderRadius: devicePreset !== 'full' ? '12px' : '0',
            overflow: 'hidden',
            // Device frame is a hairline, not a shadow — this system has no
            // drop shadows anywhere.
            border: devicePreset !== 'full' ? '1px solid #cfcdc4' : 'none',
            background: '#ffffff'
          }}
        >
          {devicePreset !== 'full' && (
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-32 h-4 bg-surface-strong rounded-b-xl z-20 pointer-events-none"></div>
          )}
          <iframe
            ref={iframeRef}
            className={`w-full h-full ${isProjectEmpty ? 'bg-transparent' : 'bg-white'}`}
            title="Code Preview"
            /* Project code runs in an opaque origin. Do not grant same-origin access. */
            sandbox="allow-scripts"
            srcDoc={previewContent}
          />
        </div>
      </div>
    </>
  );

  return (
    <>
      {/*
        The phone is sent `previewContent`, the same srcdoc string mounted below.
        Reused rather than reassembled from html/css/js so the two views cannot
        drift apart — the modal has no knowledge of external libraries, JSX
        runtime, import maps or custom injections, and must not need it.
      */}
      {isMobilePreviewOpen && (
        <React.Suspense fallback={null}>
          <MobilePreviewModal
            isOpen={isMobilePreviewOpen}
            onClose={() => setIsMobilePreviewOpen(false)}
            document={previewContent}
          />
        </React.Suspense>
      )}

      {/* Normal Preview Panel */}
      {viewMode !== 'fullscreen' && (
        <div className="w-full h-full bg-surface-base rounded-lg overflow-hidden border border-stroke-subtle flex flex-col">
          {renderPreviewContent()}
        </div>
      )}

      {/* Fullscreen Overlay */}
      {viewMode === 'fullscreen' && (
        <div className="fixed inset-0 z-50 bg-black bg-opacity-90 flex flex-col">
          {/* Exit Button */}
          <div className="absolute top-4 right-4 z-50">
            <button
              onClick={() => setViewMode('normal')}
              className="p-2 bg-surface-overlay hover:bg-surface-hover rounded-lg text-content-secondary hover:text-content-primary transition-colors border border-stroke-strong shadow-lg"
              title="Exit Fullscreen (ESC)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Preview Content */}
          <div className="flex-1 flex flex-col">
            {renderPreviewContent()}
          </div>
        </div>
      )}
    </>
  );
});

export default PreviewPanel;
