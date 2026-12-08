import { checkRank } from '../../ids.js';
import type { CheckStatus, Finding, Report, Severity } from '../model.js';
import { formatDuration, plural } from './util.js';

export const MD_DEFAULT_MAX_FINDINGS = 10;

export interface MarkdownFormatOptions {
  maxFindings?: number;
}

const VERDICT = { pass: '✅ vvkit: PASS', fail: '❌ vvkit: FAIL', error: '⚠️ vvkit: ERROR' } as const;
const STATUS: Record<CheckStatus, string> = {
  pass: '✅ pass',
  fail: '❌ fail',
  error: '⚠️ error',
  skipped: '⏭️ skipped',
};
const SEV: Record<Severity, string> = { error: '🔴 error', warning: '🟡 warning', info: '🔵 info' };
const SEV_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** Text safe inside a Markdown table cell or list item. */
export function mdText(s: string): string {
  return s
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/([\\`*_[\]<>|])/g, '\\$1')
    .trim();
}

/** Inline code that survives backticks in the content. */
export function mdCode(s: string): string {
  const flat = s.replace(/\s*\r?\n\s*/g, ' ');
  const runs = flat.match(/`+/g) ?? [];
  const fence = '`'.repeat(Math.max(0, ...runs.map((r) => r.length)) + 1);
  const pad = flat.startsWith('`') || flat.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${flat.replaceAll('|', '\\|')}${pad}${fence}`;
}

const loc = (f: Finding) =>
  f.location
    ? mdCode(f.location.startLine > 0 ? `${f.location.file}:${f.location.startLine}` : f.location.file)
    : '—';

function ordered(report: Report): Finding[] {
  return report.checks
    .flatMap((c) => c.findings)
    .map((f, i) => ({ f, i }))
    .sort(
      (a, b) =>
        SEV_RANK[a.f.severity] - SEV_RANK[b.f.severity] ||
        checkRank(a.f.checkId) - checkRank(b.f.checkId) ||
        a.i - b.i,
    )
    .map((x) => x.f);
}

/** Markdown for PR comments and job summaries: summary table, top findings, collapsible details. */
export function formatMarkdown(report: Report, opts: MarkdownFormatOptions = {}): string {
  const max = opts.maxFindings ?? MD_DEFAULT_MAX_FINDINGS;
  const { run, summary } = report;
  const scope =
    run.scope.mode === 'diff'
      ? `diff vs ${mdCode(run.scope.base ?? 'HEAD')}`
      : run.scope.mode === 'files'
        ? 'explicit files'
        : 'whole repository';
  const meta = [
    `profile ${mdCode(run.profile)}`,
    scope,
    plural(run.scope.files, 'file'),
    `${plural(summary.errors, 'error')}, ${plural(summary.warnings, 'warning')}`,
    formatDuration(run.durationMs),
    ...(report.trustScore !== null ? [`trust score ${report.trustScore}`] : []),
    ...(run.interrupted ? ['**interrupted**'] : []),
  ];
  const out = [`## ${VERDICT[report.verdict]}`, '', meta.join(' · '), ''];

  out.push('| Check | Status | Findings | Time | Notes |', '|---|---|---:|---:|---|');
  for (const c of report.checks) {
    const time =
      c.status === 'skipped' ? '—' : `${formatDuration(c.durationMs)}${c.cached ? ' (cached)' : ''}`;
    out.push(
      `| ${c.id} | ${STATUS[c.status]} | ${c.findings.length} | ${time} | ${c.message ? mdText(c.message) : ''} |`,
    );
  }

  const all = ordered(report);
  if (all.length) {
    const top = all.slice(0, max);
    out.push('', '### Top findings', '');
    top.forEach((f, i) => {
      const tag = f.ruleId !== f.checkId ? `${f.checkId} ${mdCode(f.ruleId)}` : f.checkId;
      out.push(`${i + 1}. **${f.severity}** [${tag}] ${loc(f)} — ${mdText(f.message)}`);
      if (f.fixHint) out.push(`   _hint:_ ${mdText(f.fixHint)}`);
    });
    if (all.length > top.length) out.push('', `_${plural(all.length - top.length, 'more finding')} below._`);
    out.push(
      '',
      `<details><summary>All findings (${all.length})</summary>`,
      '',
      '| Severity | Check | Rule | Location | Message |',
      '|---|---|---|---|---|',
      ...all.map(
        (f) =>
          `| ${SEV[f.severity]} | ${f.checkId} | ${mdCode(f.ruleId)} | ${loc(f)} | ${mdText(f.message)}${f.fixHint ? `<br>_hint:_ ${mdText(f.fixHint)}` : ''} |`,
      ),
      '',
      '</details>',
    );
  }
  if (report.verdict !== 'pass') {
    out.push('', '_Fix the cause; do not weaken tests, add suppressions, or loosen vvkit config._');
  }
  out.push('', `<sub>vvkit ${report.tool.version} · run ${mdCode(run.id)}</sub>`);
  return out.join('\n');
}
