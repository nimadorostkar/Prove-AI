// The logic of every vvkit hook, as functions `(input, env) => output` so tests can run them
// in-process. The *.mjs entry points only read stdin, call one of these and print the result.
import { spawnSync } from 'node:child_process';
import {
  editedFile,
  emit,
  matchesAny,
  problem,
  projectDir,
  readInput,
  readProtected,
  relativeToProject,
  state,
  timeoutMs,
  vvkit,
} from './lib.mjs';

const message = (e) => (e instanceof Error ? e.message : String(e));

/** PreToolUse (Edit|Write|NotebookEdit): deny edits to vvkit-protected paths (docs/05 §4). */
export function guardEdit(input, env = process.env) {
  const cwd = projectDir(input, env);
  const rel = relativeToProject(cwd, editedFile(input));
  if (!rel || !matchesAny(rel, readProtected(cwd))) return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        `${rel} is protected by vvkit (quality gates, CI or thresholds). Do not change it to make checks pass; ` +
        'fix the code instead, or ask the user to change this file if it is really needed.',
    },
  };
}

/** PostToolUse (Edit|Write|NotebookEdit): fast checks on the edited file; feed failures back to Claude. */
export function postEdit(input, env = process.env) {
  const cwd = projectDir(input, env);
  const rel = relativeToProject(cwd, editedFile(input));
  if (!rel || rel.startsWith('.vvkit/') || rel.startsWith('.git/')) return {};

  const r = vvkit(
    ['check', '--profile', 'fast', '--files', rel, '--format', 'agent', '--budget-tokens', '800'],
    cwd,
    timeoutMs(50_000, env),
    env,
  );
  if (r.code === 0) return {}; // pass: stay silent so Claude's context stays clean
  if (r.code === 1) return { decision: 'block', reason: r.stdout.trim() };

  // Usage/config error (2), environment error (3), timeout, missing vvkit: warn the user, never block.
  // A missing vvkit is reported once per session.
  if (r.missing) {
    const st = state(cwd);
    const key = `${input.session_id ?? ''}:missing`;
    if (st.data.warned === key) return {};
    st.data.warned = key;
    st.save();
  }
  return { systemMessage: `vvkit could not check ${rel}: ${problem(r)}` };
}

/**
 * Stop: run the standard profile on the session's changes; block "done" while gates fail.
 * Loop protection (D-043): an attempt counter in .vvkit/session.json, reset whenever Claude stops on its
 * own (stop_hook_active false) or the session changes; after MAX consecutive blocks Claude may stop.
 */
export function stopGate(input, env = process.env) {
  const max = Number(env.VVKIT_STOP_MAX_ATTEMPTS) || 3;
  const cwd = projectDir(input, env);
  const st = state(cwd);
  const session = input.session_id ?? '';
  if (!input.stop_hook_active || st.data.stopSession !== session) {
    st.data.stopAttempts = 0;
    st.data.stopSession = session;
  }

  // Check the session's diff when SessionStart recorded where the session began.
  const base = st.data.sessionId === session && st.data.baseCommit ? ['--base', st.data.baseCommit] : [];
  const r = vvkit(
    ['check', '--profile', 'standard', '--format', 'agent', ...base],
    cwd,
    timeoutMs(280_000, env),
    env,
  );

  if (r.code === 0) {
    st.data.stopAttempts = 0;
    st.save();
    return {};
  }
  if (r.code === 1) {
    st.data.stopAttempts = (st.data.stopAttempts || 0) + 1;
    if (st.data.stopAttempts > max) {
      st.data.stopAttempts = 0;
      st.save();
      return {
        systemMessage:
          `⚠️ vvkit gates still fail after ${max} attempts; letting Claude stop. Human review needed.\n` +
          r.stdout.trim().slice(0, 1500),
      };
    }
    st.save();
    return {
      decision: 'block',
      reason:
        `Verification gates failed (attempt ${st.data.stopAttempts}/${max}). ` +
        `Fix the implementation, not the tests or the gates.\n\n${r.stdout.trim()}`,
    };
  }
  st.save();
  return { systemMessage: `vvkit gate not enforced this turn: ${problem(r)}` };
}

/** SessionStart: confirm vvkit runs, record where the session began, tell Claude how it is verified. */
export function sessionStart(input, env = process.env) {
  const cwd = projectDir(input, env);
  const head = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, encoding: 'utf8' });
  const st = state(cwd);
  st.data.sessionId = input.session_id ?? '';
  st.data.startedAt = new Date().toISOString();
  if (head.status === 0 && head.stdout.trim()) st.data.baseCommit = head.stdout.trim();
  else delete st.data.baseCommit;
  st.data.stopAttempts = 0;
  st.save();

  const r = vvkit(['doctor', '--format', 'agent'], cwd, timeoutMs(20_000, env), env);
  if (r.code !== 0) {
    return {
      systemMessage: `vvkit is not active in this session: ${problem(r)}`,
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `vvkit verification is unavailable (${problem(r)}). Tell the user before claiming any change is verified.`,
      },
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext:
        'vvkit is active. After each edit it runs the fast profile on the edited file; before you stop it runs the ' +
        'standard profile on this session\'s changes and blocks "done" while gates fail. Fix the code, never the ' +
        'tests, suppressions or gate config. Use the verify skill.\n\n' +
        r.stdout.trim().slice(0, 1200),
    },
  };
}

/**
 * Run a hook as Claude Code does: JSON on stdin → JSON on stdout, exit 0 always.
 * A crash never blocks: guard-edit allows the edit, the others warn the user.
 */
export function handle(name, fn, input = readInput(), env = process.env) {
  try {
    return fn(input, env);
  } catch (e) {
    return name === 'guard-edit' ? {} : { systemMessage: `vvkit hook error (${name}): ${message(e)}` };
  }
}

export function main(name, fn) {
  emit(handle(name, fn));
}
