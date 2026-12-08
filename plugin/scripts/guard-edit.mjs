// PreToolUse (Edit|Write|NotebookEdit): deny edits to vvkit-protected paths. Logic: hooks.mjs.
import { guardEdit, main } from './hooks.mjs';

main('guard-edit', guardEdit);
