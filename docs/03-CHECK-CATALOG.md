# 03 — Check Catalog

Each check has an ID, a category, the defect class it catches, its default gate, and the profile that runs it.

## A. Static verification

| ID | Catches | Default gate | Profiles |
|---|---|---|---|
| `format` | Inconsistent formatting (noise in diffs) | 0 unformatted files | fast, standard, full |
| `lint` | Bugs and smells detectable without running code | 0 errors | fast, standard, full |
| `typecheck` | Type errors, wrong API usage, hallucinated methods | 0 errors | fast, standard, full |
| `complexity` | Overly complex AI-generated functions | cyclomatic ≤ 15 per new function (warning) | standard, full |
| `duplication` | Copy-paste code the AI generated instead of reusing | warning only | full |

## B. Dynamic verification

| ID | Catches | Default gate | Profiles |
|---|---|---|---|
| `test` | Broken behavior | 0 failures; no **new** skipped/focused tests | standard (impacted), full (all) |
| `coverage` | Untested new code | diff coverage ≥ 80%; total may not drop > 0.5% | standard, full |
| `property` | Edge cases nobody thought of | runs existing property tests with a fixed seed in CI | standard, full |
| `build` | Code that doesn't compile or bundle | must succeed | full |

**Diff coverage** = covered changed lines ÷ executable changed lines. It's the right metric for AI changes: total coverage hides untested new code.

## C. Test-quality verification (testing the tests)

AI agents often write tests that pass but prove nothing. These checks exist for that.

| ID | Catches | Default gate |
|---|---|---|
| `mutation` | Weak tests: inject small bugs (`>`→`>=`, `+`→`-`, remove a call); if tests still pass, the mutant "survived" | mutation score ≥ 70% on changed lines |
| `assertions` | Tests without assertions, `expect(true).toBe(true)`, assertions only on mocks, snapshot-only tests for logic | 0 errors in new/changed tests |
| `test-smells` | Over-mocking (the mocked unit is the unit under test), sleeping tests, tests that catch-all exceptions, tautologies (expected value computed by the same code) | warnings, error on tautology |
| `flaky` | Tests that fail intermittently: re-run new tests N times (default 3) with shuffled order | 0 flaky new tests (full) |

Mutation runs **incrementally** on changed lines only (Stryker `--incremental`, `mutate` restricted to diff ranges; mutmut with paths; Go gremlins with diff). In the `standard` profile it can sample (for example, a 40% mutant sample) to stay inside the time budget.

## D. Security verification

| ID | Tool | Default gate |
|---|---|---|
| `secrets` | gitleaks (diff mode) | 0 findings, never baselined |
| `sast` | semgrep (`p/default` + language packs), bandit, gosec | fail on high/critical |
| `deps` | osv-scanner / pip-audit / govulncheck | fail on high+ in **new** dependencies; warn on existing |
| `license` | license-checker equivalents | fail on licenses outside the allow-list (full) |

## E. Validation (did we build the right thing?)

| ID | What | Default gate |
|---|---|---|
| `trace` | Every requirement ID in the spec (`REQ-###`) is referenced by at least one test; every test tagged with a REQ points to an existing REQ | all **in-scope** REQs covered |
| `acceptance` | Runs acceptance tests derived from Given/When/Then criteria (tagged `@acceptance`) | 0 failures |
| `spec-review` | (Plugin only, AI-assisted) The verifier agent compares the diff with the spec and lists unmet or extra behavior | advisory, never a hard gate |

See `07-VV-METHODOLOGY.md` for the spec format.

## F. AI guards (AI-specific anti-patterns, diff-based)

These run on the git diff. They are cheap (milliseconds) and run in **every** profile.

| Rule ID | Detects | Severity |
|---|---|---|
| `vvkit/test-deleted` | Test file or test case removed while non-test code changed | error |
| `vvkit/test-skipped` | New `.skip`, `.only`, `xit`, `@pytest.mark.skip`, `t.Skip()` | error |
| `vvkit/assertion-weakened` | An assertion changed to a weaker form (`toEqual(x)` → `toBeDefined()`, exact → `toContain`, numeric tolerance increased) | error |
| `vvkit/expected-value-edited` | In the same change, both the implementation and the **expected value** in its test changed (classic "make the test agree with the bug") | warning → reviewer must confirm |
| `vvkit/suppression-added` | New `@ts-ignore`, `@ts-expect-error` without a reason, `eslint-disable`, `# type: ignore`, `# noqa`, `//nolint` | error (configurable allow with a justification comment) |
| `vvkit/gate-tampering` | Edits to `vvkit.config.yaml`, coverage thresholds, CI workflow gates, `.eslintrc` rule downgrades, `jest` `coverageThreshold` | error |
| `vvkit/hallucinated-import` | Import of a package that isn't in the manifest or lockfile, or doesn't exist in the registry (optional network check) | error |
| `vvkit/hallucinated-api` | Covered by typecheck for typed languages; for Python, unresolved attribute via pyright | error |
| `vvkit/stub-left` | `TODO`, `FIXME`, `NotImplementedError`, `throw new Error('not implemented')`, `pass`-only functions in new code | error |
| `vvkit/hardcoded-return` | A function whose body returns a constant that equals a literal in its test (special-casing the test) | warning |
| `vvkit/catch-swallow` | New empty `catch {}` / `except: pass` | error |
| `vvkit/debug-left` | `console.log`, `print(`, `debugger`, `fmt.Println` in non-test production code | warning |
| `vvkit/secret-like` | High-entropy strings and key patterns (fast pre-filter before gitleaks) | error |
| `vvkit/huge-diff` | Diff larger than N lines (default 800) in one change: hard to verify | warning |

Implementation: parse the unified diff, and use tree-sitter for language-aware detection (test blocks, assertions, suppression comments). Each rule is a pure function `(diff, ast) => Finding[]` with its own unit tests and fixtures.

## G. Profile matrix

| Check | fast | standard | full |
|---|:-:|:-:|:-:|
| format, lint, typecheck | ✓ (edited files) | ✓ (changed) | ✓ (all) |
| ai-guards | ✓ | ✓ | ✓ |
| secrets | ✓ (pre-filter) | ✓ | ✓ |
| test | – | impacted | all |
| coverage (diff) | – | ✓ | ✓ |
| assertions, test-smells | – | ✓ | ✓ |
| mutation | – | sampled, diff | full, diff |
| trace | – | ✓ | ✓ |
| sast, deps | – | – | ✓ |
| flaky, build, license, duplication | – | – | ✓ |
