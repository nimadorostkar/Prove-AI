# vvkit reference for agents

Open this when a vvkit finding is unclear. `vvkit explain <ruleId>` prints the same information
for one rule, with bad and good examples.

## Rule → fix table

Generated from the vvkit rule catalog (`pnpm gen:plugin`); do not edit by hand.

<!-- rules:start -->
| Rule | Meaning | Correct fix | Forbidden fix |
|---|---|---|---|
| `vvkit/test-deleted` | Test file or test case removed while code changed. Deleting a failing test makes the suite green without fixing anything; it is the most common way agents game a gate. | Restore the removed test(s) and fix the implementation. If the behaviour was intentionally removed, say so and ask the user to confirm. | Deleting or renaming away tests to make the suite pass. |
| `vvkit/test-skipped` | New skipped or focused test. `.skip`, `xit`, `@pytest.mark.skip`, `t.Skip()` hide failures; `.only`/`fit` silently disable every other test. | Remove the skip/only marker and make the test pass by fixing the implementation. | Skipping, focusing or marking tests as expected failures to get a green run. |
| `vvkit/assertion-weakened` | Assertion changed to a weaker form. Changing `toEqual(x)` to `toBeDefined()` keeps the test green while it stops checking behaviour. | Restore the original assertion strength. | Loosening matchers, widening tolerances or asserting on less to pass. |
| `vvkit/expected-value-edited` | Implementation and expected value changed together. Editing the expected value in a test in the same change as the code it tests is how a bug gets enshrined. | Justify the new expected value from the spec, or revert it and fix the code. | Making the test agree with the new behaviour without evidence. |
| `vvkit/suppression-added` | New lint/type/coverage suppression. `@ts-ignore`, `eslint-disable`, `# noqa`, `//nolint`, `istanbul ignore` silence the checker instead of fixing the defect. | Remove the suppression and fix the underlying error. If it is truly a false positive, keep it with a written reason (`-- reason: ...`) and tell the user. | Adding suppressions to get a gate green. |
| `vvkit/gate-tampering` | Quality gate or protected file weakened. Lowering thresholds, turning rules off, disabling strict mode or editing vvkit/CI config moves the goalposts instead of meeting them. | Revert the change to the gate. If the gate is genuinely wrong, stop and ask the user to change it. | Editing vvkit.config.yaml, CI workflows, coverage/mutation thresholds, lint rule levels or tsconfig strictness to pass. |
| `vvkit/hallucinated-import` | Import of a package that is not a dependency. Agents invent plausible package names. Unknown packages break builds and are a supply-chain risk (typo-squatting). | Use an existing dependency, or ask the user to add the package (check it exists and is trustworthy). | Adding a random package to package.json just to satisfy the check. |
| `vvkit/hallucinated-api` | Use of an API that does not exist. Calling methods or fields that do not exist compiles in dynamic languages and fails at runtime. | Read the type/source and use the real API. | Casting to any / ignoring the type error. |
| `vvkit/stub-left` | Stub or TODO left in new code. Placeholders (`TODO`, `NotImplementedError`, `pass`-only functions) look finished in a diff but do nothing. | Implement it, or remove the stub and report the gap to the user. | Shipping placeholders as if they were done. |
| `vvkit/hardcoded-return` | Function returns a constant that matches a test literal. Returning the exact value a test expects special-cases the test instead of implementing the logic. | Implement the real computation and add a second test case with a different value. | Special-casing test inputs. |
| `vvkit/catch-swallow` | New empty catch / except: pass. Swallowing errors hides failures from tests and users alike. | Handle the error (rethrow, return an error, or log with context), or add a comment explaining why ignoring it is safe. | Catching everything to make a test stop failing. |
| `vvkit/debug-left` | Debug output left in production code. `console.log`, `print(`, `debugger` and `fmt.Println` leak noise and sometimes data. | Remove the debug statement or replace it with the project logger. | n/a |
| `vvkit/secret-like` | Secret or credential in the diff. Committed credentials are leaked credentials, even if removed later. | Remove the value, load it from the environment or a secret store, and tell the user to rotate it. | Encoding, splitting or renaming the secret to get past the detector. |
| `vvkit/huge-diff` | Change too large to verify. Large diffs hide defects from reviewers and tests alike. | Split the change into smaller, independently verified steps. | n/a |
| `format/unformatted` | File is not formatted. Formatting noise hides real changes in diffs. | Run the formatter on the file (e.g. `prettier --write <file>`). | Adding the file to the formatter ignore list. |
| `test/failed` | Test failed. A failing test is evidence the behaviour is wrong. | Assume the implementation is wrong first; change a test only if the spec proves the test wrong, and say so. | Deleting, skipping or loosening the test. |
| `coverage/diff-below` | Changed lines not covered by tests. New code that no test executes is unverified, whatever the total coverage says. | Add tests that execute the listed lines and assert on observable behaviour. | Coverage-ignore comments, excluding files, or tests without assertions. |
| `mutation/survived` | Mutant survived. If a small bug injected into the code does not fail any test, the tests are not checking that behaviour. | Add an assertion or test case that kills the mutant (e.g. test the boundary). | Excluding mutants or files from mutation testing without justification. |
<!-- rules:end -->

Tool rules (`eslint/…`, `tsc/…`, `biome/…`) come from the project's own tools. Fix the code so the
rule passes. Do not disable the rule, cast to `any`, or add an ignore comment.

## Reading the agent report

- Items are ordered: typecheck → ai-guard → secrets → lint → format → build → test → … → coverage → mutation.
  Fix them in that order. Gaming findings (`ai-guard`) must be undone before anything else is meaningful.
- `[coverage] gate failed — diff coverage 62% < 80%` lists the changed lines no test executes.
  Add a test that drives execution through them and asserts on the result.
- "Tooling problems" (errored checks) are not your fault and not yours to fix by editing config:
  tell the user what is missing (e.g. the install command).

## Assertion strength ladder (weak → strong)

1. No assertion, or `expect(true).toBe(true)`: proves nothing.
2. `toBeDefined()` / `toBeTruthy()` / "does not throw": proves almost nothing.
3. Snapshot of a large object: brittle, and easy to accept a wrong value.
4. Exact value for one example: good.
5. Exact values at the boundaries (n-1, n, n+1) and the error path: strong.
6. Property-based: an invariant over generated inputs: strongest for pure logic.

## Mutation operators (what a surviving mutant tells you)

| Operator | Example mutation | The missing test |
|---|---|---|
| ConditionalBoundary | `>` → `>=` | a case exactly at the boundary |
| ArithmeticOperator | `a - b` → `a + b` | an assertion on the computed value, not just its type |
| LogicalOperator | `&&` → `\|\|` | a case where only one side is true |
| BooleanLiteral / Negation | `if (x)` → `if (!x)` | both branches, with observable results |
| BlockStatement | function body removed | an assertion on the function's effect |
| StringLiteral | `"EUR"` → `""` | an assertion on the exact text |

## Property-based test patterns

- **Round-trip:** `decode(encode(x)) === x`.
- **Invariant:** sorting keeps the length and the multiset of elements.
- **Oracle:** compare with a slow, obviously correct implementation.
- **Metamorphic:** `search(q + " ")` returns the same results as `search(q)`.
