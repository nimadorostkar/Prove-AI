import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/index.js';
import type { Finding } from '../report/model.js';
import type { DiffFile } from '../scope/diff.js';
import { buildGuardFiles, type GuardContext, type GuardRule } from './context.js';
import {
  catchSwallow,
  debugLeft,
  hardcodedReturn,
  stubLeft,
  suppressionAdded,
  testDeleted,
  testSkipped,
} from './rules-code.js';
import { gateTampering, hallucinatedImport, hugeDiff, secretLike } from './rules-repo.js';

export { buildGuardFiles, type GuardContext, type GuardRule } from './context.js';
export { isTestFile, langOf } from './lex.js';
export { maskSecret, packageName } from './rules-repo.js';

/** Phase-1 AI guards (docs/03 §F). assertion-weakened and expected-value-edited arrive in phase 3. */
export const GUARD_RULES: readonly GuardRule[] = [
  testDeleted,
  testSkipped,
  suppressionAdded,
  gateTampering,
  hallucinatedImport,
  stubLeft,
  hardcodedReturn,
  catchSwallow,
  debugLeft,
  secretLike,
  hugeDiff,
];

export interface RunGuardsOptions {
  root: string;
  config: Config;
  diff: DiffFile[];
  workspaces?: string[];
  noNetwork?: boolean;
  fetch?: typeof fetch;
  /** Override file reads (tests). */
  readFile?: (path: string) => string | undefined;
  rules?: readonly GuardRule[];
}

export async function runGuards(opts: RunGuardsOptions): Promise<Finding[]> {
  const ctx: GuardContext = {
    root: opts.root,
    config: opts.config,
    files: buildGuardFiles(opts.diff, opts.config),
    readFile:
      opts.readFile ??
      ((p) => {
        const abs = join(opts.root, p);
        return existsSync(abs) ? readFileSync(abs, 'utf8') : undefined;
      }),
    noNetwork: opts.noNetwork ?? false,
    workspaces: opts.workspaces ?? [],
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  };
  const results = await Promise.all((opts.rules ?? GUARD_RULES).map((r) => r.run(ctx)));
  return results.flat();
}
