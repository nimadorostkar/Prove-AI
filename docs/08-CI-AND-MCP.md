# 08 — CI Gate & MCP Server

## 1. GitHub Action — `action/action.yml` (composite)

```yaml
name: vvkit
description: Verification & validation gate for AI-written code
inputs:
  profile:      { description: fast|standard|full, default: full }
  base:         { description: diff base ref, default: '' }
  comment:      { description: post a PR comment, default: 'true' }
  sarif:        { description: upload SARIF to code scanning, default: 'true' }
  version:      { description: vvkit version, default: '^0' }
outputs:
  verdict:      { value: ${{ steps.run.outputs.verdict }} }
  trust-score:  { value: ${{ steps.run.outputs.trust_score }} }
runs:
  using: composite
  steps:
    - id: run
      shell: bash
      run: |
        BASE="${{ inputs.base }}"; [ -z "$BASE" ] && BASE="origin/${{ github.base_ref || 'main' }}"
        set +e
        npx --yes vvkit@${{ inputs.version }} check --profile ${{ inputs.profile }} --base "$BASE" \
          --format json --out vvkit-report.json
        CODE=$?
        npx --yes vvkit@${{ inputs.version }} report vvkit-report.json --format sarif > vvkit.sarif
        npx --yes vvkit@${{ inputs.version }} report vvkit-report.json --format md    > vvkit.md
        echo "verdict=$(jq -r .verdict vvkit-report.json)" >> "$GITHUB_OUTPUT"
        echo "trust_score=$(jq -r .trustScore vvkit-report.json)" >> "$GITHUB_OUTPUT"
        cat vvkit.md >> "$GITHUB_STEP_SUMMARY"
        echo "code=$CODE" >> "$GITHUB_OUTPUT"
    - if: inputs.sarif == 'true'
      uses: github/codeql-action/upload-sarif@v3
      with: { sarif_file: vvkit.sarif, category: vvkit }
    - if: inputs.comment == 'true' && github.event_name == 'pull_request'
      uses: marocchino/sticky-pull-request-comment@v2
      with: { header: vvkit, path: vvkit.md }
    - shell: bash
      run: exit ${{ steps.run.outputs.code }}
```

Usage:

```yaml
# .github/workflows/vvkit.yml
on: [pull_request]
permissions: { contents: read, security-events: write, pull-requests: write }
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }          # needed for the diff base
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci                       # project deps (tests need them)
      - uses: nimadorostkar/vvkit/action@v1
        with: { profile: full }
```

Make the `verify` job a **required status check** in branch protection. That turns vvkit from advice into policy.

### PR comment (markdown format)

```
## vvkit — ❌ FAIL · trust 72/100 · profile full · 4m12s
| Check | Status | Metric |
|---|---|---|
| typecheck | ✅ | 0 errors |
| test | ✅ | 412 passed |
| coverage | ✅ | diff 86% |
| mutation | ❌ | 58% (gate 70%) — 15 survived |
| ai-guard | ❌ | 1 error: vvkit/assertion-weakened |
| trace | ✅ | 6/6 REQs |
<details><summary>Top findings</summary> ... </details>
```

## 2. Other integrations

- **pre-commit / lefthook / husky:** `vvkit check --profile fast` on staged files.
- **GitLab / Bitbucket:** run the CLI and publish the JUnit + SARIF/codequality artifacts.
- **Other AI tools (Cursor, Copilot, Codex, Gemini CLI):** add `AGENTS.md` instructions saying "run `vvkit check --format agent` before finishing; never weaken gates". CI enforces it anyway.

## 3. MCP server (`@vvkit/mcp`, phase 3)

Purpose: give **any** MCP-capable AI client structured verification tools, with no Bash parsing.

Transport: stdio (local). Built with the official TypeScript MCP SDK. It imports `@vvkit/core` directly.

| Tool | Input | Output |
|---|---|---|
| `vvkit_check` | `{ profile?, files?, only?, format?: "agent"\|"json" }` | report (agent text or JSON) |
| `vvkit_trace` | `{ all?: boolean }` | trace matrix |
| `vvkit_explain` | `{ ruleId }` | rule docs + fix guidance |
| `vvkit_mutants` | `{ file }` | surviving mutants with diffs, to target new tests |
| `vvkit_doctor` | `{}` | tool availability |

Resources: `vvkit://report/latest`, `vvkit://spec/{reqId}`.

Design rules:
- Tools are **read-only** except running tests; no tool edits code.
- Responses are token-budgeted (same `agent` formatter).
- Long runs report progress notifications; respect cancellation.

Plugin wiring (optional `.mcp.json` at the plugin root):

```json
{
  "mcpServers": {
    "vvkit": { "command": "npx", "args": ["--yes", "@vvkit/mcp@^0"] }
  }
}
```

The hooks stay the enforcement layer; MCP is a better interface for the agent, not a replacement for the gates.
