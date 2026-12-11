import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, Cpu, HardDrive, Info, Play, Terminal } from 'lucide-react';
import { PREVIEW_STORAGE_SHIM_SCRIPT } from '../../services/consoleBridge';

/**
 * The Preview sub-tab: a self-contained scratch runner with its own iframe,
 * separate from the main Live Preview.
 *
 * Behaviour is carried over unchanged from the previous implementation -- this
 * tab was explicitly out of scope. The one correction is that its `message`
 * listener now checks `event.source` against its own iframe. Previously it
 * listened on `window` with no source check, so it also captured output from the
 * main Live Preview and reported it here as if this runner had produced it.
 */

interface PreviewRunTabProps {
  html: string;
  css: string;
  javascript: string;
  showPreview: boolean;
  runSignal: number;
  onCountChange: (count: number) => void;
}

interface PreviewMessage {
  id: string;
  type: 'log' | 'error' | 'warn' | 'info';
  message: string;
  timestamp: number;
}

const ICONS: Record<PreviewMessage['type'], React.ReactNode> = {
  error: <AlertCircle className="w-3.5 h-3.5 text-red-400" />,
  warn: <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />,
  info: <Info className="w-3.5 h-3.5 text-teal" />,
  log: <Terminal className="w-3.5 h-3.5 text-content-on-dark-soft" />,
};

const COLORS: Record<PreviewMessage['type'], string> = {
  error: 'text-red-300',
  warn: 'text-amber-300',
  info: 'text-teal-300',
  log: 'text-content-on-dark',
};

const PreviewRunTab: React.FC<PreviewRunTabProps> = ({
  html,
  css,
  javascript,
  showPreview,
  runSignal,
  onCountChange,
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [messages, setMessages] = useState<PreviewMessage[]>([]);
  const [metrics, setMetrics] = useState({ loadTime: 0, memoryUsage: 0, domNodes: 0 });
  const idRef = useRef(0);
  const activeRun = useRef(0);

  useEffect(() => onCountChange(messages.length), [messages.length, onCountChange]);

  const addMessage = useCallback((type: PreviewMessage['type'], message: string) => {
    idRef.current += 1;
    setMessages((current) => [
      ...current.slice(-199),
      { id: `preview-${idRef.current}`, type, message, timestamp: Date.now() },
    ]);
  }, []);

  const run = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    setMessages([]);

    const runId = ++activeRun.current;
    iframe.srcdoc = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8">
${PREVIEW_STORAGE_SHIM_SCRIPT}
<script>
  var forward = function (level, args) {
    window.parent.postMessage({
      type: 'gb-preview-run',
      runId: ${runId},
      level: level,
      message: args.map(function (a) {
        try { return typeof a === 'object' && a !== null ? JSON.stringify(a) : String(a); }
        catch (e) { return String(a); }
      }).join(' ').slice(0, 8192)
    }, '*');
  };
  ['log', 'error', 'warn', 'info'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      var args = Array.prototype.slice.call(arguments);
      forward(level, args);
      try { original.apply(console, args); } catch (e) {}
    };
  });
  window.onerror = function (message, source, lineno) {
    forward('error', [message + ' (line ' + lineno + ')']);
    return false;
  };
  window.addEventListener('load', function () {
    window.parent.postMessage({
      type: 'gb-preview-perf',
      runId: ${runId},
      data: {
        loadTime: performance.now(),
        memoryUsage: performance.memory ? performance.memory.usedJSHeapSize : 0,
        domNodes: document.querySelectorAll('*').length
      }
    }, '*');
  });
  window.addEventListener('unhandledrejection', function (event) {
    forward('error', [event.reason]);
  });
</script>
<style>${css}</style></head>
<body>
${html}
<script>\n${javascript}\n</script>
</body>
</html>`;
  }, [html, css, javascript]);

  // Run only on an explicit request, as before.
  const isFirstRun = useRef(true);
  useEffect(() => {
    if (isFirstRun.current) {
      isFirstRun.current = false;
      return;
    }
    run();
  }, [runSignal, run]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow || event.origin !== 'null') return;
      const data = event.data as { type?: string; runId?: number; level?: PreviewMessage['type']; message?: string; data?: typeof metrics } | null;
      if (!data || activeRun.current === 0 || data.runId !== activeRun.current) return;
      if (data.type === 'gb-preview-run' && data.level && Object.prototype.hasOwnProperty.call(ICONS, data.level)
        && typeof data.message === 'string' && data.message.length <= 8192) {
        addMessage(data.level, data.message);
      } else if (data.type === 'gb-preview-perf' && data.data) {
        const { loadTime, memoryUsage, domNodes } = data.data;
        if ([loadTime, memoryUsage, domNodes].every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
          setMetrics({ loadTime, memoryUsage, domNodes });
        }
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [addMessage]);

  return (
    <div className="flex h-full min-h-0">
      <div className={`overflow-y-auto font-mono text-xs bg-product ${showPreview ? 'w-1/2' : 'w-full'}`}>
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-content-on-dark-soft px-4 text-center">
            <Play className="w-5 h-5 mb-2 opacity-50" />
            <p className="text-sm">Press Run to execute this snippet in an isolated frame.</p>
          </div>
        ) : (
          messages.map((message) => (
            <div key={message.id} className="flex items-start gap-2 px-2 py-1 border-b border-stroke-dark">
              <span className="mt-0.5 flex-shrink-0">{ICONS[message.type]}</span>
              <pre className={`flex-1 whitespace-pre-wrap ${COLORS[message.type]}`}>{message.message}</pre>
            </div>
          ))
        )}
      </div>

      {showPreview && (
        <div className="w-1/2 border-l border-stroke-subtle bg-white flex flex-col min-h-0">
          <div className="bg-product-soft px-3 py-1.5 border-b border-stroke-dark text-xs text-content-on-dark-soft flex items-center justify-between flex-shrink-0">
            <span>Isolated run</span>
            <span className="flex items-center gap-2">
              <Cpu className="w-3 h-3" />
              {metrics.loadTime.toFixed(0)}ms
              <HardDrive className="w-3 h-3 ml-1" />
              {(metrics.memoryUsage / 1024 / 1024).toFixed(1)}MB
            </span>
          </div>
          <iframe ref={iframeRef} className="w-full flex-1 border-0" title="Isolated preview" sandbox="allow-scripts" />
        </div>
      )}
    </div>
  );
};

export default PreviewRunTab;
