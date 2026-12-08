import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ResultCache, cacheKey, hashFiles } from '../src/runner/cache.js';
import { DEFAULT_EDGES, runTasks, type Task, type TaskOutcome } from '../src/runner/index.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'vvkit-runner-'));
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new Error('aborted'));
    });
  });

function task(id: string, outcome: TaskOutcome['status'] = 'pass', extra: Partial<Task> = {}, ms = 5): Task {
  return {
    id,
    async run(signal) {
      await sleep(ms, signal);
      return { status: outcome, findings: [] };
    },
    ...extra,
  };
}

describe('cacheKey / hashFiles', () => {
  it('is deterministic and sensitive to every part', () => {
    expect(cacheKey('a', 'b')).toBe(cacheKey('a', 'b'));
    expect(cacheKey('a', 'b')).not.toBe(cacheKey('ab'));
    expect(cacheKey('a', 'b')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashes file contents, independent of order, and notices changes and missing files', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'a.ts'), 'one');
    writeFileSync(join(dir, 'b.ts'), 'two');
    const h1 = hashFiles(dir, ['a.ts', 'b.ts']);
    expect(hashFiles(dir, ['b.ts', 'a.ts'])).toBe(h1);
    writeFileSync(join(dir, 'a.ts'), 'changed');
    expect(hashFiles(dir, ['a.ts', 'b.ts'])).not.toBe(h1);
    expect(hashFiles(dir, ['missing.ts'])).not.toBe(hashFiles(dir, []));
  });
});

describe('ResultCache', () => {
  it('round-trips results and returns undefined for misses or corrupt entries', () => {
    const dir = tmp();
    const c = new ResultCache(dir);
    expect(c.get('k')).toBeUndefined();
    c.set('k', { id: 'lint', status: 'pass', durationMs: 5, cached: false, findings: [] });
    expect(c.get('k')?.status).toBe('pass');
    writeFileSync(join(dir, 'bad.json'), '{not json');
    expect(c.get('bad')).toBeUndefined();
  });
});

describe('runTasks', () => {
  it('runs independent tasks and returns results in input order', async () => {
    const { results } = await runTasks([task('lint', 'pass', {}, 30), task('typecheck', 'fail', {}, 5)]);
    expect(results.map((r) => [r.id, r.status])).toEqual([
      ['lint', 'pass'],
      ['typecheck', 'fail'],
    ]);
    expect(results.every((r) => r.cached === false && r.durationMs >= 0)).toBe(true);
  });

  it('respects the concurrency limit', async () => {
    let running = 0;
    let peak = 0;
    const t = (id: string): Task => ({
      id,
      async run() {
        running++;
        peak = Math.max(peak, running);
        await sleep(20);
        running--;
        return { status: 'pass', findings: [] };
      },
    });
    await runTasks([t('a'), t('b'), t('c'), t('d'), t('e')], { concurrency: 2 });
    expect(peak).toBe(2);
  });

  it('runs "after" dependencies first', async () => {
    const order: string[] = [];
    const t = (id: string, ms: number, after?: string[]): Task => ({
      id,
      ...(after ? { after } : {}),
      async run() {
        await sleep(ms);
        order.push(id);
        return { status: 'fail', findings: [] };
      },
    });
    await runTasks([t('test', 1, ['typecheck']), t('typecheck', 40)]);
    expect(order).toEqual(['typecheck', 'test']);
  });

  it('skips a task whose required dependency did not pass (never mutate on a red suite)', async () => {
    const { results } = await runTasks([
      task('test', 'fail'),
      task('mutation', 'pass', { requires: ['test'] }),
    ]);
    expect(results[1]).toMatchObject({
      id: 'mutation',
      status: 'skipped',
      message: 'requires test to pass (it was fail)',
    });
  });

  it('ignores dependencies that are not in the task set', async () => {
    const { results } = await runTasks([
      task('mutation', 'pass', { requires: ['test'], after: ['coverage'] }),
    ]);
    expect(results[0]?.status).toBe('pass');
  });

  it('applies the default pipeline edges', async () => {
    expect(DEFAULT_EDGES.mutation?.requires).toContain('test');
    expect(DEFAULT_EDGES.coverage?.requires).toContain('test');
    const { results } = await runTasks([task('test', 'error'), task('coverage'), task('mutation')]);
    expect(results.map((r) => r.status)).toEqual(['error', 'skipped', 'skipped']);
  });

  it('turns a timeout into an error status, never a pass', async () => {
    const { results } = await runTasks([task('test', 'pass', { timeoutMs: 50 }, 5000)]);
    expect(results[0]).toMatchObject({ status: 'error', message: 'timed out after 0.05s' });
  });

  it('times out even if the task ignores its signal', async () => {
    const stubborn: Task = {
      id: 'lint',
      timeoutMs: 30,
      run: () => new Promise((res) => setTimeout(() => res({ status: 'pass', findings: [] }), 300)),
    };
    const { results } = await runTasks([stubborn]);
    expect(results[0]?.status).toBe('error');
  });

  it('turns a thrown exception into an error status with the message', async () => {
    const boom: Task = {
      id: 'lint',
      run: async () => {
        throw new Error('parser exploded');
      },
    };
    const { results } = await runTasks([boom]);
    expect(results[0]).toMatchObject({ status: 'error', message: 'parser exploded' });
  });

  it('fail-fast skips tasks that have not started yet', async () => {
    const { results } = await runTasks(
      [
        task('lint', 'fail', {}, 1),
        task('typecheck', 'pass', {}, 1),
        task('test', 'pass', { after: ['lint'] }),
      ],
      { failFast: true, concurrency: 1 },
    );
    expect(results.map((r) => r.status)).toEqual(['fail', 'skipped', 'skipped']);
    expect(results[1]?.message).toBe('fail-fast: lint failed');
  });

  it('on abort: running tasks become errors, pending tasks are skipped, and the run is marked interrupted', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const out = await runTasks([task('lint', 'pass', {}, 5000), task('test', 'pass', { after: ['lint'] })], {
      signal: ac.signal,
    });
    expect(out.interrupted).toBe(true);
    expect(out.results.map((r) => [r.status, r.message])).toEqual([
      ['error', 'interrupted'],
      ['skipped', 'interrupted'],
    ]);
  });

  it('serves cached pass/fail results and stores new ones', async () => {
    const cache = new ResultCache(tmp());
    let calls = 0;
    const t: Task = {
      id: 'lint',
      cacheKey: 'k1',
      async run() {
        calls++;
        return { status: 'fail', findings: [], metrics: { errors: 1 } };
      },
    };
    const first = await runTasks([t], { cache });
    const second = await runTasks([t], { cache });
    expect(calls).toBe(1);
    expect(first.results[0]?.cached).toBe(false);
    expect(second.results[0]).toMatchObject({ cached: true, status: 'fail', metrics: { errors: 1 } });
  });

  it('never caches errors or skips', async () => {
    const cache = new ResultCache(tmp());
    let calls = 0;
    const t: Task = {
      id: 'lint',
      cacheKey: 'k2',
      async run() {
        calls++;
        return { status: 'error', findings: [], message: 'tool crashed' };
      },
    };
    await runTasks([t], { cache });
    await runTasks([t], { cache });
    expect(calls).toBe(2);
  });

  it('rejects dependency cycles and duplicate ids', async () => {
    await expect(
      runTasks([task('a', 'pass', { after: ['b'] }), task('b', 'pass', { after: ['a'] })]),
    ).rejects.toThrow(/cycle/);
    await expect(runTasks([task('a'), task('a')])).rejects.toThrow(/duplicate/);
  });
});
