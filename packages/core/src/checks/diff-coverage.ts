import type { FileCoverage } from '../parsers/index.js';
import { makeFinding, type Finding } from '../report/model.js';
import { ruleHint } from '../rules/catalog.js';
import { toRanges } from '../scope/diff.js';

export interface DiffCoverageResult {
  /** Percentage rounded to one decimal; null when no changed line is executable. */
  percent: number | null;
  covered: number;
  executable: number;
  /** Files whose changed lines had no coverage data at all (not instrumented). */
  unknown: string[];
  findings: Finding[];
}

const fmtRanges = (lines: number[]) =>
  toRanges(lines)
    .map(([a, b]) => (a === b ? `L${a}` : `L${a}–${b}`))
    .join(', ');

/**
 * Diff coverage = covered ∩ changed executable lines ÷ changed executable lines (docs/03 §B).
 * A line counts as executable only when the coverage report lists it, so blank lines,
 * comments and type-only code never count against the change.
 */
export function computeDiffCoverage(
  hunks: Record<string, [number, number][]>,
  coverage: Map<string, FileCoverage>,
  sourceFiles: readonly string[],
): DiffCoverageResult {
  let covered = 0;
  let executable = 0;
  const unknown: string[] = [];
  const findings: Finding[] = [];
  const hint = ruleHint('coverage/diff-below');
  for (const file of [...sourceFiles].sort()) {
    const ranges = hunks[file];
    if (!ranges?.length) continue;
    const cov = coverage.get(file);
    if (!cov) {
      unknown.push(file);
      continue;
    }
    const missed: number[] = [];
    for (const [a, b] of ranges) {
      for (let line = a; line <= b; line++) {
        const hits = cov.lines.get(line);
        if (hits === undefined) continue;
        executable++;
        if (hits > 0) covered++;
        else missed.push(line);
      }
    }
    if (missed.length) {
      findings.push(
        makeFinding({
          checkId: 'coverage',
          ruleId: 'coverage/diff-below',
          severity: 'warning',
          message: `${missed.length} changed line${missed.length === 1 ? '' : 's'} not executed by any test: ${fmtRanges(missed)}.`,
          location: { file, startLine: missed[0]!, endLine: missed[missed.length - 1]! },
          ...(hint ? { fixHint: hint } : {}),
        }),
      );
    }
  }
  const percent = executable === 0 ? null : Math.round((covered / executable) * 1000) / 10;
  return { percent, covered, executable, unknown, findings };
}
