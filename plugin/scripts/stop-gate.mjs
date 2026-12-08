// Stop: run the standard profile on the session's changes; block "done" while gates fail (docs/05 §4).
// Loop protection: an attempt counter in .vvkit/session.json, reset whenever Claude stops on its own
// (stop_hook_active false); after MAX_ATTEMPTS consecutive blocks Claude may stop and the human is warned.
import { emit, problem, projectDir, readInput, state, timeoutMs, vvkit } from './lib.mjs';

const MAX_ATTEMPTS = Number(process.env.VVKIT_STOP_MAX_ATTEMPTS) || 3;

try {
  const input = readInput();
  const cwd = projectDir(input);
  const st = state(cwd);
  const session = input.session_id ?? '';
  if (!input.stop_hook_active || st.data.stopSession !== session) {
    st.data.stopAttempts = 0;
    st.data.stopSession = session;
  }

  // Check the session's diff when SessionStart recorded where the session began.
  const base = st.data.sessionId === session && st.data.baseCommit ? ['--base', st.data.baseCommit] : [];
  const r = vvkit(['check', '--profile', 'standard', '--format', 'agent', ...base], cwd, timeoutMs(280_000));

  if (r.code === 0) {
    st.data.stopAttempts = 0;
    st.save();
    emit({});
  }
  if (r.code === 1) {
    st.data.stopAttempts = (st.data.stopAttempts || 0) + 1;
    if (st.data.stopAttempts > MAX_ATTEMPTS) {
      st.data.stopAttempts = 0;
      st.save();
      emit({
        systemMessage:
          `⚠️ vvkit gates still fail after ${MAX_ATTEMPTS} attempts; letting Claude stop. Human review needed.\n` +
          r.stdout.trim().slice(0, 1500),
      });
    }
    st.save();
    emit({
      decision: 'block',
      reason:
        `Verification gates failed (attempt ${st.data.stopAttempts}/${MAX_ATTEMPTS}). ` +
        `Fix the implementation, not the tests or the gates.\n\n${r.stdout.trim()}`,
    });
  }
  st.save();
  emit({ systemMessage: `vvkit gate not enforced this turn: ${problem(r)}` });
} catch (e) {
  emit({ systemMessage: `vvkit hook error (stop-gate): ${e instanceof Error ? e.message : String(e)}` });
}
