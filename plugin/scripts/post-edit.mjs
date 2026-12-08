// PostToolUse (Edit|Write|NotebookEdit): fast checks on the edited file; feed failures back to Claude.
import {
  editedFile,
  emit,
  problem,
  projectDir,
  readInput,
  relativeToProject,
  state,
  timeoutMs,
  vvkit,
} from './lib.mjs';

try {
  const input = readInput();
  const cwd = projectDir(input);
  const rel = relativeToProject(cwd, editedFile(input));
  if (!rel || rel.startsWith('.vvkit/') || rel.startsWith('.git/')) emit({});

  const r = vvkit(
    ['check', '--profile', 'fast', '--files', rel, '--format', 'agent', '--budget-tokens', '800'],
    cwd,
    timeoutMs(50_000),
  );
  if (r.code === 0) emit({}); // pass: stay silent so Claude's context stays clean
  if (r.code === 1) emit({ decision: 'block', reason: r.stdout.trim() });

  // Usage/config error (2), environment error (3), timeout, missing vvkit: warn the user, never block.
  // Warn about a missing vvkit only once per session.
  const st = state(cwd);
  const key = `${input.session_id ?? ''}:${r.missing ? 'missing' : 'error'}`;
  if (r.missing && st.data.warned === key) emit({});
  if (r.missing) {
    st.data.warned = key;
    st.save();
  }
  emit({ systemMessage: `vvkit could not check ${rel}: ${problem(r)}` });
} catch (e) {
  emit({ systemMessage: `vvkit hook error (post-edit): ${e instanceof Error ? e.message : String(e)}` });
}
