# Decisions

Choices made where the docs were unclear, conflicted with current tooling, or left an option open.
Format: ID — decision — why.

- **D-001 — tree-sitter via `web-tree-sitter` (WASM).** No native build (node-gyp) on any OS or Node version.
- **D-002 — Fixture repos are generated at test time** (base commit + change) by a script, because git cannot store nested `.git` directories.
- **D-003 — Hook scripts never use `shell: true`, not even on Windows, and have no dependencies.** docs/05 uses `shell: true` on win32 and `minimatch`; both conflict with "argv only, dependency-free". Windows `.cmd` shims are resolved explicitly; globbing uses a small built-in matcher.
- **D-004 — Dependency versions chosen for Node ≥ 20.19 support**, because the brief requires a Node 20/22 CI matrix: TypeScript 5.9 (7.x has no stable JS API for tsup/typescript-eslint yet), vitest 4, tsup 8, execa 9, commander 14. Newer majors (vitest 5, tsup 9, execa 10, commander 15) require Node 22+.
- **D-005 — `engines.node: ">=20.19"`** (eslint 10's floor). Node 20 is end-of-life since April 2026; the matrix still covers it as requested.
- **D-006 — Config merging.** A user profile with the same name as a built-in one *replaces* it. User gates are merged per check over default gates (`{...default, ...user}`). `extends` unions `checks` (parent first) and lets the child override scalars (`timeoutSec`, `failFast`, `mutation.sample`). Cycles and unknown targets are config errors (exit 2).
- **D-007 — Config files are strict.** Unknown keys are errors (catches typos like `maxErorrs`). YAML is parsed with the core schema; unknown tags are errors; nothing is evaluated.
- **D-008 — Agent-format ordering.** docs/04's example puts `typecheck` → `ai-guard` → `lint`, while the skill says "types → lint → tests → coverage → mutation". Order used: typecheck, ai-guard, secrets, lint, format, build, test, acceptance, property, assertions, test-smells, flaky, coverage, mutation, trace, sast, deps, license, complexity, duplication. AI-guard findings come early because gaming must be undone before anything else is meaningful.
- **D-009 — `full` profile also runs `complexity` and `duplication`** (docs/03 lists them for full/standard as warnings; docs/04's example config omits them).
- **D-010 — Default `protected` list** also includes `vvkit.config.yml`, `vvkit.config.json` and `.vvkit/baseline.json` (docs/05 guard script), not only the three entries in docs/04.
- **D-011 — Verdict precedence: `fail` beats `error`.** If any gate failed, the verdict is `fail` (exit 1) even when another check errored, so hooks still feed the known failures back to the agent. `error` (exit 3) only when nothing failed but something could not run.
- **D-012 — `CheckResult.message`** (not in docs/02) carries the skip/error reason or a one-line gate explanation such as "diff coverage 62% < 80%"; `summary` also lists `errored` and `skipped` check IDs; `trustScore` is `null` until Phase 3 scoring.
- **D-013 — Finding fingerprints ignore line numbers** (`sha256(checkId, ruleId, file, message)`, 16 hex chars) so baselines survive unrelated edits above a finding.
- **D-014 — Pipeline DAG edges.** docs/02 draws `format → lint → typecheck → test → coverage → mutation`. Implemented as: format, lint, typecheck (and build) run in parallel; `test` starts after them (soft ordering, runs even if they failed); `coverage` and `mutation` *require* a passing `test` (skipped otherwise: "never mutate against a red suite"); `flaky` after `test`. Serialising the static checks would blow the `fast` budget for no benefit.
- **D-015 — Fail-fast lets running tasks finish**; only tasks that have not started are skipped. On abort (SIGINT) running tasks become `error: interrupted` and pending ones `skipped: interrupted`. Only `pass`/`fail` results are cached.
