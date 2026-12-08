# vvkit — Build Plan

Source of truth: `README.md` + `docs/01–09` (copied into this repo from `vvkit-docs.zip` in step 0.1).
Each phase ends with a **phase gate**: build + tests + listed verification must pass before the next phase starts.
Process rules for every task: tests first, table-driven where possible; small commit per working step; `PROGRESS.md` updated; deviations recorded in `DECISIONS.md`.

---

## Phase 0 — Foundations

| # | Task | Output | Verified by |
|---|---|---|---|
| 0.1 | Repo bootstrap: copy README + docs, `PROGRESS.md`, `DECISIONS.md`, `.gitignore`, `.editorconfig`, MIT `LICENSE` | repo skeleton | — |
| 0.2 | Monorepo: pnpm workspaces (`packages/core`, `packages/cli`, `packages/mcp`), `tsconfig.base.json` (strict, ESM, NodeNext), tsup per package, vitest workspace, eslint (flat) + prettier, changesets | `pnpm build`, `pnpm test`, `pnpm lint` work on empty packages | CI-less local run |
| 0.3 | Config schema (zod): `version, project, profiles (extends), gates, tools, aiGuard, trace, protected, assurance`; defaults; `loadConfig()` with resolution order (`--config` → cwd yaml/yml/json → walk to git root → built-ins); errors print path + expected type | `core/src/config/` + `schema/config.schema.json` (generated, checked-in, drift test) | table tests: valid/invalid configs, `extends` merging, resolution order |
| 0.4 | Report model (zod): `Report`, `CheckResult`, `Finding` (with fingerprint), `reportVersion: "1.0"` | `core/src/report/model.ts` + `schema/report.schema.json` | schema round-trip + drift test |
| 0.5 | Runner: execa (argv only, `reject:false`, timeout, `cancelSignal`, `CI=1 FORCE_COLOR=0`), p-limit concurrency, DAG ordering (format→lint→typecheck→test→coverage→mutation; independent branches parallel), fail-fast, 5 MB output cap w/ marker, timeout ⇒ `error`, content-hash cache in `.vvkit/cache` | `core/src/runner/` | unit tests with fake tools (node scripts) for timeout, abort, cap, cache hit, DAG skip-on-red |
| 0.6 | Formatters `json`, `pretty` (respects `NO_COLOR`/non-TTY), `agent` (errors→warnings, DAG order, dedupe same rule+file, anti-gaming line, `--budget-tokens` ≈ chars/4, `--max-findings`) | `core/src/report/formatters/` | snapshot tests incl. the exact example in docs/04 §5 |
| 0.7 | Detect: languages, package manager, workspaces, tool availability + `--version` cached per session | `core/src/detect/` | fixture-dir tests |
| 0.8 | CLI skeleton (commander, thin): global flags, exit-code mapping 0/1/2/3, SIGINT → abort + partial report + exit 130; `vvkit init` (detect → write config, add `.vvkit/` to `.gitignore`, print missing tools); `vvkit doctor` (tools, versions, exact install cmd; `--format agent`) | `packages/cli` | e2e via spawned built binary on temp dirs |

**Phase 0 gate:** `pnpm build && pnpm test && pnpm lint` green; `vvkit init` + `vvkit doctor` work on this repo.

---

## Phase 1 — MVP: Node/TS + Claude Code plugin

| # | Task | Output | Verified by |
|---|---|---|---|
| 1.1 | `Check` / `LanguageAdapter` / `ToolSpec` contracts (docs/02 §2–3), check registry, `plan()` (profile → tasks, applicability, tool availability, `--only/--skip`) | `core/src/checks/index.ts` | unit |
| 1.2 | Scope engine: base resolution (`--base` → `VVKIT_BASE` → merge-base origin/main → HEAD), changed = diff+staged+unstaged+untracked, `-U0` hunk parser, `--files`, `--all`, no-git ⇒ `full-fallback` | `core/src/scope/` | table tests on hunk parser; temp git repos |
| 1.3 | Node adapter: format (prettier / biome), lint (eslint JSON / biome JSON), typecheck (`tsc --noEmit` → parsed diagnostics), test (vitest / jest JUnit), coverage (v8/istanbul lcov), impacted tests (`vitest related` / `jest --findRelatedTests`, import-graph fallback) | `core/src/adapters/node/` | golden tests: recorded raw tool output → findings |
| 1.4 | Diff coverage (lcov ∩ hunks) + total-delta gate | `core/src/checks/coverage.ts` | table tests |
| 1.5 | AI guards (diff-based, pure `(diff, ast) => Finding[]`), tree-sitter via **web-tree-sitter (WASM)**: test-deleted, test-skipped, suppression-added (reason allow-list), gate-tampering, stub-left, catch-swallow, debug-left, secret-like, huge-diff, hallucinated-import (manifest/lockfile; optional registry check, off with `VVKIT_NO_NETWORK`), hardcoded-return | `core/src/ai-guards/` | table tests per rule (positive + negative) |
| 1.6 | Gates + verdict + exit codes, profiles fast/standard (built-in defaults), `--fail-on`, `--allow-missing`, missing tool ⇒ `skipped` | `core/src/score/gates.ts` | table tests |
| 1.7 | `vvkit check` (all flags in docs/04 §3), `vvkit explain <ruleId>` (rule docs: why/bad/good/fix/forbidden fix), `vvkit hook <event>` | CLI commands | CLI e2e |
| 1.8 | Fixtures `fixtures/node/*` (skip-added, ts-ignore, config-tamper, hallucinated-pkg, untested-branch, stub-left, catch-swallow, lint-error, type-error, **clean**) — each a generated mini git repo (base commit + change) with `expected.json` | fixtures + `fixtures/build.mjs` | e2e test runs real CLI on each, asserts verdict / failing checks / rule IDs |
| 1.9 | **Verify plugin formats against current official Claude Code docs** (plugins, plugins-reference, hooks, skills, sub-agents, marketplace) — record diffs in DECISIONS.md | DECISIONS.md entries | — |
| 1.10 | Plugin: `plugin.json`, `hooks/hooks.json`, dependency-free scripts (`lib.mjs`, session-start, guard-edit with built-in glob matcher + YAML `protected:` reader, post-edit, stop-gate with attempt counter + `stop_hook_active`), skills `verify` (+ `reference.md`), `validate-spec`, `agents/verifier.md`, commands verify/validate/trace; root `.claude-plugin/marketplace.json` | `plugin/` | hook script tests: recorded JSON piped in → assert stdout JSON + exit 0 for pass / fail / tool-missing / timeout / loop-cap / protected path; `claude plugin validate ./plugin` |
| 1.11 | Manual plugin smoke: `claude --plugin-dir ./plugin`, `/hooks` lists them, edit + stop fire on a fixture | notes in PROGRESS.md | manual (I'll run it headless with `claude -p` where possible) |

**Phase 1 gate:** all node fixtures give expected verdict; hook tests green; plugin validates. Tag v0.1.0 (local, not published).

---

## Phase 2 — Strength & validation

| # | Task | Verified by |
|---|---|---|
| 2.1 | Mutation check: Stryker (incremental, `mutate` restricted to diff ranges, sampling via `mutation.sample` + seed), never on red suite; Stryker JSON parser → `mutation/survived` findings with operator + diff | golden tests; `fixtures/node/weak-test` |
| 2.2 | `assertions` + `test-smells` (tree-sitter): no-assertion tests, `expect(true).toBe(true)`, mock-only asserts, snapshot-only logic, sleeping tests, catch-all, tautology (error) | table tests + fixtures |
| 2.3 | Trace engine: spec parser (`REQ-###`, acceptance lines), test tag scanner (comments / decorators / names), JUnit join, in-scope logic, orphans; `vvkit trace`; `validate-spec` skill polish | table tests; `fixtures/node/req-uncovered` |
| 2.4 | Python adapter: ruff format/lint, mypy/pyright, pytest (JUnit), coverage.py (xml), mutmut, `pytest --co` impacted tests; python-aware guards (`# noqa`, `except: pass`, `@pytest.mark.skip`) | golden tests; `fixtures/python/*` (except-pass, skip-added, clean, …) |
| 2.5 | Cache wired end-to-end + baselines (`vvkit baseline create|update|show`, `.vvkit/baseline.json`, not allowed for ai-guard/secrets) | unit + e2e |
| 2.6 | Formatters: SARIF 2.1.0 (one run per tool, validated against SARIF schema), JUnit, md (PR comment layout from docs/08); `vvkit report <file> --format` | snapshot + schema validation |
| 2.7 | GitHub Action `action/action.yml` (composite, per docs/08) + `.github/workflows/vvkit.yml` using it on this repo | workflow run on a PR |

**Phase 2 gate:** fixtures + new ones green; SARIF validates; Action runs in this repo's workflow.

---

## Phase 3 — Breadth

| # | Task | Verified by |
|---|---|---|
| 3.1 | Go adapter: gofmt, golangci-lint, go vet/build, go test (`-json`), coverprofile, gremlins, `go list -deps` impacted pkgs | golden + `fixtures/go/*` |
| 3.2 | Security: `secrets` (gitleaks diff mode, never baselined, masked in reports), `sast` (semgrep SARIF), `deps` (osv-scanner; new vs existing deps), `license` | golden + fixtures |
| 3.3 | `flaky` (re-run new tests N× shuffled), `build`, `complexity`, `duplication` (warnings) | unit + fixtures |
| 3.4 | Guards: `assertion-weakened`, `expected-value-edited` | table tests + fixtures |
| 3.5 | Trust score (weights, re-normalize skipped, never overrides gates) + `assurance: L1–L3` expansion to gates; profile `full` | table tests |
| 3.6 | **Verify MCP spec + TS SDK against current official docs**; `@vvkit/mcp` (stdio): `vvkit_check`, `vvkit_trace`, `vvkit_explain`, `vvkit_mutants`, `vvkit_doctor`; resources `vvkit://report/latest`, `vvkit://spec/{reqId}`; progress + cancellation; optional `plugin/.mcp.json` | in-process MCP client tests calling every tool |
| 3.7 | README: install + usage for CLI, plugin, Action, MCP | — |

**Phase 3 gate = Definition of done** (below).

---

## Cross-cutting (runs from Phase 0 onward)

- **CI** (`.github/workflows/ci.yml`): matrix ubuntu/macos/windows × Node 20/22 — build, lint, test, fixture e2e. Nightly: mutation on core, plugin e2e via `claude -p` (needs an API key secret; optional).
- **Dogfooding**: `vvkit.config.yaml` at repo root; `vvkit check --profile full` on this repo must pass.
- **Mutation on core**: Stryker over `packages/core`, gate ≥ 80% (`pnpm mutate`).
- **Security of vvkit**: no `shell: true` anywhere (lint rule + a test that greps the source), never `eval` config, secrets masked.
- **Performance**: benchmark script for `fast` on a generated 5k-file repo (p95 ≤ 15 s), tracked, not yet a hard CI gate.

## Definition of done (from the brief)

- [ ] `pnpm build && pnpm test` passes; core mutation score ≥ 80%
- [ ] Every fixture gets its expected verdict (e2e asserts it)
- [ ] `vvkit check --profile full` passes on this repo
- [ ] Plugin loads with `claude --plugin-dir ./plugin`; hooks fire on edit and stop; `/hooks` lists them
- [ ] Each hook script tested with recorded JSON (pass, fail, tool-missing, timeout, loop cap)
- [ ] Action works via `.github/workflows/vvkit.yml` on this repo
- [ ] MCP server answers all 5 tools
- [ ] README covers CLI, plugin, Action, MCP
- [ ] CI matrix ubuntu/macos/windows × Node 20/22

## Known decisions / open points (will go into DECISIONS.md)

1. **tree-sitter → `web-tree-sitter` (WASM grammars)** instead of native bindings: no node-gyp, works on all 3 OSes and Node 20/22/25.
2. **Fixture repos are generated** by a script (base commit + change applied) at test time instead of committing nested `.git` dirs, which git can't store.
3. **Docs vs. official formats**: the plugin hook scripts in docs/05 use `shell: true` on Windows and `minimatch`; I'll replace both (resolve `.cmd` path / `npx.cmd` with argv, tiny built-in glob matcher) to keep "no shell, no deps".
4. **Node versions**: Node 20 reached end-of-life in April 2026; I'll keep the 20/22 matrix you asked for, and set `engines: ">=20"`. Local machine runs Node 25.
5. **`vvkit` name on npm**: not checked/published; nothing gets published by this work (changesets set up, `npm publish` not run).
6. **Phase 4** (hosted dashboard, GitHub App, leaderboard) is out of scope.
