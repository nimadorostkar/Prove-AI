import type { CheckResult, Finding, Report } from '../model.js';
import { formatDuration, plural } from './util.js';

export interface PrettyFormatOptions {
  color?: boolean;
}

const CODES = { red: 31, green: 32, yellow: 33, dim: 2, bold: 1 } as const;
type Style = keyof typeof CODES;

function painter(enabled: boolean) {
  return (style: Style, s: string) => (enabled ? `\u001b[${CODES[style]}m${s}\u001b[0m` : s);
}

const ICON: Record<CheckResult['status'], [string, Style]> = {
  pass: ['✔', 'green'],
  fail: ['✖', 'red'],
  error: ['!', 'yellow'],
  skipped: ['-', 'dim'],
};

function findingLine(f: Finding, width: number, paint: ReturnType<typeof painter>): string[] {
  const loc = f.location
    ? f.location.startLine > 0
      ? `${f.location.file}:${f.location.startLine}`
      : f.location.file
    : '';
  const sev = f.severity.padEnd(width);
  const sevPainted = paint(f.severity === 'error' ? 'red' : f.severity === 'warning' ? 'yellow' : 'dim', sev);
  const rule = f.ruleId && f.ruleId !== f.checkId ? `${paint('dim', f.ruleId)}  ` : '';
  const out = [`  ${loc ? `${loc}  ` : ''}${sevPainted}  ${rule}${f.message}`];
  if (f.fixHint) out.push(`    ${paint('dim', 'hint:')} ${f.fixHint}`);
  return out;
}

/** Human-readable terminal output: grouped by check, with timings and a summary line. */
export function formatPretty(report: Report, opts: PrettyFormatOptions = {}): string {
  const paint = painter(opts.color ?? false);
  const { run, summary } = report;
  const verdictStyle: Style =
    report.verdict === 'pass' ? 'green' : report.verdict === 'fail' ? 'red' : 'yellow';
  const scope =
    run.scope.mode === 'diff'
      ? `diff vs ${run.scope.base ?? '?'}`
      : run.scope.mode === 'files'
        ? 'explicit files'
        : run.scope.mode;
  const lines = [
    `${paint('bold', 'vvkit')}  ${paint(verdictStyle, report.verdict.toUpperCase())}  ` +
      `profile ${run.profile} · ${scope} · ${plural(run.scope.files, 'file')} · ${formatDuration(run.durationMs)}` +
      (run.interrupted ? ' · interrupted' : ''),
    '',
  ];

  for (const c of report.checks) {
    const [icon, style] = ICON[c.status];
    const errs = c.findings.filter((f) => f.severity === 'error').length;
    const warns = c.findings.filter((f) => f.severity === 'warning').length;
    let detail: string;
    if (c.status === 'skipped' || c.status === 'error') detail = c.message ?? '';
    else {
      const counts = [errs ? plural(errs, 'error') : '', warns ? plural(warns, 'warning') : '']
        .filter(Boolean)
        .join(', ');
      detail = [counts, c.message ?? ''].filter(Boolean).join(' · ');
    }
    const time = c.status === 'skipped' ? '' : c.cached ? 'cached' : formatDuration(c.durationMs);
    const cols = `${paint(style, icon)} ${c.id.padEnd(11)} ${c.status.padEnd(9)} ${time}`;
    lines.push(detail ? `${time ? `${cols}  ` : cols}${detail}` : cols.trimEnd());

    const width = Math.max(0, ...c.findings.map((f) => f.severity.length));
    const sorted = [...c.findings].sort(
      (a, b) =>
        Number(b.severity === 'error') - Number(a.severity === 'error') ||
        (a.location?.file ?? '').localeCompare(b.location?.file ?? '') ||
        (a.location?.startLine ?? 0) - (b.location?.startLine ?? 0),
    );
    // Align locations within a check.
    const locWidth = Math.max(
      0,
      ...sorted.map((f) => (f.location ? `${f.location.file}:${f.location.startLine}`.length : 0)),
    );
    for (const f of sorted) {
      const fl = findingLine(f, width, paint);
      if (f.location) {
        const loc = `${f.location.file}:${f.location.startLine}`;
        fl[0] = fl[0]!.replace(`${loc}  `, `${loc.padEnd(locWidth)}  `);
      }
      lines.push(...fl);
    }
  }

  const parts = [`${plural(summary.errors, 'error')}, ${plural(summary.warnings, 'warning')}`];
  if (summary.failedGates.length) parts.push(`failed: ${summary.failedGates.join(', ')}`);
  if (summary.errored.length) parts.push(`errored: ${summary.errored.join(', ')}`);
  if (summary.skipped.length) parts.push(`skipped: ${summary.skipped.join(', ')}`);
  lines.push('', parts.join(' · '));
  return lines.join('\n');
}
