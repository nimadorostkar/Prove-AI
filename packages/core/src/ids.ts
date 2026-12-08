/** Every check vvkit knows about (docs/03). Order = agent-format priority (see DECISIONS.md D-008). */
export const CHECK_IDS = [
  'typecheck',
  'ai-guard',
  'secrets',
  'lint',
  'format',
  'build',
  'test',
  'acceptance',
  'property',
  'assertions',
  'test-smells',
  'flaky',
  'coverage',
  'mutation',
  'trace',
  'sast',
  'deps',
  'license',
  'complexity',
  'duplication',
] as const;

export type CheckId = (typeof CHECK_IDS)[number];

export const LANGUAGES = ['node', 'python', 'go'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Rank used to order findings: lower comes first. Unknown checks sort last. */
export function checkRank(id: string): number {
  const i = (CHECK_IDS as readonly string[]).indexOf(id);
  return i === -1 ? CHECK_IDS.length : i;
}
