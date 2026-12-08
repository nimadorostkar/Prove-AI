// Regenerate the rule table in plugin/skills/verify/reference.md from the rule catalog.
// Usage: pnpm gen:plugin   (builds @vvkit/core first)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatRuleTable } from '../packages/core/dist/index.js';

const file = join(
  fileURLToPath(new URL('..', import.meta.url)),
  'plugin',
  'skills',
  'verify',
  'reference.md',
);
export function withRuleTable(text, table) {
  const start = '<!-- rules:start -->';
  const end = '<!-- rules:end -->';
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (a === -1 || b === -1 || b < a) throw new Error(`${file}: rule table markers missing`);
  return `${text.slice(0, a + start.length)}\n${table}\n${text.slice(b)}`;
}
writeFileSync(file, withRuleTable(readFileSync(file, 'utf8'), formatRuleTable()));
console.log(`wrote ${file}`);
