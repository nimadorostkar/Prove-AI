import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckResult } from '../report/model.js';

/** sha256 over the parts, NUL-separated so ('a','b') ≠ ('ab'). */
export function cacheKey(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

/** Content hash of files (relative to cwd), order-independent. Missing files hash to a marker. */
export function hashFiles(cwd: string, files: readonly string[]): string {
  const h = createHash('sha256');
  for (const f of [...files].sort()) {
    h.update(f.replaceAll('\\', '/')).update('\u0000');
    const abs = join(cwd, f);
    h.update(existsSync(abs) ? readFileSync(abs) : '\u0000<missing>').update('\u0000');
  }
  return h.digest('hex');
}

export function defaultCacheDir(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.VVKIT_CACHE_DIR ?? join(cwd, '.vvkit', 'cache');
}

/** File-backed cache of check results, keyed by `cacheKey(checkId, toolVersion, configHash, contentHash)`. */
export class ResultCache {
  constructor(readonly dir: string) {}

  get(key: string): CheckResult | undefined {
    const file = join(this.dir, `${key}.json`);
    if (!existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as CheckResult;
    } catch {
      return undefined;
    }
  }

  set(key: string, result: CheckResult): void {
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, `${key}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(result));
    renameSync(tmp, file);
  }
}
