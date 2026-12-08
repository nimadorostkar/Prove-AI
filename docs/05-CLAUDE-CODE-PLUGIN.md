# 05 — Claude Code Plugin

The plugin makes verification **automatic and unavoidable** inside Claude Code. It has five parts:

| Part | Role | Strength |
|---|---|---|
| **Skill** (`skills/verify/SKILL.md`) | Teaches Claude the V&V workflow | Guidance; Claude can still skip it |
| **Hooks** (`hooks/hooks.json` + scripts) | Run vvkit automatically; block "done" while gates fail; block gate tampering | **Enforcement** |
| **Subagent** (`agents/verifier.md`) | Independent, read-only reviewer with fresh context | Independence |
| **Commands** (`commands/*.md`) | `/verify`, `/validate`, `/trace` for the user | Convenience |
| **(Later) MCP** (`.mcp.json`) | Structured tools instead of Bash | Precision |

> Check the official docs before publishing; the plugin format evolves:
> code.claude.com/docs/en/plugins · /plugins-reference · /hooks · /skills · /sub-agents

## 1. Directory layout

```
plugin/
├── .claude-plugin/
│   └── plugin.json          # ONLY the manifest goes in here
├── skills/
│   ├── verify/
│   │   ├── SKILL.md
│   │   └── reference.md     # long details loaded only when needed
│   └── validate-spec/
│       └── SKILL.md
├── agents/
│   └── verifier.md
├── commands/
│   ├── verify.md
│   ├── validate.md
│   └── trace.md
├── hooks/
│   └── hooks.json
└── scripts/
    ├── lib.mjs
    ├── session-start.mjs
    ├── guard-edit.mjs
    ├── post-edit.mjs
    └── stop-gate.mjs
```

**Common mistake:** putting `skills/`, `agents/`, `commands/` or `hooks/` inside `.claude-plugin/`. They must be at the plugin root.

## 2. Manifest — `.claude-plugin/plugin.json`

```json
{
  "name": "vvkit",
  "version": "0.1.0",
  "description": "Verification & validation for AI-written code: auto-checks after edits, blocks 'done' while gates fail, independent verifier agent.",
  "author": { "name": "Nima Dorostkar", "url": "https://nimadorostkar.com" },
  "homepage": "https://github.com/nimadorostkar/vvkit",
  "repository": "https://github.com/nimadorostkar/vvkit",
  "license": "MIT",
  "keywords": ["verification", "validation", "testing", "mutation-testing", "quality-gate"]
}
```

Components in the default folders are discovered automatically; you only need path fields if you use custom locations.

## 3. Hooks — `hooks/hooks.json`

The file must wrap the event map in a top-level `"hooks"` key.

```json
{
  "description": "vvkit verification gates",
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/session-start.mjs\"", "timeout": 30 }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/guard-edit.mjs\"", "timeout": 10 }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/post-edit.mjs\"", "timeout": 60 }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/scripts/stop-gate.mjs\"", "timeout": 300 }
        ]
      }
    ]
  }
}
```

### Hook behavior summary

| Event | Script | What it does | How it reports |
|---|---|---|---|
| `SessionStart` | `session-start.mjs` | Checks that vvkit is resolvable, runs `vvkit doctor --format agent`, records the baseline commit in `.vvkit/session.json` | stdout added as context ("vvkit active; profile fast after edits, standard before stop") |
| `PreToolUse` (Edit/Write) | `guard-edit.mjs` | Blocks edits to **protected** paths (config, CI, thresholds) | JSON `permissionDecision: "deny"` with a reason |
| `PostToolUse` (Edit/Write) | `post-edit.mjs` | Runs `vvkit check --profile fast --files <edited> --format agent` | On fail: `{"decision":"block","reason":"<agent report>"}` → Claude sees it and fixes it |
| `Stop` | `stop-gate.mjs` | Runs `vvkit check --profile standard --format agent` on the session diff | On fail: `{"decision":"block","reason":...}` → Claude keeps working instead of stopping |

### Hook I/O contract (what scripts receive and return)

- **Input:** JSON on stdin with common fields (`session_id`, `transcript_path`, `cwd`, `hook_event_name`) plus event-specific ones (`tool_name`, `tool_input` for tool events; `stop_hook_active` for Stop).
- **Output options:**
  - exit `0` + JSON on stdout → structured decision (preferred);
  - exit `2` + stderr → blocking error fed back to Claude;
  - any other exit code → non-blocking error (shown to the user, ignored by Claude).
- **Env:** `${CLAUDE_PLUGIN_ROOT}` (plugin dir), `CLAUDE_PROJECT_DIR` (project root).

**Rule:** scripts always exit `0` and print JSON. They never forward the vvkit CLI exit code, because CLI exit 2 means "config error", not "block".

## 4. Hook scripts

### `scripts/lib.mjs`

```js
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function readInput() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

export function projectDir(input) {
  return process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
}

/** Prefer the project's pinned vvkit, fall back to npx. */
export function vvkit(args, cwd, timeoutMs) {
  const local = join(cwd, 'node_modules', '.bin', process.platform === 'win32' ? 'vvkit.cmd' : 'vvkit');
  const [cmd, argv] = existsSync(local) ? [local, args] : ['npx', ['--yes', 'vvkit@^0', ...args]];
  const r = spawnSync(cmd, argv, { cwd, encoding: 'utf8', timeout: timeoutMs, shell: process.platform === 'win32' });
  return { code: r.status ?? 3, stdout: r.stdout || '', stderr: r.stderr || '', timedOut: r.error?.code === 'ETIMEDOUT' };
}

export function emit(obj) { process.stdout.write(JSON.stringify(obj)); process.exit(0); }

export function state(cwd) {
  const dir = join(cwd, '.vvkit'); mkdirSync(dir, { recursive: true });
  const file = join(dir, 'session.json');
  const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return { data, save: () => writeFileSync(file, JSON.stringify(data, null, 2)) };
}
```

### `scripts/post-edit.mjs`

```js
import { readInput, projectDir, vvkit, emit } from './lib.mjs';

const input = readInput();
const cwd = projectDir(input);
const ti = input.tool_input || {};
const file = ti.file_path || ti.path;
if (!file) emit({});                                     // nothing to check

const r = vvkit(['check', '--profile', 'fast', '--files', file, '--format', 'agent', '--budget-tokens', '800'], cwd, 50_000);

if (r.code === 0) emit({});                              // pass → silent
if (r.code === 1) emit({ decision: 'block', reason: r.stdout.trim() });   // gate failed → feed back to Claude
// 2/3 or timeout: don't block the agent for vvkit's own problems; tell the user instead
emit({ systemMessage: `vvkit could not run (${r.timedOut ? 'timeout' : 'exit ' + r.code}): ${r.stderr.slice(0, 300)}` });
```

### `scripts/stop-gate.mjs`

```js
import { readInput, projectDir, vvkit, emit, state } from './lib.mjs';

const MAX_ATTEMPTS = 3;
const input = readInput();
const cwd = projectDir(input);
const st = state(cwd);

const r = vvkit(['check', '--profile', 'standard', '--format', 'agent'], cwd, 280_000);

if (r.code === 0) { st.data.stopAttempts = 0; st.save(); emit({}); }

if (r.code === 1) {
  st.data.stopAttempts = (st.data.stopAttempts || 0) + 1; st.save();
  if (st.data.stopAttempts > MAX_ATTEMPTS) {
    // Prevent infinite loops: let Claude stop, but make the failure loud for the human.
    st.data.stopAttempts = 0; st.save();
    emit({ systemMessage: `⚠️ vvkit gates still failing after ${MAX_ATTEMPTS} attempts. Human review needed.\n${r.stdout.slice(0, 1500)}` });
  }
  emit({
    decision: 'block',
    reason: `Verification gates failed (attempt ${st.data.stopAttempts}/${MAX_ATTEMPTS}). ` +
            `Fix the implementation, not the tests or the gates.\n\n${r.stdout.trim()}`
  });
}

emit({ systemMessage: `vvkit error (exit ${r.code}); gate not enforced this turn. ${r.stderr.slice(0, 300)}` });
```

Loop protection: the input field `stop_hook_active` is `true` when Claude is already continuing because of a Stop hook. The attempt counter is a stricter, explicit cap; use both.

### `scripts/guard-edit.mjs`

```js
import { readInput, projectDir, emit } from './lib.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { minimatch } from 'minimatch'; // or a tiny built-in glob matcher to keep zero deps

const input = readInput();
const cwd = projectDir(input);
const file = input.tool_input?.file_path;
if (!file) emit({});

const cfgPath = join(cwd, 'vvkit.config.yaml');
const protectedGlobs = ['vvkit.config.yaml', '.github/workflows/**', '**/stryker.conf.*', '.vvkit/baseline.json'];
// (real version: parse the YAML 'protected:' list)

const rel = relative(cwd, file).replaceAll('\\', '/');
if (protectedGlobs.some(g => minimatch(rel, g, { dot: true }))) {
  emit({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `${rel} is protected by vvkit (quality gates). Ask the user to change it if really needed.`
    }
  });
}
emit({});
```

> Keep hook scripts **dependency-free** where possible (no `node_modules` in the plugin). Bundle with esbuild into single files if you need libraries.

## 5. Verifier subagent — `agents/verifier.md`

```markdown
---
name: verifier
description: Independent, read-only verification and validation reviewer. Use PROACTIVELY after any non-trivial code change and before declaring a task complete. Compares the diff against the spec/requirements, runs vvkit, and reports defects. Never edits code.
tools: Read, Grep, Glob, Bash
disallowedTools: Edit, Write, MultiEdit
model: sonnet
---

You are a skeptical senior verification engineer. You did NOT write this code and you have no
loyalty to it. Your job is to find reasons it is wrong.

Procedure:
1. Get the change: `git diff --merge-base origin/main` (or HEAD if no remote). List touched files.
2. Find the intent: read the spec (specs/**/*.md, REQ-### IDs), the task description, linked issues.
3. Run `vvkit check --profile standard --format agent` and `vvkit trace --format agent`.
4. Review manually, for each changed function:
   - Does it satisfy every acceptance criterion in scope? Cite REQ IDs.
   - Edge cases: empty, null, zero, negative, max size, unicode, concurrency, time zones, errors.
   - Does the test actually fail if the logic is wrong? (Mentally mutate one operator.)
   - Behavior NOT asked for (scope creep), dead code, invented APIs or config keys.
   - Security: input validation, injection, authz, secrets, unsafe deserialization.
5. Output EXACTLY this structure:

VERDICT: PASS | FAIL | NEEDS-HUMAN
GATES: <one line from vvkit>
REQUIREMENTS:
- REQ-xxx: met | partially | not met — evidence (file:line / test name)
DEFECTS (highest severity first):
- [severity] file:line — problem — why it matters — suggested fix
TEST GAPS:
- missing case → suggested test name
SCOPE CREEP / UNREQUESTED CHANGES:
- ...

Rules: never edit files. Never soften findings. If you cannot verify something, say so explicitly
and mark NEEDS-HUMAN. Bash is only for read-only commands: git, vvkit, test runners.
```

Plugin agents support frontmatter such as `name`, `description`, `model`, `effort`, `maxTurns`, `tools`, `disallowedTools` and `skills`. For security reasons, `hooks`, `mcpServers` and `permissionMode` are **not** supported in plugin-provided agents.

## 6. Commands

### `commands/verify.md`

```markdown
---
description: Run full verification on the current changes and fix until all gates pass
argument-hint: "[profile: fast|standard|full]"
---
1. Run `vvkit check --profile ${ARGUMENTS:-standard} --format agent`.
2. If it fails, fix the findings in order. Never weaken tests, add suppressions, or edit protected files.
3. Re-run until it passes (max 5 iterations), then delegate to the `verifier` subagent for an independent review.
4. Report: final vvkit summary + verifier verdict + anything needing human decision.
```

### `commands/validate.md`

```markdown
---
description: Validate the change against the spec (requirements → tests → behavior)
---
Use the validate-spec skill. Run `vvkit trace --format agent`, list uncovered REQ IDs,
write the missing acceptance tests FIRST (they must fail), then implement until they pass.
Finish with the verifier subagent.
```

### `commands/trace.md`

```markdown
---
description: Show the requirement → test traceability matrix
---
Run `vvkit trace --format md` and present the matrix. Highlight uncovered and orphaned requirements.
```

(Plugin commands and skills are namespaced, e.g. `/vvkit:verify`.)

## 7. Marketplace — `.claude-plugin/marketplace.json` (repo root)

```json
{
  "name": "vvkit",
  "owner": { "name": "Nima Dorostkar", "url": "https://github.com/nimadorostkar" },
  "plugins": [
    {
      "name": "vvkit",
      "source": "./plugin",
      "description": "Verification & validation gates for AI-written code"
    }
  ]
}
```

User install:

```
/plugin marketplace add nimadorostkar/vvkit
/plugin install vvkit@vvkit
```

Team install: add the marketplace and plugin to the project's `.claude/settings.json` so everyone who opens the repo gets it.

## 8. Local development loop

```bash
claude --plugin-dir ./plugin          # load the plugin without installing
claude plugin validate ./plugin       # validate manifest/structure (check the current CLI docs)
/hooks                                # inside Claude Code: confirm hooks are registered
claude --debug                        # see hook execution and output
```

Test hook scripts **without Claude** by piping JSON:

```bash
echo '{"cwd":"'"$PWD"'","hook_event_name":"PostToolUse","tool_name":"Edit","tool_input":{"file_path":"src/a.ts"}}' \
  | CLAUDE_PLUGIN_ROOT=./plugin node plugin/scripts/post-edit.mjs
```

## 9. Performance & UX rules

- PostToolUse must feel instant: `fast` profile, single file, cache on, ≤ 20 s. If slower, mark the hook `"async": true` and surface results at Stop instead.
- Pass silently: output nothing on success, so Claude's context isn't polluted.
- Fail precisely: use the `agent` format with a token budget.
- Never block on vvkit's own failures (tool missing, timeout). Warn the human instead; a broken tool must not trap the agent.
- Always cap Stop-hook loops (attempt counter + `stop_hook_active`).
