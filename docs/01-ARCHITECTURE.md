# 01 — Architecture

## 1. Repository layout

```
vvkit/
├── .claude-plugin/
│   └── marketplace.json            # makes the repo installable as a Claude Code marketplace
├── packages/
│   ├── core/                       # @vvkit/core — ALL logic lives here
│   │   ├── src/
│   │   │   ├── config/             # load + validate vvkit.config.yaml (zod)
│   │   │   ├── detect/             # language & tool auto-detection
│   │   │   ├── adapters/           # node/, python/, go/ — map generic checks → real tools
│   │   │   ├── checks/             # one file per check (lint.ts, typecheck.ts, mutation.ts, ...)
│   │   │   ├── ai-guards/          # AI-specific detectors (test tampering, hallucinated deps...)
│   │   │   ├── trace/              # spec parsing + requirement→test traceability
│   │   │   ├── runner/             # scheduling, timeouts, parallelism, caching
│   │   │   ├── scope/              # git diff → changed files → impacted tests
│   │   │   ├── report/             # report model + formatters (pretty, json, sarif, junit, md, agent)
│   │   │   ├── score/              # gate evaluation + trust score
│   │   │   └── index.ts            # public API: runChecks(), loadConfig(), formatReport()
│   │   └── test/
│   ├── cli/                        # vvkit (npm bin) — argument parsing only, calls core
│   │   └── src/commands/           # check.ts, init.ts, trace.ts, doctor.ts, baseline.ts, explain.ts
│   └── mcp/                        # @vvkit/mcp — (phase 3) MCP server wrapping core
├── plugin/                         # the Claude Code plugin (static files, no build)
│   ├── .claude-plugin/plugin.json
│   ├── skills/
│   │   ├── verify/SKILL.md
│   │   └── validate-spec/SKILL.md
│   ├── agents/verifier.md
│   ├── commands/verify.md, validate.md, trace.md
│   ├── hooks/hooks.json
│   └── scripts/                    # hook handlers (Node .mjs, cross-platform)
│       ├── post-edit.mjs
│       ├── guard-edit.mjs
│       ├── stop-gate.mjs
│       └── session-start.mjs
├── action/                         # GitHub Action (composite) → runs CLI
│   └── action.yml
├── fixtures/                       # sample repos with KNOWN defects, used to test vvkit itself
├── schema/
│   ├── config.schema.json          # generated from zod
│   └── report.schema.json          # generated from zod, versioned
├── docs/
└── pnpm-workspace.yaml
```

## 2. Layering rule

```
           ┌──────────┐  ┌──────────────┐  ┌──────────┐  ┌──────────┐
 faces →   │   CLI    │  │ Claude plugin│  │ GH Action│  │   MCP    │
           └────┬─────┘  └──────┬───────┘  └────┬─────┘  └────┬─────┘
                │   (calls CLI) │     (calls CLI)│              │ (imports core)
                ▼               ▼                ▼              ▼
           ┌────────────────────────────────────────────────────────┐
           │                     @vvkit/core                        │
           │  config → detect → scope → plan → run → score → report │
           └───────────────┬────────────────────────────────────────┘
                           ▼
          real tools: eslint, tsc, vitest/jest, pytest, go test, ruff, mypy,
          stryker, mutmut, semgrep, gitleaks, osv-scanner, ...
```

- **Faces never contain logic.** If you're writing an `if` about test results inside `plugin/` or `action/`, it belongs in core.
- **The plugin calls the CLI, not core directly.** This keeps the plugin free of build steps and dependencies, and it guarantees the plugin and CI behave the same.
- **Core never knows who's calling.** The caller picks a profile and an output format; core doesn't branch on "is this Claude?".

## 3. Pipeline (one `vvkit check` run)

```
1. loadConfig()      vvkit.config.yaml → zod-validated Config (defaults merged)
2. detect()          languages, package managers, available tools (cached per session)
3. scope()           files = --files | git diff vs base | all; map files → impacted tests
4. plan()            profile → list of CheckTasks (enabled, applicable to scope, tool available)
5. run()             parallel with limits; each task has timeout; results cached by content hash
6. aiGuards()        diff-based detectors (test tampering, suppressions, hallucinated deps...)
7. score()           apply gates (hard pass/fail) + compute trust score (informational)
8. report()          format: pretty | json | sarif | junit | markdown | agent
9. exit code         0 pass · 1 gate failed · 2 usage/config error · 3 environment/tool error
```

## 4. Key design decisions

| Decision | Choice | Why |
|---|---|---|
| Logic location | Single core library | One place to fix bugs; all faces behave the same |
| Plugin → core | Via CLI subprocess (`npx vvkit` or a local bin) | Plugin stays static; no node_modules inside the plugin |
| Hook handlers | Node `.mjs` scripts | Cross-platform (Windows has no bash by default); JSON on stdin is easy to parse |
| Pass/fail | Hard **gates** per check | Predictable; the AI can't argue with a gate |
| Score | Informational 0–100 trust score | Good for PR comments and trends, never used alone to pass |
| Scope | Changed files by default | Speed: inner-loop checks must take seconds, not minutes |
| Mutation testing | Only on changed code, only in `standard`/`full` | Expensive; incremental mode keeps it feasible |
| Report | Versioned JSON schema (`reportVersion`) | Stable contract for CI, MCP, dashboards |
| Agent output | Dedicated `agent` format, token-budgeted | LLMs need short, actionable, prioritized findings, not 5,000 lines of logs |
| Config | YAML + JSON Schema | Editor autocompletion; validates early with clear errors |

## 5. Profiles

| Profile | Where | Budget | Checks |
|---|---|---|---|
| `fast` | PostToolUse hook (after each edit) | ≤ 10–20 s | format, lint, typecheck (incremental) on edited files only; AI guards on the diff |
| `standard` | Stop hook, `/verify`, pre-commit | ≤ 2–3 min | fast + impacted tests + diff coverage + secrets + incremental mutation (sampled) + traceability |
| `full` | CI | no hard budget | everything: full tests, full coverage, mutation on changed files, SAST, dependency audit, license, SBOM |

Profiles are defined in config and can be overridden per project.

## 6. Cross-cutting concerns

- **Timeouts:** every task has a timeout; a timeout is a `error` status, never a silent pass.
- **Missing tools:** status `skipped` with reason `tool-not-installed`. In `full`, a missing required tool fails the run (exit 3) unless `allowMissing: true`.
- **Determinism:** fixed seeds for property-based and mutation testing in CI; record the seed in the report.
- **Security of the tool itself:** never execute code from the diff except through the project's own test command; no network calls except the optional registry check for hallucinated packages (which can be turned off).
- **Monorepos:** detection walks workspaces; scope maps files to the owning package and runs tools from that package's root.
