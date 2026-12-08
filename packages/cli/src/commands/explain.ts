import { formatRuleDoc, RULE_DOCS, UsageError } from '@vvkit/core';
import type { IO } from '../io.js';

/** `vvkit explain [ruleId]`: why a rule exists, bad/good examples, the fix and the forbidden fix. */
export function explainCommand(
  io: IO,
  ruleId: string | undefined,
  opts: { format?: 'pretty' | 'json' },
): number {
  if (!ruleId) {
    const all = [...RULE_DOCS.values()];
    if (opts.format === 'json') io.stdout(`${JSON.stringify(all, null, 2)}\n`);
    else for (const d of all) io.stdout(`${d.id.padEnd(28)} ${d.title}\n`);
    return 0;
  }
  const doc = RULE_DOCS.get(ruleId);
  if (!doc) {
    const prefix = ruleId.split('/')[0] ?? '';
    const tool = ['eslint', 'tsc', 'biome'].includes(prefix);
    const close = [...RULE_DOCS.keys()].filter(
      (k) => k.includes(ruleId.split('/').pop() ?? ruleId) || ruleId.includes(k.split('/').pop() ?? k),
    );
    throw new UsageError(
      tool
        ? `"${ruleId}" comes from ${prefix}, not vvkit; see that tool's documentation for the rule`
        : `unknown rule "${ruleId}"${close.length ? ` (did you mean ${close.join(', ')}?)` : ''}; run \`vvkit explain\` to list rules`,
    );
  }
  io.stdout(opts.format === 'json' ? `${JSON.stringify(doc, null, 2)}\n` : `${formatRuleDoc(doc)}\n`);
  return 0;
}
