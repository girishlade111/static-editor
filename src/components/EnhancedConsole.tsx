import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Copy,
  FileText,
  List,
  ListTree,
  Maximize2,
  Minimize2,
  Pin,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import ConsoleTab from './Console/ConsoleTab';
import ValidatorTab, { ProblemsViewMode, ValidatorFilter } from './Console/ValidatorTab';
import OutputTab from './Console/OutputTab';
import PreviewRunTab from './Console/PreviewRunTab';
import { MultiFileProject } from '../types/files';
import { ValidationSummary } from '../services/validationService';
import { filterProblems } from '../services/diagnosticsEngine';
import { LogCategory, outputLogService } from '../services/logging/outputLogService';
import type { PackageResolutionError, ResolvedPackage } from '../services/packageResolver';
import type { ConsoleLevelFilter, ConsoleMessage } from '../types/consoleFeed';
import type { ConsoleCounts } from '../hooks/useConsoleFeed';

export type ConsoleMode = 'validator' | 'console' | 'output' | 'preview';

interface EnhancedConsoleProps {
  messages: ConsoleMessage[];
  counts: ConsoleCounts;
  onClear: () => void;
  onEvaluate?: (expression: string) => void;
  preserveLog?: boolean;
  onTogglePreserveLog?: () => void;
  html: string;
  css: string;
  javascript: string;
  project: MultiFileProject;
  validation: ValidationSummary;
  isValidating: boolean;
  isValidationReady: boolean;
  onRevalidate: () => void;
  resolvedPackages: ResolvedPackage[];
  unresolvedPackages: PackageResolutionError[];
  isResolvingPackages: boolean;
  /** Controlled or initial workbench sub-tab. */
  activeMode?: ConsoleMode;
  onModeChange?: (mode: ConsoleMode) => void;
  /** Voice-driven sub-tab focus request; the nonce allows repeats. */
  subTabRequest?: { tab: ConsoleMode; nonce: number } | null;
  /** Called once the request has been applied, so it is not replayed. */
  onSubTabRequestHandled?: () => void;
  className?: string;
}

const CONSOLE_FILTERS: Array<{ key: ConsoleLevelFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'error', label: 'Errors' },
  { key: 'warn', label: 'Warnings' },
  { key: 'info', label: 'Info' },
  { key: 'log', label: 'Log' },
  { key: 'debug', label: 'Debug' },
];

const VALIDATOR_FILTERS: Array<{ key: ValidatorFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'errors', label: 'Errors' },
  { key: 'warnings', label: 'Warnings' },
  { key: 'security', label: 'Security' },
  { key: 'info', label: 'Info' },
];

const OUTPUT_CHANNELS: Array<{ key: 'all' | LogCategory; label: string }> = [
  { key: 'all', label: 'All Channels' },
  { key: 'runtime', label: 'Diagnostics' },
  { key: 'build', label: 'Bundler' },
  { key: 'server', label: 'Preview' },
  { key: 'fs', label: 'Workspace' },
  { key: 'system', label: 'System' },
];

const EnhancedConsole: React.FC<EnhancedConsoleProps> = ({
  messages,
  counts,
  onClear,
  onEvaluate,
  preserveLog = false,
  onTogglePreserveLog,
  html,
  css,
  javascript,
  project: _project,
  validation,
  isValidating,
  isValidationReady,
  onRevalidate,
  resolvedPackages: _resolvedPackages,
  unresolvedPackages: _unresolvedPackages,
  isResolvingPackages: _isResolvingPackages,
  activeMode: controlledMode,
  onModeChange,
  subTabRequest,
  onSubTabRequestHandled,
  className = '',
}) => {
  const [internalMode, setInternalMode] = useState<ConsoleMode>('validator');
  const activeMode = controlledMode ?? internalMode;
  const setActiveMode = useCallback(
    (next: ConsoleMode) => {
      if (onModeChange) onModeChange(next);
      else setInternalMode(next);
    },
    [onModeChange],
  );

  const [isExpanded, setIsExpanded] = useState(false);

  // Problems tab state
  const [validatorFilter, setValidatorFilter] = useState<ValidatorFilter>('all');
  const [validatorSearch, setValidatorSearch] = useState('');
  const [problemsViewMode, setProblemsViewMode] = useState<ProblemsViewMode>('tree');
  const [collapseSignal, setCollapseSignal] = useState({ collapsed: false, nonce: 0 });

  // Console tab state
  const [consoleFilter, setConsoleFilter] = useState<ConsoleLevelFilter>('all');
  const [consoleSearch, setConsoleSearch] = useState('');
  const [showTimestamps, setShowTimestamps] = useState(true);

  // Output tab state
  const [outputChannel, setOutputChannel] = useState<'all' | LogCategory>('all');
  const [outputSearch, setOutputSearch] = useState('');
  const [outputCount, setOutputCount] = useState(() => outputLogService.getLogs().length);

  // Preview Run tab state
  const [showPreviewPane, setShowPreviewPane] = useState(true);
  const [previewRunSignal, setPreviewRunSignal] = useState(0);
  const [previewCount, setPreviewCount] = useState(0);

  // Copy feedback
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const sync = () => setOutputCount(outputLogService.getLogs().length);
    sync();
    return outputLogService.subscribe(sync);
  }, []);

  /* A voice command or shortcut can focus a sub-tab directly. */
  useEffect(() => {
    if (!subTabRequest) return;
    setActiveMode(subTabRequest.tab);
    onSubTabRequestHandled?.();
  }, [subTabRequest, onSubTabRequestHandled, setActiveMode]);

  const filteredProblems = useMemo(
    () => filterProblems(validation.issues, validatorFilter, validatorSearch),
    [validation.issues, validatorFilter, validatorSearch],
  );

  /** Active tab visible item count. */
  const itemCount = useMemo(() => {
    switch (activeMode) {
      case 'validator':
        return filteredProblems.length;
      case 'console':
        return consoleFilter === 'all'
          ? counts.total
          : messages
              .filter((message) => message.level === consoleFilter)
              .reduce((sum, message) => sum + message.count, 0);
      case 'output':
        return outputCount;
      case 'preview':
        return previewCount;
      default:
        return 0;
    }
  }, [
    activeMode,
    filteredProblems.length,
    consoleFilter,
    counts.total,
    messages,
    outputCount,
    previewCount,
  ]);

  const copyActiveOutput = useCallback(() => {
    let text = '';

    if (activeMode === 'validator') {
      text = filteredProblems
        .map((issue) => {
          const cwePart = issue.cwe ? ` [${issue.cwe}]` : '';
          return `${issue.severity.toUpperCase()} ${issue.fileLabel}:${issue.line}:${issue.column} ${issue.rule}${cwePart} — ${issue.message}`;
        })
        .join('\n');
    } else if (activeMode === 'console') {
      text = messages
        .map((message) => {
          const args = message.args
            .map((arg) => ('value' in arg ? String(arg.value) : arg.kind))
            .join(' ');
          return `[${new Date(message.timestamp).toISOString()}] [${message.level.toUpperCase()}] ${args}`;
        })
        .join('\n');
    } else if (activeMode === 'output') {
      text = outputLogService.formatAllForClipboard();
    }

    if (text) {
      void navigator.clipboard?.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }, [activeMode, filteredProblems, messages]);

  const clearActive = useCallback(() => {
    if (activeMode === 'console') onClear();
    else if (activeMode === 'output') outputLogService.clearLogs();
    else if (activeMode === 'validator') onRevalidate();
  }, [activeMode, onClear, onRevalidate]);

  const toggleCollapseAll = () => {
    setCollapseSignal((prev) => ({ collapsed: !prev.collapsed, nonce: prev.nonce + 1 }));
  };

  return (
    <div
      className={`bg-product border border-stroke-dark rounded-lg overflow-hidden flex flex-col h-full min-h-0 text-content-primary ${
        isExpanded ? 'fixed inset-4 z-50' : 'relative'
      } ${className}`}
    >
      {/* Unified VS Code / Cursor Workbench Panel Tab Strip + Action Bar */}
      <div className="bg-product-soft border-b border-stroke-dark flex items-center justify-between gap-2 px-2 flex-shrink-0">
        {/* Workbench Tabs: Problems | Console | Output | Run */}
        <div
          className="flex items-center gap-0.5 min-w-0 overflow-x-auto no-scrollbar"
          role="tablist"
          aria-label="Workbench panels"
        >
          {/* Problems (Validator) */}
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'validator'}
            data-testid="console-subtab-validator"
            onClick={() => setActiveMode('validator')}
            className={`px-2 py-2 -mb-[1px] text-xs font-medium border-b-2 flex items-center gap-1.5 transition-colors whitespace-nowrap flex-shrink-0 compact:min-h-[40px] ${
              activeMode === 'validator'
                ? 'text-content-primary border-accent'
                : 'text-content-muted border-transparent hover:text-content-primary'
            }`}
          >
            <span className="uppercase tracking-wider text-[11px]">Problems</span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
              {validation.errors > 0 && (
                <span className="inline-flex items-center gap-0.5 text-danger font-semibold">
                  <XCircle className="w-3 h-3" />
                  {validation.errors}
                </span>
              )}
              {validation.warnings > 0 && (
                <span className="inline-flex items-center gap-0.5 text-warning font-semibold">
                  <AlertTriangle className="w-3 h-3" />
                  {validation.warnings}
                </span>
              )}
              {validation.security > 0 && (
                <span
                  className="inline-flex items-center gap-0.5 text-danger"
                  title={`${validation.security} security vulnerability finding${validation.security === 1 ? '' : 's'}`}
                >
                  <ShieldAlert className="w-3 h-3" />
                  {validation.security}
                </span>
              )}
              {validation.issues.length === 0 && (
                <span className="text-content-muted">0</span>
              )}
            </span>
          </button>

          {/* Console */}
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'console'}
            data-testid="console-subtab-console"
            onClick={() => setActiveMode('console')}
            className={`px-2 py-2 -mb-[1px] text-xs font-medium border-b-2 flex items-center gap-1.5 transition-colors whitespace-nowrap flex-shrink-0 compact:min-h-[40px] ${
              activeMode === 'console'
                ? 'text-content-primary border-accent'
                : 'text-content-muted border-transparent hover:text-content-primary'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span className="uppercase tracking-wider text-[11px]">Console</span>
            {counts.total > 0 && (
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  counts.error > 0
                    ? 'text-danger font-semibold'
                    : counts.warn > 0
                      ? 'text-warning font-semibold'
                      : 'text-content-muted'
                }`}
              >
                {counts.total}
              </span>
            )}
          </button>

          {/* Output */}
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'output'}
            data-testid="console-subtab-output"
            onClick={() => setActiveMode('output')}
            className={`px-2 py-2 -mb-[1px] text-xs font-medium border-b-2 flex items-center gap-1.5 transition-colors whitespace-nowrap flex-shrink-0 compact:min-h-[40px] ${
              activeMode === 'output'
                ? 'text-content-primary border-accent'
                : 'text-content-muted border-transparent hover:text-content-primary'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span className="uppercase tracking-wider text-[11px]">Output</span>
            {outputCount > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-content-muted">
                {outputCount}
              </span>
            )}
          </button>

          {/* Preview Run */}
          <button
            type="button"
            role="tab"
            aria-selected={activeMode === 'preview'}
            data-testid="console-subtab-preview"
            onClick={() => setActiveMode('preview')}
            className={`px-2 py-2 -mb-[1px] text-xs font-medium border-b-2 flex items-center gap-1.5 transition-colors whitespace-nowrap flex-shrink-0 compact:min-h-[40px] ${
              activeMode === 'preview'
                ? 'text-content-primary border-accent'
                : 'text-content-muted border-transparent hover:text-content-primary'
            }`}
          >
            <Play className="w-3.5 h-3.5" />
            <span className="uppercase tracking-wider text-[11px] hidden sm:inline">Run</span>
          </button>
        </div>

        {/* Right-side compact workbench actions */}
        <div className="flex items-center gap-0.5 flex-shrink-0">
          <span className="sr-only" data-testid="console-item-count">
            {itemCount} {itemCount === 1 ? 'item' : 'items'}
          </span>

          {activeMode === 'validator' && (
            <>
              <button
                type="button"
                onClick={() =>
                  setProblemsViewMode((mode) => (mode === 'tree' ? 'list' : 'tree'))
                }
                className="p-1.5 rounded text-content-muted hover:text-content-primary hover:bg-product-hover transition-colors"
                title={problemsViewMode === 'tree' ? 'View as Flat List' : 'View Grouped by File'}
                aria-label={problemsViewMode === 'tree' ? 'View as Flat List' : 'View Grouped by File'}
                data-testid="validator-view-toggle"
              >
                {problemsViewMode === 'tree' ? (
                  <List className="w-3.5 h-3.5" />
                ) : (
                  <ListTree className="w-3.5 h-3.5" />
                )}
              </button>

              {problemsViewMode === 'tree' && (
                <button
                  type="button"
                  onClick={toggleCollapseAll}
                  className="p-1.5 rounded text-content-muted hover:text-content-primary hover:bg-product-hover transition-colors"
                  title={collapseSignal.collapsed ? 'Expand All Files' : 'Collapse All Files'}
                  aria-label={collapseSignal.collapsed ? 'Expand All Files' : 'Collapse All Files'}
                >
                  {collapseSignal.collapsed ? (
                    <ChevronsUpDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronsDownUp className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onRevalidate}
                className="p-1.5 rounded text-content-muted hover:text-content-primary hover:bg-product-hover transition-colors"
                title="Re-scan workspace now"
                aria-label="Re-scan workspace now"
                data-testid="validator-rescan-btn"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isValidating ? 'animate-spin' : ''}`} />
              </button>
            </>
          )}

          {activeMode === 'console' && (
            <>
              {onTogglePreserveLog && (
                <button
                  type="button"
                  onClick={onTogglePreserveLog}
                  aria-pressed={preserveLog}
                  data-testid="console-preserve-log"
                  className={`p-1.5 rounded transition-colors ${
                    preserveLog
                      ? 'text-accent bg-accent-subtle'
                      : 'text-content-muted hover:text-content-primary hover:bg-product-hover'
                  }`}
                  title="Preserve log across preview reloads"
                >
                  <Pin className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowTimestamps((v) => !v)}
                aria-pressed={showTimestamps}
                className={`p-1.5 rounded transition-colors ${
                  showTimestamps
                    ? 'text-content-primary bg-product-hover'
                    : 'text-content-muted hover:text-content-primary hover:bg-product-hover'
                }`}
                title="Toggle timestamps"
                aria-label="Toggle timestamps"
              >
                <Clock className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {activeMode === 'preview' && (
            <>
              <button
                type="button"
                onClick={() => setShowPreviewPane((value) => !value)}
                className="px-2 py-1 rounded text-xs text-content-secondary hover:text-content-primary hover:bg-product-hover transition-colors"
                title="Toggle the preview pane"
              >
                {showPreviewPane ? 'Hide pane' : 'Show pane'}
              </button>
              <button
                type="button"
                onClick={() => setPreviewRunSignal((value) => value + 1)}
                className="px-2 py-1 rounded text-xs flex items-center gap-1 bg-accent hover:bg-accent-hover text-accent-fg transition-colors"
                title="Run this snippet"
              >
                <Play className="w-3 h-3" />
                Run
              </button>
            </>
          )}

          {activeMode !== 'preview' && (
            <button
              type="button"
              onClick={copyActiveOutput}
              className="p-1.5 rounded text-content-muted hover:text-content-primary hover:bg-product-hover transition-colors"
              title="Copy output"
              aria-label="Copy output"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-success" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {(activeMode === 'console' || activeMode === 'output') && (
            <button
              type="button"
              onClick={clearActive}
              className="p-1.5 rounded text-content-muted hover:text-content-primary hover:bg-product-hover transition-colors"
              title={activeMode === 'output' ? 'Clear output log' : 'Clear console (Ctrl+L)'}
              aria-label={activeMode === 'output' ? 'Clear output log' : 'Clear console'}
              data-testid="console-clear-btn"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsExpanded((value) => !value)}
            className="p-1.5 rounded text-content-muted hover:text-content-primary hover:bg-product-hover transition-colors"
            title={isExpanded ? 'Restore panel size' : 'Maximize panel'}
            aria-label={isExpanded ? 'Restore panel size' : 'Maximize panel'}
          >
            {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Sub-tab Filter & Search Toolbar */}
      {activeMode === 'validator' && (
        <div className="bg-product border-b border-stroke-dark px-2.5 py-1.5 flex flex-wrap items-center gap-2 flex-shrink-0">
          <div className="relative flex-1 min-w-[150px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-content-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={validatorSearch}
              onChange={(e) => setValidatorSearch(e.target.value)}
              placeholder="Filter (e.g. xss, !info, cwe)…"
              aria-label="Filter problems"
              data-testid="validator-search-input"
              className="w-full pl-7 pr-6 py-1 text-xs rounded bg-product-soft border border-stroke-dark text-content-primary placeholder:text-content-muted focus:outline-none focus:border-accent"
            />
            {validatorSearch && (
              <button
                type="button"
                onClick={() => setValidatorSearch('')}
                aria-label="Clear filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-content-muted hover:text-content-primary"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 overflow-x-auto">
            {VALIDATOR_FILTERS.map(({ key, label }) => {
              const count =
                key === 'all'
                  ? validation.issues.length
                  : key === 'errors'
                    ? validation.errors
                    : key === 'warnings'
                      ? validation.warnings
                      : key === 'security'
                        ? validation.security
                        : validation.infos;

              const active = validatorFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setValidatorFilter(key)}
                  data-testid={`validator-filter-${key}`}
                  className={`px-2 py-0.5 rounded text-xs font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-accent text-accent-fg'
                      : 'text-content-secondary hover:text-content-primary hover:bg-product-hover'
                  }`}
                >
                  {key === 'security' && <ShieldAlert className="w-3 h-3" />}
                  <span>{label}</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-80">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {activeMode === 'console' && (
        <div className="bg-product border-b border-stroke-dark px-2.5 py-1.5 flex flex-wrap items-center gap-2 flex-shrink-0">
          <div className="relative flex-1 min-w-[140px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-content-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={consoleSearch}
              onChange={(e) => setConsoleSearch(e.target.value)}
              placeholder="Filter console output…"
              aria-label="Filter console output"
              data-testid="console-search-input"
              className="w-full pl-7 pr-6 py-1 text-xs rounded bg-product-soft border border-stroke-dark text-content-primary placeholder:text-content-muted focus:outline-none focus:border-accent"
            />
            {consoleSearch && (
              <button
                type="button"
                onClick={() => setConsoleSearch('')}
                aria-label="Clear console filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-content-muted hover:text-content-primary"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 overflow-x-auto">
            {CONSOLE_FILTERS.map(({ key, label }) => {
              const count =
                key === 'all' ? counts.total : counts[key as keyof ConsoleCounts];
              const active = consoleFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setConsoleFilter(key)}
                  data-testid={`console-filter-${key}`}
                  className={`px-2 py-0.5 rounded text-xs font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-accent text-accent-fg'
                      : 'text-content-secondary hover:text-content-primary hover:bg-product-hover'
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-80">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {activeMode === 'output' && (
        <div className="bg-product border-b border-stroke-dark px-2.5 py-1.5 flex flex-wrap items-center gap-2 flex-shrink-0">
          <div className="relative flex-1 min-w-[140px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-content-muted absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={outputSearch}
              onChange={(e) => setOutputSearch(e.target.value)}
              placeholder="Filter output logs…"
              aria-label="Filter output logs"
              data-testid="output-search-input"
              className="w-full pl-7 pr-6 py-1 text-xs rounded bg-product-soft border border-stroke-dark text-content-primary placeholder:text-content-muted focus:outline-none focus:border-accent"
            />
            {outputSearch && (
              <button
                type="button"
                onClick={() => setOutputSearch('')}
                aria-label="Clear output filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-content-muted hover:text-content-primary"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <select
            value={outputChannel}
            onChange={(e) => setOutputChannel(e.target.value as 'all' | LogCategory)}
            aria-label="Output channel"
            data-testid="output-channel-select"
            className="px-2 py-1 text-xs rounded bg-product-soft border border-stroke-dark text-content-primary focus:outline-none focus:border-accent"
          >
            {OUTPUT_CHANNELS.map((ch) => (
              <option key={ch.key} value={ch.key}>
                {ch.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Active Panel Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {activeMode === 'validator' && (
          <ValidatorTab
            summary={validation}
            filter={validatorFilter}
            searchQuery={validatorSearch}
            viewMode={problemsViewMode}
            collapseSignal={collapseSignal}
            isValidating={isValidating}
            isReady={isValidationReady}
          />
        )}

        {activeMode === 'console' && (
          <ConsoleTab
            messages={messages}
            filter={consoleFilter}
            searchQuery={consoleSearch}
            showTimestamps={showTimestamps}
            onEvaluate={onEvaluate}
            onClear={onClear}
          />
        )}

        {activeMode === 'output' && (
          <OutputTab channel={outputChannel} searchQuery={outputSearch} />
        )}

        {activeMode === 'preview' && (
          <PreviewRunTab
            html={html}
            css={css}
            javascript={javascript}
            showPreview={showPreviewPane}
            runSignal={previewRunSignal}
            onCountChange={setPreviewCount}
          />
        )}
      </div>
    </div>
  );
};

export default EnhancedConsole;
