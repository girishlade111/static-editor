/**
 * Code validation & IDE diagnostics coordinator.
 *
 * Combines three real diagnostic engines into one unified VS Code / Cursor-style
 * Problems stream:
 *   1. Monaco language services (`vscode-css-languageservice`, TypeScript/JS
 *      semantic & syntax workers) for deep type/syntax/CSS property checking.
 *   2. `diagnosticsEngine` for comment-safe HTML structure/a11y, CSS syntax,
 *      JS/TS bug detection, OWASP/CWE security vulnerability scanning, JSON
 *      parsing, and Next.js dependency security advisories across ALL project
 *      files (including files not currently open in an editor tab).
 *   3. Client-side bundler diagnostics (`esbuild-wasm`, Vue SFC, package resolver).
 *
 * Custom + security diagnostics are also mirrored back into Monaco editor models
 * via `setModelMarkers`, so red/yellow squigglies and hover tooltips in the
 * editor always match the Problems panel 1:1.
 */
import {
  FileLanguage,
  MultiFileProject,
  PLAIN_JS_PATH,
} from '../types/files';
import {
  EMPTY_SUMMARY,
  IssueCategory,
  IssueSeverity,
  IssueSource,
  ValidationIssue,
  ValidationSummary,
  analyzeProjectStatic,
  bundleErrorsToIssues,
  editorKeyForProjectFile,
  extractCodeLine,
  scanHtmlTags,
  summarize,
  validateCssCustomRules,
  validateHtmlAttributes,
  validateHtmlStructure,
  validateJsCustomRules,
} from './diagnosticsEngine';
import type { BundleError } from './bundlerService';
import { outputLogService } from './logging/outputLogService';

export type {
  IssueCategory,
  IssueSeverity,
  IssueSource,
  ValidationIssue,
  ValidationSummary,
};
export {
  EMPTY_SUMMARY,
  scanHtmlTags,
  summarize,
  validateCssCustomRules,
  validateHtmlAttributes,
  validateHtmlStructure,
  validateJsCustomRules,
};

/* ────────────────────────────────────────────────────────────────────────── */
/* Minimal structural Monaco types                                           */
/* ────────────────────────────────────────────────────────────────────────── */

interface MonacoMarker {
  severity: number;
  message: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber?: number;
  endColumn?: number;
  code?: string | number | { value: string | number };
  source?: string;
  owner?: string;
}

interface MonacoModel {
  uri: { toString: () => string; path?: string };
  getLanguageId: () => string;
  getValue: () => string;
  setValue: (value: string) => void;
  getLineCount?: () => number;
  getLineMaxColumn?: (line: number) => number;
  isDisposed?: () => boolean;
  dispose: () => void;
}

interface MonacoUri {
  parse: (value: string) => { toString: () => string };
}

export interface MonacoApi {
  editor: {
    getModels: () => MonacoModel[];
    getModel: (uri: unknown) => MonacoModel | null;
    createModel: (value: string, language?: string, uri?: unknown) => MonacoModel;
    getModelMarkers: (filter: { resource?: unknown; owner?: string }) => MonacoMarker[];
    setModelMarkers?: (model: MonacoModel, owner: string, markers: MonacoMarker[]) => void;
    onDidChangeMarkers?: (listener: (resources: unknown[]) => void) => { dispose: () => void };
  };
  Uri: MonacoUri;
  MarkerSeverity: { Error: number; Warning: number; Info: number; Hint: number };
  languages: {
    typescript?: {
      javascriptDefaults: TypeScriptDefaults;
      typescriptDefaults: TypeScriptDefaults;
      JsxEmit: Record<string, number>;
      ScriptTarget: Record<string, number>;
    };
    css?: { cssDefaults: { setOptions: (options: unknown) => void } };
    html?: { htmlDefaults: { setOptions: (options: unknown) => void } };
  };
}

interface TypeScriptDefaults {
  setDiagnosticsOptions: (options: unknown) => void;
  setCompilerOptions: (options: unknown) => void;
  getCompilerOptions?: () => Record<string, unknown>;
}

/* ────────────────────────────────────────────────────────────────────────── */
/* Service                                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

/** Dedicated URI scheme so validation-only models never collide with editor models. */
const VALIDATION_SCHEME = 'gbvalidate';

/** Marker owner used when pushing custom/security diagnostics into Monaco. */
const CUSTOM_MARKER_OWNER = 'static-editor-diagnostics';

const SCRIPT_LANGUAGES = new Set(['javascript', 'typescript', 'javascriptreact', 'typescriptreact']);

const sourceForLanguage = (language: string): IssueSource => {
  if (language === 'html') return 'html';
  if (language === 'css' || language === 'scss' || language === 'less') return 'css';
  if (language === 'json') return 'json';
  return 'js';
};

/** Formats a marker code the way VS Code labels rules. */
const formatRule = (marker: MonacoMarker, language: string): string => {
  const rawCode =
    typeof marker.code === 'object' && marker.code !== null ? marker.code.value : marker.code;
  const owner =
    marker.source || (language === 'html' ? 'html' : language === 'css' ? 'css' : language === 'json' ? 'json' : 'ts');
  return rawCode !== undefined && rawCode !== null && rawCode !== ''
    ? `${owner}(${rawCode})`
    : owner;
};

const categoryForMarker = (marker: MonacoMarker, severity: IssueSeverity): IssueCategory => {
  const rawCode =
    typeof marker.code === 'object' && marker.code !== null ? String(marker.code.value) : String(marker.code ?? '');
  if (severity === 'error') {
    if (/^(1\d{3}|css-)/.test(rawCode) || /expected|unterminated|unexpected/i.test(marker.message)) {
      return 'syntax';
    }
    return 'bug';
  }
  if (/unused|declared but|never read/i.test(marker.message)) return 'quality';
  return 'bug';
};

class ValidationService {
  private monaco: MonacoApi | null = null;
  /** Validation-only models, keyed by editor key. */
  private readonly models = new Map<string, MonacoModel>();
  private configured = false;
  /** Metadata for each model currently under Monaco marker observation. */
  private targets: { model: MonacoModel; key: string; label: string; language: string }[] = [];
  /** Latest computed summary, republished whenever markers or files change. */
  private summary: ValidationSummary = EMPTY_SUMMARY;
  private readonly subscribers = new Set<(summary: ValidationSummary) => void>();
  private markerListenerAttached = false;
  /** Static + security + build issues from `diagnosticsEngine`. */
  private staticIssues: ValidationIssue[] = [];
  /** Guards against re-entrant `onDidChangeMarkers` callbacks when we push our own markers. */
  private isPushingCustomMarkers = false;
  /** Tracks last logged summary fingerprint to keep Output channel clean. */
  private lastLoggedFingerprint = '';

  public setMonaco(monaco: MonacoApi): void {
    if (this.monaco === monaco) return;
    this.monaco = monaco;
    this.configure();
  }

  public isReady(): boolean {
    return true;
  }

  public hasMonaco(): boolean {
    return this.monaco !== null;
  }

  private configure(): void {
    const monaco = this.monaco;
    if (!monaco || this.configured) return;

    const typescript = monaco.languages.typescript;
    if (typescript) {
      const baseCompilerOptions = {
        allowJs: true,
        checkJs: true,
        allowNonTsExtensions: true,
        jsx: typescript.JsxEmit?.ReactJSX ?? 4,
        target: typescript.ScriptTarget?.ES2020 ?? 7,
        moduleResolution: 2,
        noUnusedLocals: true,
        noUnusedParameters: true,
        moduleDetection: 3,
      };

      // Plain JS files use non-strict null checks to avoid noisy false positives on DOM queries
      // like `document.getElementById('x').value`, while still catching real syntax errors,
      // undefined identifiers (TS2304), unused variables, and type mismatches.
      typescript.javascriptDefaults.setCompilerOptions({
        ...baseCompilerOptions,
        strictNullChecks: false,
      });
      typescript.javascriptDefaults.setDiagnosticsOptions({
        noSemanticValidation: false,
        noSyntaxValidation: false,
        // Ignore bare CDN import resolution & DOM HTMLElement property casts in plain JS
        diagnosticCodesToIgnore: [2307, 2792, 6142, 7016, 2339],
      });

      typescript.typescriptDefaults.setCompilerOptions({
        ...baseCompilerOptions,
        strictNullChecks: true,
      });
      typescript.typescriptDefaults.setDiagnosticsOptions({
        noSemanticValidation: false,
        noSyntaxValidation: false,
        diagnosticCodesToIgnore: [2307, 2792, 6142, 7016],
      });
    }

    monaco.languages.css?.cssDefaults.setOptions({
      validate: true,
      lint: {
        duplicateProperties: 'warning',
        unknownProperties: 'warning',
        unknownVendorSpecificProperties: 'ignore',
        emptyRules: 'warning',
        importStatement: 'ignore',
        zeroUnits: 'ignore',
      },
    });

    monaco.languages.html?.htmlDefaults.setOptions({
      format: { wrapLineLength: 120 },
      suggest: {},
    });

    this.configured = true;
  }

  private syncModel(key: string, content: string, language: string): MonacoModel | null {
    const monaco = this.monaco;
    if (!monaco) return null;

    const existing = this.models.get(key);
    if (existing && !existing.isDisposed?.()) {
      if (existing.getValue() !== content) existing.setValue(content);
      return existing;
    }

    const uri = monaco.Uri.parse(`${VALIDATION_SCHEME}://validate/${key}`);
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(content, language, uri);
    if (model.getValue() !== content) model.setValue(content);
    this.models.set(key, model);
    return model;
  }

  private markersToIssues(
    model: MonacoModel,
    file: string,
    fileLabel: string,
    language: string,
  ): ValidationIssue[] {
    const monaco = this.monaco;
    if (!monaco || model.isDisposed?.()) return [];

    const severityMap = monaco.MarkerSeverity;
    const markers = monaco.editor
      .getModelMarkers({ resource: model.uri })
      .filter((marker) => marker.owner !== CUSTOM_MARKER_OWNER);

    const content = model.getValue();

    return markers.map((marker, index) => {
      const severity: IssueSeverity =
        marker.severity === severityMap.Error
          ? 'error'
          : marker.severity === severityMap.Warning
            ? 'warning'
            : 'info';

      return {
        id: `marker-${file}-${index}-${marker.startLineNumber}-${marker.startColumn}`,
        file,
        fileLabel,
        line: marker.startLineNumber,
        column: marker.startColumn,
        endLine: marker.endLineNumber,
        endColumn: marker.endColumn,
        severity,
        rule: formatRule(marker, language),
        message: marker.message,
        source: sourceForLanguage(language),
        category: categoryForMarker(marker, severity),
        codeSnippet: extractCodeLine(content, marker.startLineNumber),
      };
    });
  }

  /**
   * Mirrors custom + security + build issues back onto visible Monaco editor
   * models so users see real squiggly underlines and hover explanations in code.
   */
  private pushCustomMarkersToEditors(project: MultiFileProject, issues: ValidationIssue[]): void {
    const monaco = this.monaco;
    if (!monaco?.editor.setModelMarkers) return;

    const severityMap = monaco.MarkerSeverity;
    const isPlain = project.projectType === 'plain';

    // Group issues by editor key
    const byKey = new Map<string, ValidationIssue[]>();
    for (const issue of issues) {
      const bucket = byKey.get(issue.file) ?? [];
      bucket.push(issue);
      byKey.set(issue.file, bucket);
    }

    this.isPushingCustomMarkers = true;
    try {
      for (const model of monaco.editor.getModels()) {
        if (model.isDisposed?.()) continue;
        if (model.uri.toString().startsWith(`${VALIDATION_SCHEME}://`)) continue;

        const lang = model.getLanguageId();
        const uriPath = decodeURIComponent(model.uri.path ?? '').replace(/^\//, '');

        let editorKey: string | null = null;
        if (isPlain) {
          if (lang === 'html') editorKey = 'html';
          else if (lang === 'css') editorKey = 'css';
          else if (SCRIPT_LANGUAGES.has(lang)) editorKey = 'javascript';
        } else {
          const matched = project.files.find((f) => f.path === uriPath);
          if (matched) editorKey = matched.path;
        }

        if (!editorKey) continue;
        const fileIssues = byKey.get(editorKey) ?? [];
        const lineCount = model.getLineCount?.() ?? Number.MAX_SAFE_INTEGER;

        const monacoMarkers: MonacoMarker[] = fileIssues.map((issue) => {
          const safeLine = Math.min(Math.max(1, issue.line), Math.max(1, lineCount));
          const maxCol = model.getLineMaxColumn?.(safeLine) ?? issue.column + 12;
          const startCol = Math.min(Math.max(1, issue.column), Math.max(1, maxCol));
          const endCol = Math.min(Math.max(startCol + 1, issue.endColumn ?? maxCol), Math.max(startCol + 1, maxCol));
          const prefix = issue.cwe ? `[${issue.cwe}] ` : '';
          const tip = issue.suggestion ? `\nFix: ${issue.suggestion}` : '';

          return {
            severity:
              issue.severity === 'error'
                ? severityMap.Error
                : issue.severity === 'warning'
                  ? severityMap.Warning
                  : severityMap.Info,
            message: `${prefix}${issue.message}${tip}`,
            startLineNumber: safeLine,
            startColumn: startCol,
            endLineNumber: safeLine,
            endColumn: endCol,
            code: issue.rule,
            source: issue.category === 'security' ? 'security' : issue.source,
          };
        });

        monaco.editor.setModelMarkers(model, CUSTOM_MARKER_OWNER, monacoMarkers);
      }
    } finally {
      this.isPushingCustomMarkers = false;
    }
  }

  public subscribe(listener: (summary: ValidationSummary) => void): () => void {
    this.subscribers.add(listener);
    listener(this.summary);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private publish(): void {
    const markerIssues: ValidationIssue[] = [];
    for (const target of this.targets) {
      markerIssues.push(
        ...this.markersToIssues(target.model, target.key, target.label, target.language),
      );
    }

    this.summary = summarize([...markerIssues, ...this.staticIssues]);
    this.subscribers.forEach((listener) => listener(this.summary));

    const fingerprint = `${this.summary.errors}:${this.summary.warnings}:${this.summary.security}:${this.summary.infos}`;
    if (fingerprint !== this.lastLoggedFingerprint) {
      this.lastLoggedFingerprint = fingerprint;
      if (this.summary.issues.length === 0) {
        outputLogService.appendLog('runtime', 'success', 'Diagnostics clean — 0 problems detected.');
      } else {
        const parts: string[] = [];
        if (this.summary.errors > 0) parts.push(`${this.summary.errors} error${this.summary.errors === 1 ? '' : 's'}`);
        if (this.summary.warnings > 0) parts.push(`${this.summary.warnings} warning${this.summary.warnings === 1 ? '' : 's'}`);
        if (this.summary.security > 0) parts.push(`${this.summary.security} security finding${this.summary.security === 1 ? '' : 's'}`);
        if (this.summary.infos > 0) parts.push(`${this.summary.infos} info`);
        outputLogService.appendLog(
          'runtime',
          this.summary.errors > 0 ? 'error' : 'warn',
          `Diagnostics updated: ${parts.join(', ')}.`,
        );
      }
    }
  }

  private attachMarkerListener(): void {
    const monaco = this.monaco;
    if (!monaco || this.markerListenerAttached) return;
    if (!monaco.editor.onDidChangeMarkers) return;

    monaco.editor.onDidChangeMarkers(() => {
      if (this.isPushingCustomMarkers) return;
      this.publish();
    });
    this.markerListenerAttached = true;
  }

  /**
   * Runs all static + security + build diagnostics across every file in the
   * project, syncs Monaco validation models, pushes squiggly markers onto open
   * editors, and publishes the unified summary.
   */
  public syncProject(project: MultiFileProject, buildErrors: BundleError[] = []): void {
    const staticIssues = [
      ...analyzeProjectStatic(project),
      ...bundleErrorsToIssues(buildErrors, project),
    ];

    const monaco = this.monaco;
    if (!monaco) {
      this.targets = [];
      this.staticIssues = staticIssues;
      this.publish();
      return;
    }

    this.attachMarkerListener();

    const isPlain = project.projectType === 'plain';
    const targets: typeof this.targets = [];

    for (const projectFile of project.files) {
      const language = monacoLanguageForValidation(projectFile.language);
      if (language === 'html' || language === 'css') {
        const key = editorKeyForProjectFile(project, projectFile.path);
        const model = this.syncModel(key, projectFile.content, language);
        if (model) targets.push({ model, key, label: projectFile.path, language });
      }
    }

    // Read TypeScript/JavaScript language-service markers from open script models
    for (const model of monaco.editor.getModels()) {
      if (model.isDisposed?.()) continue;
      const language = model.getLanguageId();
      if (!SCRIPT_LANGUAGES.has(language)) continue;
      if (model.uri.toString().startsWith(`${VALIDATION_SCHEME}://`)) continue;

      const path = decodeURIComponent(model.uri.path ?? '').replace(/^\//, '');
      const projectFile = project.files.find((file) => file.path === path);

      const key = projectFile
        ? editorKeyForProjectFile(project, projectFile.path)
        : isPlain
          ? 'javascript'
          : path;
      const label = projectFile?.path ?? (isPlain ? PLAIN_JS_PATH : path || 'script');
      targets.push({ model, key, label, language });
    }

    this.targets = targets;
    this.staticIssues = staticIssues;
    this.pushCustomMarkersToEditors(project, staticIssues);
    this.publish();
  }

  public dispose(): void {
    for (const model of this.models.values()) {
      if (!model.isDisposed?.()) model.dispose();
    }
    this.models.clear();
    this.targets = [];
  }
}

const monacoLanguageForValidation = (language: FileLanguage): string => {
  switch (language) {
    case 'html':
      return 'html';
    case 'css':
      return 'css';
    case 'javascript':
      return 'javascript';
    case 'jsx':
      return 'javascriptreact';
    case 'typescript':
      return 'typescript';
    case 'tsx':
      return 'typescriptreact';
    case 'json':
      return 'json';
    default:
      return 'plaintext';
  }
};

export const validationService = new ValidationService();
