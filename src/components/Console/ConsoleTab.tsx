import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bug,
  ChevronRight,
  Copy,
  Check,
  Info,
  Terminal,
} from 'lucide-react';
import ConsoleValueTree from './ConsoleValueTree';
import { editorNavigator } from '../../services/editorNavigator';
import type {
  ConsoleLevelFilter,
  ConsoleMessage,
  ResolvedStackFrame,
} from '../../types/consoleFeed';
import type { SerializedValue } from '../../services/consoleBridge';

interface ConsoleTabProps {
  messages: ConsoleMessage[];
  filter: ConsoleLevelFilter;
  searchQuery: string;
  showTimestamps: boolean;
  onEvaluate?: (expression: string) => void;
  onClear?: () => void;
}

const formatTimestamp = (timestamp: number): string => {
  const date = new Date(timestamp);
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(
    date.getMilliseconds(),
    3,
  )}`;
};

const serializeValueToText = (val: SerializedValue): string => {
  if ('value' in val) return String(val.value);
  if (val.kind === 'null') return 'null';
  if (val.kind === 'undefined') return 'undefined';
  if (val.kind === 'error') return `${val.name}: ${val.message}`;
  if (val.kind === 'array') return `[${val.entries.map((e) => serializeValueToText(e.value)).join(', ')}]`;
  if (val.kind === 'object') {
    return `{ ${val.entries.map((e) => `${e.key}: ${serializeValueToText(e.value)}`).join(', ')} }`;
  }
  if ('preview' in val) return val.preview;
  return val.kind;
};

const LEVEL_ICON: Record<ConsoleMessage['level'], React.ReactNode> = {
  error: <AlertCircle className="w-3.5 h-3.5 text-danger" />,
  warn: <AlertTriangle className="w-3.5 h-3.5 text-warning" />,
  info: <Info className="w-3.5 h-3.5 text-teal" />,
  debug: <Bug className="w-3.5 h-3.5 text-content-muted" />,
  log: <ChevronRight className="w-3.5 h-3.5 text-content-muted" />,
};

const LEVEL_ROW: Record<ConsoleMessage['level'], string> = {
  error: 'bg-danger-subtle',
  warn: 'bg-warning-subtle',
  info: '',
  debug: '',
  log: '',
};

const StackFrameRow: React.FC<{ resolved: ResolvedStackFrame }> = ({ resolved }) => {
  const { frame, location } = resolved;
  const label = frame.fn
    ? `${frame.fn} (${frame.file}:${frame.line}:${frame.column})`
    : `${frame.file}:${frame.line}:${frame.column}`;

  if (!location) {
    return (
      <div className="text-[11px] text-content-muted font-mono pl-5 truncate">
        at {label}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void editorNavigator.reveal(location)}
      title={`Jump to ${location.file}:${location.line}:${location.column}`}
      className="block w-full text-left text-[11px] font-mono pl-5 text-teal hover:underline truncate"
    >
      at {frame.fn ? `${frame.fn} ` : ''}
      <span className="tabular-nums font-medium">
        {location.file}:{location.line}:{location.column}
      </span>
    </button>
  );
};

const ConsoleTab: React.FC<ConsoleTabProps> = ({
  messages,
  filter,
  searchQuery,
  showTimestamps,
  onEvaluate,
  onClear,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedToBottom = useRef(true);
  const [replInput, setReplInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const visible = useMemo(() => {
    const byLevel =
      filter === 'all' ? messages : messages.filter((message) => message.level === filter);
    const trimmed = searchQuery.trim().toLowerCase();
    if (!trimmed) return byLevel;

    return byLevel.filter((message) => {
      const text = message.args.map(serializeValueToText).join(' ').toLowerCase();
      return text.includes(trimmed) || message.origin.toLowerCase().includes(trimmed);
    });
  }, [messages, filter, searchQuery]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    pinnedToBottom.current = distance < 32;
  };

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !pinnedToBottom.current) return;
    element.scrollTop = element.scrollHeight;
  }, [visible.length]);

  const handleReplSubmit = () => {
    const code = replInput.trim();
    if (!code || !onEvaluate) return;
    setHistory((prev) => [code, ...prev.filter((item) => item !== code)].slice(0, 50));
    setHistoryIndex(-1);
    setReplInput('');
    onEvaluate(code);
  };

  const handleReplKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleReplSubmit();
      return;
    }
    if (e.key === 'l' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onClear?.();
      return;
    }
    if (e.key === 'ArrowUp') {
      if (history.length === 0) return;
      e.preventDefault();
      const nextIdx = Math.min(historyIndex + 1, history.length - 1);
      setHistoryIndex(nextIdx);
      setReplInput(history[nextIdx]);
      return;
    }
    if (e.key === 'ArrowDown') {
      if (historyIndex < 0) return;
      e.preventDefault();
      const nextIdx = historyIndex - 1;
      setHistoryIndex(nextIdx);
      setReplInput(nextIdx === -1 ? '' : history[nextIdx]);
    }
  };

  const handleCopyRow = (message: ConsoleMessage) => {
    const text = message.args.map(serializeValueToText).join(' ');
    void navigator.clipboard.writeText(text);
    setCopiedId(message.id);
    setTimeout(() => setCopiedId((prev) => (prev === message.id ? null : prev)), 1400);
  };

  return (
    <div className="h-full flex flex-col bg-product text-content-primary">
      {/* Scrollable log feed */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto font-mono text-xs"
        data-testid="console-feed"
      >
        {visible.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 text-content-muted font-sans">
            <Terminal className="w-6 h-6 mb-2 opacity-50" />
            <p className="text-sm text-content-secondary font-medium">
              {messages.length === 0
                ? 'No console output yet'
                : `No matching ${filter === 'all' ? '' : `${filter} `}messages`}
            </p>
            <p className="text-xs mt-1 text-content-muted max-w-xs">
              {messages.length === 0
                ? 'Output from console.log, runtime exceptions, and expressions evaluated below appear here.'
                : `${messages.length} total message${messages.length === 1 ? '' : 's'} hidden by the active filter.`}
            </p>
          </div>
        ) : (
          visible.map((message) => {
            const isEvalInput = message.origin === 'eval-input';
            const isEvalResult = message.origin === 'eval-result';
            const rowIcon = isEvalInput ? (
              <ChevronRight className="w-3.5 h-3.5 text-accent" />
            ) : isEvalResult && message.level !== 'error' ? (
              <ArrowLeft className="w-3.5 h-3.5 text-content-muted" />
            ) : (
              LEVEL_ICON[message.level]
            );

            return (
              <div
                key={message.id}
                data-testid="console-row"
                data-level={message.level}
                className={`group flex items-start gap-2 px-3 py-1.5 border-b border-stroke-dark hover:bg-product-hover transition-colors ${LEVEL_ROW[message.level]}`}
                style={{ paddingLeft: `${12 + message.groupDepth * 14}px` }}
              >
                {showTimestamps && (
                  <span className="text-[11px] tabular-nums text-content-muted mt-0.5 flex-shrink-0 select-none">
                    {formatTimestamp(message.timestamp)}
                  </span>
                )}

                <span className="mt-0.5 flex-shrink-0">{rowIcon}</span>

                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-start gap-x-2 gap-y-0.5 break-words">
                    {message.args.map((arg, index) => (
                      <ConsoleValueTree
                        key={index}
                        value={arg}
                        unquotedString={
                          !isEvalResult &&
                          (isEvalInput || message.origin === 'build' || message.origin === 'console' || message.origin === 'window-error' || message.origin === 'unhandled-rejection')
                        }
                      />
                    ))}
                    {message.origin === 'build' && (
                      <span className="text-[10px] font-sans text-content-muted ml-1">
                        · bundler
                      </span>
                    )}
                    {message.origin === 'window-error' && (
                      <span className="text-[10px] font-sans text-danger ml-1">
                        · uncaught error
                      </span>
                    )}
                    {message.origin === 'unhandled-rejection' && (
                      <span className="text-[10px] font-sans text-danger ml-1">
                        · unhandled promise
                      </span>
                    )}
                  </div>

                  {message.stack.length > 0 && (
                    <div className="mt-1 space-y-0.5">
                      {message.stack.map((resolved, index) => (
                        <StackFrameRow key={index} resolved={resolved} />
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-shrink-0">
                  {message.count > 1 && (
                    <span
                      className="text-[11px] font-semibold tabular-nums text-content-secondary"
                      title={`${message.count} identical consecutive messages`}
                    >
                      ×{message.count}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopyRow(message)}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1 rounded text-content-muted hover:text-content-primary hover:bg-product-hover transition-opacity"
                    title="Copy message"
                    aria-label="Copy console message"
                  >
                    {copiedId === message.id ? (
                      <Check className="w-3 h-3 text-success" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Interactive Debug Console REPL input (just like VS Code Debug Console / Chrome DevTools) */}
      {onEvaluate && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-t border-stroke-dark bg-product-soft flex-shrink-0">
          <ChevronRight className="w-3.5 h-3.5 text-accent flex-shrink-0" aria-hidden="true" />
          <input
            type="text"
            value={replInput}
            onChange={(e) => setReplInput(e.target.value)}
            onKeyDown={handleReplKeyDown}
            placeholder="Evaluate JavaScript expression in Live Preview… (Enter to run, ↑/↓ history)"
            aria-label="Evaluate JavaScript expression in console"
            data-testid="console-repl-input"
            spellCheck={false}
            autoComplete="off"
            className="flex-1 min-w-0 bg-transparent text-xs font-mono text-content-primary placeholder:text-content-muted focus:outline-none"
          />
          {replInput.trim().length > 0 && (
            <button
              type="button"
              onClick={handleReplSubmit}
              className="px-2 py-0.5 text-[11px] font-medium rounded bg-accent text-accent-fg hover:bg-accent-hover transition-colors whitespace-nowrap shrink-0"
            >
              Run
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default ConsoleTab;
