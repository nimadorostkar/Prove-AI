import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import type { z } from 'zod';
import { ConfigError, type ConfigIssue } from '../errors.js';
import type { CheckId, Language } from '../ids.js';
import {
  CONFIG_FILE_NAMES,
  DEFAULT_AI_GUARD,
  DEFAULT_GATES,
  DEFAULT_PROFILE_TIMEOUT_SEC,
  DEFAULT_PROFILES,
  DEFAULT_PROTECTED,
  DEFAULT_TRACE,
} from './defaults.js';
import { userConfigSchema, type Gate, type ProfileConfig, type UserConfig } from './schema.js';

export { ConfigError } from '../errors.js';
export { DEFAULT_GATES, DEFAULT_PROFILES, DEFAULT_PROTECTED, CONFIG_FILE_NAMES } from './defaults.js';
export { userConfigSchema, type Gate, type ProfileConfig, type UserConfig } from './schema.js';

/** Fully resolved config: defaults merged in, every field present. */
export interface Config {
  version: 1;
  project: {
    languages?: Language[];
    base?: string;
    ignore: string[];
    testPatterns: Partial<Record<Language, string[]>>;
  };
  profiles: Record<string, ProfileConfig>;
  gates: Partial<Record<CheckId, Gate>>;
  tools: NonNullable<UserConfig['tools']>;
  aiGuard: typeof DEFAULT_AI_GUARD;
  trace: typeof DEFAULT_TRACE;
  protected: string[];
  assurance?: 'L1' | 'L2' | 'L3';
  /** Absolute path of the file the config came from, or null for built-in defaults. */
  source: string | null;
}

export interface ResolvedProfile {
  name: string;
  checks: CheckId[];
  timeoutSec: number;
  failFast: boolean;
  mutation: { sample: number };
}

function zodIssues(error: z.ZodError): ConfigIssue[] {
  return error.issues.map((i) => ({
    path: i.path.length ? i.path.map(String).join('.') : '(root)',
    message: i.message,
  }));
}

/** Validate a raw (already parsed) config object and merge built-in defaults. */
export function parseConfig(raw: unknown, source: string | null = null): Config {
  const parsed = userConfigSchema.safeParse(raw);
  if (!parsed.success) throw new ConfigError(zodIssues(parsed.error), source);
  const u = parsed.data;

  const gates: Partial<Record<CheckId, Gate>> = { ...DEFAULT_GATES };
  for (const [id, gate] of Object.entries(u.gates ?? {}) as [CheckId, Gate][]) {
    gates[id] = { ...DEFAULT_GATES[id], ...gate };
  }

  return {
    version: 1,
    project: {
      ...(u.project?.languages ? { languages: u.project.languages } : {}),
      ...(u.project?.base ? { base: u.project.base } : {}),
      ignore: u.project?.ignore ?? [],
      testPatterns: u.project?.testPatterns ?? {},
    },
    profiles: { ...DEFAULT_PROFILES, ...u.profiles },
    gates,
    tools: u.tools ?? {},
    aiGuard: { ...DEFAULT_AI_GUARD, ...u.aiGuard },
    trace: { ...DEFAULT_TRACE, ...u.trace },
    protected: u.protected ?? [...DEFAULT_PROTECTED],
    ...(u.assurance ? { assurance: u.assurance } : {}),
    source,
  };
}

/** Resolve `extends` chains: checks are unioned (parent first), scalars are overridden by the child. */
export function resolveProfile(config: Config, name: string): ResolvedProfile {
  const chain: ProfileConfig[] = [];
  const seen: string[] = [];
  let current: string | undefined = name;
  while (current !== undefined) {
    if (seen.includes(current)) {
      throw new ConfigError(
        [{ path: `profiles.${name}.extends`, message: `cycle: ${[...seen, current].join(' -> ')}` }],
        config.source,
      );
    }
    const p: ProfileConfig | undefined = config.profiles[current];
    if (!p) {
      const message =
        seen.length === 0
          ? `unknown profile "${current}" (known: ${Object.keys(config.profiles).join(', ')})`
          : `extends unknown profile "${current}"`;
      const path = seen.length === 0 ? 'profile' : `profiles.${seen[seen.length - 1]}.extends`;
      throw new ConfigError([{ path, message }], config.source);
    }
    seen.push(current);
    chain.unshift(p);
    current = p.extends;
  }

  const checks: CheckId[] = [];
  let timeoutSec = DEFAULT_PROFILE_TIMEOUT_SEC;
  let failFast = false;
  let sample = 1;
  for (const p of chain) {
    for (const c of p.checks) if (!checks.includes(c)) checks.push(c);
    if (p.timeoutSec !== undefined) timeoutSec = p.timeoutSec;
    if (p.failFast !== undefined) failFast = p.failFast;
    if (p.mutation) sample = p.mutation.sample;
  }
  return { name, checks, timeoutSec, failFast, mutation: { sample } };
}

/**
 * Find the config file: cwd first, then each parent up to (and including) the git root.
 * Without a git root, the search stops at the filesystem root.
 */
export function findConfigFile(cwd: string): string | null {
  let dir = resolve(cwd);
  for (;;) {
    for (const name of CONFIG_FILE_NAMES) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
    if (existsSync(join(dir, '.git'))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function readRaw(file: string): unknown {
  const text = readFileSync(file, 'utf8');
  const name = basename(file);
  try {
    if (file.endsWith('.json')) return JSON.parse(text);
    // Core schema only: no custom tags, nothing is ever evaluated. Unknown tags are errors.
    const doc = parseDocument(text, { schema: 'core', strict: true, uniqueKeys: true, logLevel: 'silent' });
    const problem = doc.errors[0] ?? doc.warnings[0];
    if (problem) throw problem;
    return doc.toJS();
  } catch (e) {
    throw new ConfigError(
      [{ path: '(file)', message: `cannot parse ${name}: ${(e as Error).message}` }],
      file,
    );
  }
}

/** Load and validate the config. Resolution: explicit path → cwd/... up to git root → built-in defaults. */
export async function loadConfig(cwd: string, path?: string): Promise<Config> {
  let file: string | null;
  if (path !== undefined) {
    file = isAbsolute(path) ? path : resolve(cwd, path);
    if (!existsSync(file)) {
      throw new ConfigError([{ path: '(file)', message: `config file not found: ${file}` }], file);
    }
  } else {
    file = findConfigFile(cwd);
  }
  if (file === null) return parseConfig({ version: 1 }, null);
  return parseConfig(readRaw(file) ?? {}, file);
}
