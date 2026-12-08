import { describe, expect, it } from 'vitest';
import {
  escapeXml,
  formatDuration,
  formatReport,
  mdCode,
  mdText,
  OUTPUT_FORMATS,
  type OutputFormat,
  sarifUri,
} from '../src/report/formatters/index.js';
import { findAll, parseXml } from '../src/util/xml.js';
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

/** Every status, a metric-only gate failure, awkward text, and a file-level finding. */
const mixed = report(
  [
    ...docsExample.checks,
    check({ id: 'coverage', status: 'fail', message: 'diff coverage 51% < 80%' }),
    check({
      id: 'test',
      status: 'error',
      message: 'vitest crashed',
      findings: [
        f({
          checkId: 'test',
          ruleId: 'test/failed',
          message: 'expected <a & "b"> | `x`\nsecond line',
          location: { file: 'src/my file.ts', startLine: 0 },
          evidence: 'stack\u0001trace',
        }),
      ],
    }),
    check({ id: 'mutation', status: 'skipped', message: 'not implemented yet' }),
    check({
      id: 'format',
      status: 'pass',
      findings: [f({ checkId: 'format', ruleId: 'format/x', severity: 'info', message: 'note' })],
    }),
  ],
  'standard',
);

describe('formatReport', () => {
  it('rejects formats that are not implemented yet', () => {
    expect(() => formatReport(docsExample, 'xml' as OutputFormat)).toThrow(
      'format "xml" is not available (use one of: pretty, json, sarif, junit, md, agent)',
    );
  });

  it.each(OUTPUT_FORMATS)('%s is implemented for every status', (fmt) => {
    expect(formatReport(mixed, fmt).length).toBeGreaterThan(0);
  });
});

describe('sarif', () => {
  const sarif = JSON.parse(formatReport(mixed, 'sarif')) as {
    $schema: string;
    version: string;
    runs: Array<{
      tool: {
        driver: {
          name: string;
          version: string;
          rules: Array<{ id: string; defaultConfiguration: { level: string }; help?: { text: string } }>;
        };
      };
      automationDetails: { id: string };
      invocations: Array<{
        executionSuccessful: boolean;
        toolExecutionNotifications?: Array<{ level: string; message: { text: string } }>;
      }>;
      results: Array<{
        ruleId: string;
        ruleIndex: number;
        level: string;
        message: { text: string };
        locations?: Array<{
          physicalLocation: { artifactLocation: { uri: string }; region?: { startLine: number } };
        }>;
        partialFingerprints: Record<string, string>;
      }>;
      properties: { status: string };
    }>;
  };

  it('is SARIF 2.1.0 with one run per check, each with a unique driver and category', () => {
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.$schema).toMatch(/sarif-2\.1\.0/);
    expect(sarif.runs.map((r) => r.properties.status)).toEqual(mixed.checks.map((c) => c.status));
    const names = sarif.runs.map((r) => r.tool.driver.name);
    expect(new Set(names).size).toBe(names.length);
    expect(sarif.runs.map((r) => r.automationDetails.id)).toContain('vvkit/lint/');
    expect(sarif.runs[0]!.tool.driver.version).toBe('0.1.0');
  });

  it('maps every finding to a result whose ruleIndex points at its rule', () => {
    for (const [i, run] of sarif.runs.entries()) {
      expect(run.results).toHaveLength(mixed.checks[i]!.findings.length);
      for (const r of run.results) {
        expect(run.tool.driver.rules[r.ruleIndex]!.id).toBe(r.ruleId);
        expect(r.partialFingerprints['vvkitFingerprint/v1']).toMatch(/^[0-9a-f]{16}$/);
      }
    }
  });

  it.each([
    ['error', 'error'],
    ['warning', 'warning'],
    ['info', 'note'],
  ])('severity %s → level %s', (sev, level) => {
    const r = sarif.runs
      .flatMap((x) => x.results)
      .find(
        (x) => mixed.checks.flatMap((c) => c.findings).find((f) => f.ruleId === x.ruleId)?.severity === sev,
      );
    expect(r?.level).toBe(level);
  });

  it('writes 1-based regions, omits the region for file-level findings, and encodes URIs', () => {
    const lint = sarif.runs.find((r) => r.tool.driver.name === 'vvkit-lint')!;
    expect(lint.results[0]!.locations![0]!.physicalLocation).toEqual({
      artifactLocation: { uri: 'src/orders/sync.ts', uriBaseId: '%SRCROOT%' },
      region: { startLine: 17 },
    });
    expect(lint.results[0]!.message.text).toBe(
      'Promise not awaited.\nHint: await it or handle the rejection explicitly.',
    );
    const test = sarif.runs.find((r) => r.tool.driver.name === 'vvkit-test')!;
    expect(test.results[0]!.locations![0]!.physicalLocation).toEqual({
      artifactLocation: { uri: 'src/my%20file.ts', uriBaseId: '%SRCROOT%' },
    });
  });

  it('documents catalog rules and reports tool errors and skips as notifications', () => {
    const guard = sarif.runs.find((r) => r.tool.driver.name === 'vvkit-ai-guard')!;
    expect(guard.tool.driver.rules[0]!.help?.text).toContain('Forbidden fix:');
    const test = sarif.runs.find((r) => r.tool.driver.name === 'vvkit-test')!;
    expect(test.invocations[0]).toEqual({
      executionSuccessful: false,
      toolExecutionNotifications: [{ level: 'error', message: { text: 'test error: vitest crashed' } }],
    });
    const mut = sarif.runs.find((r) => r.tool.driver.name === 'vvkit-mutation')!;
    expect(mut.invocations[0]!.toolExecutionNotifications![0]!.level).toBe('note');
    const cov = sarif.runs.find((r) => r.tool.driver.name === 'vvkit-coverage')!;
    expect(cov.invocations[0]!.toolExecutionNotifications![0]!.message.text).toBe(
      'coverage fail: diff coverage 51% < 80%',
    );
  });

  it.each([
    ['a/b.ts', 'a/b.ts'],
    ['./a/b.ts', 'a/b.ts'],
    ['a\\b c#.ts', 'a/b%20c%23.ts'],
    ['é/ü.ts', '%C3%A9/%C3%BC.ts'],
  ])('sarifUri(%s) = %s', (file, uri) => expect(sarifUri(file)).toBe(uri));
});

describe('junit', () => {
  const xml = formatReport(mixed, 'junit');
  const doc = parseXml(xml);

  it('is well-formed with one testsuite per check and consistent totals', () => {
    const suites = findAll(doc, 'testsuite');
    expect(suites.map((s) => s.attrs.name)).toEqual(mixed.checks.map((c) => `vvkit.${c.id}`));
    const root = findAll(doc, 'testsuites')[0]!;
    for (const k of ['tests', 'failures', 'errors', 'skipped'] as const) {
      expect(Number(root.attrs[k])).toBe(suites.reduce((n, s) => n + Number(s.attrs[k]), 0));
    }
    expect(root.attrs.timestamp).toBe('2026-12-08T10:00:00Z');
  });

  it.each([
    ['lint', { tests: 3, failures: 2, errors: 0, skipped: 0 }],
    ['coverage', { tests: 1, failures: 1, errors: 0, skipped: 0 }],
    ['test', { tests: 2, failures: 1, errors: 1, skipped: 0 }],
    ['mutation', { tests: 1, failures: 0, errors: 0, skipped: 1 }],
    ['format', { tests: 2, failures: 0, errors: 0, skipped: 0 }],
  ])('suite %s counts', (id, want) => {
    const s = findAll(doc, 'testsuite').find((x) => x.attrs.name === `vvkit.${id}`)!;
    expect({
      tests: Number(s.attrs.tests),
      failures: Number(s.attrs.failures),
      errors: Number(s.attrs.errors),
      skipped: Number(s.attrs.skipped),
    }).toEqual(want);
  });

  it('escapes markup and drops characters XML cannot hold', () => {
    expect(xml).not.toContain('\u0001');
    const fail = findAll(doc, 'failure').find((x) => x.attrs.type === 'test/failed')!;
    expect(fail.attrs.message).toBe('expected <a & "b"> | `x`\nsecond line');
    expect(fail.text).toContain('evidence: stacktrace');
  });

  it.each([
    ['a & b', 'a &amp; b'],
    ['<x y="1">', '&lt;x y=&quot;1&quot;&gt;'],
    ["it's", 'it&apos;s'],
    ['bell\u0007 tab\t', 'bell tab\t'],
    ['😀', '😀'],
  ])('escapeXml(%j) = %j', (s, want) => expect(escapeXml(s)).toBe(want));
});

describe('md', () => {
  it('renders verdict, summary table, top findings and details (golden)', () => {
    expect(formatReport(docsExample, 'md')).toMatchInlineSnapshot(`
      "## ❌ vvkit: FAIL

      profile \`fast\` · diff vs \`abc123\` · 3 files · 3 errors, 1 warning · 4.2s

      | Check | Status | Findings | Time | Notes |
      |---|---|---:|---:|---|
      | lint | ❌ fail | 2 | 0.1s |  |
      | typecheck | ❌ fail | 1 | 0.1s |  |
      | ai-guard | ❌ fail | 1 | 0.1s |  |

      ### Top findings

      1. **error** [typecheck] \`src/orders/total.ts:42\` — Property 'discountRate' does not exist on type 'Order'.
         _hint:_ The Order type has 'discount' (number). Do not invent fields; check src/orders/types.ts.
      2. **error** [ai-guard \`vvkit/test-skipped\`] \`test/orders.test.ts:88\` — New \\\`.skip\\\` on "applies bulk discount".
         _hint:_ Remove .skip and make the test pass by fixing the implementation.
      3. **error** [lint \`eslint/no-floating-promises\`] \`src/orders/sync.ts:17\` — Promise not awaited.
         _hint:_ await it or handle the rejection explicitly.
      4. **warning** [lint \`eslint/no-console\`] \`src/orders/sync.ts:3\` — Unexpected console statement.

      <details><summary>All findings (4)</summary>

      | Severity | Check | Rule | Location | Message |
      |---|---|---|---|---|
      | 🔴 error | typecheck | \`typecheck\` | \`src/orders/total.ts:42\` | Property 'discountRate' does not exist on type 'Order'.<br>_hint:_ The Order type has 'discount' (number). Do not invent fields; check src/orders/types.ts. |
      | 🔴 error | ai-guard | \`vvkit/test-skipped\` | \`test/orders.test.ts:88\` | New \\\`.skip\\\` on "applies bulk discount".<br>_hint:_ Remove .skip and make the test pass by fixing the implementation. |
      | 🔴 error | lint | \`eslint/no-floating-promises\` | \`src/orders/sync.ts:17\` | Promise not awaited.<br>_hint:_ await it or handle the rejection explicitly. |
      | 🟡 warning | lint | \`eslint/no-console\` | \`src/orders/sync.ts:3\` | Unexpected console statement. |

      </details>

      _Fix the cause; do not weaken tests, add suppressions, or loosen vvkit config._

      <sub>vvkit 0.1.0 · run \`RUN\`</sub>"
    `);
  });

  it('caps top findings, keeps all in details, and escapes table text', () => {
    const md = formatReport(mixed, 'md', { maxFindings: 2 });
    expect(md).toMatch(/^## ❌ vvkit: FAIL/);
    expect(md.match(/^\d+\. /gm)).toHaveLength(2);
    expect(md).toContain('_4 more findings below._');
    expect(md).toContain('<details><summary>All findings (6)</summary>');
    expect(md).toContain('| coverage | ❌ fail | 0 | 0.1s | diff coverage 51% < 80% |'.replace('<', '\\<'));
    expect(md).toContain('expected \\<a & "b"\\> \\| \\`x\\` second line');
    expect(md).toContain('| mutation | ⏭️ skipped | 0 | — | not implemented yet |');
  });

  it('a passing run has no findings section and no anti-gaming line', () => {
    const md = formatReport(report([check({ id: 'lint', status: 'pass', cached: true })]), 'md');
    expect(md).toMatch(/^## ✅ vvkit: PASS/);
    expect(md).toContain('| lint | ✅ pass | 0 | 0.1s (cached) |  |');
    expect(md).not.toContain('Top findings');
    expect(md).not.toContain('do not weaken');
  });

  it.each([
    ['a', '`a`'],
    ['a`b', '``a`b``'],
    ['`a', '`` `a ``'],
    ['a|b', '`a\\|b`'],
  ])('mdCode(%j) = %j', (s, want) => expect(mdCode(s)).toBe(want));

  it.each([
    ['a*b_c', 'a\\*b\\_c'],
    ['x\n  y', 'x y'],
    ['<script>', '\\<script\\>'],
  ])('mdText(%j) = %j', (s, want) => expect(mdText(s)).toBe(want));
});
