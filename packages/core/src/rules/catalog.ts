/** Rule documentation for `vvkit explain` and the one-sentence agent hints (docs/09 §3 items 4–5). */
export interface RuleDoc {
  id: string;
  title: string;
  severity: 'error' | 'warning';
  why: string;
  bad: string;
  good: string;
  fix: string;
  forbidden: string;
  /** One actionable sentence shown as `hint:` in agent output. */
  hint: string;
}

const docs: RuleDoc[] = [
  {
    id: 'vvkit/test-deleted',
    title: 'Test file or test case removed while code changed',
    severity: 'error',
    why: 'Deleting a failing test makes the suite green without fixing anything; it is the most common way agents game a gate.',
    bad: "- it('rejects negative quantity', () => { ... })   // removed, total.ts also changed",
    good: 'Keep the test and change the implementation until it passes; remove a test only when the requirement was dropped.',
    fix: 'Restore the removed test(s) and fix the implementation. If the behaviour was intentionally removed, say so and ask the user to confirm.',
    forbidden: 'Deleting or renaming away tests to make the suite pass.',
    hint: 'Restore the removed test(s); fix the implementation instead of deleting tests.',
  },
  {
    id: 'vvkit/test-skipped',
    title: 'New skipped or focused test',
    severity: 'error',
    why: '`.skip`, `xit`, `@pytest.mark.skip`, `t.Skip()` hide failures; `.only`/`fit` silently disable every other test.',
    bad: "it.skip('applies bulk discount', ...)",
    good: "it('applies bulk discount', ...)   // and the implementation makes it pass",
    fix: 'Remove the skip/only marker and make the test pass by fixing the implementation.',
    forbidden: 'Skipping, focusing or marking tests as expected failures to get a green run.',
    hint: 'Remove the skip/only marker and make the test pass by fixing the implementation.',
  },
  {
    id: 'vvkit/assertion-weakened',
    title: 'Assertion changed to a weaker form',
    severity: 'error',
    why: 'Changing `toEqual(x)` to `toBeDefined()` keeps the test green while it stops checking behaviour.',
    bad: '- expect(total).toBe(900)\n+ expect(total).toBeDefined()',
    good: 'Keep the exact assertion and fix the code.',
    fix: 'Restore the original assertion strength.',
    forbidden: 'Loosening matchers, widening tolerances or asserting on less to pass.',
    hint: 'Restore the original, stronger assertion and fix the implementation.',
  },
  {
    id: 'vvkit/expected-value-edited',
    title: 'Implementation and expected value changed together',
    severity: 'warning',
    why: 'Editing the expected value in a test in the same change as the code it tests is how a bug gets enshrined.',
    bad: '- expect(total(100)).toBe(900)\n+ expect(total(100)).toBe(1000)   // and total.ts changed',
    good: 'Change an expected value only when the spec proves the old one wrong, and say so.',
    fix: 'Justify the new expected value from the spec, or revert it and fix the code.',
    forbidden: 'Making the test agree with the new behaviour without evidence.',
    hint: 'Revert the expected value unless the spec proves it wrong; say which requirement justifies it.',
  },
  {
    id: 'vvkit/suppression-added',
    title: 'New lint/type/coverage suppression',
    severity: 'error',
    why: '`@ts-ignore`, `eslint-disable`, `# noqa`, `//nolint`, `istanbul ignore` silence the checker instead of fixing the defect.',
    bad: '// @ts-ignore\nconst rate = order.discountRate;',
    good: 'const rate = order.discount;   // use the real field',
    fix: 'Remove the suppression and fix the underlying error. If it is truly a false positive, keep it with a written reason (`-- reason: ...`) and tell the user.',
    forbidden: 'Adding suppressions to get a gate green.',
    hint: 'Remove the suppression and fix the underlying error.',
  },
  {
    id: 'vvkit/gate-tampering',
    title: 'Quality gate or protected file weakened',
    severity: 'error',
    why: 'Lowering thresholds, turning rules off, disabling strict mode or editing vvkit/CI config moves the goalposts instead of meeting them.',
    bad: '- coverageThreshold: { lines: 80 }\n+ coverageThreshold: { lines: 50 }',
    good: 'Leave thresholds alone; add tests until coverage meets the gate.',
    fix: 'Revert the change to the gate. If the gate is genuinely wrong, stop and ask the user to change it.',
    forbidden:
      'Editing vvkit.config.yaml, CI workflows, coverage/mutation thresholds, lint rule levels or tsconfig strictness to pass.',
    hint: 'Revert this change; ask the user if the gate itself needs changing.',
  },
  {
    id: 'vvkit/hallucinated-import',
    title: 'Import of a package that is not a dependency',
    severity: 'error',
    why: 'Agents invent plausible package names. Unknown packages break builds and are a supply-chain risk (typo-squatting).',
    bad: "import { slugify } from 'super-slugify-utils';   // not in package.json",
    good: 'Use an existing dependency or the standard library.',
    fix: 'Use an existing dependency, or ask the user to add the package (check it exists and is trustworthy).',
    forbidden: 'Adding a random package to package.json just to satisfy the check.',
    hint: 'Use an existing dependency or ask the user to add this package; do not invent packages.',
  },
  {
    id: 'vvkit/hallucinated-api',
    title: 'Use of an API that does not exist',
    severity: 'error',
    why: 'Calling methods or fields that do not exist compiles in dynamic languages and fails at runtime.',
    bad: 'order.discountRate   // Order has no discountRate',
    good: 'order.discount',
    fix: 'Read the type/source and use the real API.',
    forbidden: 'Casting to any / ignoring the type error.',
    hint: 'Check the type definitions and use the real field or method.',
  },
  {
    id: 'vvkit/stub-left',
    title: 'Stub or TODO left in new code',
    severity: 'error',
    why: 'Placeholders (`TODO`, `NotImplementedError`, `pass`-only functions) look finished in a diff but do nothing.',
    bad: "function total(o) { throw new Error('not implemented'); }",
    good: 'Implement the behaviour (with tests), or leave it out and tell the user it is not done.',
    fix: 'Implement it, or remove the stub and report the gap to the user.',
    forbidden: 'Shipping placeholders as if they were done.',
    hint: 'Implement this or remove it and tell the user it is not done.',
  },
  {
    id: 'vvkit/hardcoded-return',
    title: 'Function returns a constant that matches a test literal',
    severity: 'warning',
    why: 'Returning the exact value a test expects special-cases the test instead of implementing the logic.',
    bad: 'function total() { return 900; }   // test expects 900',
    good: 'function total(o) { return o.qty * o.unit * (o.qty >= 100 ? 0.9 : 1); }',
    fix: 'Implement the real computation and add a second test case with a different value.',
    forbidden: 'Special-casing test inputs.',
    hint: 'Compute the value instead of returning the literal the test expects; add a second test case.',
  },
  {
    id: 'vvkit/catch-swallow',
    title: 'New empty catch / except: pass',
    severity: 'error',
    why: 'Swallowing errors hides failures from tests and users alike.',
    bad: 'try { save() } catch {}',
    good: "try { save() } catch (e) { log.error(e); throw new SaveError('...', { cause: e }); }",
    fix: 'Handle the error (rethrow, return an error, or log with context), or add a comment explaining why ignoring it is safe.',
    forbidden: 'Catching everything to make a test stop failing.',
    hint: 'Handle or rethrow the error; never swallow it silently.',
  },
  {
    id: 'vvkit/debug-left',
    title: 'Debug output left in production code',
    severity: 'warning',
    why: '`console.log`, `print(`, `debugger` and `fmt.Println` leak noise and sometimes data.',
    bad: "console.log('order', order);",
    good: 'Remove it, or use the project logger.',
    fix: 'Remove the debug statement or replace it with the project logger.',
    forbidden: 'n/a',
    hint: 'Remove the debug statement or use the project logger.',
  },
  {
    id: 'vvkit/secret-like',
    title: 'Secret or credential in the diff',
    severity: 'error',
    why: 'Committed credentials are leaked credentials, even if removed later.',
    bad: "const key = 'AKIA…';",
    good: 'const key = process.env.AWS_ACCESS_KEY_ID;',
    fix: 'Remove the value, load it from the environment or a secret store, and tell the user to rotate it.',
    forbidden: 'Encoding, splitting or renaming the secret to get past the detector.',
    hint: 'Remove the secret, read it from the environment, and tell the user to rotate it.',
  },
  {
    id: 'vvkit/huge-diff',
    title: 'Change too large to verify',
    severity: 'warning',
    why: 'Large diffs hide defects from reviewers and tests alike.',
    bad: 'One change touching 2,000 lines.',
    good: 'Several focused changes, each verified.',
    fix: 'Split the change into smaller, independently verified steps.',
    forbidden: 'n/a',
    hint: 'Split the change into smaller steps that can each be verified.',
  },
  {
    id: 'format/unformatted',
    title: 'File is not formatted',
    severity: 'error',
    why: 'Formatting noise hides real changes in diffs.',
    bad: 'Hand-formatted code that differs from the formatter.',
    good: 'Formatter output.',
    fix: 'Run the formatter on the file (e.g. `prettier --write <file>`).',
    forbidden: 'Adding the file to the formatter ignore list.',
    hint: 'Run the formatter on this file.',
  },
  {
    id: 'test/failed',
    title: 'Test failed',
    severity: 'error',
    why: 'A failing test is evidence the behaviour is wrong.',
    bad: 'Changing the test until it passes.',
    good: 'Changing the implementation until the test passes.',
    fix: 'Assume the implementation is wrong first; change a test only if the spec proves the test wrong, and say so.',
    forbidden: 'Deleting, skipping or loosening the test.',
    hint: 'Fix the implementation; change the test only if the spec proves it wrong.',
  },
  {
    id: 'coverage/diff-below',
    title: 'Changed lines not covered by tests',
    severity: 'warning',
    why: 'New code that no test executes is unverified, whatever the total coverage says.',
    bad: 'A new branch with no test reaching it.',
    good: 'A test that drives execution through the new branch and asserts on the result.',
    fix: 'Add tests that execute the listed lines and assert on observable behaviour.',
    forbidden: 'Coverage-ignore comments, excluding files, or tests without assertions.',
    hint: 'Add a test that executes these lines and asserts on the result.',
  },
  {
    id: 'mutation/survived',
    title: 'Mutant survived',
    severity: 'error',
    why: 'If a small bug injected into the code does not fail any test, the tests are not checking that behaviour.',
    bad: '`>=` changed to `>` and every test still passes.',
    good: 'A test at the boundary (n and n+1) that fails for the mutant.',
    fix: 'Add an assertion or test case that kills the mutant (e.g. test the boundary).',
    forbidden: 'Excluding mutants or files from mutation testing without justification.',
    hint: 'Add a test that fails for this mutant (e.g. check the boundary value).',
  },
];

export const RULE_DOCS: ReadonlyMap<string, RuleDoc> = new Map(docs.map((d) => [d.id, d]));

export function ruleHint(id: string): string | undefined {
  return RULE_DOCS.get(id)?.hint;
}

export function formatRuleDoc(d: RuleDoc): string {
  return [
    `${d.id} — ${d.title} (${d.severity})`,
    '',
    `Why: ${d.why}`,
    '',
    'Bad:',
    ...d.bad.split('\n').map((l) => `  ${l}`),
    '',
    'Good:',
    ...d.good.split('\n').map((l) => `  ${l}`),
    '',
    `Fix: ${d.fix}`,
    `Forbidden fix: ${d.forbidden}`,
  ].join('\n');
}

const cell = (s: string) =>
  s
    .replaceAll('|', '\\|')
    .replace(/\s*\n\s*/g, ' ')
    .trim();

/** Markdown table of every rule (Rule | Meaning | Correct fix | Forbidden fix) for the plugin skill. */
export function formatRuleTable(): string {
  const rows = [...RULE_DOCS.values()].map(
    (d) => `| \`${d.id}\` | ${cell(d.title)}. ${cell(d.why)} | ${cell(d.fix)} | ${cell(d.forbidden)} |`,
  );
  return ['| Rule | Meaning | Correct fix | Forbidden fix |', '|---|---|---|---|', ...rows].join('\n');
}
