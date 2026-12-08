import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { exitCodeFor, formatReport, runChecks, type OutputFormat, type Report } from '@vvkit/core';
import type { GlobalOptions } from '../index.js';
import { VERSION } from '../version.js';
import { defaultFormat, useColor, type IO } from '../io.js';

export interface CheckOptions extends GlobalOptions {
  profile?: string;
  files?: string[];
  base?: string;
  all?: boolean;
  only?: string[];
  skip?: string[];
  format?: OutputFormat;
  out?: string;
  maxFindings?: number;
  budgetTokens?: number;
  failOn?: 'error' | 'warning';
  cache?: boolean;
  concurrency?: number;
  seed?: number;
  timeout?: number;
  allowMissing?: boolean;
}

/** Where the latest JSON report is kept for the plugin, MCP and `vvkit report` (gitignored). */
export const LATEST_REPORT = join('.vvkit', 'reports', 'latest.json');

function saveLatest(cwd: string, report: Report): void {
  try {
    const file = join(cwd, LATEST_REPORT);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  } catch {
    /* best effort: a read-only checkout must not fail the run */
  }
}

function summaryLine(report: Report, out: string): string {
  const s = report.summary;
  const parts = [
    `${s.errors} error${s.errors === 1 ? '' : 's'}`,
    `${s.warnings} warning${s.warnings === 1 ? '' : 's'}`,
  ];
  if (s.failedGates.length) parts.push(`failed: ${s.failedGates.join(', ')}`);
  if (s.errored.length) parts.push(`errored: ${s.errored.join(', ')}`);
  return `vvkit: ${report.verdict.toUpperCase()}${report.run.interrupted ? ' (interrupted)' : ''} — ${parts.join(' · ')} · report: ${out}\n`;
}

/** `vvkit check`: run the profile's checks and print the report. Exit 0 / 1 / 2 / 3 / 130 (docs/04 §4). */
export async function checkCommand(io: IO, opts: CheckOptions): Promise<number> {
  const report = await runChecks({
    cwd: io.cwd,
    env: io.env,
    signal: io.signal,
    toolVersion: VERSION,
    ...(opts.config ? { configPath: opts.config } : {}),
    ...(opts.profile ? { profile: opts.profile } : {}),
    ...(opts.files ? { files: opts.files } : {}),
    ...(opts.base ? { base: opts.base } : {}),
    ...(opts.all ? { all: true } : {}),
    ...(opts.only ? { only: opts.only } : {}),
    ...(opts.skip ? { skip: opts.skip } : {}),
    ...(opts.failOn ? { failOn: opts.failOn } : {}),
    ...(opts.cache === false ? { cache: false } : {}),
    ...(opts.concurrency ? { concurrency: opts.concurrency } : {}),
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    ...(opts.timeout ? { timeoutSec: opts.timeout } : {}),
    ...(opts.allowMissing ? { allowMissing: true } : {}),
  });
  saveLatest(io.cwd, report);

  const code = exitCodeFor(report);
  const format = opts.format ?? (opts.out ? 'json' : defaultFormat(io));
  const text = formatReport(report, format, {
    color: !opts.out && useColor(io),
    ...(opts.maxFindings !== undefined ? { maxFindings: opts.maxFindings } : {}),
    ...(opts.budgetTokens !== undefined ? { budgetTokens: opts.budgetTokens } : {}),
  });

  if (opts.out) {
    const file = resolve(io.cwd, opts.out);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
    if (!opts.quiet || code !== 0) io.stdout(summaryLine(report, opts.out));
  } else if (!opts.quiet || code !== 0) {
    io.stdout(text.endsWith('\n') ? text : `${text}\n`);
  }
  return code;
}
