// PreToolUse (Edit|Write|NotebookEdit): deny edits to vvkit-protected paths (docs/05 §4).
import {
  editedFile,
  emit,
  matchesAny,
  projectDir,
  readInput,
  readProtected,
  relativeToProject,
} from './lib.mjs';

try {
  const input = readInput();
  const cwd = projectDir(input);
  const rel = relativeToProject(cwd, editedFile(input));
  if (rel && matchesAny(rel, readProtected(cwd))) {
    emit({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          `${rel} is protected by vvkit (quality gates, CI or thresholds). Do not change it to make checks pass; ` +
          'fix the code instead, or ask the user to change this file if it is really needed.',
      },
    });
  }
  emit({});
} catch {
  emit({}); // never block on vvkit's own errors
}
