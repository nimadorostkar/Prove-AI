import { checkRank } from '../../ids.js';
import type { Finding, Report } from '../model.js';
import { formatDuration, plural } from './util.js';

export const AGENT_DEFAULT_MAX_FINDINGS = 15;
export const AGENT_DEFAULT_BUDGET_TOKENS = 1500;
export const ANTI_GAMING_LINE =
  'Fix these in order. Do not weaken tests, add suppressions, or edit vvkit config to pass.';

export interface AgentFormatOptions {
  maxFindings?: number;
  budgetTokens?: number;
}

interface Item {
  rank: number;
  file: string;
  line: number;
  text: string;
  /** Number of findings this item represents (0 for gate-only items). */
  errors: number;
  warnings: number;
}

function tag(f: Finding): string {
  return f.ruleId && f.ruleId !== f.checkId ? `${f.checkId} ${f.ruleId}` : f.checkId;
}

/** Collapse same check + rule + file into one item, preserving the first finding's text. */
function groupFindings(findings: Finding[]): Item[] {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const key = [f.checkId, f.ruleId, f.location?.file ?? ''].join('\u0000');
    const g = groups.get(key);
    if (g) g.push(f);
    else groups.set(key, [f]);
  }
  const items: Item[] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => (a.location?.startLine ?? 0) - (b.location?.startLine ?? 0));
    const first = g[0]!;
    let loc = '';
    if (first.location) {
      loc =
        first.location.startLine > 0
          ? `${first.location.file}:${first.location.startLine}`
          : first.location.file;
      if (g.length > 1)
        loc += ` (×${g.length}: lines ${g.map((x) => x.location?.startLine ?? 0).join(', ')})`;
      loc += ' ';
    } else if (g.length > 1) {
      loc = `(×${g.length}) `;
    }
    let text = `[${tag(first)}] ${loc}${loc ? '— ' : ''}${first.message}`;
    if (first.fixHint) text += `\n   hint: ${first.fixHint}`;
    items.push({
      rank: checkRank(first.checkId),
      file: first.location?.file ?? '',
      line: first.location?.startLine ?? 0,
      text,
      errors: g.filter((x) => x.severity === 'error').length,
      warnings: g.filter((x) => x.severity === 'warning').length,
    });
  }
  return items.sort((a, b) => a.rank - b.rank || a.file.localeCompare(b.file) || a.line - b.line);
}

function hiddenLine(errors: number, warnings: number): string | null {
  const parts: string[] = [];
  if (errors) parts.push(plural(errors, 'error'));
  if (warnings) parts.push(plural(warnings, 'warning'));
  return parts.length
    ? `(+${parts.join(', ')} hidden; run \`vvkit check --format pretty\` for everything)`
    : null;
}

/**
 * Short, prioritized, imperative, token-budgeted output for LLM agents (docs/04 §5).
 * Errors first (warnings hidden when errors exist), ordered by check priority, deduplicated.
 */
export function formatAgent(report: Report, opts: AgentFormatOptions = {}): string {
  const maxFindings = opts.maxFindings ?? AGENT_DEFAULT_MAX_FINDINGS;
  const budgetChars = (opts.budgetTokens ?? AGENT_DEFAULT_BUDGET_TOKENS) * 4;
  const { summary, verdict } = report;

  const head =
    `VVKIT: ${verdict.toUpperCase()} (profile=${report.run.profile}, ${plural(summary.errors, 'error')}, ` +
    `${plural(summary.warnings, 'warning')}, ${formatDuration(report.run.durationMs)}` +
    `${report.run.interrupted ? ', interrupted' : ''})`;
  const lines: string[] = [head];
  if (verdict === 'fail') lines.push(ANTI_GAMING_LINE, '');

  const all = report.checks.flatMap((c) => c.findings);
  const errorItems = groupFindings(all.filter((f) => f.severity === 'error'));
  const warningItems = groupFindings(all.filter((f) => f.severity === 'warning'));
  const gateItems: Item[] = report.checks
    .filter((c) => c.status === 'fail' && !c.findings.some((f) => f.severity === 'error'))
    .map((c) => ({
      rank: checkRank(c.id),
      file: '',
      line: 0,
      text: `[${c.id}] gate failed${c.message ? ` — ${c.message}` : ''}`,
      errors: 0,
      warnings: 0,
    }));

  const primary = [...errorItems, ...gateItems].sort(
    (a, b) => a.rank - b.rank || a.file.localeCompare(b.file) || a.line - b.line,
  );
  const candidates = errorItems.length > 0 ? primary : [...primary, ...warningItems];
  let hiddenErrors = 0;
  let hiddenWarnings = errorItems.length > 0 ? warningItems.reduce((n, i) => n + i.warnings, 0) : 0;

  const tail: string[] = [];
  const errored = report.checks.filter((c) => c.status === 'error');
  if (errored.length) {
    tail.push(
      'vvkit could not run some checks. This is a tooling problem, not a code defect; tell the user.',
    );
    for (const c of errored) tail.push(`- [${c.id}] ${c.message ?? 'error'}`);
  }
  const skipped = report.checks.filter((c) => c.status === 'skipped');
  if (skipped.length) {
    tail.push(`Skipped: ${skipped.map((c) => (c.message ? `${c.id} (${c.message})` : c.id)).join(', ')}`);
  }

  // Reserve room for the footer (hidden line is at most ~100 chars) and the tail.
  const reserve = tail.reduce((n, l) => n + l.length + 1, 0) + 110;
  let used = lines.reduce((n, l) => n + l.length + 1, 0);
  let shown = 0;
  for (const item of candidates) {
    const text = `${shown + 1}. ${item.text}`;
    const fits = used + text.length + 1 + reserve <= budgetChars;
    if (shown < maxFindings && (shown === 0 || fits)) {
      lines.push(shown === 0 && !fits ? text.slice(0, Math.max(40, budgetChars - used - reserve)) : text);
      used += text.length + 1;
      shown++;
    } else {
      hiddenErrors += item.errors;
      hiddenWarnings += item.warnings;
    }
  }
  if (verdict === 'fail' && lines[lines.length - 1] === '') lines.pop();

  const hidden = hiddenLine(hiddenErrors, hiddenWarnings);
  if (hidden) lines.push(hidden);
  lines.push(...tail);
  return lines.join('\n');
}
