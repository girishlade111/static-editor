import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import {
  LogCategory,
  OutputLogEntry,
  outputLogService,
} from '../../services/logging/outputLogService';

interface OutputTabProps {
  channel: 'all' | LogCategory;
  searchQuery: string;
}

const formatTime = (timestamp: number): string => {
  const date = new Date(timestamp);
  const pad = (v: number, w = 2) => String(v).padStart(w, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(
    date.getMilliseconds(),
    3,
  )}`;
};

const LEVEL_CLASS: Record<OutputLogEntry['level'], string> = {
  error: 'text-danger',
  warn: 'text-warning',
  success: 'text-success',
  info: 'text-content-primary',
};

const CATEGORY_LABEL: Record<LogCategory, string> = {
  system: 'System',
  runtime: 'Diagnostics',
  server: 'Preview',
  build: 'Bundler',
  fs: 'Workspace',
};

const OutputTab: React.FC<OutputTabProps> = ({ channel, searchQuery }) => {
  const [logs, setLogs] = useState<OutputLogEntry[]>(() => [...outputLogService.getLogs()]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sync = () => setLogs([...outputLogService.getLogs()]);
    sync();
    return outputLogService.subscribe(sync);
  }, []);

  const visible = useMemo(() => {
    const byChannel = channel === 'all' ? logs : logs.filter((entry) => entry.category === channel);
    const trimmed = searchQuery.trim().toLowerCase();
    if (!trimmed) return byChannel;
    return byChannel.filter(
      (entry) =>
        entry.message.toLowerCase().includes(trimmed) ||
        entry.category.toLowerCase().includes(trimmed),
    );
  }, [logs, channel, searchQuery]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [visible.length]);

  if (visible.length === 0) {
    return (
      <div
        className="h-full flex flex-col items-center justify-center text-center px-6 text-content-muted bg-product"
        data-testid="output-log-list"
      >
        <FileText className="w-6 h-6 mb-2 opacity-50" />
        <p className="text-sm font-medium text-content-secondary">No output entries</p>
        <p className="text-xs text-content-muted mt-1 max-w-xs">
          Workspace events, bundler builds, preview reloads, and diagnostic updates are recorded here.
        </p>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="h-full overflow-y-auto font-mono text-xs bg-product text-content-primary"
      data-testid="output-log-list"
    >
      {visible.map((entry) => (
        <div
          key={entry.id}
          data-testid="output-log-row"
          className="flex items-start gap-2.5 px-3 py-1 border-b border-stroke-dark hover:bg-product-hover transition-colors"
        >
          <span className="text-[11px] tabular-nums text-content-muted flex-shrink-0 select-none">
            {formatTime(entry.timestamp)}
          </span>
          <span className="text-[11px] text-content-secondary flex-shrink-0 w-20 truncate">
            {CATEGORY_LABEL[entry.category]}
          </span>
          <span className={`flex-1 min-w-0 break-words ${LEVEL_CLASS[entry.level]}`}>
            {entry.message}
          </span>
        </div>
      ))}
    </div>
  );
};

export default OutputTab;
