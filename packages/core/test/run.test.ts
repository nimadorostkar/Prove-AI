import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UsageError } from '../src/errors.js';
import { exitCodeFor, runChecks, type RunOptions } from '../src/run.js';
import { makeRepo } from './helpers/repo.js';

const node = JSON.stringify(process.execPath);
/** A tools override that runs `node -e <code>`. */
const cmd = (code: string) => `{ command: [${node}, "-e", ${JSON.stringify(code)}] }`;

/** Repo whose config defines a `t` profile and tool overrides; no real tools needed. */
function repoWith(config: string, files: Record<string, string> = {}) {
  const repo = makeRepo({
    'package.json': '{"name":"x","private":true}\n',
    'src/a.ts': 'export const a = 1;\n',
    'vvkit.config.yaml': `version: 1\nproject: { languages: [node] }\n${config}`,
    ...files,
  });
  return repo;
}

// PATH without any tools, so detection finds nothing and runs stay hermetic.
const env = { PATH: '/nonexistent-vvkit', VVKIT_NO_NETWORK: '1' };
const run = (cwd: string, o: Partial<RunOptions> = {}) =>
  runChecks({ cwd, cache: false, env, toolVersion: '9.9.9', ...o });

describe('runChecks', () => {
  it('passes a clean change and records run metadata', async () => {
    const repo = repoWith('');
    repo.write({ 'src/a.ts': 'export const a = 2;\n' });
    const r = await run(repo.dir, { only: ['ai-guard'], seed: 42 });
    expect(r.verdict).toBe('pass');
    expect(exitCodeFor(r)).toBe(0);
    expect(r.tool).toEqual({ name: 'vvkit', version: '9.9.9' });
    expect(r.run).toMatchObject({ profile: 'standard', seed: 42, scope: { mode: 'diff', files: 1 } });
    expect(r.checks.map((c) => [c.id, c.status])).toEqual([['ai-guard', 'pass']]);
  });

  it('fails the gate on an AI-guard error and explains why', async () => {
    const repo = repoWith('', { 'src/a.test.ts': "it('a', () => {});\n" });
    repo.write({ 'src/a.test.ts': "it.skip('a', () => {});\n" });
    const r = await run(repo.dir, { only: ['ai-guard'] });
    expect(r.verdict).toBe('fail');
    expect(exitCodeFor(r)).toBe(1);
    const c = r.checks[0]!;
    expect(c).toMatchObject({ status: 'fail', message: '1 error > max 0', gate: { maxErrors: 0 } });
    expect(c.findings.map((f) => f.ruleId)).toContain('vvkit/test-skipped');
  });

  it('rejects unknown check ids and --files with --all', async () => {
    const repo = repoWith('');
    await expect(run(repo.dir, { only: ['lnt'] })).rejects.toThrow(UsageError);
    await expect(run(repo.dir, { skip: ['nope'] })).rejects.toThrow(/--skip: unknown check "nope"/);
    await expect(run(repo.dir, { files: ['src/a.ts'], all: true })).rejects.toThrow(/cannot be combined/);
  });

  it('runs the profile checks minus --skip, in priority order', async () => {
    const repo = repoWith(
      `profiles:\n  t: { checks: [lint, typecheck, ai-guard] }\ntools:\n  lint: { node: ${cmd('')} }\n  typecheck: { node: ${cmd('')} }\n`,
    );
    repo.write({ 'src/a.ts': 'export const a = 3;\n' });
    const r = await run(repo.dir, { profile: 't', skip: ['ai-guard'] });
    expect(r.checks.map((c) => [c.id, c.status])).toEqual([
      ['typecheck', 'pass'],
      ['lint', 'pass'],
    ]);
  });

  it('turns a failing override command into a finding', async () => {
    const repo = repoWith(`tools:\n  lint: { node: ${cmd('console.error("bad lint"); process.exit(1)')} }\n`);
    repo.write({ 'src/a.ts': 'export const a = 4;\n' });
    const r = await run(repo.dir, { only: ['lint'] });
    expect(r.checks[0]).toMatchObject({ status: 'fail' });
    expect(r.checks[0]!.findings[0]).toMatchObject({ ruleId: 'lint/command-failed', evidence: 'bad lint' });
  });

  it('missing tools: skipped by default, error under full / CI, skipped again with allowMissing', async () => {
    const repo = repoWith('');
    repo.write({ 'src/a.ts': 'export const a = 5;\n' });
    const soft = await run(repo.dir, { only: ['format'] });
    expect(soft.checks[0]).toMatchObject({ status: 'skipped' });
    expect(soft.checks[0]!.message).toMatch(/^prettier is not installed — install: npm i -D prettier$/);
    expect(exitCodeFor(soft)).toBe(0);

    const strict = await run(repo.dir, { only: ['format'], env: { ...env, CI: 'true' } });
    expect(strict.checks[0]).toMatchObject({ status: 'error' });
    expect(strict.checks[0]!.message).toMatch(/--allow-missing/);
    expect(exitCodeFor(strict)).toBe(3);

    const full = await run(repo.dir, { only: ['format'], profile: 'full', allowMissing: true });
    expect(full.checks[0]).toMatchObject({ status: 'skipped' });
  });

  it('a failed gate beats an errored check (exit 1, not 3)', async () => {
    const repo = repoWith(
      `tools:\n  lint: { node: ${cmd('process.exit(1)')} }\n  typecheck: { node: { command: ["/nonexistent/tool"] } }\n`,
    );
    repo.write({ 'src/a.ts': 'export const a = 6;\n' });
    const r = await run(repo.dir, { only: ['lint', 'typecheck'] });
    expect(r.checks.map((c) => [c.id, c.status])).toEqual([
      ['typecheck', 'error'],
      ['lint', 'fail'],
    ]);
    expect(r.checks[0]!.message).toMatch(/could not start/);
    expect(r.verdict).toBe('fail');
    expect(exitCodeFor(r)).toBe(1);
  });

  it('times out a slow check as an error', async () => {
    const repo = repoWith(`tools:\n  lint: { node: ${cmd('setTimeout(() => {}, 20000)')} }\n`);
    repo.write({ 'src/a.ts': 'export const a = 7;\n' });
    const r = await run(repo.dir, { only: ['lint'], timeoutSec: 0.5 });
    expect(r.checks[0]).toMatchObject({ status: 'error', message: 'timed out after 0.5s' });
    expect(exitCodeFor(r)).toBe(3);
  });

  it('reports an interrupted run (exit 130) when a running tool is aborted', async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'vvkit-mark-')), 'started');
    const repo = repoWith(
      `tools:\n  lint: { node: ${cmd(`require("fs").writeFileSync(${JSON.stringify(marker)}, ""); setTimeout(() => {}, 20000)`)} }\n`,
    );
    repo.write({ 'src/a.ts': 'export const a = 8;\n' });
    const ac = new AbortController();
    const poll = setInterval(() => existsSync(marker) && ac.abort(), 20);
    const r = await run(repo.dir, { only: ['lint'], signal: ac.signal });
    clearInterval(poll);
    expect(r.run.interrupted).toBe(true);
    expect(r.checks).toEqual([
      expect.objectContaining({ id: 'lint', status: 'error', message: 'interrupted' }),
    ]);
    expect(exitCodeFor(r)).toBe(130);
  });

  it('reports an interruption that happens before any check starts', async () => {
    const repo = repoWith('');
    const ac = new AbortController();
    ac.abort();
    const r = await run(repo.dir, { only: ['lint', 'ai-guard'], signal: ac.signal });
    expect(r.run.interrupted).toBe(true);
    expect(r.checks.map((c) => [c.id, c.status, c.message])).toEqual([
      ['ai-guard', 'skipped', 'interrupted'],
      ['lint', 'skipped', 'interrupted'],
    ]);
    expect(exitCodeFor(r)).toBe(130);
  });

  it('caches pass/fail results for an unchanged diff and invalidates on change', async () => {
    const counter = join(mkdtempSync(join(tmpdir(), 'vvkit-count-')), 'n');
    const repo = repoWith(
      `tools:\n  lint: { node: ${cmd(`require("fs").appendFileSync(${JSON.stringify(counter)}, "x")`)} }\n`,
    );
    repo.write({ 'src/a.ts': 'export const a = 9;\n' });
    const cacheEnv = { ...env, VVKIT_CACHE_DIR: mkdtempSync(join(tmpdir(), 'vvkit-cache-')) };
    const o = { only: ['lint'], cache: true, env: cacheEnv };
    {
      const first = await run(repo.dir, o);
      const second = await run(repo.dir, o);
      expect(first.checks[0]!.cached).toBe(false);
      expect(second.checks[0]).toMatchObject({ status: 'pass', cached: true });
      repo.write({ 'src/a.ts': 'export const a = 10;\n' });
      const third = await run(repo.dir, o);
      expect(third.checks[0]!.cached).toBe(false);
      expect(readFileSync(counter, 'utf8')).toBe('xx');
    }
  });

  it('skips language checks for languages without an adapter yet', async () => {
    const repo = makeRepo({ 'pyproject.toml': '[project]\nname="x"\n', 'a.py': 'x = 1\n' });
    repo.write({ 'a.py': 'x = 2\n' });
    const r = await run(repo.dir, { only: ['lint'] });
    expect(r.checks[0]).toMatchObject({
      status: 'skipped',
      message: 'python support is not implemented yet',
    });
  });
});

describe('nodeToolArgv', () => {
  it('runs a node_modules tool through its JS entry with the current Node', async () => {
    const { nodeToolArgv } = await import('../src/adapters/node/index.js');
    const root = join(import.meta.dirname, '..', '..', '..');
    const argv = nodeToolArgv({
      name: 'prettier',
      language: 'node',
      checks: ['format'],
      available: true,
      install: '',
      path: join(root, 'node_modules', '.bin', 'prettier'),
    });
    expect(argv[0]).toBe(process.execPath);
    expect(argv[1]).toMatch(/prettier[\\/]bin[\\/]prettier\.cjs$/);
  });

  it('falls back to the shim path when the package cannot be read', async () => {
    const { nodeToolArgv } = await import('../src/adapters/node/index.js');
    const t = {
      name: 'prettier',
      language: 'node' as const,
      checks: [],
      available: true,
      install: '',
      path: '/x/node_modules/.bin/prettier',
    };
    expect(nodeToolArgv(t)).toEqual(['/x/node_modules/.bin/prettier']);
  });
});
