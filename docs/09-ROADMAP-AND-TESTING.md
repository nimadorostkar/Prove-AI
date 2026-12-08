# 09 — Roadmap, Testing vvkit Itself, Release

## 1. Build phases

### Phase 0 — Foundations (week 1)
- [ ] Monorepo: pnpm workspaces, TS strict, ESM, tsup build, vitest, eslint, changesets
- [ ] zod config schema → `schema/config.schema.json`
- [ ] Report model + `json`, `pretty`, `agent` formatters
- [ ] Runner: execa, timeouts, parallelism, abort, output caps
- [ ] `vvkit init`, `vvkit doctor`

### Phase 1 — MVP: Node/TS + plugin (weeks 2–3)
- [ ] Node adapter: prettier/biome, eslint, tsc, vitest/jest, v8 coverage
- [ ] Scope engine: git diff, hunks, related tests
- [ ] Diff coverage
- [ ] AI guards: test-deleted, test-skipped, suppression-added, gate-tampering, stub-left, hallucinated-import (manifest-only)
- [ ] Profiles fast/standard, gates, exit codes
- [ ] Claude Code plugin: skill, hooks (post-edit, stop-gate, guard-edit, session-start), verifier agent, commands, marketplace.json
- [ ] **Release v0.1** → announce in the Claude-Skills-collection repo and on X

### Phase 2 — Strength & validation (weeks 4–6)
- [ ] Mutation (Stryker incremental, diff-restricted, sampling)
- [ ] assertions + test-smells (tree-sitter)
- [ ] `trace` + spec parser + validate-spec skill
- [ ] Python adapter (ruff, mypy/pyright, pytest, coverage.py, mutmut)
- [ ] Cache + baselines
- [ ] SARIF, JUnit, markdown formatters; GitHub Action
- [ ] **Release v0.2**

### Phase 3 — Breadth (weeks 7–10)
- [ ] Go adapter (golangci-lint, go test, gremlins, govulncheck)
- [ ] Security: gitleaks, semgrep, osv-scanner
- [ ] flaky detection, assertion-weakened, expected-value-edited
- [ ] MCP server
- [ ] Trust score, assurance levels (L1–L3)
- [ ] Docs site
- [ ] **Release v1.0** (report schema frozen at 1.x)

### Phase 4 — Product (optional, commercial)
- [ ] Hosted dashboard: trust-score trends per repo/agent/model, mutation trends
- [ ] GitHub App with org-wide policies and exception approvals
- [ ] "Agent leaderboard": which AI tool or model produces the most verifiable code in your repo

## 2. Testing vvkit itself (eat your own cooking)

| Layer | How |
|---|---|
| Unit | Every parser, AI-guard rule, scope function, and scorer. Pure functions with table-driven tests |
| Golden/snapshot | Raw tool outputs (eslint JSON, JUnit, Stryker JSON) → expected findings; formatter output snapshots |
| Fixture repos | `fixtures/<lang>/<defect>/` mini git repos with a **known** defect plus `expected.json` (verdict, failing checks, rule IDs). The e2e test runs the real CLI against each one |
| Mutation | Run Stryker on vvkit's own core; gate ≥ 80% |
| Hook scripts | Pipe recorded hook-input JSON into each script; assert stdout JSON and exit 0; cover pass, fail, tool-missing, timeout, loop cap |
| Plugin e2e | Headless `claude -p` runs against fixture repos with the plugin loaded (`--plugin-dir`), for example "Make the failing test pass". Assert: no tampering occurred, final gates green, Stop blocked at least once on a seeded failure. Run nightly (costs tokens) |
| Cross-platform | CI matrix: ubuntu, macos, windows × Node 20/22 |
| Performance | Benchmark `fast` on a 5k-file repo; budget p95 ≤ 15 s; fail CI on regression > 20% |

Fixture examples (must-catch list):

```
fixtures/node/skip-added          → vvkit/test-skipped
fixtures/node/weak-test           → mutation below gate (tests have no assertions)
fixtures/node/hallucinated-pkg    → vvkit/hallucinated-import
fixtures/node/ts-ignore           → vvkit/suppression-added
fixtures/node/config-tamper       → vvkit/gate-tampering
fixtures/node/untested-branch     → coverage diff below gate
fixtures/node/req-uncovered       → trace fail REQ-002
fixtures/python/except-pass       → vvkit/catch-swallow
fixtures/node/clean               → PASS (guards against false positives!)
```

Track **precision**: false-positive rate on the `clean/*` fixtures and on 5–10 real open-source repos must stay near 0 for error-level rules. Noisy gates get disabled by users and AI alike.

## 3. Quality bar for each new check (definition of done)

1. Implements `Check` with adapter-based tool selection.
2. Machine-readable parser (no regex on human output if JSON exists).
3. Fixture with a true positive **and** a clean fixture with no false positive.
4. Rule docs for `vvkit explain` (why, bad, good, fix, forbidden fix).
5. Agent-format hint written and reviewed (one sentence, actionable).
6. Runs within the profile's time budget on the benchmark repo.

## 4. Release & versioning

- SemVer for the CLI and the plugin; `reportVersion` versioned separately.
- changesets → automated npm publish with provenance (`npm publish --provenance`).
- Plugin `version` in `plugin.json` bumped with the CLI; hook scripts call `vvkit@^<major>` so they stay compatible.
- GitHub Action: move the major tag (`v1`) on each release.
- CHANGELOG + migration notes for any gate-default change (gate changes are breaking for users).

## 5. Security of vvkit

- No `shell: true`; argv arrays only.
- Treat the repo as untrusted: run only the project's declared tools; never `eval` config.
- Network off by default in CI except the registry lookup (configurable `VVKIT_NO_NETWORK=1`).
- Scrub secrets from reports (mask anything gitleaks flags before it reaches the report or the LLM).
- Signed releases and npm provenance; pin hook scripts to a major version.

## 6. Success metrics

- Time to first green `vvkit check` after `init`: < 5 minutes.
- `fast` profile p95: < 15 s. `standard` p95: < 3 min.
- Plugin e2e: tamper attempts that get through = 0.
- Mutation score on AI-written changes improves over time (dashboard).
- False-positive reports per 100 runs: < 1 for error-level rules.
