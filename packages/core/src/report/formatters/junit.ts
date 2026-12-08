import type { CheckResult, Finding, Report } from '../model.js';

/** Escape text for XML 1.0, dropping characters XML cannot carry. */
export function escapeXml(s: string): string {
  return s
    .replace(/[^\t\n\r\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

const attrs = (o: Record<string, string | number>) =>
  Object.entries(o)
    .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
    .join('');
const secs = (ms: number) => (ms / 1000).toFixed(3);

interface Case {
  name: string;
  body: string;
  kind: 'pass' | 'failure' | 'error' | 'skipped';
}

function where(f: Finding): string {
  if (!f.location) return '';
  return f.location.startLine > 0 ? ` ${f.location.file}:${f.location.startLine}` : ` ${f.location.file}`;
}

function findingCase(f: Finding, cls: string): Case {
  const name = `[${f.ruleId}]${where(f)}`;
  const details = [f.message, f.fixHint && `hint: ${f.fixHint}`, f.evidence && `evidence: ${f.evidence}`]
    .filter(Boolean)
    .join('\n');
  if (f.severity === 'error') {
    return {
      name,
      kind: 'failure',
      body: `<testcase${attrs({ name, classname: cls, time: '0' })}><failure${attrs({ message: f.message, type: f.ruleId })}>${escapeXml(details)}</failure></testcase>`,
    };
  }
  return {
    name,
    kind: 'pass',
    body: `<testcase${attrs({ name, classname: cls, time: '0' })}><system-out>${escapeXml(`${f.severity}: ${details}`)}</system-out></testcase>`,
  };
}

/** The gate testcase carries the check's own status, so a metric-only failure (coverage) still fails. */
function gateCase(c: CheckResult, cls: string): Case {
  const name = `${c.id} gate`;
  const open = `<testcase${attrs({ name, classname: cls, time: secs(c.durationMs) })}>`;
  const msg = c.message ?? c.status;
  switch (c.status) {
    case 'pass':
      return { name, kind: 'pass', body: `${open}</testcase>` };
    case 'fail':
      return {
        name,
        kind: 'failure',
        body: `${open}<failure${attrs({ message: msg, type: 'gate' })}>${escapeXml(msg)}</failure></testcase>`,
      };
    case 'error':
      return {
        name,
        kind: 'error',
        body: `${open}<error${attrs({ message: msg, type: 'tool-error' })}>${escapeXml(msg)}</error></testcase>`,
      };
    case 'skipped':
      return { name, kind: 'skipped', body: `${open}<skipped${attrs({ message: msg })}/></testcase>` };
  }
}

/** JUnit XML for CI dashboards: one testsuite per check (docs/04 §5). */
export function formatJunit(report: Report): string {
  const timestamp = report.run.startedAt.replace(/\.\d+Z$/, 'Z');
  const suites = report.checks.map((c) => {
    const cls = `vvkit.${c.id}`;
    const cases = [gateCase(c, cls), ...c.findings.map((f) => findingCase(f, cls))];
    const count = (k: Case['kind']) => cases.filter((x) => x.kind === k).length;
    return {
      tests: cases.length,
      failures: count('failure'),
      errors: count('error'),
      skipped: count('skipped'),
      xml: [
        `  <testsuite${attrs({ name: cls, tests: cases.length, failures: count('failure'), errors: count('error'), skipped: count('skipped'), time: secs(c.durationMs), timestamp })}>`,
        ...cases.map((x) => `    ${x.body}`),
        '  </testsuite>',
      ].join('\n'),
    };
  });
  const sum = (k: 'tests' | 'failures' | 'errors' | 'skipped') => suites.reduce((n, s) => n + s[k], 0);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites${attrs({ name: `vvkit (${report.run.profile})`, tests: sum('tests'), failures: sum('failures'), errors: sum('errors'), skipped: sum('skipped'), time: secs(report.run.durationMs), timestamp })}>`,
    ...suites.map((s) => s.xml),
    '</testsuites>',
  ].join('\n');
}
