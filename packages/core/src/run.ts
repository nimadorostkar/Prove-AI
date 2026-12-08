import { createHash, randomInt } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKS, type CheckContext, type Prepared } from './checks/index.js';
import { loadConfig, resolveProfile, type Config } from './config/index.js';
import { detectProject } from './detect/project.js';
import { detectTools } from './detect/tools.js';
import { UsageError } from './errors.js';
import { CHECK_IDS, type CheckId } from './ids.js';
import { buildReport, type CheckResult, type Report } from './report/model.js';
import {
  cacheKey,
  defaultCacheDir,
  hashFiles,
  ResultCache,
  runTasks,
  type Task,
  type TaskOutcome,
} from './runner/index.js';
import { computeScope, scopeSummary, type Scope } from './scope/index.js';
import { evaluateGate, type FailOn } from './score/gates.js';

export interface RunOptions {
  cwd: string;
  /** Profile name; default `$VVKIT_PROFILE` or `standard`. */
  profile?: string;
  files?: string[];
  base?: string;
  all?: boolean;
  only?: string[];
  skip?: string[];
  signal?: AbortSignal;
  concurrency?: number;
  /** Default true. Results are only cached for diff scopes. */
  cache?: boolean;
  failOn?: FailOn;
  /** Missing tools become `skipped` even where they would be errors (full profile / CI). */
  allowMissing?: boolean;
  seed?: number;
  /** Per-check timeout override, seconds. */
  timeoutSec?: number;
  env?: NodeJS.ProcessEnv;
  configPath?: string;
  /** Version recorded in the report (the CLI passes its own). */
  toolVersion?: string;
  fetch?: typeof fetch;
}

export const EXIT = { pass: 0, fail: 1, usage: 2, environment: 3, interrupted: 130 } as const;

/** Exit code for a finished run (docs/04 §4, DECISIONS D-011). */
export function exitCodeFor(report: Report): number {
  if (report.run.interrupted) return EXIT.interrupted;
  return report.verdict === 'pass' ? EXIT.pass : report.verdict === 'fail' ? EXIT.fail : EXIT.environment;
}

function parseIds(list: string[] | undefined, flag: string): CheckId[] | undefined {
  if (!list) return undefined;
  const ids = list
    .flatMap((s) => s.split(','))
    .map((s) => s.trim())
    .filter(Boolean);
  for (const id of ids) {
    if (!(CHECK_IDS as readonly string[]).includes(id))
      throw new UsageError(`${flag}: unknown check "${id}" (known: ${CHECK_IDS.join(', ')})`);
  }
  return ids as CheckId[];
}

const isCI = (env: NodeJS.ProcessEnv) => env.CI === 'true' || env.CI === '1';

function configHash(config: Config, extra: unknown): string {
  const { source: _source, ...rest } = config;
  return createHash('sha256')
    .update(JSON.stringify([rest, extra]))
    .digest('hex');
}

function treeHash(scope: Scope): string {
  return cacheKey(
    scope.baseSha ?? '',
    scope.files.join('\n'),
    scope.deleted.join('\n'),
    hashFiles(scope.root, scope.files),
  );
}

function outcomeOf(prepared: Exclude<Prepared, { kind: 'run' }>, ctx: CheckContext): TaskOutcome {
  switch (prepared.kind) {
    case 'skip':
      return { status: 'skipped', message: prepared.reason, findings: [] };
    case 'error':
      return { status: 'error', message: prepared.reason, findings: [] };
    case 'missing': {
      const msg = `${prepared.tool} is not installed — install: ${prepared.install}`;
      return ctx.strictMissing
        ? { status: 'error', message: `${msg} (or pass --allow-missing)`, findings: [] }
        : { status: 'skipped', message: msg, findings: [] };
    }
  }
}

/** Run the checks of a profile on the current scope and build the report (docs/02 §1). */
export async function runChecks(opts: RunOptions): Promise<Report> {
  const started = new Date();
  const t0 = performance.now();
  const env = opts.env ?? process.env;
  const config = await loadConfig(opts.cwd, opts.configPath);
  const profile = resolveProfile(config, opts.profile ?? env.VVKIT_PROFILE ?? 'standard');
  const only = parseIds(opts.only, '--only');
  const skip = parseIds(opts.skip, '--skip') ?? [];
  if (opts.files && opts.all) throw new UsageError('--files and --all cannot be combined');

  const selected = CHECK_IDS.filter((id) => (only ? only.includes(id) : profile.checks.includes(id))).filter(
    (id) => !skip.includes(id),
  );

  const interruptedEarly = (): Report =>
    buildReport({
      toolVersion: opts.toolVersion ?? '0.0.0',
      profile: profile.name,
      startedAt: started,
      durationMs: Math.round(performance.now() - t0),
      scope: { mode: opts.files ? 'files' : opts.all ? 'all' : 'diff', files: 0, impactedTests: 0 },
      checks: selected.map((id) => ({
        id,
        status: 'skipped' as const,
        durationMs: 0,
        cached: false,
        message: 'interrupted',
        findings: [],
      })),
      interrupted: true,
    });
  if (opts.signal?.aborted) return interruptedEarly();

  const project = await detectProject(opts.cwd);
  let scope: Scope;
  try {
    scope = await computeScope({
      cwd: opts.cwd,
      config,
      ...(opts.files ? { files: opts.files } : {}),
      ...(opts.all ? { all: true } : {}),
      ...(opts.base ? { base: opts.base } : {}),
      env,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (e) {
    // Ctrl-C while git was computing the scope: report the interruption, not a git error.
    if (opts.signal?.aborted) return interruptedEarly();
    throw e;
  }
  if (opts.signal?.aborted) return interruptedEarly();
  const cacheDir = defaultCacheDir(project.root, env);
  const tools = await detectTools(project, {
    env,
    cacheDir,
    languages: config.project.languages ?? project.languages,
  });

  const failOn = opts.failOn ?? 'error';
  const seed = opts.seed ?? randomInt(0, 2 ** 31 - 1);
  const tmpDir = mkdtempSync(join(tmpdir(), 'vvkit-run-'));
  const ctx: CheckContext = {
    root: project.root,
    config,
    profile,
    project,
    scope,
    tools,
    env,
    failOn,
    strictMissing: !opts.allowMissing && (profile.name === 'full' || isCI(env)),
    noNetwork: env.VVKIT_NO_NETWORK === '1' || env.VVKIT_NO_NETWORK === 'true',
    tmpDir,
    shared: new Map(),
    seed,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  };

  try {
    const useCache = opts.cache !== false && scope.mode === 'diff';
    const cache = useCache ? new ResultCache(cacheDir) : undefined;
    const tree = useCache ? treeHash(scope) : '';
    const cfgHash = configHash(config, { failOn, profile: profile.name });
    const timeoutMs = (opts.timeoutSec ?? profile.timeoutSec) * 1000;

    const tasks: Task[] = [];
    for (const id of selected) {
      const check = CHECKS[id];
      const prepared = await check.prepare(ctx);
      if (prepared.kind !== 'run') {
        const outcome = outcomeOf(prepared, ctx);
        tasks.push({ id, run: async () => outcome });
        continue;
      }
      const gate = config.gates[id] ?? {};
      const task: Task = {
        id,
        timeoutMs,
        run: async (signal) => {
          const r = await prepared.run(signal);
          const base = {
            findings: r.findings,
            ...(prepared.tool ? { tool: prepared.tool } : {}),
            ...(r.metrics ? { metrics: r.metrics } : {}),
            gate: gate as Record<string, unknown>,
          };
          if (r.error) return { ...base, status: 'error', message: r.error };
          const g = evaluateGate(gate, r, failOn);
          const message = g.status === 'fail' ? g.reasons.join('; ') : r.message;
          return { ...base, status: g.status, ...(message ? { message } : {}) };
        },
      };
      if (cache) {
        task.cacheKey = cacheKey(
          'v1',
          id,
          prepared.tool?.name ?? '',
          prepared.tool?.version ?? '',
          cfgHash,
          tree,
          ...(prepared.cacheParts ?? []),
        );
      }
      tasks.push(task);
    }

    const { results, interrupted } = await runTasks(tasks, {
      ...(opts.concurrency ? { concurrency: opts.concurrency } : {}),
      failFast: profile.failFast,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(cache ? { cache } : {}),
    });

    const ordered: CheckResult[] = CHECK_IDS.flatMap((id) => results.filter((r) => r.id === id));
    return buildReport({
      toolVersion: opts.toolVersion ?? '0.0.0',
      profile: profile.name,
      startedAt: started,
      durationMs: Math.round(performance.now() - t0),
      scope: scopeSummary(scope),
      checks: ordered,
      seed,
      ...(interrupted ? { interrupted: true } : {}),
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
