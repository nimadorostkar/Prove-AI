import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatReport, reportSchema, UsageError, type OutputFormat } from '@vvkit/core';
import { useColor, type IO } from '../io.js';

/**
 * `vvkit report <file.json> --format <fmt>`: re-format a saved JSON report. Always exits 0 on
 * success (the verdict lives in the report), so CI steps can pipe it without `|| true`.
 */
export function reportCommand(
  io: IO,
  file: string,
  opts: { format?: OutputFormat; maxFindings?: number; budgetTokens?: number },
): number {
  const path = resolve(io.cwd, file);
  if (!existsSync(path)) throw new UsageError(`report file not found: ${file}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new UsageError(`${file} is not valid JSON`);
  }
  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new UsageError(
      `${file} is not a vvkit report${first ? ` (${first.path.join('.') || '(root)'}: ${first.message})` : ''}`,
    );
  }
  const text = formatReport(parsed.data, opts.format ?? 'pretty', {
    color: useColor(io),
    ...(opts.maxFindings !== undefined ? { maxFindings: opts.maxFindings } : {}),
    ...(opts.budgetTokens !== undefined ? { budgetTokens: opts.budgetTokens } : {}),
  });
  io.stdout(text.endsWith('\n') ? text : `${text}\n`);
  return 0;
}
