// Regenerate the rule table in plugin/skills/verify/reference.md from the rule catalog.
// Usage: pnpm gen:plugin   (builds @vvkit/core first)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REFERENCE = join(
  fileURLToPath(new URL('..', import.meta.url)),
  'plugin',
  'skills',
  'verify',
  'reference.md',
);

/** Replace the text between the rule-table markers with `table`. */
export function withRuleTable(text, table, name = 'reference.md') {
  const start = '<!-- rules:start -->';
  const end = '<!-- rules:end -->';
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (a === -1 || b === -1 || b < a) throw new Error(`${name}: rule table markers missing`);
  return `${text.slice(0, a + start.length)}\n${table}\n${text.slice(b)}`;
}

/** Rewrite `file` with `table`; returns true when the file changed. */
export function generate(file, table) {
  const before = readFileSync(file, 'utf8');
  const after = withRuleTable(before, table, file);
  if (after !== before) writeFileSync(file, after);
  return after !== before;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { formatRuleTable } = await import('../packages/core/dist/index.js');
  console.log(`${generate(REFERENCE, formatRuleTable()) ? 'wrote' : 'unchanged'} ${REFERENCE}`);
}
