import type { Gate } from '../config/schema.js';
import type { CheckResult, Finding } from '../report/model.js';

export type FailOn = 'error' | 'warning';
export type Metrics = NonNullable<CheckResult['metrics']>;

export interface GateInput {
  findings: readonly Finding[];
  metrics?: Metrics;
}

export interface GateResult {
  status: 'pass' | 'fail';
  /** One short sentence per violated rule, e.g. "diff coverage 62% < 80%". */
  reasons: string[];
}

const num = (m: Metrics | undefined, k: string): number | undefined =>
  typeof m?.[k] === 'number' ? m[k] : undefined;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Evaluate one check's gate (docs/02 §7). `maxErrors` defaults to 0 for every check, so an
 * error-severity finding always fails unless the config explicitly allows some. With
 * `failOn: warning`, warnings count as errors. Metric rules only apply when the metric exists.
 */
export function evaluateGate(gate: Gate, input: GateInput, failOn: FailOn = 'error'): GateResult {
  const reasons: string[] = [];
  const errors = input.findings.filter((f) => f.severity === 'error').length;
  const warnings = input.findings.filter((f) => f.severity === 'warning').length;
  const m = input.metrics;

  const maxErrors = gate.maxErrors ?? 0;
  const counted = failOn === 'warning' ? errors + warnings : errors;
  if (counted > maxErrors) {
    const what = failOn === 'warning' ? plural(counted, 'error/warning') : plural(counted, 'error');
    reasons.push(`${what} > max ${maxErrors}`);
  }
  if (gate.maxWarnings !== undefined && warnings > gate.maxWarnings) {
    reasons.push(`${plural(warnings, 'warning')} > max ${gate.maxWarnings}`);
  }
  if (gate.maxFindings !== undefined && errors + warnings > gate.maxFindings) {
    reasons.push(`${plural(errors + warnings, 'finding')} > max ${gate.maxFindings}`);
  }

  const failed = num(m, 'failed');
  if (gate.maxFailures !== undefined && failed !== undefined && failed > gate.maxFailures) {
    reasons.push(`${plural(failed, 'failing test')} > max ${gate.maxFailures}`);
  }
  const skippedNew = num(m, 'skippedNew');
  if (gate.allowSkippedNew === false && skippedNew !== undefined && skippedNew > 0) {
    reasons.push(`${plural(skippedNew, 'skipped test')} in new test files`);
  }
  const diffCov = num(m, 'diffCoverage');
  if (gate.minDiffCoverage !== undefined && diffCov !== undefined && diffCov < gate.minDiffCoverage) {
    reasons.push(`diff coverage ${diffCov}% < ${gate.minDiffCoverage}%`);
  }
  const delta = num(m, 'totalDelta');
  if (gate.minTotalDelta !== undefined && delta !== undefined && delta < gate.minTotalDelta) {
    reasons.push(`total coverage changed by ${delta} points < ${gate.minTotalDelta}`);
  }
  const score = num(m, 'score');
  if (gate.minScore !== undefined && score !== undefined && score < gate.minScore) {
    reasons.push(`score ${score} < ${gate.minScore}`);
  }
  const uncovered = num(m, 'uncoveredReqs');
  if (gate.requireAllReqsCovered && uncovered !== undefined && uncovered > 0) {
    reasons.push(`${plural(uncovered, 'requirement')} without a passing test`);
  }

  return { status: reasons.length ? 'fail' : 'pass', reasons };
}
