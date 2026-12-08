import { describe, expect, it } from 'vitest';
import { formatDuration, formatReport } from '../src/report/formatters/index.js';
import {
  buildReport,
  makeFinding,
  type CheckResult,
  type Finding,
  type Report,
} from '../src/report/model.js';

const f = (o: Partial<Finding> & Pick<Finding, 'checkId' | 'ruleId' | 'message'>) =>
  makeFinding({ severity: 'error', ...o });

const check = (o: Partial<CheckResult> & Pick<CheckResult, 'id' | 'status'>): CheckResult => ({
  durationMs: 100,
  cached: false,
  findings: [],
  ...o,
});

function report(checks: CheckResult[], profile = 'fast', durationMs = 4200): Report {
  return buildReport({
    toolVersion: '0.1.0',
    profile,
    startedAt: new Date('2026-12-08T10:00:00Z'),
    durationMs,
    scope: { mode: 'diff', base: 'abc123', files: 3, impactedTests: 0 },
    checks,
    runId: 'RUN',
  });
}

/** The report behind the example in docs/04 §5. */
const docsExample = report([
  check({
    id: 'lint',
    status: 'fail',
    findings: [
      f({
        checkId: 'lint',
        ruleId: 'eslint/no-floating-promises',
        message: 'Promise not awaited.',
        location: { file: 'src/orders/sync.ts', startLine: 17 },
        fixHint: 'await it or handle the rejection explicitly.',
      }),
      f({
        checkId: 'lint',
        ruleId: 'eslint/no-console',
        severity: 'warning',
        message: 'Unexpected console statement.',
        location: { file: 'src/orders/sync.ts', startLine: 3 },
      }),
    ],
  }),
  check({
    id: 'typecheck',
    status: 'fail',
    findings: [
      f({
        checkId: 'typecheck',
        ruleId: 'typecheck',
        message: "Property 'discountRate' does not exist on type 'Order'.",
        location: { file: 'src/orders/total.ts', startLine: 42 },
        fixHint: "The Order type has 'discount' (number). Do not invent fields; check src/orders/types.ts.",
      }),
    ],
  }),
  check({
    id: 'ai-guard',
    status: 'fail',
    findings: [
      f({
        checkId: 'ai-guard',
        ruleId: 'vvkit/test-skipped',
        message: 'New `.skip` on "applies bulk discount".',
        location: { file: 'test/orders.test.ts', startLine: 88 },
        fixHint: 'Remove .skip and make the test pass by fixing the implementation.',
      }),
    ],
  }),
]);

describe('formatDuration', () => {
  it.each([
    [0, '0.0s'],
    [4200, '4.2s'],
    [59_949, '59.9s'],
    [60_000, '1m00s'],
    [252_000, '4m12s'],
  ])('%i ms → %s', (ms, s) => expect(formatDuration(ms)).toBe(s));
});

describe('json format', () => {
  it('is the full report, pretty-printed, and round-trips', () => {
    const out = formatReport(docsExample, 'json');
    expect(JSON.parse(out)).toEqual(docsExample);
    expect(out).toContain('\n  "reportVersion": "1.0"');
  });
});

describe('agent format', () => {
  it('matches the docs/04 §5 example exactly', () => {
    expect(formatReport(docsExample, 'agent')).toBe(
      [
        'VVKIT: FAIL (profile=fast, 3 errors, 1 warning, 4.2s)',
        'Fix these in order. Do not weaken tests, add suppressions, or edit vvkit config to pass.',
        '',
        "1. [typecheck] src/orders/total.ts:42 — Property 'discountRate' does not exist on type 'Order'.",
        "   hint: The Order type has 'discount' (number). Do not invent fields; check src/orders/types.ts.",
        '2. [ai-guard vvkit/test-skipped] test/orders.test.ts:88 — New `.skip` on "applies bulk discount".',
        '   hint: Remove .skip and make the test pass by fixing the implementation.',
        '3. [lint eslint/no-floating-promises] src/orders/sync.ts:17 — Promise not awaited.',
        '   hint: await it or handle the rejection explicitly.',
        '(+1 warning hidden; run `vvkit check --format pretty` for everything)',
      ].join('\n'),
    );
  });

  it('collapses the same rule in the same file into one item with a count', () => {
    const lines = [5, 9, 30].map((n) =>
      f({
        checkId: 'lint',
        ruleId: 'eslint/no-unused-vars',
        message: 'x is unused.',
        location: { file: 'a.ts', startLine: n },
      }),
    );
    const out = formatReport(report([check({ id: 'lint', status: 'fail', findings: lines })]), 'agent');
    expect(out).toContain('1. [lint eslint/no-unused-vars] a.ts:5 (×3: lines 5, 9, 30) — x is unused.');
    expect(out).not.toContain('2.');
  });

  it('lists a failed gate without findings as its own item', () => {
    const out = formatReport(
      report([check({ id: 'coverage', status: 'fail', message: 'diff coverage 62% < 80%' })], 'standard'),
      'agent',
    );
    expect(out).toContain('1. [coverage] gate failed — diff coverage 62% < 80%');
  });

  it('orders errors by check priority, then file and line', () => {
    const out = formatReport(
      report([
        check({
          id: 'test',
          status: 'fail',
          findings: [f({ checkId: 'test', ruleId: 'test/failed', message: 'T' })],
        }),
        check({
          id: 'lint',
          status: 'fail',
          findings: [
            f({ checkId: 'lint', ruleId: 'r2', message: 'B', location: { file: 'b.ts', startLine: 1 } }),
            f({ checkId: 'lint', ruleId: 'r1', message: 'A2', location: { file: 'a.ts', startLine: 9 } }),
            f({ checkId: 'lint', ruleId: 'r3', message: 'A1', location: { file: 'a.ts', startLine: 2 } }),
          ],
        }),
      ]),
      'agent',
    );
    const order = ['A1', 'A2', '— B', 'failed] T'].map((s) => out.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order.every((i) => i > 0)).toBe(true);
  });

  it('respects --max-findings and reports hidden errors', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      f({ checkId: 'lint', ruleId: `r${i}`, message: `m${i}`, location: { file: 'a.ts', startLine: i + 1 } }),
    );
    const out = formatReport(report([check({ id: 'lint', status: 'fail', findings: many })]), 'agent', {
      maxFindings: 5,
    });
    expect(out).toContain('5. [lint r4]');
    expect(out).not.toContain('6. ');
    expect(out).toContain('(+15 errors hidden;');
  });

  it('stays within the token budget (≈ chars ÷ 4) but always shows the first item', () => {
    const many = Array.from({ length: 50 }, (_, i) =>
      f({
        checkId: 'lint',
        ruleId: `r${i}`,
        message: 'x'.repeat(200),
        location: { file: 'a.ts', startLine: i + 1 },
      }),
    );
    const out = formatReport(report([check({ id: 'lint', status: 'fail', findings: many })]), 'agent', {
      budgetTokens: 300,
      maxFindings: 50,
    });
    expect(out.length).toBeLessThanOrEqual(300 * 4);
    expect(out).toContain('1. [lint r0]');
    expect(out).toMatch(/\(\+\d+ errors hidden;/);

    const tiny = formatReport(report([check({ id: 'lint', status: 'fail', findings: many })]), 'agent', {
      budgetTokens: 10,
    });
    expect(tiny).toContain('1. [lint r0]');
  });

  it('shows warnings when there are no errors, and no anti-gaming line on pass', () => {
    const out = formatReport(
      report([
        check({
          id: 'lint',
          status: 'pass',
          findings: [
            f({
              checkId: 'lint',
              ruleId: 'r',
              severity: 'warning',
              message: 'meh',
              location: { file: 'a.ts', startLine: 1 },
            }),
          ],
        }),
      ]),
      'agent',
    );
    expect(out).toBe('VVKIT: PASS (profile=fast, 0 errors, 1 warning, 4.2s)\n1. [lint r] a.ts:1 — meh');
  });

  it('omits info findings', () => {
    const out = formatReport(
      report([
        check({
          id: 'lint',
          status: 'pass',
          findings: [f({ checkId: 'lint', ruleId: 'r', severity: 'info', message: 'fyi' })],
        }),
      ]),
      'agent',
    );
    expect(out).toBe('VVKIT: PASS (profile=fast, 0 errors, 0 warnings, 4.2s)');
  });

  it('explains errored and skipped checks without blaming the code', () => {
    const out = formatReport(
      report([
        check({ id: 'test', status: 'error', message: 'timed out after 180s' }),
        check({ id: 'mutation', status: 'skipped', message: 'requires test to pass (it was error)' }),
      ]),
      'agent',
    );
    expect(out.split('\n')).toEqual([
      'VVKIT: ERROR (profile=fast, 0 errors, 0 warnings, 4.2s)',
      'vvkit could not run some checks. This is a tooling problem, not a code defect; tell the user.',
      '- [test] timed out after 180s',
      'Skipped: mutation (requires test to pass (it was error))',
    ]);
  });

  it('marks interrupted runs', () => {
    const r = report([]);
    r.run.interrupted = true;
    expect(formatReport(r, 'agent')).toBe(
      'VVKIT: PASS (profile=fast, 0 errors, 0 warnings, 4.2s, interrupted)',
    );
  });

  it('prints location-less findings without a location', () => {
    const out = formatReport(
      report([
        check({
          id: 'ai-guard',
          status: 'fail',
          findings: [f({ checkId: 'ai-guard', ruleId: 'vvkit/huge-diff', message: 'Too big.' })],
        }),
      ]),
      'agent',
    );
    expect(out).toContain('1. [ai-guard vvkit/huge-diff] Too big.');
  });
});

describe('pretty format', () => {
  it('renders a readable, uncolored report', () => {
    const out = formatReport(
      report([
        ...docsExample.checks,
        check({ id: 'test', status: 'error', message: 'timed out after 180s', durationMs: 180_000 }),
        check({
          id: 'mutation',
          status: 'skipped',
          message: 'requires test to pass (it was error)',
          durationMs: 0,
        }),
        check({ id: 'format', status: 'pass', cached: true }),
      ]),
      'pretty',
      { color: false },
    );
    expect(out).toMatchInlineSnapshot(`
      "vvkit  FAIL  profile fast · diff vs abc123 · 3 files · 4.2s

      ✖ lint        fail      0.1s  1 error, 1 warning
        src/orders/sync.ts:17  error    eslint/no-floating-promises  Promise not awaited.
          hint: await it or handle the rejection explicitly.
        src/orders/sync.ts:3   warning  eslint/no-console  Unexpected console statement.
      ✖ typecheck   fail      0.1s  1 error
        src/orders/total.ts:42  error  Property 'discountRate' does not exist on type 'Order'.
          hint: The Order type has 'discount' (number). Do not invent fields; check src/orders/types.ts.
      ✖ ai-guard    fail      0.1s  1 error
        test/orders.test.ts:88  error  vvkit/test-skipped  New \`.skip\` on "applies bulk discount".
          hint: Remove .skip and make the test pass by fixing the implementation.
      ! test        error     3m00s  timed out after 180s
      - mutation    skipped   requires test to pass (it was error)
      ✔ format      pass      cached

      3 errors, 1 warning · failed: lint, typecheck, ai-guard · errored: test · skipped: mutation"
    `);
  });

  it('uses ANSI colors only when asked', () => {
    const r = report([check({ id: 'lint', status: 'pass' })]);
    expect(formatReport(r, 'pretty', { color: true })).toContain('\u001b[32m');
    expect(formatReport(r, 'pretty', { color: false })).not.toContain('\u001b[');
  });
});

describe('formatReport', () => {
  it('rejects formats that are not implemented yet', () => {
    expect(() => formatReport(docsExample, 'sarif')).toThrow(/not available yet/);
  });
});
