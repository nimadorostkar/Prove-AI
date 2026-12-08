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

## In progress
- (next) Phase 1 — Node/TS adapter, scope engine, AI guards, `vvkit check`, plugin

## Not yet verified
- CI matrix has not run on GitHub yet (no remote configured); Windows/Linux and Node 20 not exercised locally (local: macOS, Node 25).
- SIGINT → partial report is wired in `bin.ts` but only testable once `vvkit check` exists (Phase 1).

## Blocked
- (none)
