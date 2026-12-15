import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileJson,
  FileText,
  Info,
  Lightbulb,
  Loader2,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { editorNavigator } from '../../services/editorNavigator';
import {
  FileProblemGroup,
  ProblemsFilter,
  ValidationIssue,
  ValidationSummary,
  filterProblems,
  groupProblemsByFile,
} from '../../services/diagnosticsEngine';

export type ValidatorFilter = ProblemsFilter;
export type ProblemsViewMode = 'tree' | 'list';

interface ValidatorTabProps {
  summary: ValidationSummary;
  filter: ProblemsFilter;
  searchQuery: string;
  viewMode: ProblemsViewMode;
  collapseSignal: { collapsed: boolean; nonce: number };
  isValidating: boolean;
  isReady: boolean;
}

const renderFileIcon = (fileLabel: string) => {
  const lower = fileLabel.toLowerCase();
  if (lower.endsWith('.json')) {
    return <FileJson className="w-3.5 h-3.5 text-amber flex-shrink-0" />;
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return <FileCode2 className="w-3.5 h-3.5 text-accent flex-shrink-0" />;
  }
  if (lower.endsWith('.css') || lower.endsWith('.scss')) {
    return <FileCode2 className="w-3.5 h-3.5 text-teal flex-shrink-0" />;
  }
  if (
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.vue')
  ) {
    return <FileCode2 className="w-3.5 h-3.5 text-amber flex-shrink-0" />;
  }
  return <FileText className="w-3.5 h-3.5 text-content-muted flex-shrink-0" />;
};

const renderSeverityIcon = (issue: ValidationIssue) => {
  if (issue.category === 'security' || issue.source === 'security') {
    return (
      <ShieldAlert
        className={`w-3.5 h-3.5 flex-shrink-0 ${
          issue.severity === 'error' ? 'text-danger' : 'text-warning'
        }`}
      />
    );
  }
  if (issue.severity === 'error') {
    return <XCircle className="w-3.5 h-3.5 text-danger flex-shrink-0" />;
  }
  if (issue.severity === 'warning') {
    return <AlertTriangle className="w-3.5 h-3.5 text-warning flex-shrink-0" />;
  }
  return <Info className="w-3.5 h-3.5 text-teal flex-shrink-0" />;
};

const formatIssueForCopy = (issue: ValidationIssue): string => {
  const cwePart = issue.cwe ? ` [${issue.cwe}]` : '';
  const suggestionPart = issue.suggestion ? `\nFix: ${issue.suggestion}` : '';
  return `${issue.severity.toUpperCase()} ${issue.fileLabel}:${issue.line}:${issue.column} ${issue.rule}${cwePart} — ${issue.message}${suggestionPart}`;
};

interface ProblemRowProps {
  issue: ValidationIssue;
  indented: boolean;
  showFileLabel: boolean;
  expanded: boolean;
  copied: boolean;
  onToggleExpand: () => void;
  onCopy: () => void;
}

const ProblemRow: React.FC<ProblemRowProps> = ({
  issue,
  indented,
  showFileLabel,
  expanded,
  copied,
  onToggleExpand,
  onCopy,
}) => {
  const hasDetails = Boolean(issue.codeSnippet || issue.suggestion);
  const isSecurity = issue.category === 'security' || issue.source === 'security';

  const handleJump = () => {
    void editorNavigator.reveal({
      file: issue.file,
      line: issue.line,
      column: issue.column,
    });
  };

  return (
    <div
      data-testid="validator-row"
      data-severity={issue.severity}
      data-category={issue.category}
      className="border-b border-stroke-dark/60 bg-product"
    >
      <div
        className={`group flex items-start gap-2 pr-2.5 py-1.5 hover:bg-product-hover transition-colors ${
          indented ? 'pl-7' : 'pl-3'
        }`}
      >
        {/* Expand/collapse detail toggle */}
        {hasDetails ? (
          <button
            type="button"
            onClick={onToggleExpand}
            aria-expanded={expanded}
            aria-label={expanded ? 'Hide problem details' : 'Show problem details'}
            className="mt-0.5 p-0.5 rounded text-content-muted hover:text-content-primary flex-shrink-0"
          >
            {expanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
          </button>
        ) : (
          <span className="w-4 flex-shrink-0" />
        )}

        {/* Clickable body jumps directly to exact file, line, and column */}
        <button
          type="button"
          onClick={handleJump}
          title={`${issue.fileLabel}:${issue.line}:${issue.column} — click to open in editor`}
          className="flex-1 min-w-0 text-left flex items-start gap-2"
        >
          <span className="mt-0.5 flex-shrink-0">{renderSeverityIcon(issue)}</span>

          <span className="flex-1 min-w-0">
            <span className="block text-[13px] leading-snug text-content-primary break-words">
              {issue.message}
            </span>

            <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5 text-[11px] font-mono">
              {showFileLabel && (
                <span className="text-content-secondary font-medium">{issue.fileLabel}</span>
              )}
              <span className="text-content-muted">{issue.rule}</span>
              {issue.cwe && (
                <span
                  className={
                    isSecurity && issue.severity === 'error'
                      ? 'text-danger font-medium'
                      : 'text-warning font-medium'
                  }
                >
                  {issue.cwe}
                </span>
              )}
              <span className="text-content-muted tabular-nums">
                [Ln {issue.line}, Col {issue.column}]
              </span>
            </span>
          </span>
        </button>

        {/* Copy single diagnostic */}
        <button
          type="button"
          onClick={onCopy}
          title="Copy diagnostic"
          aria-label="Copy diagnostic"
          className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-content-muted hover:text-content-primary hover:bg-product-active transition-opacity flex-shrink-0"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-success" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Expandable code snippet + actionable remediation */}
      {expanded && hasDetails && (
        <div
          className={`pb-2 pr-3 space-y-1.5 ${indented ? 'pl-14' : 'pl-10'}`}
          data-testid="validator-row-details"
        >
          {issue.codeSnippet && (
            <div className="flex items-start gap-2 px-2 py-1 rounded bg-product-soft border border-stroke-dark font-mono text-[11px] overflow-x-auto">
              <span className="text-content-muted tabular-nums select-none flex-shrink-0">
                {issue.line}
              </span>
              <code className="text-content-primary whitespace-pre">{issue.codeSnippet}</code>
            </div>
          )}

          {issue.suggestion && (
            <div className="flex items-start gap-1.5 text-xs text-content-secondary leading-relaxed">
              <Lightbulb className="w-3.5 h-3.5 text-warning mt-0.5 flex-shrink-0" />
              <span>{issue.suggestion}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const ValidatorTab: React.FC<ValidatorTabProps> = ({
  summary,
  filter,
  searchQuery,
  viewMode,
  collapseSignal,
  isValidating,
  isReady,
}) => {
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(() => new Set());
  const [expandedIssues, setExpandedIssues] = useState<Set<string>>(() => new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const visible = useMemo(
    () => filterProblems(summary.issues, filter, searchQuery),
    [summary.issues, filter, searchQuery],
  );

  const groups: FileProblemGroup[] = useMemo(() => groupProblemsByFile(visible), [visible]);

  useEffect(() => {
    if (collapseSignal.nonce === 0) return;
    if (collapseSignal.collapsed) {
      setCollapsedFiles(new Set(groups.map((g) => g.fileLabel)));
    } else {
      setCollapsedFiles(new Set());
    }
  }, [collapseSignal, groups]);

  const toggleFile = (fileLabel: string) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(fileLabel)) next.delete(fileLabel);
      else next.add(fileLabel);
      return next;
    });
  };

  const toggleIssueDetails = (id: string) => {
    setExpandedIssues((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopyIssue = (issue: ValidationIssue) => {
    void navigator.clipboard?.writeText(formatIssueForCopy(issue));
    setCopiedId(issue.id);
    window.setTimeout(() => {
      setCopiedId((current) => (current === issue.id ? null : current));
    }, 1500);
  };

  if (!isReady && summary.issues.length === 0) {
    return (
      <div className="h-full flex items-center justify-center bg-product text-content-muted text-sm gap-2">
        <Loader2 className="w-4 h-4 animate-spin" />
        Initializing diagnostics…
      </div>
    );
  }

  if (visible.length === 0) {
    return (
      <div
        className="h-full flex flex-col items-center justify-center text-center px-6 bg-product"
        data-testid="validator-list"
      >
        {summary.issues.length === 0 ? (
          <>
            <CheckCircle2 className="w-7 h-7 text-success/80 mb-2" />
            <p className="text-sm font-medium text-content-primary">
              No problems detected in the workspace.
            </p>
            <p className="text-xs text-content-muted mt-1 max-w-sm">
              HTML, CSS, JavaScript/TypeScript, JSON, bundler diagnostics, and security vulnerability checks run automatically as you edit.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-medium text-content-secondary">No matching problems.</p>
            <p className="text-xs text-content-muted mt-1 tabular-nums">
              {summary.issues.length} diagnostic{summary.issues.length === 1 ? '' : 's'} hidden by
              the active filter or search query.
            </p>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      className="h-full overflow-y-auto bg-product text-content-primary"
      data-testid="validator-list"
    >
      {viewMode === 'tree'
        ? groups.map((group) => {
            const isCollapsed = collapsedFiles.has(group.fileLabel);
            return (
              <div key={group.fileLabel} data-testid="validator-file-group">
                <button
                  type="button"
                  onClick={() => toggleFile(group.fileLabel)}
                  aria-expanded={!isCollapsed}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 bg-product-soft/80 hover:bg-product-hover border-b border-stroke-dark text-left transition-colors"
                >
                  {isCollapsed ? (
                    <ChevronRight className="w-3.5 h-3.5 text-content-muted flex-shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-content-muted flex-shrink-0" />
                  )}
                  {renderFileIcon(group.fileLabel)}
                  <span className="font-mono text-xs font-medium text-content-primary truncate">
                    {group.fileLabel}
                  </span>

                  <span className="ml-auto flex items-center gap-2.5 text-[11px] font-mono tabular-nums flex-shrink-0">
                    {group.errors > 0 && (
                      <span className="inline-flex items-center gap-1 text-danger">
                        <XCircle className="w-3 h-3" />
                        {group.errors}
                      </span>
                    )}
                    {group.warnings > 0 && (
                      <span className="inline-flex items-center gap-1 text-warning">
                        <AlertTriangle className="w-3 h-3" />
                        {group.warnings}
                      </span>
                    )}
                    {group.security > 0 && (
                      <span
                        className="inline-flex items-center gap-1 text-danger"
                        title={`${group.security} security finding${group.security === 1 ? '' : 's'}`}
                      >
                        <ShieldAlert className="w-3 h-3" />
                        {group.security}
                      </span>
                    )}
                    {group.issues.length > group.errors + group.warnings && (
                      <span
                        className="inline-flex items-center gap-1 text-teal"
                        title={`${group.issues.length - group.errors - group.warnings} info`}
                      >
                        <Info className="w-3 h-3" />
                        {group.issues.length - group.errors - group.warnings}
                      </span>
                    )}
                  </span>
                </button>

                {!isCollapsed &&
                  group.issues.map((issue) => (
                    <ProblemRow
                      key={issue.id}
                      issue={issue}
                      indented
                      showFileLabel={false}
                      expanded={expandedIssues.has(issue.id)}
                      copied={copiedId === issue.id}
                      onToggleExpand={() => toggleIssueDetails(issue.id)}
                      onCopy={() => handleCopyIssue(issue)}
                    />
                  ))}
              </div>
            );
          })
        : visible.map((issue) => (
            <ProblemRow
              key={issue.id}
              issue={issue}
              indented={false}
              showFileLabel
              expanded={expandedIssues.has(issue.id)}
              copied={copiedId === issue.id}
              onToggleExpand={() => toggleIssueDetails(issue.id)}
              onCopy={() => handleCopyIssue(issue)}
            />
          ))}

      {isValidating && (
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-content-muted border-t border-stroke-dark">
          <Loader2 className="w-3 h-3 animate-spin" />
          Analyzing workspace…
        </div>
      )}
    </div>
  );
};

export default ValidatorTab;
