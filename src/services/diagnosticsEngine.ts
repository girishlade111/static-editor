/**
 * Real-time static analysis, bug detection, and security vulnerability engine
 * for HTML, CSS, JavaScript/TypeScript/JSX/TSX, JSON, and build diagnostics.
 *
 * Pure TypeScript with zero DOM or Monaco dependencies so every rule is fast,
 * deterministic, comment/string-safe, and unit-tested directly under Node.
 */

import {
  FileLanguage,
  MultiFileProject,
  PLAIN_CSS_PATH,
  PLAIN_HTML_PATH,
  PLAIN_JS_PATH,
} from '../types/files';
import { auditNextJsSecurity } from './security/nextjsSecurityAudit';
import type { BundleError } from './bundlerService';

export type IssueSeverity = 'error' | 'warning' | 'info';

/** Which subsystem produced an issue. */
export type IssueSource = 'html' | 'css' | 'js' | 'json' | 'build' | 'security';

/** Semantic problem category used for VS Code / Cursor-style filtering. */
export type IssueCategory = 'syntax' | 'bug' | 'security' | 'a11y' | 'quality' | 'build';

export interface ValidationIssue {
  /** Stable within a run; used as a React key. */
  id: string;
  /** Editor key to navigate to: `html` | `css` | `javascript`, or a file path. */
  file: string;
  /** Display name, e.g. `index.html` or `src/App.jsx`. */
  fileLabel: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  severity: IssueSeverity;
  /** Rule identifier, VS Code style: `css(unknown-properties)`, `ts(2304)`, `sec(no-eval)`. */
  rule: string;
  message: string;
  source: IssueSource;
  category: IssueCategory;
  /** Actionable remediation guidance shown when expanding the diagnostic. */
  suggestion?: string;
  /** Standard CWE identifier for security vulnerabilities (e.g. CWE-79). */
  cwe?: string;
  /** Exact offending source line for inline context preview. */
  codeSnippet?: string;
}

export interface ValidationSummary {
  issues: ValidationIssue[];
  errors: number;
  warnings: number;
  infos: number;
  security: number;
}

export const EMPTY_SUMMARY: ValidationSummary = {
  issues: [],
  errors: 0,
  warnings: 0,
  infos: 0,
  security: 0,
};

/* ────────────────────────────────────────────────────────────────────────── */
/* Shared Position & Lexical Utilities                                        */
/* ────────────────────────────────────────────────────────────────────────── */

/** Converts a 0-based character offset into a 1-based line/column pair. */
export const offsetToPosition = (text: string, offset: number): { line: number; column: number } => {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < clamped; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastBreak = i;
    }
  }
  return { line, column: clamped - lastBreak };
};

/** Returns the trimmed source line (1-based) for inline problem context. */
export const extractCodeLine = (text: string, line: number): string => {
  if (line < 1) return '';
  const lines = text.split('\n');
  const raw = lines[line - 1] ?? '';
  return raw.trim().slice(0, 160);
};

/** Replaces every non-newline character with a space so offsets stay exact. */
const blankPreserveLines = (segment: string): string => segment.replace(/[^\n]/g, ' ');

/**
 * Masks comments (and optionally string/template/regex literals) in JS/TS/JSX
 * source with spaces while preserving exact character offsets and newlines.
 */
export const maskJsSource = (
  source: string,
  options: { maskStrings?: boolean } = {},
): string => {
  const { maskStrings = true } = options;
  const out = source.split('');
  const len = source.length;
  let i = 0;

  const blankChar = (idx: number) => {
    if (out[idx] !== '\n') out[idx] = ' ';
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single-line comment
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') {
        blankChar(i);
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      blankChar(i);
      blankChar(i + 1);
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        blankChar(i);
        i += 1;
      }
      if (i < len) {
        blankChar(i);
        blankChar(i + 1);
        i += 2;
      }
      continue;
    }

    // Single or double quoted string
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      if (maskStrings) blankChar(i);
      i += 1;
      while (i < len && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\' && i + 1 < len) {
          if (maskStrings) {
            blankChar(i);
            blankChar(i + 1);
          }
          i += 2;
          continue;
        }
        if (maskStrings) blankChar(i);
        i += 1;
      }
      if (i < len && source[i] === quote) {
        if (maskStrings) blankChar(i);
        i += 1;
      }
      continue;
    }

    // Template literal: mask static text, keep `${ ... }` expressions visible
    if (ch === '`') {
      if (maskStrings) blankChar(i);
      i += 1;
      while (i < len && source[i] !== '`') {
        if (source[i] === '\\' && i + 1 < len) {
          if (maskStrings) {
            blankChar(i);
            blankChar(i + 1);
          }
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          // Leave `${ ... }` unmasked up to its matching `}`
          let braceDepth = 1;
          i += 2;
          while (i < len && braceDepth > 0) {
            if (source[i] === '{') braceDepth += 1;
            else if (source[i] === '}') braceDepth -= 1;
            else if (source[i] === '\'' || source[i] === '"') {
              const innerQ = source[i];
              if (maskStrings) blankChar(i);
              i += 1;
              while (i < len && source[i] !== innerQ && source[i] !== '\n') {
                if (source[i] === '\\' && i + 1 < len) {
                  if (maskStrings) {
                    blankChar(i);
                    blankChar(i + 1);
                  }
                  i += 2;
                  continue;
                }
                if (maskStrings) blankChar(i);
                i += 1;
              }
              if (i < len && source[i] === innerQ) {
                if (maskStrings) blankChar(i);
                i += 1;
              }
              continue;
            }
            i += 1;
          }
          continue;
        }
        if (maskStrings) blankChar(i);
        i += 1;
      }
      if (i < len && source[i] === '`') {
        if (maskStrings) blankChar(i);
        i += 1;
      }
      continue;
    }

    i += 1;
  }

  return out.join('');
};

/** Masks CSS block comments while preserving exact offsets and newlines. */
export const maskCssComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, blankPreserveLines);

/* ────────────────────────────────────────────────────────────────────────── */
/* HTML Structure, Attributes, Accessibility & Security                       */
/* ────────────────────────────────────────────────────────────────────────── */

export interface ScannedTag {
  name: string;
  attributes: Map<string, string | null>;
  duplicateAttributes: string[];
  offset: number;
  endOffset: number;
}

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
  // Common SVG void/leaf shapes that authors often omit closing tags for or self-close
  'path', 'circle', 'ellipse', 'line', 'rect', 'polygon', 'polyline', 'use', 'stop',
]);

const OPTIONAL_END_TAG = new Set([
  'p', 'li', 'dt', 'dd', 'option', 'optgroup', 'thead', 'tbody', 'tfoot',
  'tr', 'td', 'th', 'rt', 'rp', 'colgroup', 'caption', 'html', 'head', 'body',
]);

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title']);

const INLINE_EVENT_ATTR = /^on(abort|blur|change|click|contextmenu|copy|cut|dblclick|drag|drop|error|focus|input|invalid|keydown|keypress|keyup|load|mousedown|mouseenter|mouseleave|mousemove|mouseout|mouseover|mouseup|paste|reset|resize|scroll|select|submit|touchstart|touchend|wheel|animationstart|transitionend|pointerdown|pointerup)$/;

export const scanHtmlTags = (html: string): ScannedTag[] => {
  const tags: ScannedTag[] = [];
  let source = html.replace(/<!--[\s\S]*?-->/g, blankPreserveLines);
  for (const element of RAW_TEXT_ELEMENTS) {
    source = source.replace(
      new RegExp(`(<${element}\\b[^>]*>)([\\s\\S]*?)(</${element}\\s*>)`, 'gi'),
      (_full, open: string, body: string, close: string) =>
        open + blankPreserveLines(body) + close,
    );
  }

  const tagPattern = /<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(source)) !== null) {
    const attributes = new Map<string, string | null>();
    const duplicateAttributes: string[] = [];
    const attrPattern = /([a-zA-Z_:@#][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrPattern.exec(match[2])) !== null) {
      const attrName = attrMatch[1].toLowerCase();
      if (attrName === '/') continue;
      if (attributes.has(attrName)) {
        duplicateAttributes.push(attrName);
      }
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? null;
      attributes.set(attrName, value);
    }
    tags.push({
      name: match[1].toLowerCase(),
      attributes,
      duplicateAttributes,
      offset: match.index,
      endOffset: match.index + match[0].length,
    });
  }

  return tags;
};

export const validateHtmlStructure = (
  html: string,
  file: string,
  fileLabel: string,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  let source = html.replace(/<!--[\s\S]*?-->/g, blankPreserveLines);

  // Detect unclosed raw-text elements (e.g. `<script>` with no `</script>`)
  for (const element of RAW_TEXT_ELEMENTS) {
    const closedPattern = new RegExp(`(<${element}\\b[^>]*>)([\\s\\S]*?)(</${element}\\s*>)`, 'gi');
    source = source.replace(
      closedPattern,
      (_full, open: string, body: string, close: string) =>
        open + blankPreserveLines(body) + close,
    );
  }

  const stack: { name: string; offset: number }[] = [];
  const tagPattern = /<(\/)?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/)?>/g;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = tagPattern.exec(source)) !== null) {
    const isClosing = Boolean(match[1]);
    const name = match[2].toLowerCase();
    const isSelfClosing = Boolean(match[4]);
    const offset = match.index;
    index += 1;

    if (VOID_ELEMENTS.has(name) && !isClosing) continue;
    if (isSelfClosing) continue;

    if (!isClosing) {
      stack.push({ name, offset });
      continue;
    }

    if (VOID_ELEMENTS.has(name) && isClosing) {
      // Allow explicit closing tags on SVG shapes like `</polyline>` when opened earlier
      const svgOpen = stack.map((e) => e.name).lastIndexOf(name);
      if (svgOpen !== -1) {
        stack.length = svgOpen;
      }
      continue;
    }

    const openIndex = stack.map((entry) => entry.name).lastIndexOf(name);

    if (openIndex === -1) {
      const { line, column } = offsetToPosition(html, offset);
      issues.push({
        id: `html-stray-${file}-${index}`,
        file,
        fileLabel,
        line,
        column,
        severity: 'error',
        rule: 'html(unexpected-closing-tag)',
        message: `Unexpected closing tag </${name}> — no matching opening tag.`,
        source: 'html',
        category: 'syntax',
        suggestion: `Remove the stray </${name}> tag or add a matching <${name}> opening tag.`,
        codeSnippet: extractCodeLine(html, line),
      });
      continue;
    }

    for (let depth = stack.length - 1; depth > openIndex; depth -= 1) {
      const orphan = stack[depth];
      if (OPTIONAL_END_TAG.has(orphan.name)) continue;
      const { line, column } = offsetToPosition(html, orphan.offset);
      issues.push({
        id: `html-nesting-${file}-${orphan.offset}`,
        file,
        fileLabel,
        line,
        column,
        severity: 'error',
        rule: 'html(invalid-nesting)',
        message: `<${orphan.name}> is not closed before </${name}>.`,
        source: 'html',
        category: 'syntax',
        suggestion: `Close <${orphan.name}> with </${orphan.name}> before closing </${name}>.`,
        codeSnippet: extractCodeLine(html, line),
      });
    }

    stack.length = openIndex;
  }

  for (const orphan of stack) {
    if (OPTIONAL_END_TAG.has(orphan.name)) continue;
    const { line, column } = offsetToPosition(html, orphan.offset);
    issues.push({
      id: `html-unclosed-${file}-${orphan.offset}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'html(unclosed-tag)',
      message: `Unclosed tag <${orphan.name}>.`,
      source: 'html',
      category: 'syntax',
      suggestion: `Add a matching </${orphan.name}> closing tag.`,
      codeSnippet: extractCodeLine(html, line),
    });
  }

  return issues;
};

export const validateHtmlAttributes = (
  html: string,
  file: string,
  fileLabel: string,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  const tags = scanHtmlTags(html);
  const seenIds = new Map<string, number>();

  tags.forEach((tag, index) => {
    const { line, column } = offsetToPosition(html, tag.offset);
    const snippet = extractCodeLine(html, line);

    // Duplicate attributes on the same element
    for (const dupAttr of tag.duplicateAttributes) {
      issues.push({
        id: `html-dup-attr-${file}-${index}-${dupAttr}`,
        file,
        fileLabel,
        line,
        column,
        severity: 'error',
        rule: 'html(duplicate-attribute)',
        message: `Duplicate attribute "${dupAttr}" on <${tag.name}>.`,
        source: 'html',
        category: 'bug',
        suggestion: `Keep only one "${dupAttr}" attribute on <${tag.name}>.`,
        codeSnippet: snippet,
      });
    }

    // Accessibility & required attributes
    if (tag.name === 'img' && !tag.attributes.has('alt')) {
      issues.push({
        id: `attr-${file}-${index}-a11y(img-alt)`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'a11y(img-alt)',
        message: '`<img>` is missing an `alt` attribute. Use alt="" for decorative images.',
        source: 'html',
        category: 'a11y',
        suggestion: 'Add a descriptive alt="..." attribute for screen readers and fallback text.',
        codeSnippet: snippet,
      });
    }

    if (tag.name === 'a' && !tag.attributes.has('href') && !tag.attributes.has('name')) {
      issues.push({
        id: `attr-${file}-${index}-html(required-attribute)`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'html(required-attribute)',
        message: '`<a>` is missing an `href` attribute, so it is not keyboard-focusable as a link.',
        source: 'html',
        category: 'a11y',
        suggestion: 'Add an href="..." URL, or use a <button type="button"> for actions.',
        codeSnippet: snippet,
      });
    }

    if (tag.name === 'iframe' && !tag.attributes.has('title')) {
      issues.push({
        id: `attr-${file}-${index}-a11y(iframe-title)`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'a11y(iframe-title)',
        message: '`<iframe>` is missing a `title` attribute describing its content.',
        source: 'html',
        category: 'a11y',
        suggestion: 'Add title="Description of embedded content" to the <iframe>.',
        codeSnippet: snippet,
      });
    }

    if (tag.name === 'html' && !tag.attributes.has('lang')) {
      issues.push({
        id: `attr-${file}-${index}-a11y(html-lang)`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'a11y(html-lang)',
        message: '`<html>` is missing a `lang` attribute.',
        source: 'html',
        category: 'a11y',
        suggestion: 'Set <html lang="en"> (or the appropriate BCP-47 language code).',
        codeSnippet: snippet,
      });
    }

    if (tag.name === 'label' && !tag.attributes.has('for')) {
      issues.push({
        id: `attr-${file}-${index}-a11y(label-for)`,
        file,
        fileLabel,
        line,
        column,
        severity: 'info',
        rule: 'a11y(label-for)',
        message: '`<label>` has no `for` attribute; associate it with a form control.',
        source: 'html',
        category: 'a11y',
        suggestion: 'Add for="inputId" matching the target input element id.',
        codeSnippet: snippet,
      });
    }

    if (tag.name === 'marquee' || tag.name === 'font' || tag.name === 'center') {
      issues.push({
        id: `attr-${file}-${index}-html(deprecated-tag)`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'html(deprecated-tag)',
        message: `\`<${tag.name}>\` is deprecated and should not be used.`,
        source: 'html',
        category: 'quality',
        suggestion: 'Replace deprecated presentational HTML tags with modern CSS rules.',
        codeSnippet: snippet,
      });
    }

    // Duplicate ids
    const id = tag.attributes.get('id');
    if (id) {
      const previous = seenIds.get(id);
      if (previous !== undefined) {
        issues.push({
          id: `dupe-id-${file}-${index}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'error',
          rule: 'html(duplicate-id)',
          message: `Duplicate id "${id}" — already used on line ${previous}.`,
          source: 'html',
          category: 'bug',
          suggestion: 'Ensure every id attribute is unique within the document, or use a class instead.',
          codeSnippet: snippet,
        });
      } else {
        seenIds.set(id, line);
      }
    }

    // ── HTML Security Vulnerability Checks ──
    for (const [attrName, attrValue] of tag.attributes.entries()) {
      const rawVal = (attrValue ?? '').trim();

      // javascript: URLs (XSS)
      if ((attrName === 'href' || attrName === 'src' || attrName === 'action' || attrName === 'formaction') &&
          /^javascript\s*:/i.test(rawVal)) {
        issues.push({
          id: `sec-js-url-${file}-${index}-${attrName}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'error',
          rule: 'sec(no-javascript-url)',
          message: `Dangerous \`javascript:\` URL in \`${attrName}\` attribute on <${tag.name}>.`,
          source: 'security',
          category: 'security',
          cwe: 'CWE-79',
          suggestion: 'Use a safe URL (https:// or #) and attach click behavior via addEventListener in JS.',
          codeSnippet: snippet,
        });
      }

      // Inline event handlers (XSS / CSP violation)
      if (INLINE_EVENT_ATTR.test(attrName)) {
        issues.push({
          id: `sec-inline-evt-${file}-${index}-${attrName}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'warning',
          rule: 'sec(no-inline-event-handler)',
          message: `Inline event handler \`${attrName}\` on <${tag.name}> increases XSS risk and breaks strict CSP.`,
          source: 'security',
          category: 'security',
          cwe: 'CWE-79',
          suggestion: `Move the handler to JavaScript using element.addEventListener('${attrName.slice(2)}', ...).`,
          codeSnippet: snippet,
        });
      }

      // Mixed-content / insecure HTTP scripts, iframes, stylesheets
      if ((tag.name === 'script' || tag.name === 'iframe' || tag.name === 'link') &&
          (attrName === 'src' || attrName === 'href') &&
          /^http:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(rawVal)) {
        issues.push({
          id: `sec-http-${file}-${index}-${attrName}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'warning',
          rule: 'sec(insecure-http-resource)',
          message: `Insecure HTTP resource loaded in <${tag.name} ${attrName}="${rawVal}">.`,
          source: 'security',
          category: 'security',
          cwe: 'CWE-319',
          suggestion: 'Upgrade the external resource URL to HTTPS to prevent MITM tampering.',
          codeSnippet: snippet,
        });
      }
    }

    // Reverse tabnabbing: target="_blank" without rel="noopener"
    if (tag.name === 'a' && (tag.attributes.get('target') ?? '').toLowerCase() === '_blank') {
      const rel = (tag.attributes.get('rel') ?? '').toLowerCase();
      if (!rel.includes('noopener') && !rel.includes('noreferrer')) {
        issues.push({
          id: `sec-tabnab-${file}-${index}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'warning',
          rule: 'sec(target-blank-noopener)',
          message: '`<a target="_blank">` is missing `rel="noopener noreferrer"` (reverse tabnabbing risk).',
          source: 'security',
          category: 'security',
          cwe: 'CWE-1022',
          suggestion: 'Add rel="noopener noreferrer" whenever opening links in a new tab.',
          codeSnippet: snippet,
        });
      }
    }

    // External iframe without sandbox
    if (tag.name === 'iframe' && tag.attributes.has('src') && !tag.attributes.has('sandbox')) {
      const src = (tag.attributes.get('src') ?? '').trim();
      if (/^https?:\/\//i.test(src)) {
        issues.push({
          id: `sec-iframe-sandbox-${file}-${index}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'info',
          rule: 'sec(iframe-sandbox)',
          message: 'External `<iframe>` is missing a `sandbox` attribute to restrict embedded capabilities.',
          source: 'security',
          category: 'security',
          cwe: 'CWE-829',
          suggestion: 'Add sandbox="allow-scripts" (with only the minimal permissions needed).',
          codeSnippet: snippet,
        });
      }
    }
  });

  // Scan inline <script> blocks inside HTML for JS bugs and vulnerabilities
  const scriptBlockPattern = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch: RegExpExecArray | null;
  while ((scriptMatch = scriptBlockPattern.exec(html)) !== null) {
    const body = scriptMatch[1];
    if (!body.trim()) continue;
    const bodyOffset = scriptMatch.index + scriptMatch[0].indexOf(body);
    const basePos = offsetToPosition(html, bodyOffset);
    const inlineIssues = validateJsCustomRules(body, file, fileLabel);
    for (const issue of inlineIssues) {
      const adjustedLine = basePos.line + issue.line - 1;
      issues.push({
        ...issue,
        id: `inline-script-${bodyOffset}-${issue.id}`,
        line: adjustedLine,
        column: issue.line === 1 ? basePos.column + issue.column - 1 : issue.column,
        codeSnippet: extractCodeLine(html, adjustedLine),
      });
    }
  }

  return issues;
};

/* ────────────────────────────────────────────────────────────────────────── */
/* CSS Validation & Security                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

export const validateCssCustomRules = (
  css: string,
  file: string,
  fileLabel: string,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  const cleaned = maskCssComments(css);

  // 1. Unbalanced braces `{` / `}`
  const braceStack: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '\'' || ch === '"') {
      const q = ch;
      i += 1;
      while (i < cleaned.length && cleaned[i] !== q && cleaned[i] !== '\n') {
        if (cleaned[i] === '\\') i += 1;
        i += 1;
      }
      continue;
    }
    if (ch === '{') {
      braceStack.push(i);
    } else if (ch === '}') {
      if (braceStack.length === 0) {
        const { line, column } = offsetToPosition(css, i);
        issues.push({
          id: `css-stray-brace-${file}-${i}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'error',
          rule: 'css(unbalanced-braces)',
          message: 'Unexpected closing brace `}` with no matching `{`.',
          source: 'css',
          category: 'syntax',
          suggestion: 'Remove the extra `}` or add the missing opening `{`.',
          codeSnippet: extractCodeLine(css, line),
        });
      } else {
        braceStack.pop();
      }
    }
  }
  for (const unclosedOffset of braceStack) {
    const { line, column } = offsetToPosition(css, unclosedOffset);
    issues.push({
      id: `css-unclosed-brace-${file}-${unclosedOffset}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'css(unbalanced-braces)',
      message: 'Unclosed CSS block `{` — missing closing `}`.',
      source: 'css',
      category: 'syntax',
      suggestion: 'Add a matching `}` to close this rule block.',
      codeSnippet: extractCodeLine(css, line),
    });
  }

  // 2. Duplicate properties within a single declaration block & invalid hex colors
  const blockPattern = /([^{}]+)\{([^{}]*)(?:\}|$)/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockPattern.exec(cleaned)) !== null) {
    const selector = blockMatch[1].trim();
    const body = blockMatch[2];
    const isClosed = blockMatch[0].endsWith('}');
    const bodyStart = blockMatch.index + blockMatch[0].indexOf('{') + 1;

    if (isClosed && !body.trim() && selector && !selector.startsWith('@')) {
      const { line, column } = offsetToPosition(css, blockMatch.index);
      issues.push({
        id: `css-empty-${file}-${blockMatch.index}`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'css(empty-rules)',
        message: `Empty CSS ruleset for "${selector.slice(0, 40)}".`,
        source: 'css',
        category: 'quality',
        suggestion: 'Add style declarations or remove the unused empty selector.',
        codeSnippet: extractCodeLine(css, line),
      });
      continue;
    }

    const seenProps = new Map<string, number>();
    const declPattern = /(^|;)\s*([a-zA-Z_-][a-zA-Z0-9_-]*)\s*:\s*([^;]+)/g;
    let declMatch: RegExpExecArray | null;
    while ((declMatch = declPattern.exec(body)) !== null) {
      const prop = declMatch[2].toLowerCase();
      const val = declMatch[3];
      const propOffset = bodyStart + declMatch.index + declMatch[0].indexOf(declMatch[2]);
      const { line, column } = offsetToPosition(css, propOffset);

      // Ignore CSS custom properties or vendor fallbacks where duplicates can be intentional
      if (!prop.startsWith('--') && !prop.startsWith('-')) {
        const prevLine = seenProps.get(prop);
        if (prevLine !== undefined) {
          issues.push({
            id: `css-dup-prop-${file}-${propOffset}`,
            file,
            fileLabel,
            line,
            column,
            severity: 'warning',
            rule: 'css(duplicate-property)',
            message: `Duplicate property "${prop}" overrides earlier declaration on line ${prevLine}.`,
            source: 'css',
            category: 'bug',
            suggestion: `Remove the redundant "${prop}" declaration.`,
            codeSnippet: extractCodeLine(css, line),
          });
        } else {
          seenProps.set(prop, line);
        }
      }

      // Invalid hex color length (#123, #1234, #123456, #12345678 are valid; 1,2,5,7,9+ are invalid)
      const hexPattern = /#([0-9a-fA-F]+)\b/g;
      let hexMatch: RegExpExecArray | null;
      while ((hexMatch = hexPattern.exec(val)) !== null) {
        const hexLen = hexMatch[1].length;
        if (![3, 4, 6, 8].includes(hexLen)) {
          issues.push({
            id: `css-hex-${file}-${propOffset}-${hexMatch.index}`,
            file,
            fileLabel,
            line,
            column,
            severity: 'error',
            rule: 'css(invalid-hex-color)',
            message: `Invalid hex color "#${hexMatch[1]}" (must be 3, 4, 6, or 8 hex digits).`,
            source: 'css',
            category: 'syntax',
            suggestion: 'Use a valid 3- or 6-digit hex code like #ff00aa.',
            codeSnippet: extractCodeLine(css, line),
          });
        }
      }
    }
  }

  // 3. `!important` overuse (> 3)
  let importantCount = 0;
  const importantRegex = /!important\b/gi;
  let match: RegExpExecArray | null;
  while ((match = importantRegex.exec(cleaned)) !== null) {
    importantCount += 1;
    if (importantCount > 3) {
      const { line, column } = offsetToPosition(css, match.index);
      issues.push({
        id: `css-important-${file}-${match.index}`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'css(important-overuse)',
        message: 'Avoid overusing `!important` (found > 3). It makes specificity hard to maintain.',
        source: 'css',
        category: 'quality',
        suggestion: 'Increase selector specificity or restructure cascade order instead of using !important.',
        codeSnippet: extractCodeLine(css, line),
      });
    }
  }

  // 4. CSS Security Vulnerabilities
  const cssSecurityChecks: Array<{
    regex: RegExp;
    rule: string;
    severity: IssueSeverity;
    cwe: string;
    message: string;
    suggestion: string;
  }> = [
    {
      regex: /\bexpression\s*\(/gi,
      rule: 'sec(css-expression)',
      severity: 'error',
      cwe: 'CWE-79',
      message: 'Unsafe CSS `expression()` executes JavaScript and is a security vulnerability.',
      suggestion: 'Remove CSS expression() and use standard CSS properties or safe JS.',
    },
    {
      regex: /url\s*\(\s*['"]?\s*javascript:/gi,
      rule: 'sec(css-javascript-url)',
      severity: 'error',
      cwe: 'CWE-79',
      message: 'Dangerous `javascript:` protocol inside CSS `url()`.',
      suggestion: 'Use an https:// or relative asset URL inside url().',
    },
    {
      regex: /@import\s+(?:url\s*\(\s*)?['"]http:\/\/(?!localhost\b|127\.0\.0\.1\b)/gi,
      rule: 'sec(insecure-http-import)',
      severity: 'warning',
      cwe: 'CWE-319',
      message: 'Insecure HTTP stylesheet `@import` can be tampered with in transit.',
      suggestion: 'Change the @import URL from http:// to https://.',
    },
  ];

  for (const check of cssSecurityChecks) {
    check.regex.lastIndex = 0;
    while ((match = check.regex.exec(cleaned)) !== null) {
      const { line, column } = offsetToPosition(css, match.index);
      issues.push({
        id: `${check.rule}-${file}-${match.index}`,
        file,
        fileLabel,
        line,
        column,
        severity: check.severity,
        rule: check.rule,
        message: check.message,
        source: 'security',
        category: 'security',
        cwe: check.cwe,
        suggestion: check.suggestion,
        codeSnippet: extractCodeLine(css, line),
      });
    }
  }

  return issues;
};

/* ────────────────────────────────────────────────────────────────────────── */
/* JavaScript / TypeScript / JSX / TSX Bug & Security Vulnerability Scanner   */
/* ────────────────────────────────────────────────────────────────────────── */

/** Checks balanced (), {}, [] in comment- & string-masked JS/TS code. */
const checkJsBracketBalance = (
  raw: string,
  masked: string,
  file: string,
  fileLabel: string,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  const stack: Array<{ ch: string; offset: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const closers: Record<string, string> = { ')': '(', '}': '{', ']': '[' };

  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch in pairs) {
      stack.push({ ch, offset: i });
    } else if (ch in closers) {
      const expected = closers[ch];
      const top = stack[stack.length - 1];
      if (!top) {
        const { line, column } = offsetToPosition(raw, i);
        issues.push({
          id: `js-stray-bracket-${file}-${i}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'error',
          rule: 'js(syntax-bracket)',
          message: `Unexpected closing "${ch}" with no matching "${expected}".`,
          source: 'js',
          category: 'syntax',
          suggestion: `Remove the extra "${ch}" or add a matching "${expected}".`,
          codeSnippet: extractCodeLine(raw, line),
        });
      } else if (top.ch !== expected) {
        const { line, column } = offsetToPosition(raw, i);
        issues.push({
          id: `js-mismatch-bracket-${file}-${i}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'error',
          rule: 'js(syntax-bracket)',
          message: `Mismatched closing "${ch}" — expected "${pairs[top.ch]}".`,
          source: 'js',
          category: 'syntax',
          suggestion: `Close "${top.ch}" with "${pairs[top.ch]}" before "${ch}".`,
          codeSnippet: extractCodeLine(raw, line),
        });
        stack.pop();
      } else {
        stack.pop();
      }
    }
  }

  for (const unclosed of stack) {
    const { line, column } = offsetToPosition(raw, unclosed.offset);
    issues.push({
      id: `js-unclosed-bracket-${file}-${unclosed.offset}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'js(syntax-bracket)',
      message: `Unclosed "${unclosed.ch}" — missing matching "${pairs[unclosed.ch]}".`,
      source: 'js',
      category: 'syntax',
      suggestion: `Add a matching "${pairs[unclosed.ch]}".`,
      codeSnippet: extractCodeLine(raw, line),
    });
  }

  return issues;
};

/**
 * Extracts the body inside `{ ... }` starting at `openBraceIdx` in masked code.
 */
const extractBlockBody = (masked: string, openBraceIdx: number): string | null => {
  if (masked[openBraceIdx] !== '{') return null;
  let depth = 1;
  let i = openBraceIdx + 1;
  while (i < masked.length && depth > 0) {
    if (masked[i] === '{') depth += 1;
    else if (masked[i] === '}') depth -= 1;
    i += 1;
  }
  if (depth !== 0) return null;
  return masked.slice(openBraceIdx + 1, i - 1);
};

export const validateJsCustomRules = (
  js: string,
  file: string,
  fileLabel: string,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  if (!js.trim()) return issues;

  // `codeOnly`: comments AND string contents masked -> zero false positives in comments/strings.
  const codeOnly = maskJsSource(js, { maskStrings: true });
  // `noComments`: comments masked, strings intact -> needed for secret & URL scanning!
  const noComments = maskJsSource(js, { maskStrings: false });

  // ── 1. Fast Syntax Bracket Balance Check ──
  issues.push(...checkJsBracketBalance(js, codeOnly, file, fileLabel));

  let match: RegExpExecArray | null;

  // ── 2. Security Vulnerabilities (OWASP / CWE-mapped) ──

  // 2a. eval() & new Function() — CWE-95 Code Injection
  const evalRegex = /\b(?:window\.)?eval\s*\(/g;
  while ((match = evalRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-eval-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(no-eval)',
      message: 'Use of `eval()` allows arbitrary code injection and disables JS engine optimizations.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-95',
      suggestion: 'Use JSON.parse() for data or explicit functions/lookup maps instead of eval().',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  const newFnRegex = /\bnew\s+Function\s*\(/g;
  while ((match = newFnRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-new-function-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(no-new-func)',
      message: '`new Function()` evaluates strings as code, creating a code-injection vulnerability.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-95',
      suggestion: 'Replace dynamic Function constructors with regular functions or closures.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2b. Implied eval: setTimeout("code", ...) / setInterval("code", ...)
  const impliedEvalRegex = /\b(?:setTimeout|setInterval)\s*\(\s*(['"`])/g;
  while ((match = impliedEvalRegex.exec(noComments)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-implied-eval-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(no-implied-eval)',
      message: 'Passing a string to `setTimeout`/`setInterval` executes it like `eval()`.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-95',
      suggestion: 'Pass a function reference or arrow function: setTimeout(() => { ... }, 1000).',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2c. DOM XSS sinks: innerHTML, outerHTML, document.write, insertAdjacentHTML
  const innerHtmlRegex = /\.(innerHTML|outerHTML)\s*(\+?=)\s*([^\n;]+)/g;
  while ((match = innerHtmlRegex.exec(noComments)) !== null) {
    const prop = match[1];
    const rhs = match[3].trim();
    const isEmptyReset = rhs === "''" || rhs === '""' || rhs === '``';
    if (isEmptyReset) continue;
    const isStaticLiteral = /^(['"])[^'"<>]*\1$/.test(rhs);
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-xss-${prop}-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: isStaticLiteral ? 'warning' : 'error',
      rule: 'sec(dom-xss-innerhtml)',
      message: isStaticLiteral
        ? `Writing to \`${prop}\` — prefer \`textContent\` when inserting plain text.`
        : `Unsanitized assignment to \`${prop}\` can introduce DOM-based XSS vulnerabilities.`,
      source: 'security',
      category: 'security',
      cwe: 'CWE-79',
      suggestion: 'Use element.textContent for text, createElement() for DOM nodes, or sanitize HTML with DOMPurify.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  const docWriteRegex = /\bdocument\.(?:write|writeln)\s*\(/g;
  while ((match = docWriteRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-doc-write-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(no-document-write)',
      message: '`document.write()` is vulnerable to DOM XSS and can overwrite the entire page.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-79',
      suggestion: 'Use DOM APIs like document.createElement() and element.appendChild().',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  const adjHtmlRegex = /\.insertAdjacentHTML\s*\(/g;
  while ((match = adjHtmlRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-adj-html-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'warning',
      rule: 'sec(dom-xss-insert-adjacent)',
      message: '`insertAdjacentHTML()` parses raw HTML and can lead to XSS if input is untrusted.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-79',
      suggestion: 'Sanitize HTML input or use insertAdjacentText() / createElement().',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2d. React dangerouslySetInnerHTML
  const dangerousReactRegex = /\bdangerouslySetInnerHTML\b/g;
  while ((match = dangerousReactRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-react-html-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(react-dangerous-html)',
      message: '`dangerouslySetInnerHTML` bypasses React XSS escaping.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-79',
      suggestion: 'Render JSX elements directly, or sanitize the HTML string with DOMPurify first.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2e. javascript: URL assignment
  const jsUrlAssignRegex = /(?:href|src|location(?:\.href)?)\s*=\s*['"`]\s*javascript:/gi;
  while ((match = jsUrlAssignRegex.exec(noComments)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-js-proto-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(no-javascript-url)',
      message: 'Assigning a `javascript:` URL executes arbitrary script (XSS vector).',
      source: 'security',
      category: 'security',
      cwe: 'CWE-79',
      suggestion: 'Validate URL protocols to allow only https:, http:, or relative paths.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2f. Hardcoded secrets / API keys / tokens / passwords
  const secretPatterns: Array<{ regex: RegExp; label: string }> = [
    { regex: /['"`]AIza[0-9A-Za-z_-]{35}['"`]/g, label: 'Google API key' },
    { regex: /['"`]sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}['"`]/g, label: 'Secret API key (sk-...)' },
    { regex: /['"`](?:gh[pousr]_[0-9A-Za-z]{36}|github_pat_[0-9A-Za-z_]{22,})['"`]/g, label: 'GitHub token' },
    { regex: /['"`]AKIA[0-9A-Z]{16}['"`]/g, label: 'AWS Access Key ID' },
    { regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, label: 'Private key material' },
    {
      regex: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key|db[_-]?password|password)\s*[:=]\s*['"`]([^'"`\n]{8,})['"`]/gi,
      label: 'Hardcoded credential or API key',
    },
  ];

  const reportedSecretLines = new Set<number>();
  for (const sp of secretPatterns) {
    sp.regex.lastIndex = 0;
    while ((match = sp.regex.exec(noComments)) !== null) {
      const capturedVal = match[1];
      // Ignore obvious placeholders like "your-api-key", "REPLACE_ME", "********"
      if (capturedVal && /^(?:your[_-]|example|placeholder|changeme|replace|xxx|\*+|test|demo|dummy|<.+>)/i.test(capturedVal.trim())) {
        continue;
      }
      const { line, column } = offsetToPosition(js, match.index);
      if (reportedSecretLines.has(line)) continue;
      reportedSecretLines.add(line);
      issues.push({
        id: `sec-secret-${file}-${line}-${match.index}`,
        file,
        fileLabel,
        line,
        column,
        severity: 'error',
        rule: 'sec(hardcoded-secret)',
        message: `Potential hardcoded secret detected (${sp.label}). Never commit credentials to client-side code.`,
        source: 'security',
        category: 'security',
        cwe: 'CWE-798',
        suggestion: 'Move secrets to server-side environment variables and proxy requests through a backend API.',
        codeSnippet: extractCodeLine(js, line),
      });
    }
  }

  // 2g. Prototype pollution (`__proto__` / `constructor.prototype` mutation)
  const protoRegex = /(?:\.__proto__|\[['"]__proto__['"]\]|\.constructor\.prototype)\s*=/g;
  while ((match = protoRegex.exec(noComments)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-proto-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(prototype-pollution)',
      message: 'Mutating `__proto__` or `constructor.prototype` risks prototype pollution across all objects.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-1321',
      suggestion: 'Use Object.create(null) or Map for untrusted key-value dictionaries.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2h. postMessage wildcard origin
  const postMsgRegex = /\.postMessage\s*\([^,\n]+,\s*['"]\*['"]\s*\)/g;
  while ((match = postMsgRegex.exec(noComments)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-postmsg-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'warning',
      rule: 'sec(postmessage-wildcard)',
      message: '`postMessage(..., "*")` broadcasts data to any origin without restriction.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-345',
      suggestion: 'Specify the exact target origin (e.g. window.location.origin) instead of "*".',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2i. Insecure HTTP fetch / XHR
  const httpFetchRegex = /\b(?:fetch|axios\.(?:get|post|put|delete|patch))\s*\(\s*['"`]http:\/\/(?!localhost\b|127\.0\.0\.1\b)[^'"`\s]+['"`]/gi;
  while ((match = httpFetchRegex.exec(noComments)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-http-fetch-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'warning',
      rule: 'sec(insecure-http-request)',
      message: 'Network request uses unencrypted `http://` instead of `https://`.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-319',
      suggestion: 'Use https:// to encrypt data in transit and avoid browser mixed-content blocking.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2j. SQL Injection via template literal or string concatenation
  const sqlInjectRegex = /`[^`]*\b(?:SELECT\s+.+?\s+FROM|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b[^`]*\$\{[^}]+\}[^`]*`/gi;
  while ((match = sqlInjectRegex.exec(noComments)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-sqli-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'sec(sql-injection)',
      message: 'Interpolating variables directly into a SQL query string risks SQL injection.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-89',
      suggestion: 'Use parameterized queries / prepared statements (e.g. $1, ?) instead of template interpolation.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 2k. Weak Math.random() for security-sensitive identifiers
  const weakRandRegex = /\b(?:token|secret|password|sessionId|nonce|apiKey|csrf)\w*\s*[:=][^\n;]*Math\.random\s*\(/gi;
  while ((match = weakRandRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `sec-weak-rand-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'warning',
      rule: 'sec(weak-random)',
      message: '`Math.random()` is not cryptographically secure for tokens, keys, or secrets.',
      source: 'security',
      category: 'security',
      cwe: 'CWE-338',
      suggestion: 'Use crypto.getRandomValues() or crypto.randomUUID() instead.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // ── 3. Real Bug & Code Quality Checks (comment- and string-safe) ──

  // 3a. Assignment inside condition: `if (x = 5)` / `while (a = b)`
  const assignCondRegex = /\b(?:if|while)\s*\(([^()]*[^=!<>]=[^=>][^()]*)\)/g;
  while ((match = assignCondRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `js-cond-assign-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'warning',
      rule: 'js(no-cond-assign)',
      message: 'Assignment `=` inside conditional expression. Did you mean `===`?',
      source: 'js',
      category: 'bug',
      suggestion: 'Replace `=` with strict equality `===`, or wrap intentional assignment in extra parentheses.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 3b. `debugger;` left in code
  const debuggerRegex = /\bdebugger\b/g;
  while ((match = debuggerRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `js-debugger-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'warning',
      rule: 'js(no-debugger)',
      message: '`debugger` statement pauses execution when DevTools are open.',
      source: 'js',
      category: 'bug',
      suggestion: 'Remove the `debugger` statement before shipping.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 3c. Empty catch block silently swallowing errors
  const emptyCatchRegex = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
  while ((match = emptyCatchRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `js-empty-catch-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'warning',
      rule: 'js(no-empty-catch)',
      message: 'Empty `catch` block silently swallows errors and hides failures.',
      source: 'js',
      category: 'bug',
      suggestion: 'Log the error with console.error(err) or handle the failure explicitly.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 3d. Loose equality `==` / `!=` (excluding `== null` / `!= null`)
  const looseEqRegex = /(?<![=!])(?:==|!=)(?!=)\s*([^\s;),]+)/g;
  while ((match = looseEqRegex.exec(codeOnly)) !== null) {
    const rhs = match[1];
    if (rhs === 'null' || rhs === 'undefined') continue;
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `js-eqeqeq-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'info',
      rule: 'js(eqeqeq)',
      message: 'Use strict equality (`===` / `!==`) instead of loose equality to avoid type coercion bugs.',
      source: 'js',
      category: 'quality',
      suggestion: 'Replace `==` with `===` or `!=` with `!==`.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  // 3e. Infinite loop risk: `while (true)` or `for (;;)` with no `break`/`return`/`throw`
  const infLoopRegex = /\b(?:while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\))\s*\{/g;
  while ((match = infLoopRegex.exec(codeOnly)) !== null) {
    const braceIdx = match.index + match[0].length - 1;
    const body = extractBlockBody(codeOnly, braceIdx);
    if (body !== null && !/\b(?:break|return|throw)\b/.test(body)) {
      const { line, column } = offsetToPosition(js, match.index);
      issues.push({
        id: `js-inf-loop-${file}-${match.index}`,
        file,
        fileLabel,
        line,
        column,
        severity: 'warning',
        rule: 'js(infinite-loop-risk)',
        message: 'Unconditional loop has no `break`, `return`, or `throw` — it will freeze the browser tab.',
        source: 'js',
        category: 'bug',
        suggestion: 'Add a loop termination condition or an explicit `break`/`return` exit.',
        codeSnippet: extractCodeLine(js, line),
      });
    }
  }

  // 3f. Duplicate `case` values inside a `switch` statement
  const switchRegex = /\bswitch\s*\([^)]*\)\s*\{/g;
  while ((match = switchRegex.exec(codeOnly)) !== null) {
    const braceIdx = match.index + match[0].length - 1;
    const body = extractBlockBody(noComments, braceIdx);
    if (!body) continue;
    const seenCases = new Map<string, number>();
    const casePattern = /\bcase\s+([^:\n]+):/g;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = casePattern.exec(body)) !== null) {
      const label = cMatch[1].trim();
      const absOffset = braceIdx + 1 + cMatch.index;
      const { line, column } = offsetToPosition(js, absOffset);
      const prevLine = seenCases.get(label);
      if (prevLine !== undefined) {
        issues.push({
          id: `js-dup-case-${file}-${absOffset}`,
          file,
          fileLabel,
          line,
          column,
          severity: 'error',
          rule: 'js(no-duplicate-case)',
          message: `Duplicate switch case "${label}" (already defined on line ${prevLine}).`,
          source: 'js',
          category: 'bug',
          suggestion: 'Remove or rename the duplicate switch case.',
          codeSnippet: extractCodeLine(js, line),
        });
      } else {
        seenCases.set(label, line);
      }
    }
  }

  // 3g. Comparing directly against NaN (`x === NaN` is always false)
  const nanRegex = /(?:===?|!==?)\s*NaN\b|\bNaN\s*(?:===?|!==?)/g;
  while ((match = nanRegex.exec(codeOnly)) !== null) {
    const { line, column } = offsetToPosition(js, match.index);
    issues.push({
      id: `js-use-isnan-${file}-${match.index}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'js(use-isnan)',
      message: 'Comparing to `NaN` with equality operators always fails (`NaN !== NaN`).',
      source: 'js',
      category: 'bug',
      suggestion: 'Use Number.isNaN(value) instead.',
      codeSnippet: extractCodeLine(js, line),
    });
  }

  return issues;
};

/* ────────────────────────────────────────────────────────────────────────── */
/* JSON & package.json Dependency Vulnerability Scanner                       */
/* ────────────────────────────────────────────────────────────────────────── */

export const validateJsonFile = (
  content: string,
  file: string,
  fileLabel: string,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  if (!content.trim()) return issues;

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON syntax';
    const posMatch = /position\s+(\d+)/i.exec(message);
    const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
    let line = 1;
    let column = 1;
    if (lineColMatch) {
      line = Number(lineColMatch[1]) || 1;
      column = Number(lineColMatch[2]) || 1;
    } else if (posMatch) {
      const pos = offsetToPosition(content, Number(posMatch[1]));
      line = pos.line;
      column = pos.column;
    }
    issues.push({
      id: `json-syntax-${file}-${line}-${column}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'json(syntax-error)',
      message: `JSON syntax error: ${message}`,
      source: 'json',
      category: 'syntax',
      suggestion: 'Check for trailing commas, unquoted keys, or missing quotes/braces.',
      codeSnippet: extractCodeLine(content, line),
    });
    return issues;
  }

  // Dependency security audit for package.json (Next.js authoritative advisories)
  if (fileLabel.endsWith('package.json') && parsed && typeof parsed === 'object') {
    const pkg = parsed as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const nextVersion = pkg.dependencies?.next ?? pkg.devDependencies?.next;
    if (nextVersion) {
      const audit = auditNextJsSecurity(nextVersion);
      if (audit.isVulnerable || audit.hasPotentialVulnerabilities) {
        const nextMatch = /"next"\s*:/i.exec(content);
        const pos = nextMatch ? offsetToPosition(content, nextMatch.index) : { line: 1, column: 1 };
        for (const adv of audit.advisories) {
          issues.push({
            id: `sec-pkg-${file}-${adv.id}`,
            file,
            fileLabel,
            line: pos.line,
            column: pos.column,
            severity: adv.severity === 'critical' || adv.matchType === 'definitive' ? 'error' : 'warning',
            rule: `sec(${adv.id})`,
            message: `Next.js ${nextVersion}: ${adv.title} (${adv.affectedRange}).`,
            source: 'security',
            category: 'security',
            cwe: adv.cve ?? adv.id,
            suggestion: `Upgrade "next" to at least ${adv.patchedVersion}.`,
            codeSnippet: extractCodeLine(content, pos.line),
          });
        }
      }
    }
  }

  return issues;
};

/* ────────────────────────────────────────────────────────────────────────── */
/* Vue Single-File Component Static Scanner                                   */
/* ────────────────────────────────────────────────────────────────────────── */

export const validateVueSfc = (
  content: string,
  file: string,
  fileLabel: string,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];

  const templateMatch = /<template\b[^>]*>([\s\S]*?)<\/template>/i.exec(content);
  if (templateMatch) {
    const body = templateMatch[1];
    const bodyOffset = templateMatch.index + templateMatch[0].indexOf(body);
    const basePos = offsetToPosition(content, bodyOffset);
    const htmlIssues = [
      ...validateHtmlStructure(body, file, fileLabel),
      ...validateHtmlAttributes(body, file, fileLabel),
    ];
    for (const issue of htmlIssues) {
      const line = basePos.line + issue.line - 1;
      issues.push({
        ...issue,
        id: `vue-tpl-${issue.id}`,
        line,
        codeSnippet: extractCodeLine(content, line),
      });
    }
  }

  const scriptMatch = /<script\b[^>]*>([\s\S]*?)<\/script>/i.exec(content);
  if (scriptMatch) {
    const body = scriptMatch[1];
    const bodyOffset = scriptMatch.index + scriptMatch[0].indexOf(body);
    const basePos = offsetToPosition(content, bodyOffset);
    for (const issue of validateJsCustomRules(body, file, fileLabel)) {
      const line = basePos.line + issue.line - 1;
      issues.push({
        ...issue,
        id: `vue-script-${issue.id}`,
        line,
        codeSnippet: extractCodeLine(content, line),
      });
    }
  }

  const styleMatch = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(content);
  if (styleMatch) {
    const body = styleMatch[1];
    const bodyOffset = styleMatch.index + styleMatch[0].indexOf(body);
    const basePos = offsetToPosition(content, bodyOffset);
    for (const issue of validateCssCustomRules(body, file, fileLabel)) {
      const line = basePos.line + issue.line - 1;
      issues.push({
        ...issue,
        id: `vue-style-${issue.id}`,
        line,
        codeSnippet: extractCodeLine(content, line),
      });
    }
  }

  return issues;
};

/* ────────────────────────────────────────────────────────────────────────── */
/* Project-Wide Static Scan & Build Error Mapping                             */
/* ────────────────────────────────────────────────────────────────────────── */

export const editorKeyForProjectFile = (project: MultiFileProject, path: string): string => {
  if (project.projectType !== 'plain') return path;
  if (path === PLAIN_HTML_PATH) return 'html';
  if (path === PLAIN_CSS_PATH) return 'css';
  if (path === PLAIN_JS_PATH) return 'javascript';
  return path;
};

const isScriptLanguage = (language: FileLanguage): boolean =>
  language === 'javascript' ||
  language === 'typescript' ||
  language === 'jsx' ||
  language === 'tsx';

/**
 * Runs all synchronous static + security checks across EVERY file in a project.
 */
export const analyzeProjectStatic = (project: MultiFileProject): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];

  for (const projectFile of project.files) {
    const key = editorKeyForProjectFile(project, projectFile.path);
    const label = projectFile.path;

    if (projectFile.language === 'html') {
      issues.push(...validateHtmlStructure(projectFile.content, key, label));
      issues.push(...validateHtmlAttributes(projectFile.content, key, label));
    } else if (projectFile.language === 'css') {
      issues.push(...validateCssCustomRules(projectFile.content, key, label));
    } else if (isScriptLanguage(projectFile.language)) {
      issues.push(...validateJsCustomRules(projectFile.content, key, label));
    } else if (projectFile.language === 'json') {
      issues.push(...validateJsonFile(projectFile.content, key, label));
    } else if (projectFile.language === 'vue') {
      issues.push(...validateVueSfc(projectFile.content, key, label));
    }
  }

  return issues;
};

/** Converts esbuild / Vue SFC / package resolution errors into Problems entries. */
export const bundleErrorsToIssues = (
  errors: BundleError[],
  project: MultiFileProject,
): ValidationIssue[] =>
  errors.map((err, idx) => {
    const fileLabel = err.file || project.entry || 'build';
    const file = err.file ? editorKeyForProjectFile(project, err.file) : fileLabel;
    const projectFile = project.files.find((f) => f.path === err.file);
    const line = err.line ?? 1;
    const column = err.column ?? 1;
    return {
      id: `build-error-${file}-${line}-${column}-${idx}`,
      file,
      fileLabel,
      line,
      column,
      severity: 'error',
      rule: 'build(bundler)',
      message: err.message,
      source: 'build',
      category: 'build',
      suggestion: 'Fix the compilation or import error so the project bundle can build cleanly.',
      codeSnippet: projectFile ? extractCodeLine(projectFile.content, line) : undefined,
    };
  });

/* ────────────────────────────────────────────────────────────────────────── */
/* Summarization, Filtering & VS Code-Style File Grouping                     */
/* ────────────────────────────────────────────────────────────────────────── */

/** Sorts by file then severity/position, drops duplicates, and computes counts. */
export const summarize = (issues: ValidationIssue[]): ValidationSummary => {
  const seen = new Set<string>();
  const unique: ValidationIssue[] = [];

  for (const issue of issues) {
    const key = `${issue.file}:${issue.line}:${issue.column}:${issue.rule}:${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(issue);
  }

  const severityRank: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };
  unique.sort(
    (a, b) =>
      a.fileLabel.localeCompare(b.fileLabel) ||
      severityRank[a.severity] - severityRank[b.severity] ||
      a.line - b.line ||
      a.column - b.column,
  );

  let errors = 0;
  let warnings = 0;
  let infos = 0;
  let security = 0;

  for (const issue of unique) {
    if (issue.severity === 'error') errors += 1;
    else if (issue.severity === 'warning') warnings += 1;
    else infos += 1;
    if (issue.category === 'security' || issue.source === 'security') security += 1;
  }

  return { issues: unique, errors, warnings, infos, security };
};

export type ProblemsFilter = 'all' | 'errors' | 'warnings' | 'security' | 'info';

/**
 * VS Code-style problem filtering supporting severity/category tabs and search
 * queries with `!exclude` negation terms.
 */
export const filterProblems = (
  issues: ValidationIssue[],
  filter: ProblemsFilter,
  query: string,
): ValidationIssue[] => {
  let result = issues;

  if (filter === 'errors') {
    result = result.filter((i) => i.severity === 'error');
  } else if (filter === 'warnings') {
    result = result.filter((i) => i.severity === 'warning');
  } else if (filter === 'security') {
    result = result.filter((i) => i.category === 'security' || i.source === 'security');
  } else if (filter === 'info') {
    result = result.filter((i) => i.severity === 'info');
  }

  const trimmed = query.trim();
  if (!trimmed) return result;

  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const includes = tokens.filter((t) => !t.startsWith('!'));
  const excludes = tokens.filter((t) => t.startsWith('!') && t.length > 1).map((t) => t.slice(1));

  return result.filter((issue) => {
    const haystack = [
      issue.fileLabel,
      issue.message,
      issue.rule,
      issue.category,
      issue.cwe ?? '',
      issue.suggestion ?? '',
    ]
      .join(' ')
      .toLowerCase();

    for (const term of includes) {
      if (!haystack.includes(term)) return false;
    }
    for (const term of excludes) {
      if (haystack.includes(term)) return false;
    }
    return true;
  });
};

export interface FileProblemGroup {
  file: string;
  fileLabel: string;
  issues: ValidationIssue[];
  errors: number;
  warnings: number;
  security: number;
}

/** Groups diagnostics by file (just like VS Code & Cursor's Problems tree). */
export const groupProblemsByFile = (issues: ValidationIssue[]): FileProblemGroup[] => {
  const map = new Map<string, FileProblemGroup>();

  for (const issue of issues) {
    let group = map.get(issue.fileLabel);
    if (!group) {
      group = {
        file: issue.file,
        fileLabel: issue.fileLabel,
        issues: [],
        errors: 0,
        warnings: 0,
        security: 0,
      };
      map.set(issue.fileLabel, group);
    }
    group.issues.push(issue);
    if (issue.severity === 'error') group.errors += 1;
    else if (issue.severity === 'warning') group.warnings += 1;
    if (issue.category === 'security' || issue.source === 'security') group.security += 1;
  }

  return Array.from(map.values()).sort(
    (a, b) => b.errors - a.errors || b.warnings - a.warnings || a.fileLabel.localeCompare(b.fileLabel),
  );
};
