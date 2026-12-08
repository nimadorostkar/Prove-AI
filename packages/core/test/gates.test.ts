import { describe, expect, it } from 'vitest';
import type { Gate } from '../src/config/schema.js';
import { makeFinding, type Severity } from '../src/report/model.js';
import { evaluateGate, type FailOn, type Metrics } from '../src/score/gates.js';

const f = (severity: Severity) =>
  makeFinding({ checkId: 'lint', ruleId: 'x/y', severity, message: `m-${Math.random()}` });
const findings = (errors: number, warnings = 0) => [
  ...Array.from({ length: errors }, () => f('error')),
  ...Array.from({ length: warnings }, () => f('warning')),
];

describe('evaluateGate', () => {
  const cases: [string, Gate, ReturnType<typeof findings>, Metrics | undefined, FailOn, string[]][] = [
    ['no findings passes', {}, [], undefined, 'error', []],
    ['maxErrors defaults to 0', {}, findings(1), undefined, 'error', ['1 error > max 0']],
    ['explicit maxErrors allows some', { maxErrors: 2 }, findings(2), undefined, 'error', []],
    ['explicit maxErrors exceeded', { maxErrors: 2 }, findings(3), undefined, 'error', ['3 errors > max 2']],
    ['warnings pass by default', {}, findings(0, 5), undefined, 'error', []],
    [
      'fail-on warning counts warnings',
      {},
      findings(0, 2),
      undefined,
      'warning',
      ['2 error/warnings > max 0'],
    ],
    ['maxWarnings', { maxWarnings: 1 }, findings(0, 2), undefined, 'error', ['2 warnings > max 1']],
    [
      'maxFindings counts both',
      { maxFindings: 0, maxErrors: 9 },
      findings(1, 1),
      undefined,
      'error',
      ['2 findings > max 0'],
    ],
    ['maxFailures', { maxFailures: 0 }, [], { failed: 2 }, 'error', ['2 failing tests > max 0']],
    ['maxFailures ignored without metric', { maxFailures: 0 }, [], {}, 'error', []],
    [
      'skipped new tests',
      { allowSkippedNew: false },
      [],
      { skippedNew: 1 },
      'error',
      ['1 skipped test in new test files'],
    ],
    ['skipped new allowed', { allowSkippedNew: true }, [], { skippedNew: 1 }, 'error', []],
    [
      'diff coverage below',
      { minDiffCoverage: 80 },
      [],
      { diffCoverage: 62.5 },
      'error',
      ['diff coverage 62.5% < 80%'],
    ],
    ['diff coverage at threshold', { minDiffCoverage: 80 }, [], { diffCoverage: 80 }, 'error', []],
    [
      'total delta',
      { minTotalDelta: -0.5 },
      [],
      { totalDelta: -1 },
      'error',
      ['total coverage changed by -1 points < -0.5'],
    ],
    ['mutation score', { minScore: 70 }, [], { score: 69 }, 'error', ['score 69 < 70']],
    [
      'trace',
      { requireAllReqsCovered: true },
      [],
      { uncoveredReqs: 2 },
      'error',
      ['2 requirements without a passing test'],
    ],
    [
      'several reasons at once',
      { minDiffCoverage: 80, maxFailures: 0 },
      findings(1),
      { failed: 1, diffCoverage: 10 },
      'error',
      ['1 error > max 0', '1 failing test > max 0', 'diff coverage 10% < 80%'],
    ],
  ];

  it.each(cases)('%s', (_name, gate, fs, metrics, failOn, reasons) => {
    const r = evaluateGate(gate, { findings: fs, ...(metrics ? { metrics } : {}) }, failOn);
    expect(r.reasons).toEqual(reasons);
    expect(r.status).toBe(reasons.length ? 'fail' : 'pass');
  });

  it('info findings never count', () => {
    expect(evaluateGate({ maxFindings: 0 }, { findings: [f('info')] }).status).toBe('pass');
  });
});
