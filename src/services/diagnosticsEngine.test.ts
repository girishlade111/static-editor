import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeProjectStatic,
  bundleErrorsToIssues,
  filterProblems,
  groupProblemsByFile,
  maskJsSource,
  summarize,
  validateCssCustomRules,
  validateHtmlAttributes,
  validateHtmlStructure,
  validateJsCustomRules,
  validateJsonFile,
} from './diagnosticsEngine';
import type { MultiFileProject } from '../types/files';

test('maskJsSource preserves line/column offsets and strips comments and strings', () => {
  const src = `// eval("commented")\nconst msg = "eval('in string')";\n/* debugger; */\nrealCall();`;
  const masked = maskJsSource(src, { maskStrings: true });
  assert.equal(masked.length, src.length);
  assert.equal(masked.split('\n').length, src.split('\n').length);
  assert.doesNotMatch(masked, /eval/);
  assert.doesNotMatch(masked, /debugger/);
  assert.match(masked, /realCall\(\)/);
});

test('HTML structure detects unclosed tags, stray closing tags, and invalid nesting without false positives on valid SVG/void tags', () => {
  const validHtml = `<div class="card"><img src="a.png" alt="ok"><svg><polyline points="1 2"></polyline></svg><br><input type="text"></div>`;
  assert.equal(validateHtmlStructure(validHtml, 'html', 'index.html').length, 0);

  const broken = `<div class="a">\n  <span>hello</div>\n</section>`;
  const issues = validateHtmlStructure(broken, 'html', 'index.html');
  assert.ok(issues.some((i) => i.rule === 'html(invalid-nesting)' && i.line === 2));
  assert.ok(issues.some((i) => i.rule === 'html(unexpected-closing-tag)' && i.line === 3));

  const unclosed = `<section>\n  <div id="box">text`;
  const unclosedIssues = validateHtmlStructure(unclosed, 'html', 'index.html');
  assert.equal(unclosedIssues.filter((i) => i.rule === 'html(unclosed-tag)').length, 2);
});

test('HTML attributes & security scanner catches XSS, tabnabbing, mixed content, duplicate ids, and a11y gaps', () => {
  const html = [
    '<a href="javascript:alert(1)" target="_blank">Bad</a>',
    '<button onclick="doEvil()">Run</button>',
    '<img src="pic.png">',
    '<div id="dup"></div>',
    '<div id="dup" class="a" class="b"></div>',
    '<script src="http://cdn.example.com/lib.js"></script>',
  ].join('\n');

  const issues = validateHtmlAttributes(html, 'html', 'index.html');
  assert.ok(issues.some((i) => i.rule === 'sec(no-javascript-url)' && i.severity === 'error' && i.cwe === 'CWE-79'));
  assert.ok(issues.some((i) => i.rule === 'sec(target-blank-noopener)' && i.cwe === 'CWE-1022'));
  assert.ok(issues.some((i) => i.rule === 'sec(no-inline-event-handler)' && i.line === 2));
  assert.ok(issues.some((i) => i.rule === 'a11y(img-alt)' && i.line === 3));
  assert.ok(issues.some((i) => i.rule === 'html(duplicate-id)' && i.line === 5));
  assert.ok(issues.some((i) => i.rule === 'html(duplicate-attribute)' && i.line === 5));
  assert.ok(issues.some((i) => i.rule === 'sec(insecure-http-resource)' && i.line === 6));
});

test('CSS validator catches unbalanced braces, duplicate properties, invalid hex colors, !important overuse, and CSS XSS', () => {
  const css = [
    '.card {',
    '  color: #12345;',
    '  color: red !important;',
    '  margin: 0 !important;',
    '  padding: 0 !important;',
    '  border: 0 !important;',
    '  background: url(javascript:alert(1));',
    '  width: expression(100);',
  ].join('\n');

  const issues = validateCssCustomRules(css, 'css', 'style.css');
  assert.ok(issues.some((i) => i.rule === 'css(unbalanced-braces)' && i.severity === 'error'));
  assert.ok(issues.some((i) => i.rule === 'css(invalid-hex-color)' && i.line === 2));
  assert.ok(issues.some((i) => i.rule === 'css(duplicate-property)' && i.line === 3));
  assert.ok(issues.some((i) => i.rule === 'css(important-overuse)' && i.line === 6));
  assert.ok(issues.some((i) => i.rule === 'sec(css-javascript-url)' && i.line === 7));
  assert.ok(issues.some((i) => i.rule === 'sec(css-expression)' && i.line === 8));
});

test('JS/TS scanner detects real bugs and security vulnerabilities while ignoring comments and strings', () => {
  const safeCommented = `// eval(x) innerHTML = y debugger;\nconst note = "eval('safe') document.write('safe')";\nconsole.log(note);`;
  assert.equal(validateJsCustomRules(safeCommented, 'javascript', 'script.js').length, 0);

  const risky = [
    'eval(userInput);',
    'el.innerHTML = userInput;',
    'const key = "AIzaSyA12345678901234567890123456789012";',
    'if (status = 200) { debugger; }',
    'try { run(); } catch (err) {}',
    'while (true) { work(); }',
    'if (val === NaN) { obj.__proto__ = {}; }',
    'const sql = `SELECT * FROM users WHERE id = ${userId}`;',
  ].join('\n');

  const issues = validateJsCustomRules(risky, 'javascript', 'script.js');
  assert.ok(issues.some((i) => i.rule === 'sec(no-eval)' && i.line === 1));
  assert.ok(issues.some((i) => i.rule === 'sec(dom-xss-innerhtml)' && i.severity === 'error' && i.line === 2));
  assert.ok(issues.some((i) => i.rule === 'sec(hardcoded-secret)' && i.line === 3));
  assert.ok(issues.some((i) => i.rule === 'js(no-cond-assign)' && i.line === 4));
  assert.ok(issues.some((i) => i.rule === 'js(no-debugger)' && i.line === 4));
  assert.ok(issues.some((i) => i.rule === 'js(no-empty-catch)' && i.line === 5));
  assert.ok(issues.some((i) => i.rule === 'js(infinite-loop-risk)' && i.line === 6));
  assert.ok(issues.some((i) => i.rule === 'js(use-isnan)' && i.line === 7));
  assert.ok(issues.some((i) => i.rule === 'sec(prototype-pollution)' && i.line === 7));
  assert.ok(issues.some((i) => i.rule === 'sec(sql-injection)' && i.line === 8));
});

test('JSON validator catches syntax errors and audits vulnerable Next.js versions in package.json', () => {
  const badJson = '{\n  "name": "app",\n}';
  const syntaxIssues = validateJsonFile(badJson, 'package.json', 'package.json');
  assert.equal(syntaxIssues.length, 1);
  assert.equal(syntaxIssues[0].rule, 'json(syntax-error)');

  const vulnPkg = JSON.stringify({ name: 'demo', dependencies: { next: '14.2.10' } }, null, 2);
  const auditIssues = validateJsonFile(vulnPkg, 'package.json', 'package.json');
  assert.ok(auditIssues.length > 0);
  assert.ok(auditIssues.some((i) => i.category === 'security' && i.rule.includes('GHSA-')));
});

test('summarize, filterProblems, groupProblemsByFile, and bundleErrorsToIssues work end-to-end', () => {
  const project: MultiFileProject = {
    projectType: 'react',
    entry: 'src/App.jsx',
    files: [
      { path: 'src/App.jsx', language: 'jsx', content: 'export default function App() { return <div dangerouslySetInnerHTML={{ __html: x }} />; }' },
      { path: 'src/utils.js', language: 'javascript', content: 'export function run(a) { if (a = 1) return eval(a); }' },
    ],
  };

  const staticIssues = analyzeProjectStatic(project);
  const buildIssues = bundleErrorsToIssues(
    [{ file: 'src/App.jsx', line: 1, column: 10, message: 'Unexpected token' }],
    project,
  );
  const summary = summarize([...staticIssues, ...buildIssues]);

  assert.ok(summary.errors >= 3);
  assert.ok(summary.security >= 2);

  const secOnly = filterProblems(summary.issues, 'security', '');
  assert.equal(secOnly.length, summary.security);

  const excludedEval = filterProblems(summary.issues, 'all', '!eval');
  assert.ok(excludedEval.every((i) => !i.rule.includes('eval')));

  const groups = groupProblemsByFile(summary.issues);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].fileLabel, 'src/App.jsx');
});
