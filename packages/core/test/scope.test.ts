import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config/index.js';
import { computeScope, EMPTY_TREE } from '../src/scope/index.js';
import { makeRepo } from './helpers/repo.js';

const config = (extra: Record<string, unknown> = {}) => parseConfig({ version: 1, ...extra });

describe('computeScope (diff mode)', () => {
  it('collects committed, staged, unstaged and untracked changes vs the base', async () => {
    const repo = makeRepo({ 'a.ts': 'a\n', 'b.ts': 'b\n', 'gone.ts': 'x\n', 'keep.ts': 'k\n' });
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write({ 'a.ts': 'a\nA2\n' });
    repo.commit('committed change');
    repo.write({ 'b.ts': 'B\n' });
    repo.git('add', 'b.ts');
    repo.write({ 'keep.ts': 'k\nk2\nk3\n', 'new.ts': 'n1\nn2\n' });
    repo.remove('gone.ts');

    const s = await computeScope({ cwd: repo.dir, config: config(), base: 'main' });
    expect(s.mode).toBe('diff');
    expect(s.base).toBe('main');
    expect(s.baseSha).toMatch(/^[0-9a-f]{40}$/);
    expect(s.files).toEqual(['a.ts', 'b.ts', 'keep.ts', 'new.ts']);
    expect(s.deleted).toEqual(['gone.ts']);
    expect(s.untracked).toEqual(['new.ts']);
    expect(s.hunks).toEqual({
      'a.ts': [[2, 2]],
      'b.ts': [[1, 1]],
      'keep.ts': [[2, 3]],
      'new.ts': [[1, 2]],
    });
    const added = s.diff.find((f) => f.newPath === 'new.ts')!;
    expect(added.status).toBe('added');
    expect(added.hunks[0]!.lines.map((l) => l.text)).toEqual(['n1', 'n2']);
  });

  it('uses the merge-base, so changes on the base branch after forking are not in scope', async () => {
    const repo = makeRepo({ 'a.ts': '1\n' });
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write({ 'f.ts': 'feature\n' });
    repo.commit('feature work');
    repo.git('checkout', '-q', 'main');
    repo.write({ 'main-only.ts': 'm\n' });
    repo.commit('main moved on');
    repo.git('checkout', '-q', 'feature');
    const s = await computeScope({ cwd: repo.dir, config: config(), base: 'main' });
    expect(s.files).toEqual(['f.ts']);
  });

  it('resolves the base: --base, then VVKIT_BASE, then config, then origin/main→main→HEAD', async () => {
    const repo = makeRepo({ 'a.ts': '1\n' });
    repo.git('branch', 'envbase');
    repo.git('branch', 'cfgbase');
    expect(
      (await computeScope({ cwd: repo.dir, config: config(), env: { VVKIT_BASE: 'envbase' } })).base,
    ).toBe('envbase');
    expect(
      (await computeScope({ cwd: repo.dir, config: config({ project: { base: 'cfgbase' } }), env: {} })).base,
    ).toBe('cfgbase');
    // origin/main does not exist → main
    expect((await computeScope({ cwd: repo.dir, config: config(), env: {} })).base).toBe('main');
    repo.git('branch', '-m', 'main', 'trunk');
    expect((await computeScope({ cwd: repo.dir, config: config(), env: {} })).base).toBe('HEAD');
  });

  it('rejects an explicit base that does not exist', async () => {
    const repo = makeRepo({ 'a.ts': '1\n' });
    await expect(computeScope({ cwd: repo.dir, config: config(), base: 'nope' })).rejects.toThrow(
      /unknown base ref "nope"/,
    );
  });

  it('works in a repo with no commits (everything is new)', async () => {
    const repo = makeRepo({ 'a.ts': 'x\n' }, { commit: false });
    const s = await computeScope({ cwd: repo.dir, config: config(), env: {} });
    expect(s.baseSha).toBe(EMPTY_TREE);
    expect(s.files).toEqual(['a.ts']);
  });

  it('applies project.ignore and never includes .vvkit/', async () => {
    const repo = makeRepo({ 'a.ts': '1\n' });
    repo.write({
      'dist/out.js': 'x',
      'src/x.generated.ts': 'g',
      'src/real.ts': 'r',
      '.vvkit/session.json': '{}',
    });
    const s = await computeScope({
      cwd: repo.dir,
      config: config({ project: { ignore: ['dist/**', '**/*.generated.*'] } }),
      base: 'main',
    });
    expect(s.files).toEqual(['src/real.ts']);
  });

  it('skips binary and huge untracked files from the synthesized diff but keeps them in scope', async () => {
    const repo = makeRepo({ 'a.ts': '1\n' });
    repo.write({ 'bin.dat': 'ab\u0000cd' });
    const s = await computeScope({ cwd: repo.dir, config: config(), base: 'main' });
    expect(s.files).toEqual(['bin.dat']);
    expect(s.diff.find((f) => f.newPath === 'bin.dat')?.binary).toBe(true);
  });

  it('handles file names with spaces and unicode', async () => {
    const repo = makeRepo({ 'a.ts': '1\n' });
    repo.write({ 'my dir/é file.ts': 'x\n' });
    repo.commit('add');
    repo.write({ 'my dir/é file.ts': 'y\n' });
    const s = await computeScope({ cwd: repo.dir, config: config(), base: 'main~0' });
    expect(s.files).toEqual(['my dir/é file.ts']);
  });
});

describe('computeScope (files / all / fallback)', () => {
  it('files mode: scope is exactly the given files, diff restricted to them', async () => {
    const repo = makeRepo({ 'a.ts': '1\n', 'b.ts': '1\n' });
    repo.write({ 'a.ts': '2\n', 'b.ts': '2\n' });
    const s = await computeScope({
      cwd: repo.dir,
      config: config(),
      base: 'main',
      files: [join(repo.dir, 'a.ts')],
    });
    expect(s.mode).toBe('files');
    expect(s.files).toEqual(['a.ts']);
    expect(s.diff.map((f) => f.newPath)).toEqual(['a.ts']);
    expect(s.hunks).toEqual({ 'a.ts': [[1, 1]] });
  });

  it('files mode drops files outside the project and missing files', async () => {
    const repo = makeRepo({ 'a.ts': '1\n' });
    const s = await computeScope({
      cwd: repo.dir,
      config: config(),
      base: 'main',
      files: ['a.ts', '../outside.ts', 'missing.ts'],
    });
    expect(s.files).toEqual(['a.ts']);
  });

  it('all mode: every tracked and untracked (non-ignored) file', async () => {
    const repo = makeRepo({ 'a.ts': '1\n', '.gitignore': 'node_modules\n' });
    repo.write({ 'b.ts': 'b', 'node_modules/x/index.js': 'x' });
    const s = await computeScope({ cwd: repo.dir, config: config(), base: 'main', all: true });
    expect(s.mode).toBe('all');
    expect(s.files).toEqual(['.gitignore', 'a.ts', 'b.ts']);
  });

  it('falls back to all files when not in a git repo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vvkit-nogit-'));
    writeFileSync(join(dir, 'a.ts'), 'x');
    const s = await computeScope({ cwd: dir, config: config() });
    expect(s.mode).toBe('full-fallback');
    expect(s.files).toEqual(['a.ts']);
    expect(s.diff).toEqual([]);
  });
});
