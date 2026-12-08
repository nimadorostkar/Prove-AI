import { isAbsolute, relative } from 'node:path';
import { makeFinding, type Finding } from '../report/model.js';
import { ruleHint } from '../rules/catalog.js';
import { findAll, parseXml } from '../util/xml.js';

/** Make a tool-reported path relative (POSIX) to root. */
export function relPath(root: string, p: string): string {
  const r = isAbsolute(p) ? relative(root, p) : p;
  return r.replaceAll('\\', '/').replace(/^\.\//, '');
}

// ───────────────────────── tests (JUnit / jest) ─────────────────────────

export interface TestCaseResult {
  file?: string;
  name: string;
  status: 'passed' | 'failed' | 'skipped' | 'error';
  message?: string;
  details?: string;
  durationMs?: number;
}

export interface TestSummary {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
}

export function summarizeTests(cases: TestCaseResult[]): TestSummary {
  const n = (s: TestCaseResult['status']) => cases.filter((c) => c.status === s).length;
  return {
    passed: n('passed'),
    failed: n('failed') + n('error'),
    skipped: n('skipped'),
    total: cases.length,
  };
}

/** JUnit XML (vitest, jest-junit, pytest, go-junit-report). */
export function parseJUnit(xml: string, root = '/'): TestCaseResult[] {
  const doc = parseXml(xml);
  return findAll(doc, 'testcase').map((tc) => {
    const failure = tc.children.find((c) => c.name === 'failure');
    const error = tc.children.find((c) => c.name === 'error');
    const skipped = tc.children.some((c) => c.name === 'skipped');
    const bad = failure ?? error;
    const file = tc.attrs.file ?? tc.attrs.classname;
    const r: TestCaseResult = {
      name: tc.attrs.name ?? '(unnamed)',
      status: failure ? 'failed' : error ? 'error' : skipped ? 'skipped' : 'passed',
    };
    if (file && /[./\\]/.test(file)) r.file = relPath(root, file);
    if (bad) {
      if (bad.attrs.message) r.message = bad.attrs.message;
      if (bad.text.trim()) r.details = bad.text.trim();
    }
    if (tc.attrs.time) r.durationMs = Math.round(Number(tc.attrs.time) * 1000);
    return r;
  });
}

interface JestJson {
  testResults?: {
    name: string;
    message?: string;
    status?: string;
    assertionResults?: {
      fullName?: string;
      title: string;
      status: string;
      failureMessages?: string[];
      duration?: number | null;
    }[];
  }[];
}

export function parseJestJson(text: string, root: string): TestCaseResult[] {
  const data = JSON.parse(text) as JestJson;
  const out: TestCaseResult[] = [];
  for (const suite of data.testResults ?? []) {
    const file = relPath(root, suite.name);
    const asserts = suite.assertionResults ?? [];
    if (asserts.length === 0 && suite.status === 'failed') {
      // The suite itself failed to run (syntax error, import error).
      out.push({
        file,
        name: '(test file failed to run)',
        status: 'error',
        ...(suite.message ? { details: suite.message } : {}),
      });
      continue;
    }
    for (const a of asserts) {
      const status = a.status === 'passed' ? 'passed' : a.status === 'failed' ? 'failed' : 'skipped';
      const msg = a.failureMessages?.[0];
      out.push({
        file,
        name: a.fullName ?? a.title,
        status,
        ...(msg ? { message: msg.split('\n')[0]!, details: msg } : {}),
        ...(typeof a.duration === 'number' ? { durationMs: a.duration } : {}),
      });
    }
  }
  return out;
}

const ANSI = new RegExp(String.raw`\u001b\[[0-9;]*m`, 'g');

/** Line of the failure inside the test file, from a stack trace or vitest's `❯ file:line:col`. */
export function failureLine(details: string | undefined, file: string | undefined): number | undefined {
  if (!details || !file) return undefined;
  const esc = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${esc}:(\\d+)(?::\\d+)?`).exec(details.replace(ANSI, ''));
  return m ? Number(m[1]) : undefined;
}

export function testFindings(cases: TestCaseResult[], root: string): Finding[] {
  return cases
    .filter((c) => c.status === 'failed' || c.status === 'error')
    .map((c) => {
      const first =
        (c.message ?? c.details ?? '')
          .replace(ANSI, '')
          .split('\n')
          .find((l) => l.trim()) ?? '';
      const file = c.file ? relPath(root, c.file) : undefined;
      const line = failureLine(c.details, file);
      const hint = ruleHint('test/failed');
      return makeFinding({
        checkId: 'test',
        ruleId: 'test/failed',
        severity: 'error',
        message: `Test failed: "${c.name}"${first ? ` — ${first.trim().slice(0, 200)}` : ''}`,
        ...(file ? { location: { file, startLine: line ?? 0 } } : {}),
        ...(hint ? { fixHint: hint } : {}),
        ...(c.details ? { evidence: c.details.replace(ANSI, '') } : {}),
      });
    });
}

// ───────────────────────── coverage (lcov) ─────────────────────────

export interface FileCoverage {
  /** line → hit count, for executable lines only. */
  lines: Map<number, number>;
}

export function parseLcov(text: string, root: string): Map<string, FileCoverage> {
  const out = new Map<string, FileCoverage>();
  let current: FileCoverage | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const file = relPath(root, line.slice(3));
      current = out.get(file) ?? { lines: new Map() };
      out.set(file, current);
    } else if (line.startsWith('DA:') && current) {
      const [ln, hits] = line.slice(3).split(',');
      const n = Number(ln);
      current.lines.set(n, Math.max(current.lines.get(n) ?? 0, Number(hits)));
    } else if (line === 'end_of_record') {
      current = null;
    }
  }
  return out;
}

// ───────────────────────── lint / format / types ─────────────────────────

interface EslintFile {
  filePath: string;
  messages: {
    ruleId: string | null;
    severity: number;
    message: string;
    line?: number;
    column?: number;
    endLine?: number;
    fatal?: boolean;
  }[];
}

export function parseEslintJson(text: string, root: string): Finding[] {
  const files = JSON.parse(text) as EslintFile[];
  const out: Finding[] = [];
  for (const f of files) {
    const file = relPath(root, f.filePath);
    for (const m of f.messages) {
      const ruleId = m.ruleId ? `eslint/${m.ruleId}` : m.fatal ? 'eslint/parse-error' : 'eslint/unknown';
      out.push(
        makeFinding({
          checkId: 'lint',
          ruleId,
          severity: m.severity === 2 || m.fatal ? 'error' : 'warning',
          message: m.message,
          location: {
            file,
            startLine: m.line ?? 0,
            ...(m.endLine ? { endLine: m.endLine } : {}),
            ...(m.column ? { startCol: m.column } : {}),
          },
          ...(m.ruleId
            ? { fixHint: `Fix the code so \`${m.ruleId}\` passes; do not disable the rule.` }
            : {}),
        }),
      );
    }
  }
  return out;
}

interface BiomeReport {
  diagnostics?: {
    severity: string;
    message: string;
    category?: string;
    location?: { path?: string; start?: { line: number; column: number } };
  }[];
}

export function parseBiomeJson(text: string, root: string, checkId: 'lint' | 'format'): Finding[] {
  // Biome prints the JSON report first; any human text after it is ignored.
  const trimmed = text.trim();
  let data: BiomeReport;
  try {
    data = JSON.parse(trimmed) as BiomeReport;
  } catch {
    data = JSON.parse(trimmed.split('\n')[0] ?? '{}') as BiomeReport;
  }
  return (data.diagnostics ?? [])
    .filter((d) => d.severity === 'error' || d.severity === 'warning' || d.severity === 'fatal')
    .map((d) => {
      const file = d.location?.path ? relPath(root, d.location.path) : undefined;
      if (checkId === 'format' || d.category === 'format') {
        return makeFinding({
          checkId: 'format',
          ruleId: 'format/unformatted',
          severity: 'error',
          message: 'File is not formatted (biome).',
          ...(file ? { location: { file, startLine: 0 } } : {}),
          fixHint: `Run \`biome format --write ${file ?? '<file>'}\`.`,
        });
      }
      return makeFinding({
        checkId: 'lint',
        ruleId: `biome/${d.category ?? 'unknown'}`,
        severity: d.severity === 'warning' ? 'warning' : 'error',
        message: d.message,
        ...(file ? { location: { file, startLine: d.location?.start?.line ?? 0 } } : {}),
        fixHint: 'Fix the code so the rule passes; do not add a biome-ignore.',
      });
    });
}

export function parsePrettierList(text: string, root: string): Finding[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('[') && !l.includes(' '))
    .map((l) => {
      const file = relPath(root, l);
      return makeFinding({
        checkId: 'format',
        ruleId: 'format/unformatted',
        severity: 'error',
        message: 'File is not formatted (prettier).',
        location: { file, startLine: 0 },
        fixHint: `Run \`prettier --write ${file}\`.`,
      });
    });
}

const HALLUCINATION_CODES = new Set([
  'TS2339',
  'TS2551',
  'TS2305',
  'TS2307',
  'TS2724',
  'TS2353',
  'TS2561',
  'TS2614',
  'TS2694',
]);

/** `file(line,col): error TS1234: message` with indented continuation lines. */
export function parseTsc(text: string, root: string, cwd = root): Finding[] {
  const out: Finding[] = [];
  const lines = text.replace(ANSI, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(lines[i]!);
    if (!m) continue;
    let message = m[6]!;
    while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) message += ` ${lines[++i]!.trim()}`;
    const abs = isAbsolute(m[1]!) ? m[1]! : `${cwd}/${m[1]!}`;
    const code = m[5]!;
    out.push(
      makeFinding({
        checkId: 'typecheck',
        ruleId: `tsc/${code}`,
        severity: m[4] === 'warning' ? 'warning' : 'error',
        message,
        location: { file: relPath(root, abs), startLine: Number(m[2]), startCol: Number(m[3]) },
        fixHint: HALLUCINATION_CODES.has(code)
          ? 'Do not invent fields, exports or modules; check the type definitions and use what exists.'
          : 'Fix the type error in the code; do not cast to any or add @ts-ignore.',
      }),
    );
  }
  // Global errors without a location (e.g. bad tsconfig).
  for (const l of lines) {
    const g = /^error (TS\d+): (.*)$/.exec(l);
    if (g)
      out.push(
        makeFinding({ checkId: 'typecheck', ruleId: `tsc/${g[1]}`, severity: 'error', message: g[2]! }),
      );
  }
  return out;
}
