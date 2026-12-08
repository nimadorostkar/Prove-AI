import { availableParallelism } from 'node:os';
import pLimit from 'p-limit';
import type { CheckResult } from '../report/model.js';
import type { ResultCache } from './cache.js';

export { runTool, DEFAULT_MAX_OUTPUT_BYTES, type RunToolOptions, type ToolOutput } from './exec.js';
export { ResultCache, cacheKey, hashFiles, defaultCacheDir } from './cache.js';

/** What a task returns; the runner adds id, duration and cache flags. */
export type TaskOutcome = Omit<CheckResult, 'id' | 'durationMs' | 'cached'>;

export interface Task {
  id: string;
  /** Soft ordering: start only after these finish (whatever their status). */
  after?: string[];
  /** Hard dependency: these must `pass`, otherwise this task is skipped. */
  requires?: string[];
  timeoutMs?: number;
  /** When set (and a cache is given), pass/fail results are cached under this key. */
  cacheKey?: string;
  run(signal: AbortSignal): Promise<TaskOutcome>;
}

export interface RunTasksOptions {
  concurrency?: number;
  failFast?: boolean;
  signal?: AbortSignal;
  cache?: ResultCache;
  /** Apply DEFAULT_EDGES in addition to each task's own edges (default true). */
  pipelineEdges?: boolean;
}

export interface RunTasksResult {
  results: CheckResult[];
  interrupted: boolean;
}

/**
 * The check pipeline (docs/02 §5), as edges between check IDs.
 * Static checks run in parallel; tests wait for them; coverage and mutation need a green suite.
 * See DECISIONS D-014.
 */
export const DEFAULT_EDGES: Record<string, { after?: string[]; requires?: string[] }> = {
  test: { after: ['format', 'lint', 'typecheck', 'build'] },
  coverage: { requires: ['test'] },
  mutation: { requires: ['test'], after: ['coverage'] },
  flaky: { after: ['test'] },
};

export function defaultConcurrency(): number {
  return Math.max(1, availableParallelism() - 1);
}

class TimeoutError extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number | undefined, onTimeout: () => void): Promise<T> {
  if (ms === undefined) return p;
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      onTimeout();
      reject(new TimeoutError());
    }, ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Run tasks as a DAG with a concurrency limit, per-task timeouts, fail-fast, abort and caching. */
export async function runTasks(tasks: readonly Task[], opts: RunTasksOptions = {}): Promise<RunTasksResult> {
  const byId = new Map<string, Task>();
  for (const t of tasks) {
    if (byId.has(t.id)) throw new Error(`runTasks: duplicate task id "${t.id}"`);
    byId.set(t.id, t);
  }
  const usePipeline = opts.pipelineEdges ?? true;
  const edges = (t: Task) => {
    const p = usePipeline ? DEFAULT_EDGES[t.id] : undefined;
    const present = (ids: string[] | undefined) => (ids ?? []).filter((d) => byId.has(d) && d !== t.id);
    const requires = [...new Set([...present(t.requires), ...present(p?.requires)])];
    const after = [...new Set([...present(t.after), ...present(p?.after)])].filter(
      (d) => !requires.includes(d),
    );
    return { requires, after };
  };

  const limit = pLimit(opts.concurrency ?? defaultConcurrency());
  const promises = new Map<string, Promise<CheckResult>>();
  let failedFirst: string | undefined;
  const external = opts.signal;

  const execute = async (t: Task, requireResults: CheckResult[]): Promise<CheckResult> => {
    const skip = (message: string): CheckResult => ({
      id: t.id,
      status: 'skipped',
      durationMs: 0,
      cached: false,
      message,
      findings: [],
    });
    if (external?.aborted) return skip('interrupted');
    if (opts.failFast && failedFirst !== undefined) return skip(`fail-fast: ${failedFirst} failed`);
    const bad = requireResults.find((r) => r.status !== 'pass');
    if (bad) return skip(`requires ${bad.id} to pass (it was ${bad.status})`);

    if (t.cacheKey && opts.cache) {
      const hit = opts.cache.get(t.cacheKey);
      if (hit) return { ...hit, id: t.id, cached: true, durationMs: 0 };
    }

    const local = new AbortController();
    const signal = external ? AbortSignal.any([external, local.signal]) : local.signal;
    const started = performance.now();
    let result: CheckResult;
    try {
      const outcome = await withTimeout(t.run(signal), t.timeoutMs, () => local.abort());
      result = { ...outcome, id: t.id, durationMs: 0, cached: false };
    } catch (e) {
      const message =
        e instanceof TimeoutError
          ? `timed out after ${(t.timeoutMs ?? 0) / 1000}s`
          : external?.aborted
            ? 'interrupted'
            : e instanceof Error
              ? e.message
              : String(e);
      result = { id: t.id, status: 'error', durationMs: 0, cached: false, message, findings: [] };
    }
    if (external?.aborted && result.status !== 'error') {
      result = { ...result, status: 'error', message: 'interrupted', findings: result.findings };
    }
    result.durationMs = Math.round(performance.now() - started);
    if (result.status === 'fail') failedFirst ??= t.id;
    if (t.cacheKey && opts.cache && (result.status === 'pass' || result.status === 'fail')) {
      opts.cache.set(t.cacheKey, result);
    }
    return result;
  };

  const schedule = (t: Task, stack: string[]): Promise<CheckResult> => {
    const existing = promises.get(t.id);
    if (existing) return existing;
    if (stack.includes(t.id)) throw new Error(`runTasks: dependency cycle ${[...stack, t.id].join(' -> ')}`);
    const { requires, after } = edges(t);
    const next = [...stack, t.id];
    const req = requires.map((d) => schedule(byId.get(d)!, next));
    const aft = after.map((d) => schedule(byId.get(d)!, next));
    const p = Promise.all([Promise.all(req), Promise.all(aft)]).then(([reqResults]) =>
      limit(() => execute(t, reqResults)),
    );
    promises.set(t.id, p);
    return p;
  };

  for (const t of tasks) schedule(t, []);
  const results = await Promise.all(tasks.map((t) => promises.get(t.id)!));
  return { results, interrupted: external?.aborted === true };
}
