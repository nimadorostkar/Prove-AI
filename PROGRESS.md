# Progress

## Done

### Phase 0 — Foundations ✅ (gate passed 2026-12-08)
- 0.1 Repo bootstrap: docs, license, PLAN / DECISIONS / PROGRESS
- 0.2 pnpm monorepo (core, cli, mcp), TS strict ESM, tsup, vitest projects, eslint flat (bans `shell: true`) + prettier, changesets, CI matrix ubuntu/macos/windows × Node 20/22
- 0.3 Config schema (zod, strict) + loader: resolution order, `extends`, defaults, exact-path errors
- 0.4 Report model (reportVersion 1.0), ULID, fingerprints; `schema/config.schema.json` + `schema/report.schema.json` with drift test
- 0.5 Runner: argv-only exec (5 MB caps, timeout, abort), DAG scheduler (soft/hard deps, concurrency, fail-fast), content-hash cache
- 0.6 Formatters: json, pretty (NO_COLOR / non-TTY aware), agent (matches the docs/04 example byte-for-byte)
- 0.7 Detect: languages, package managers, workspaces, tool resolution (node_modules/.bin → venv → PATH) + version cache, doctor report
- 0.8 CLI: `vvkit init`, `vvkit doctor`, exit codes 0/1/2/3/130, `--config`, `--quiet`

Gate evidence: `pnpm build` ✔ · `pnpm test` 179/179 ✔ · `pnpm lint` ✔ · `pnpm typecheck` ✔ · `vvkit init` + `vvkit doctor --format agent` on this repo ✔ (missing only gitleaks, semgrep, osv-scanner, stryker, which phases 2–3 need).

### Phase 1 — MVP: Node/TS + Claude Code plugin ✅ (gate passed 2026-12-08, pending one live-session check below)
- 1.1 Check contract (`prepare → run`, D-027), registry for all 20 catalog checks, `runChecks`, exit codes
- 1.2 Scope engine: base resolution, diff + staged + unstaged + untracked, hunks, `--files`, `--all`, no-git fallback
- 1.3 Node adapter: prettier/biome, eslint/biome, tsc (per nearest tsconfig), vitest/jest (related tests, JUnit/JSON), lcov; parsers golden-tested on real tool output
- 1.4 Diff coverage (lcov ∩ hunks, D-029); `minTotalDelta` waits for baselines (phase 2)
- 1.5 AI guards (lexical, D-025): test-deleted/-skipped, suppression-added, gate-tampering, stub-left, catch-swallow, debug-left, hardcoded-return, secret-like, huge-diff, hallucinated-import
- 1.6 Gates (`maxErrors` defaults to 0, D-028), `--fail-on`, `--allow-missing`, strict missing tools in full/CI, result cache for diff scopes
- 1.7 CLI: `vvkit check` (all docs/04 §3 flags), `vvkit explain`, `vvkit report`; SIGINT → partial report + exit 130 (tested with a real signal). No `vvkit hook` (D-035)
- 1.8 Fixtures `fixtures/node/*`: clean + 13 defect cases, generated repos (D-039/D-040), e2e on the built CLI
- 1.9 Plugin formats verified against the official docs (D-017..D-023)
- 1.10 Plugin: manifest, hooks.json, dependency-free scripts, skills verify (+ generated reference.md) and validate-spec, verifier agent, 3 commands, root marketplace
- 1.11 Smoke: `claude plugin validate --strict` passes for plugin and marketplace; `claude -p --plugin-dir ./plugin` loads hooks, 1 agent, 3 commands, 2 skills, and the SessionStart hook ran live

Gate evidence: `pnpm test` 573/573 ✔ (22 files incl. 14 fixture e2e + 48 hook tests) · `pnpm lint` ✔ · `pnpm typecheck` ✔ · `vvkit check --profile fast` on this repo: PASS.

## In progress
- Phase 2 — mutation, assertions/test-smells, trace, Python adapter, baselines, SARIF/JUnit/md, GitHub Action
  - 2.1 ✅ Hook / fixture / generator logic importable (D-048); `vvkit check --profile standard --base v0.1.0` on this repo: PASS (diff coverage ≥ 80 %)
  - 2.2 ✅ SARIF 2.1.0, JUnit and Markdown formatters (D-049..D-051); `vvkit report --format sarif|junit|md`, `check --format …`. JUnit checked with xmllint. SARIF is structure-tested but not yet validated against the official JSON schema or a real code-scanning upload (that happens with the Action in 2.8)

## Not yet verified
- **Live edit/stop hooks:** the headless smoke session (`claude -p --plugin-dir ./plugin`, Haiku) stopped at "OAuth session expired", so PostToolUse/PreToolUse/Stop have not fired in a real session yet (they are covered by piped-JSON tests and real-CLI runs on fixtures). Needs `claude` re-login, then re-run the smoke; `/hooks` listing is a manual check.
- CI matrix has not run on GitHub yet; Windows/Linux and Node 20 not exercised locally (local: macOS, Node 25). Windows paths (junctions, no `.cmd` spawning, SIGINT) are designed for but untested.

## Blocked
- (none)
