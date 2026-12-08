# 04 — CLI (`vvkit`)

## 1. Install & run

```bash
npx vvkit@latest <command>        # zero install
npm i -D vvkit                    # pin per project (recommended for teams)
pnpm add -D vvkit / yarn add -D vvkit
pipx run vvkit                    # (later) thin Python shim that downloads the binary
```

Optional: ship single-file binaries (built with `bun build --compile` or Node SEA) for people without Node.

## 2. Commands

| Command | Purpose |
|---|---|
| `vvkit init` | Detect languages and tools; write `vvkit.config.yaml`; add `.vvkit/` to `.gitignore`; print what's missing |
| `vvkit check` | Run checks for a profile and print the report; this is the main command |
| `vvkit trace` | Build the requirement → test matrix; print uncovered requirements |
| `vvkit doctor` | Show detected tools, versions, missing ones, and the exact install command for each |
| `vvkit baseline create\|update\|show` | Manage the baseline of accepted existing findings |
| `vvkit explain <ruleId>` | Explain a rule: why it exists, a bad example, a good example, and how to fix it |
| `vvkit report <file.json> --format md` | Re-format a saved JSON report |
| `vvkit hook <event>` | (internal) Entry point used by the Claude Code hook scripts; reads hook JSON from stdin |

## 3. `vvkit check` flags

```
--profile <fast|standard|full|name>   default: standard
--files <a,b,c>                        explicit scope (overrides git diff)
--base <ref>                           diff base, default merge-base with origin/main
--all                                  ignore diff, check the whole repo
--only <ids> / --skip <ids>            filter checks
--format <pretty|json|sarif|junit|md|agent>   default: pretty (TTY) / json (non-TTY)
--out <file>                           write the report to a file (stdout still shows a summary)
--max-findings <n>                     limit findings in the output (agent default 15)
--budget-tokens <n>                    agent format: approximate token cap (default 1500)
--fail-on <error|warning>              default error
--no-cache
--concurrency <n>
--seed <n>                             property/mutation seed (recorded in the report)
--timeout <sec>                        global timeout
--allow-missing                        missing tools → skipped instead of error
--quiet / --verbose / --debug
```

## 4. Exit codes

| Code | Meaning |
|---|---|
| 0 | All gates passed |
| 1 | One or more gates failed |
| 2 | Usage or config error |
| 3 | Environment error (tool crash, timeout, missing required tool) |

> Note: Claude Code hooks treat **exit 2** as "block". The CLI's exit 2 means a config error, so **hook scripts must never pass the CLI exit code straight through**. They translate it (see `05-CLAUDE-CODE-PLUGIN.md`).

## 5. Output formats

| Format | For | Notes |
|---|---|---|
| `pretty` | Humans in a terminal | Grouped by check, colors, a summary table, timings |
| `json` | Machines | Full report, matches `schema/report.schema.json` |
| `sarif` | GitHub Code Scanning, IDEs | SARIF 2.1.0, one `run` per tool |
| `junit` | Any CI dashboard | One testsuite per check |
| `md` | PR comments, Slack | Summary table + top findings + a collapsible details block |
| `agent` | LLMs (Claude Code hooks, MCP) | Short, prioritized, imperative, token-budgeted; see below |

### `agent` format specification

Goals: the AI fixes the right thing first, with minimal tokens and no ambiguity.

```
VVKIT: FAIL (profile=fast, 3 errors, 1 warning, 4.2s)
Fix these in order. Do not weaken tests, add suppressions, or edit vvkit config to pass.

1. [typecheck] src/orders/total.ts:42 — Property 'discountRate' does not exist on type 'Order'.
   hint: The Order type has 'discount' (number). Do not invent fields; check src/orders/types.ts.
2. [ai-guard vvkit/test-skipped] test/orders.test.ts:88 — New `.skip` on "applies bulk discount".
   hint: Remove .skip and make the test pass by fixing the implementation.
3. [lint eslint/no-floating-promises] src/orders/sync.ts:17 — Promise not awaited.
   hint: await it or handle the rejection explicitly.
(+1 warning hidden; run `vvkit check --format pretty` for everything)
```

Rules:
- Errors before warnings; order by check DAG (types before tests before mutation).
- One finding = location + one-sentence problem + one-sentence hint.
- Deduplicate (same rule + same file → collapse with a count).
- Always include the anti-gaming line on failure.
- Hard cap via `--budget-tokens` (estimate ≈ chars ÷ 4).

## 6. Configuration file — `vvkit.config.yaml`

```yaml
# yaml-language-server: $schema=https://unpkg.com/vvkit/schema/config.schema.json
version: 1

project:
  languages: [node, python]          # auto-detected if omitted
  base: origin/main
  ignore: ["dist/**", "**/*.generated.*", "vendor/**"]
  testPatterns:
    node: ["**/*.test.ts", "**/*.spec.ts"]
    python: ["tests/**/test_*.py"]

profiles:
  fast:
    checks: [format, lint, typecheck, ai-guard, secrets]
    timeoutSec: 20
    failFast: true
  standard:
    extends: fast
    checks: [test, coverage, assertions, test-smells, mutation, trace]
    timeoutSec: 180
    mutation: { sample: 0.4 }
  full:
    extends: standard
    checks: [sast, deps, flaky, build, license]
    mutation: { sample: 1.0 }

gates:
  coverage: { minDiffCoverage: 80, minTotalDelta: -0.5 }
  mutation: { minScore: 70 }
  sast: { maxSeverity: medium }
  deps: { maxSeverity: high }
  trace: { requireAllReqsCovered: true }

tools:                                # override auto-detected commands
  test:
    node: { command: ["pnpm", "vitest", "run", "--reporter=junit"] }

aiGuard:
  allowSuppressionsWithReason: true   # `// eslint-disable-line rule -- reason: ...` allowed
  hugeDiffLines: 800
  registryCheck: true                 # network lookup for hallucinated packages

trace:
  specFiles: ["specs/**/*.md"]
  reqPattern: "REQ-[0-9]{3,}"
  testTagPattern: "@req\\s+(REQ-[0-9]{3,})"

protected:                            # files the AI may not edit (enforced by the plugin's PreToolUse guard)
  - vvkit.config.yaml
  - .github/workflows/**
  - "**/stryker.conf.*"
```

Config resolution: `--config` → `vvkit.config.yaml|yml|json` in cwd → walk up to the git root → built-in defaults. Validation errors print the exact path and the expected type, then exit 2.

## 7. Environment variables

| Var | Effect |
|---|---|
| `VVKIT_PROFILE` | default profile |
| `VVKIT_BASE` | default diff base |
| `VVKIT_NO_NETWORK=1` | disable the registry check and any other network access |
| `VVKIT_CACHE_DIR` | cache location (default `.vvkit/cache`) |
| `CI=true` | non-interactive, json default, stricter missing-tool handling |

## 8. Implementation notes

- `commander` for parsing; every command is a thin function calling `@vvkit/core`.
- Never use `shell: true`; pass argv arrays (avoids injection through file names).
- Handle SIGINT: abort children via `AbortController`, print a partial report, exit 130.
- Check `--version` for every external tool once and cache it per session.
- Respect `NO_COLOR` and non-TTY.
