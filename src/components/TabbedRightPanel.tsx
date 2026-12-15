import React, { useCallback, useEffect, useState, Suspense, forwardRef, useRef } from 'react';
import { AlertTriangle, Eye, ShieldAlert, Terminal, XCircle } from 'lucide-react';
import PreviewPanel from './PreviewPanel';
import { JSEditorMode } from '../types';
import { MultiFileProject, ProjectType } from '../types/files';
import { ValidationSummary } from '../services/validationService';
import type { PackageResolutionError, ResolvedPackage } from '../services/packageResolver';
import type { ConsoleMessage } from '../types/consoleFeed';
import type { ConsoleCounts } from '../hooks/useConsoleFeed';
import type { ConsoleMode } from './EnhancedConsole';
import { lazyWithRecovery } from '../utils/loadChunk';

// Lazy load heavy components
const EnhancedConsole = lazyWithRecovery(() => import('./EnhancedConsole'), 'The console');

type TabType = 'preview' | 'console';

interface TabbedRightPanelProps {
    /** Console errors, shown on the Console tab status indicators. */
    errorCount: number;
    /** Validation errors, added to the same indicator so problems are visible
     *  without opening the panel. */
    problemCount: number;

    // Preview Panel props
    html: string;
    css: string;
    javascript: string;
    jsEditorMode?: JSEditorMode;
    onConsoleMessage: (message: Omit<ConsoleMessage, 'id' | 'count'>) => void;
    onPreviewReset?: () => void;
    autoRunJS?: boolean;
    previewDelay?: number;

    // Console props
    consoleMessages: ConsoleMessage[];
    consoleCounts: ConsoleCounts;
    onClearConsole: () => void;

    // Validator props
    project: MultiFileProject;
    validation: ValidationSummary;
    isValidating: boolean;
    isValidationReady: boolean;
    onRevalidate: () => void;

    // Package summary props
    resolvedPackages: ResolvedPackage[];
    unresolvedPackages: PackageResolutionError[];

    /** Voice-driven focus request: outer tab plus console sub-tab. */
    panelRequest?: { tab: 'console' | 'validator' | 'preview'; nonce: number } | null;

    // Multi-file project props (plain mode leaves these at their defaults)
    projectType?: ProjectType;
    bundledCode?: string;
    bundledCss?: string;
    importMap?: Record<string, string>;
    isResolvingPackages?: boolean;

    // Custom Injections
    customInjections?: any[];
    onOpenInjectionManager?: () => void;
}

/*
 * The forwarded ref lands on PreviewPanel's imperative handle, which exposes
 * the preview container `<div>`, so the ref type is HTMLDivElement throughout.
 */
const TabbedRightPanel = forwardRef<HTMLDivElement, TabbedRightPanelProps>(({
    errorCount,
    problemCount,
    // Preview props
    html,
    css,
    javascript,
    jsEditorMode = 'javascript',
    onConsoleMessage,
    onPreviewReset,
    autoRunJS = true,
    previewDelay = 300,
    // Console props
    consoleMessages,
    consoleCounts,
    onClearConsole,
    // Validator props
    project,
    validation,
    isValidating,
    isValidationReady,
    onRevalidate,
    // Package summary props
    resolvedPackages,
    unresolvedPackages,
    panelRequest,
    // Multi-file project props
    projectType = 'plain',
    bundledCode = '',
    bundledCss = '',
    importMap = {},
    isResolvingPackages = false,
    customInjections = [],
    onOpenInjectionManager,
}, ref) => {
    const [activeTab, setActiveTab] = useState<TabType>('preview');
    const [consoleMode, setConsoleMode] = useState<ConsoleMode>('validator');
    const [preserveLog, setPreserveLog] = useState(false);

    /*
     * One-shot: consumed once applied. Holding it indefinitely re-applied the
     * last request whenever the console panel remounted, silently dragging the
     * user back to a sub-tab they had since navigated away from.
     */
    const [subTabRequest, setSubTabRequest] = useState<
        { tab: ConsoleMode; nonce: number } | null
    >(null);

    useEffect(() => {
        if (!panelRequest) return;
        setActiveTab(panelRequest.tab === 'preview' ? 'preview' : 'console');
        if (panelRequest.tab !== 'preview') {
            setConsoleMode(panelRequest.tab);
            setSubTabRequest(panelRequest);
        }
    }, [panelRequest]);

    const internalRef = useRef<HTMLDivElement>(null);
    const previewRef = ref || internalRef;

    const evaluatorRef = useRef<((code: string) => boolean) | null>(null);
    const handleRegisterEvaluator = useCallback((fn: ((code: string) => boolean) | null) => {
        evaluatorRef.current = fn;
    }, []);

    const handlePreviewReset = useCallback(() => {
        if (!preserveLog) {
            onPreviewReset?.();
        }
    }, [preserveLog, onPreviewReset]);

    const handleEvaluateExpression = useCallback(
        (code: string) => {
            onConsoleMessage({
                level: 'log',
                origin: 'eval-input',
                args: [{ kind: 'string', value: code }],
                stack: [],
                timestamp: Date.now(),
                groupDepth: 0,
            });
            const dispatched = evaluatorRef.current?.(code) ?? false;
            if (!dispatched) {
                onConsoleMessage({
                    level: 'warn',
                    origin: 'console',
                    args: [
                        {
                            kind: 'string',
                            value: 'Preview iframe is not ready yet — unable to evaluate expression.',
                        },
                    ],
                    stack: [],
                    timestamp: Date.now(),
                    groupDepth: 0,
                });
            }
        },
        [onConsoleMessage],
    );

    const totalErrors = errorCount + problemCount;
    const totalWarnings = consoleCounts.warn + validation.warnings;
    const totalSecurity = validation.security;

    /*
     * The preview stays mounted regardless of which tab is showing so the
     * sandboxed iframe keeps running and feeding the console & REPL live.
     */
    const renderPreview = () => (
        <PreviewPanel
            ref={previewRef}
            html={html}
            css={css}
            javascript={javascript}
            jsEditorMode={jsEditorMode}
            onConsoleMessage={onConsoleMessage}
            onPreviewReset={handlePreviewReset}
            onRegisterEvaluator={handleRegisterEvaluator}
            autoRunJS={autoRunJS}
            previewDelay={previewDelay}
            projectType={projectType}
            bundledCode={bundledCode}
            bundledCss={bundledCss}
            importMap={importMap}
            isResolvingPackages={isResolvingPackages}
            customInjections={customInjections}
        />
    );

    const renderConsole = () => (
        <Suspense
            fallback={
                <div className="bg-product border border-stroke-dark rounded-lg p-4 text-center">
                    <div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                    <p className="text-content-muted text-sm">Loading Workbench...</p>
                </div>
            }
        >
            <div className="h-full min-h-0 flex flex-col">
                <EnhancedConsole
                    messages={consoleMessages}
                    counts={consoleCounts}
                    onClear={onClearConsole}
                    onEvaluate={handleEvaluateExpression}
                    preserveLog={preserveLog}
                    onTogglePreserveLog={() => setPreserveLog((v) => !v)}
                    html={html}
                    css={css}
                    javascript={javascript}
                    project={project}
                    validation={validation}
                    isValidating={isValidating}
                    isValidationReady={isValidationReady}
                    onRevalidate={onRevalidate}
                    resolvedPackages={resolvedPackages}
                    unresolvedPackages={unresolvedPackages}
                    isResolvingPackages={isResolvingPackages}
                    activeMode={consoleMode}
                    onModeChange={setConsoleMode}
                    subTabRequest={subTabRequest}
                    onSubTabRequestHandled={() => setSubTabRequest(null)}
                    className="flex-1"
                />
            </div>
        </Suspense>
    );

    return (
        <div className="flex flex-col h-full bg-surface-base border border-stroke-subtle rounded-lg overflow-hidden">
            {/* Tab Navigation */}
            <div className="flex items-center bg-surface-raised border-b border-stroke-subtle px-2 compact:shrink-0 compact:overflow-x-auto">
                {/* Live Preview Tab (untouched) */}
                <button
                    data-testid="right-tab-preview"
                    onClick={() => setActiveTab('preview')}
                    className={`
              flex items-center gap-2 px-3 py-2 text-sm font-medium transition-colors
              border-b-2 -mb-[1px]
              compact:min-h-[44px] compact:shrink-0 compact:whitespace-nowrap
              ${activeTab === 'preview'
                            ? 'text-content-primary border-accent'
                            : 'text-content-muted border-transparent hover:text-content-primary'
                        }
            `}
                    aria-selected={activeTab === 'preview'}
                    role="tab"
                >
                    <Eye className="w-4 h-4" />
                    <span>Live Preview</span>
                </button>

                {/* Console & Problems Workbench Tab */}
                <button
                    data-testid="right-tab-console"
                    onClick={() => setActiveTab('console')}
                    className={`
              flex items-center gap-2 px-3 py-2 text-sm font-medium transition-colors
              border-b-2 -mb-[1px]
              compact:min-h-[44px] compact:shrink-0 compact:whitespace-nowrap
              ${activeTab === 'console'
                            ? 'text-content-primary border-accent'
                            : 'text-content-muted border-transparent hover:text-content-primary'
                        }
            `}
                    aria-selected={activeTab === 'console'}
                    role="tab"
                >
                    <Terminal className="w-4 h-4" />
                    <span>Console</span>
                    {(totalErrors > 0 || totalWarnings > 0 || totalSecurity > 0) && (
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums">
                            {totalErrors > 0 && (
                                <span
                                    className="inline-flex items-center gap-0.5 text-danger font-semibold"
                                    title={`${totalErrors} error${totalErrors === 1 ? '' : 's'}`}
                                >
                                    <XCircle className="w-3.5 h-3.5" />
                                    {totalErrors > 99 ? '99+' : totalErrors}
                                </span>
                            )}
                            {totalWarnings > 0 && (
                                <span
                                    className="inline-flex items-center gap-0.5 text-warning font-semibold"
                                    title={`${totalWarnings} warning${totalWarnings === 1 ? '' : 's'}`}
                                >
                                    <AlertTriangle className="w-3.5 h-3.5" />
                                    {totalWarnings > 99 ? '99+' : totalWarnings}
                                </span>
                            )}
                            {totalSecurity > 0 && (
                                <span
                                    className="inline-flex items-center gap-0.5 text-danger"
                                    title={`${totalSecurity} security finding${totalSecurity === 1 ? '' : 's'}`}
                                >
                                    <ShieldAlert className="w-3.5 h-3.5" />
                                    {totalSecurity}
                                </span>
                            )}
                        </span>
                    )}
                </button>

                {customInjections.filter((i: any) => i.enabled).length > 0 && (
                    <button
                        onClick={onOpenInjectionManager}
                        className="ml-auto mr-2 px-2 py-1 flex items-center gap-1 text-[10px] uppercase font-bold text-accent bg-accent-subtle border border-accent/30 rounded-md hover:bg-accent/20 transition-colors"
                        title="Manage Custom Injections"
                    >
                        <span>⚡ {customInjections.filter((i: any) => i.enabled).length} Injections</span>
                    </button>
                )}
            </div>

            {/* Tab content: both panes are mounted; the console overlays the preview. */}
            <div className="relative flex-1 min-h-0 overflow-hidden">
                <div className="absolute inset-0" aria-hidden={activeTab !== 'preview'}>
                    {renderPreview()}
                </div>
                {activeTab === 'console' && (
                    <div className="absolute inset-0 z-10 bg-product">{renderConsole()}</div>
                )}
            </div>
        </div>
    );
});

export default React.memo(TabbedRightPanel);
