# 02 — Core Engine (`@vvkit/core`)

## 1. Public API

```ts
export async function runChecks(opts: RunOptions): Promise<Report>;
export async function loadConfig(cwd: string, path?: string): Promise<Config>;
export function formatReport(report: Report, format: OutputFormat, opts?: FormatOptions): string;
export async function detectProject(cwd: string): Promise<ProjectInfo>;
export async function buildTraceMatrix(cwd: string, config: Config): Promise<TraceMatrix>;

export interface RunOptions {
  cwd: string;
  profile: 'fast' | 'standard' | 'full' | string;
  files?: string[];            // explicit scope (hooks pass the edited file)
  base?: string;               // git ref for diff scope, default: merge-base with main
  only?: CheckId[];            // run a subset
  skip?: CheckId[];
  signal?: AbortSignal;
  concurrency?: number;        // default: os.availableParallelism() - 1
  cache?: boolean;             // default true
}
```

## 2. The Check contract

Every check implements one interface. Adding a check = adding one file + registering it.

```ts
export interface Check {
  id: CheckId;                          // 'lint' | 'typecheck' | 'test' | 'mutation' | ...
  category: 'static' | 'dynamic' | 'test-quality' | 'security' | 'validation' | 'ai-guard';
  description: string;
  defaultGate: Gate;                    // e.g. { maxErrors: 0 } or { minScore: 70 }
  appliesTo(ctx: CheckContext): boolean; // language present, files in scope...
  plan(ctx: CheckContext): Promise<ToolInvocation[]>; // via adapter
  parse(output: ToolOutput, ctx: CheckContext): Promise<Finding[] | Metric[]>;
}

export interface CheckContext {
  cwd: string;
  config: ResolvedCheckConfig;
  project: ProjectInfo;          // languages, workspaces, package manager
  scope: Scope;                  // changed files, impacted tests, diff hunks
  adapter: LanguageAdapter;
  cacheKey(...parts: string[]): string;
}
```

### Finding model

```ts
export interface Finding {
  checkId: CheckId;
  ruleId: string;                 // 'eslint/no-unused-vars', 'vvkit/test-deleted', 'mutation/survived'
  severity: 'error' | 'warning' | 'info';
  message: string;                // one sentence, actionable
  location?: { file: string; startLine: number; endLine?: number; startCol?: number };
  fixHint?: string;               // short instruction an AI can follow
  evidence?: string;              // trimmed snippet / tool output (max ~400 chars)
  fingerprint: string;            // stable hash → baselining & dedupe
}
```

## 3. Language adapters

Adapters translate generic checks into concrete commands. Core checks never hard-code `eslint` or `pytest`.

```ts
export interface LanguageAdapter {
  id: 'node' | 'python' | 'go' | string;
  detect(cwd: string): Promise<boolean>;
  tools: Partial<Record<CheckId, ToolSpec[]>>;  // ordered preference list
  impactedTests(changed: string[], ctx: CheckContext): Promise<string[]>;
  dependencyManifest(): string[];               // package.json, pyproject.toml, go.mod
}

export interface ToolSpec {
  name: string;                                 // 'eslint'
  detect: (cwd) => Promise<boolean>;            // config file present / binary resolvable
  command: (scope: Scope) => string[];          // argv, never a shell string
  parser: 'eslint-json' | 'sarif' | 'junit' | 'tap' | 'custom';
  supportsFileScope: boolean;
}
```

Default tool map (v1):

| Check | Node/TS | Python | Go |
|---|---|---|---|
| format | prettier / biome | ruff format / black | gofmt |
| lint | eslint / biome | ruff | golangci-lint |
| typecheck | tsc --noEmit (incremental) | mypy / pyright | go vet (+ build) |
| test | vitest / jest / node:test | pytest | go test |
| coverage | v8 / istanbul (lcov) | coverage.py (xml) | go test -coverprofile |
| mutation | Stryker (incremental) | mutmut / cosmic-ray | go-mutesting / gremlins |
| property-based | fast-check | Hypothesis | rapid / testing/quick |
| secrets | gitleaks | gitleaks | gitleaks |
| SAST | semgrep | semgrep / bandit | semgrep / gosec |
| deps audit | osv-scanner | osv-scanner / pip-audit | osv-scanner / govulncheck |

**Rule:** prefer tools that output JSON/SARIF/JUnit. Never parse human text if a machine format exists.

## 4. Scope engine

1. Resolve the base: `--base` → `$VVKIT_BASE` → `git merge-base HEAD origin/main` → `HEAD`.
2. Changed files = `git diff --name-only <base>` + staged + unstaged + untracked (respecting `.gitignore`).
3. Diff hunks = `git diff -U0` parsed into line ranges (used for **diff coverage** and **incremental mutation**).
4. Impacted tests:
   - Node: the test runner's related-tests feature (`vitest related`, `jest --findRelatedTests`), with an import-graph fallback.
   - Python: `pytest --co` plus an import-graph walk (or a `pytest-testmon` database if present).
   - Go: packages containing changed files plus reverse dependencies (`go list -deps`).
5. If scope can't be computed (no git), fall back to `all` and mark `scope.mode = "full-fallback"` in the report.

## 5. Runner

- Build a DAG: `format → lint → typecheck → test → coverage → mutation`. Mutation depends on green tests: **never mutate against a red suite.**
- Independent branches (secrets, SAST, deps, AI guards, trace) run in parallel.
- `execa` with `reject: false`, `timeout`, `cancelSignal`, `env: { CI: '1', FORCE_COLOR: '0' }`.
- Output capture is capped (e.g. 5 MB); the rest is truncated with a marker.
- **Fail-fast option:** in `fast`, stop after the first failing gate to save time.
- **Cache:** key = `sha256(checkId + toolVersion + configHash + contentHash(filesInScope))`, stored in `.vvkit/cache/` and gitignored. Cache hits are reported as `cached: true`.

## 6. Report schema (v1)

```jsonc
{
  "reportVersion": "1.0",
  "tool": { "name": "vvkit", "version": "0.4.0" },
  "run": {
    "id": "01J...",                       // ULID
    "startedAt": "2026-12-08T10:00:00Z",
    "durationMs": 48211,
    "profile": "standard",
    "scope": { "mode": "diff", "base": "a1b2c3", "files": 7, "impactedTests": 23 },
    "seed": 1337
  },
  "verdict": "fail",                      // pass | fail | error
  "trustScore": 72,                       // 0–100, informational
  "checks": [
    {
      "id": "mutation",
      "status": "fail",                   // pass | fail | error | skipped
      "durationMs": 31000,
      "cached": false,
      "gate": { "minScore": 70 },
      "metrics": { "mutationScore": 58.3, "killed": 21, "survived": 15, "noCoverage": 0 },
      "findings": [ /* Finding[] */ ],
      "tool": { "name": "stryker", "version": "8.x" }
    }
  ],
  "summary": { "errors": 4, "warnings": 9, "failedGates": ["mutation", "ai-guard"] }
}
```

The schema is generated from zod and published at `schema/report.schema.json`. Breaking changes bump `reportVersion` major.

## 7. Gates and trust score

**Gates** are hard rules, evaluated per check. Any failed gate makes `verdict = fail`.

```yaml
gates:
  lint:        { maxErrors: 0 }
  typecheck:   { maxErrors: 0 }
  test:        { maxFailures: 0, allowSkippedNew: false }
  coverage:    { minDiffCoverage: 80, minTotalDelta: -0.5 }   # don't drop total by more than 0.5%
  mutation:    { minScore: 70, scope: diff }
  secrets:     { maxFindings: 0 }
  sast:        { maxSeverity: medium }                        # fail on high/critical
  deps:        { maxSeverity: high }
  trace:       { requireAllReqsCovered: true }
  ai-guard:    { maxErrors: 0 }
```

**Trust score** (0–100) is a weighted mean of normalized check results. Default weights:

| Component | Weight |
|---|---|
| Tests pass + diff coverage | 25 |
| Mutation score (test strength) | 25 |
| Static (lint + types) | 15 |
| Security (secrets, SAST, deps) | 15 |
| Validation (trace coverage) | 10 |
| AI guards | 10 |

Skipped checks are excluded and the weights re-normalized; the report says which ones were excluded. **The score never overrides a gate.**

## 8. Baselines (adopting on legacy code)

`vvkit baseline create` stores the fingerprints of current findings in `.vvkit/baseline.json` (committed to the repo). Later runs only fail on **new** findings. This lets teams adopt vvkit on day one without fixing 2,000 old lint errors first. Baselining is **not allowed** for `ai-guard` and `secrets`.

## 9. Error taxonomy

| Situation | Check status | Exit code |
|---|---|---|
| Gate violated | `fail` | 1 |
| Tool crashed or unparsable output | `error` | 3 (unless `--allow-errors`) |
| Tool not installed | `skipped` (fast/standard), `error` (full, unless allowed) | 0 / 3 |
| Timeout | `error` | 3 |
| Invalid config / bad flags | n/a | 2 |
