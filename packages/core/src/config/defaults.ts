import type { CheckId } from '../ids.js';
import type { Gate, ProfileConfig } from './schema.js';

/** Built-in profiles (docs/04 §6, docs/01 §5). */
export const DEFAULT_PROFILES: Record<string, ProfileConfig> = {
  fast: {
    checks: ['format', 'lint', 'typecheck', 'ai-guard', 'secrets'],
    timeoutSec: 20,
    failFast: true,
  },
  standard: {
    extends: 'fast',
    checks: ['test', 'coverage', 'assertions', 'test-smells', 'mutation', 'trace'],
    timeoutSec: 180,
    failFast: false,
    mutation: { sample: 0.4 },
  },
  full: {
    extends: 'standard',
    checks: ['sast', 'deps', 'flaky', 'build', 'license', 'complexity', 'duplication'],
    mutation: { sample: 1 },
  },
};

/** Built-in gates (docs/02 §7). */
export const DEFAULT_GATES: Partial<Record<CheckId, Gate>> = {
  format: { maxErrors: 0 },
  lint: { maxErrors: 0 },
  typecheck: { maxErrors: 0 },
  test: { maxFailures: 0, allowSkippedNew: false },
  coverage: { minDiffCoverage: 80, minTotalDelta: -0.5 },
  mutation: { minScore: 70, scope: 'diff' },
  secrets: { maxFindings: 0 },
  sast: { maxSeverity: 'medium' },
  deps: { maxSeverity: 'high' },
  trace: { requireAllReqsCovered: true },
  'ai-guard': { maxErrors: 0 },
};

export const DEFAULT_PROTECTED = [
  'vvkit.config.yaml',
  'vvkit.config.yml',
  'vvkit.config.json',
  '.vvkit/baseline.json',
  '.github/workflows/**',
  '**/stryker.conf.*',
];

export const DEFAULT_TRACE = {
  specFiles: ['specs/**/*.md'],
  reqPattern: 'REQ-[0-9]{3,}',
  testTagPattern: '@req\\s+(REQ-[0-9]{3,})',
};

export const DEFAULT_AI_GUARD = {
  allowSuppressionsWithReason: true,
  hugeDiffLines: 800,
  registryCheck: true,
};

export const DEFAULT_PROFILE_TIMEOUT_SEC = 180;
export const CONFIG_FILE_NAMES = ['vvkit.config.yaml', 'vvkit.config.yml', 'vvkit.config.json'] as const;
