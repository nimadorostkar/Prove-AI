# 06 — The Skill

A skill is a folder with a `SKILL.md` (YAML frontmatter + instructions) and optional supporting files. Claude reads the short `description` all the time and loads the body only when the task matches. So:

- the **description** decides *when* it triggers: be specific and include trigger words;
- the **body** decides *how well* Claude works: concise, procedural, imperative;
- **long reference material** goes in separate files (`reference.md`) that load only when needed.

## 1. `plugin/skills/verify/SKILL.md` (full file)

````markdown
---
name: verify
description: Verification and validation workflow for code changes. Use whenever you write, modify, refactor, or fix code, before saying a task is done, when asked to "test", "verify", "validate", "check", "review", or "make sure it works", and whenever vvkit reports a failure. Covers spec-first tests, running vvkit gates, fixing failures without weakening tests, and independent review.
---

# Verify & Validate

You are not done when the code is written. You are done when **evidence** shows it is correct
(verification) and that it does what was asked (validation). vvkit produces that evidence.

## Golden rules
1. Never weaken the gate to pass it: no deleting/skipping tests, no loosening assertions,
   no `@ts-ignore` / `eslint-disable` / `# noqa` / `//nolint`, no editing vvkit.config.yaml,
   coverage thresholds, or CI. If a gate seems wrong, STOP and ask the user.
2. If a test fails, assume the implementation is wrong first. Change a test's expected value
   only when the spec proves the test is wrong, and say so explicitly in your summary.
3. Don't invent APIs, fields, packages, env vars, or config keys. Check that they exist
   (read the source / types / lockfile) before using them.
4. Report honestly. Never claim "tests pass" without running them in this session.

## Workflow

### 1. Understand intent (validation starts here)
- Find the requirements: `specs/**/*.md` (REQ-### IDs), the issue/task text, existing tests.
- If there are no written requirements, write 3–7 numbered acceptance criteria
  (Given/When/Then) in your reply and ask the user to confirm them for non-trivial work.

### 2. Tests first
- For each requirement in scope, write or update a test tagged `@req REQ-###` BEFORE the implementation.
- Run it and confirm it FAILS for the right reason. A test that passes before the code exists proves nothing.
- Include edge cases: empty/null, zero/negative, boundaries (n-1, n, n+1), large inputs,
  invalid input + error path, unicode, time zones, concurrency where relevant.
- For pure logic with wide input space, add a property-based test (fast-check / Hypothesis / rapid).
- Assert on real outputs and observable behavior, not on mocks of the unit under test.

### 3. Implement
- Smallest change that satisfies the tests. No unrequested features. Keep diffs reviewable (< ~400 lines).

### 4. Verify with vvkit
- Run `vvkit check --profile standard --format agent`.
- Fix findings **in the order given** (types → lint → tests → coverage → mutation).
- Surviving mutants mean the tests are weak: add an assertion or test that kills each one.
  Do not exclude mutants unless they are truly equivalent; justify each exclusion.
- Repeat until it passes. If the same failure survives 3 attempts, stop and explain to the user.

### 5. Independent review
- Delegate to the `verifier` subagent with: the task, the REQ IDs, and "review the current diff".
- Address every FAIL defect. If you disagree with one, explain why to the user rather than ignoring it.

### 6. Report (end of task)
Use this format:
- **Requirements:** REQ-xxx ✅/❌ with the test names that prove each
- **Gates:** the one-line vvkit summary (profile, verdict, trust score)
- **Verifier:** verdict + open items
- **Not verified / risks:** anything you could not check (be explicit)

## When vvkit is missing
Run `npx vvkit doctor`. If tools are missing, tell the user the exact install command.
Don't silently skip verification.

For check-by-check details and fixes, see [reference.md](reference.md).
````

## 2. `plugin/skills/verify/reference.md` (outline)

Keep it out of `SKILL.md` to save context; Claude opens it when needed.

```
# vvkit reference for agents
## Rule → fix table
| Rule | Meaning | Correct fix | Forbidden fix |
| vvkit/test-skipped | ... | make test pass | remove the test |
| mutation/survived (ConditionalBoundary) | tests don't check the boundary | add test at n and n+1 | exclude mutant |
| coverage/diff-below | new lines not executed by tests | add test hitting the branch | add coverage ignore |
| vvkit/hallucinated-import | package not in manifest | use an existing dependency or ask the user to add it | add a random package |
...
## Mutation operators explained (with examples)
## Writing good property-based tests (patterns: round-trip, invariant, oracle, metamorphic)
## Assertion strength ladder (weak → strong)
```

## 3. `plugin/skills/validate-spec/SKILL.md`

````markdown
---
name: validate-spec
description: Turn a feature request into a testable spec with REQ IDs and acceptance criteria, and trace requirements to tests. Use when starting a new feature, when requirements are vague, when asked to "validate", "write a spec", "acceptance criteria", or when vvkit trace reports uncovered requirements.
---

# Spec-driven validation

1. Create or update `specs/<feature>.md` using this template:

   ## REQ-001: <short title>
   **Why:** <user value>
   **Acceptance:**
   - Given <context>, when <action>, then <observable outcome>
   - Given ..., when <invalid input>, then <specific error>
   **Out of scope:** <explicit non-goals>

2. Rules for good requirements: observable, testable, one behavior each, numbers instead of
   adjectives ("< 200 ms p95", not "fast"), error behavior defined.
3. Ask the user to confirm the spec before implementing anything non-trivial.
4. For every acceptance line, create a test tagged `@req REQ-###` (and `@acceptance`).
5. Run `vvkit trace --format agent`; there must be no uncovered or orphaned requirements.
````

## 4. Skill-writing best practices (checklist)

- [ ] `description` says **what** + **when**, with real trigger phrases users type.
- [ ] Body under ~300 lines; details moved to `reference.md`.
- [ ] Imperative, numbered steps; no essays.
- [ ] Explicit **forbidden actions** (AI agents optimize for "make it green").
- [ ] A fixed **report format**, so results are comparable and easy to review.
- [ ] Says what to do when tools are missing or a loop doesn't converge.
- [ ] Tested: run 10–20 realistic tasks with and without the skill; compare pass rate, tamper attempts, and tokens (the `skill-creator` eval approach).
