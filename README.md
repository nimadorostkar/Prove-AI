# vvkit — Verification & Validation Kit for AI-written code

> **One core, three faces:** a CLI anyone can run, a Claude Code plugin that makes the AI verify its own work automatically, and a CI gate that trusts nobody.

AI agents now write a large share of the code. Writing code got cheap, so the hard part is knowing whether the code is **correct** (verification) and whether it is the **right thing** (validation). `vvkit` turns that into a repeatable, enforced, machine-checkable process.

---

## 1. What it is

| Face | Who uses it | What it does |
|---|---|---|
| **CLI** (`vvkit`) | Any developer, any AI tool, any CI | Runs every check (lint, types, tests, coverage, mutation, security, spec traceability, AI-specific anti-patterns) and produces one report + exit code |
| **Claude Code plugin** | Claude Code users | A **skill** teaches Claude *how* to verify. **Hooks** force verification after edits and before "done". A **verifier subagent** reviews with fresh context. **Commands** give `/verify`, `/validate`, `/trace` |
| **CI gate** (GitHub Action) | Teams | Runs the same CLI on every PR, uploads SARIF, and comments a report. No AI involved, so it's the final authority |

All three call the **same core library**. The plugin and the Action contain **no checking logic**; they are thin wrappers over the CLI.

## 2. Principles (non-negotiable)

1. **Deterministic checks beat AI opinions.** Tools decide pass/fail; the AI only reads results and fixes.
2. **Enforce, don't suggest.** A skill can be ignored; a hook cannot.
3. **Never let the author grade itself.** Review is done by a separate agent with fresh context, plus CI.
4. **Test the tests.** AI writes tests that pass trivially. Mutation testing and assertion analysis catch this.
5. **Validation needs a spec.** "Did we build the right thing?" requires requirements with IDs that trace to tests.
6. **Fast inner loop, full outer loop.** Run cheap checks after each edit, standard checks before stopping, and the full suite in CI.
7. **Anti-gaming.** Detect and block the AI weakening the gate (deleting tests, `.skip`, `@ts-ignore`, lowering thresholds, editing the config).

## 3. Quick start (target UX)

```bash
# CLI
npx vvkit init          # detects languages/tools, writes vvkit.config.yaml
npx vvkit check         # runs the "standard" profile on changed files
npx vvkit check --profile full --format sarif > vvkit.sarif

# Claude Code
/plugin marketplace add nimadorostkar/vvkit
/plugin install vvkit@vvkit
# from now on: edits are auto-checked, and Claude can't finish while gates fail

# CI
- uses: nimadorostkar/vvkit/action@v1
  with: { profile: full }
```

## 4. Documentation map

| File | Contents |
|---|---|
| [`docs/01-ARCHITECTURE.md`](docs/01-ARCHITECTURE.md) | Monorepo layout, packages, data flow, design decisions |
| [`docs/02-CORE-ENGINE.md`](docs/02-CORE-ENGINE.md) | Check interface, adapters, runner, report schema, scoring, caching |
| [`docs/03-CHECK-CATALOG.md`](docs/03-CHECK-CATALOG.md) | Every check: what, why, tool, default thresholds, AI-specific detectors |
| [`docs/04-CLI.md`](docs/04-CLI.md) | Commands, flags, config file, output formats, exit codes |
| [`docs/05-CLAUDE-CODE-PLUGIN.md`](docs/05-CLAUDE-CODE-PLUGIN.md) | Manifest, hooks (with scripts), subagent, commands, marketplace |
| [`docs/06-SKILL.md`](docs/06-SKILL.md) | The full `SKILL.md` and how to write the skill well |
| [`docs/07-VV-METHODOLOGY.md`](docs/07-VV-METHODOLOGY.md) | The verification and validation method: spec → tests → code → evidence |
| [`docs/08-CI-AND-MCP.md`](docs/08-CI-AND-MCP.md) | GitHub Action, SARIF, PR comments, and the later MCP server |
| [`docs/09-ROADMAP-AND-TESTING.md`](docs/09-ROADMAP-AND-TESTING.md) | Build phases, how to test vvkit itself, release process |

## 5. Tech choices (summary)

- **Language:** TypeScript (Node ≥ 20, ESM). It runs anywhere Claude Code runs and ships via `npx` with no install step.
- **Monorepo:** pnpm workspaces + Turborepo (or plain pnpm scripts).
- **Process execution:** `execa`. **Concurrency:** `p-limit`. **Schema:** `zod` → JSON Schema. **CLI framework:** `commander` (or `citty`).
- **Supported languages (v1):** JavaScript/TypeScript, Python, Go. Others plug in via adapters.

> Working name `vvkit`. Check npm, GitHub, and trademarks before publishing (for example, "AI Verify" is already a well-known AI testing toolkit name, so avoid that one).
