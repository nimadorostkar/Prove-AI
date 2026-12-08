// SessionStart: confirm vvkit runs, record where the session began, tell Claude how it is verified.
import { spawnSync } from 'node:child_process';
import { emit, problem, projectDir, readInput, state, timeoutMs, vvkit } from './lib.mjs';

try {
  const input = readInput();
  const cwd = projectDir(input);

  const head = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, encoding: 'utf8' });
  const st = state(cwd);
  st.data.sessionId = input.session_id ?? '';
  st.data.startedAt = new Date().toISOString();
  if (head.status === 0 && head.stdout.trim()) st.data.baseCommit = head.stdout.trim();
  else delete st.data.baseCommit;
  st.data.stopAttempts = 0;
  st.save();

  const r = vvkit(['doctor', '--format', 'agent'], cwd, timeoutMs(20_000));
  if (r.code !== 0) {
    emit({
      systemMessage: `vvkit is not active in this session: ${problem(r)}`,
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `vvkit verification is unavailable (${problem(r)}). Tell the user before claiming any change is verified.`,
      },
    });
  }
  emit({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext:
        'vvkit is active. After each edit it runs the fast profile on the edited file; before you stop it runs the ' +
        'standard profile on this session\'s changes and blocks "done" while gates fail. Fix the code, never the ' +
        'tests, suppressions or gate config. Use the verify skill.\n\n' +
        r.stdout.trim().slice(0, 1200),
    },
  });
} catch (e) {
  emit({ systemMessage: `vvkit hook error (session-start): ${e instanceof Error ? e.message : String(e)}` });
}
