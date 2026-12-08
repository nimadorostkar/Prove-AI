import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOL_CATALOG, installCommand, type ToolDef } from '../src/detect/catalog.js';
import { formatDoctor, runDoctor } from '../src/detect/doctor.js';
import {
  detectLanguages,
  detectPackageManager,
  detectProject,
  detectPythonManager,
  detectWorkspaces,
  expandWorkspaceGlob,
  findGitRoot,
} from '../src/detect/project.js';
import {
  detectTools,
  findNodeBin,
  findOnPath,
  findPythonBin,
  parseVersion,
  toolVersion,
} from '../src/detect/tools.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'vvkit-detect-'));
function files(root: string, spec: Record<string, string>) {
  for (const [rel, content] of Object.entries(spec)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

/** Create an executable that prints `output` (cross-platform, absolute node path so PATH can be overridden). */
function fakeBin(dir: string, name: string, output: string): string {
  mkdirSync(dir, { recursive: true });
  const js = join(dir, `${name}.js`);
  writeFileSync(js, `process.stdout.write(${JSON.stringify(output)});\n`);
  if (process.platform === 'win32') {
    const cmd = join(dir, `${name}.cmd`);
    writeFileSync(cmd, `@"${process.execPath}" "${js}" %*\r\n`);
    return cmd;
  }
  const bin = join(dir, name);
  writeFileSync(bin, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(output)});\n`);
  chmodSync(bin, 0o755);
  return bin;
}

describe('project detection', () => {
  it.each([
    [{ 'package.json': '{}' }, ['node']],
    [{ 'pyproject.toml': '' }, ['python']],
    [{ 'requirements.txt': '' }, ['python']],
    [{ 'go.mod': 'module x' }, ['go']],
    [{ 'package.json': '{}', 'setup.py': '', 'go.work': '' }, ['node', 'python', 'go']],
    [{ 'README.md': '' }, []],
  ])('languages of %j = %j', (spec, langs) => {
    expect(detectLanguages(files(tmp(), spec))).toEqual(langs);
  });

  it.each([
    [{ 'package.json': '{"packageManager":"yarn@4.1.0"}', 'pnpm-lock.yaml': '' }, 'yarn'],
    [{ 'package.json': '{}', 'pnpm-lock.yaml': '' }, 'pnpm'],
    [{ 'package.json': '{}', 'yarn.lock': '' }, 'yarn'],
    [{ 'package.json': '{}', 'bun.lock': '' }, 'bun'],
    [{ 'package.json': '{}', 'package-lock.json': '' }, 'npm'],
    [{ 'package.json': '{}' }, 'npm'],
    [{ 'package.json': 'not json' }, 'npm'],
    [{ 'go.mod': '' }, null],
  ])('package manager of %j = %s', (spec, pm) => {
    expect(detectPackageManager(files(tmp(), spec))).toBe(pm);
  });

  it.each([
    [{ 'pyproject.toml': '', 'uv.lock': '' }, 'uv'],
    [{ 'pyproject.toml': '', 'poetry.lock': '' }, 'poetry'],
    [{ 'requirements.txt': '' }, 'pip'],
    [{ 'package.json': '{}' }, null],
  ])('python manager of %j = %s', (spec, pm) => {
    expect(detectPythonManager(files(tmp(), spec))).toBe(pm);
  });

  it('finds pnpm and npm workspaces, honoring negations', () => {
    const root = files(tmp(), {
      'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - '!packages/skip'\n  - apps/web\n",
      'packages/a/package.json': '{}',
      'packages/b/package.json': '{}',
      'packages/skip/package.json': '{}',
      'packages/no-manifest/index.js': '',
      'apps/web/package.json': '{}',
    });
    expect(detectWorkspaces(root)).toEqual(['apps/web', 'packages/a', 'packages/b']);

    const npm = files(tmp(), {
      'package.json': '{"workspaces":{"packages":["libs/**"]}}',
      'libs/x/y/package.json': '{}',
    });
    expect(detectWorkspaces(npm)).toEqual(['libs/x/y']);
  });

  it('finds go.work modules', () => {
    const root = files(tmp(), {
      'go.work': 'go 1.23\n\nuse (\n  ./svc/a\n  ./svc/b\n)\nuse ./tools\n',
      'svc/a/go.mod': '',
      'svc/b/go.mod': '',
      'tools/go.mod': '',
    });
    expect(detectWorkspaces(root)).toEqual(['svc/a', 'svc/b', 'tools']);
  });

  it('expands globs while skipping node_modules and hidden dirs', () => {
    const root = files(tmp(), { 'p/a/x': '', 'p/node_modules/z/x': '', 'p/.hidden/x': '' });
    expect(expandWorkspaceGlob(root, './p/*/')).toEqual(['p/a']);
    expect(expandWorkspaceGlob(root, 'missing/*')).toEqual([]);
  });

  it('ignores an invalid pnpm-workspace.yaml', () => {
    expect(detectWorkspaces(files(tmp(), { 'pnpm-workspace.yaml': 'packages: [' }))).toEqual([]);
  });

  it('detectProject combines everything and finds the git root', async () => {
    const root = files(tmp(), { 'package.json': '{}', 'pnpm-lock.yaml': '', 'sub/x': '' });
    mkdirSync(join(root, '.git'));
    const p = await detectProject(join(root, 'sub'));
    expect(p.gitRoot).toBe(root);
    expect(findGitRoot(root)).toBe(root);
    const top = await detectProject(root);
    expect(top).toMatchObject({
      languages: ['node'],
      packageManager: 'pnpm',
      pythonManager: null,
      workspaces: [],
    });
  });
});

describe('tool resolution', () => {
  it('finds executables on PATH, and only executables', () => {
    const dir = tmp();
    const bin = fakeBin(dir, 'mytool', 'mytool 1.2.3');
    expect(findOnPath('mytool', { env: { PATH: dir } })).toBe(bin);
    expect(findOnPath('nope', { env: { PATH: dir } })).toBeUndefined();
    if (process.platform !== 'win32') {
      writeFileSync(join(dir, 'notexec'), 'x');
      expect(findOnPath('notexec', { env: { PATH: dir } })).toBeUndefined();
    }
  });

  it('honors PATHEXT on Windows', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'tool.cmd'), '');
    expect(findOnPath('tool', { env: { PATH: dir, PATHEXT: '.EXE;.CMD' }, platform: 'win32' })).toBe(
      join(dir, 'tool.cmd'),
    );
  });

  it('prefers node_modules/.bin walking up to the git root only', () => {
    const outer = tmp();
    fakeBin(join(outer, 'node_modules', '.bin'), 'eslint', '9.0.0');
    const repo = join(outer, 'repo');
    mkdirSync(join(repo, 'pkg'), { recursive: true });
    expect(findNodeBin('eslint', join(repo, 'pkg'), repo)).toBeUndefined();
    const local = fakeBin(join(repo, 'node_modules', '.bin'), 'eslint', '9.1.0');
    expect(findNodeBin('eslint', join(repo, 'pkg'), repo)).toBe(local);
    expect(findNodeBin('eslint', join(repo, 'pkg'), null)).toBe(local);
  });

  it('finds tools in a project virtualenv', () => {
    const root = tmp();
    const sub = process.platform === 'win32' ? 'Scripts' : 'bin';
    const bin = fakeBin(join(root, '.venv', sub), 'ruff', 'ruff 0.8.0');
    expect(findPythonBin('ruff', root)).toBe(bin);
    expect(findPythonBin('mypy', root)).toBeUndefined();
  });

  it.each([
    ['ruff 0.8.4', '0.8.4'],
    ['Version 5.9.3', '5.9.3'],
    ['git version 2.47.1 (Apple Git-154)', '2.47.1'],
    ['go version go1.23.4 darwin/arm64', '1.23.4'],
    ['v9.1.0-beta.1\n', '9.1.0-beta.1'],
    ['vitest/4.1.12 darwin-arm64 node-v25.9.0', '4.1.12'],
    ['no version here', undefined],
  ])('parseVersion(%j) = %s', (text, v) => expect(parseVersion(text)).toBe(v));

  it('caches versions on disk across processes (simulated by a fresh stamp lookup)', async () => {
    const dir = tmp();
    const bin = fakeBin(dir, 'vtool', 'vtool 3.4.5');
    const cacheDir = join(dir, 'cache');
    expect(await toolVersion(bin, ['--version'], cacheDir)).toBe('3.4.5');
    expect(await toolVersion(bin, ['--version'], cacheDir)).toBe('3.4.5');
  });
});

describe('detectTools / doctor', () => {
  const catalog: ToolDef[] = [
    {
      name: 'git',
      bin: 'git-fake',
      language: 'any',
      checks: [],
      versionArgs: ['--version'],
      install: { kind: 'text', text: 'install git' },
    },
    {
      name: 'lintA',
      bin: 'linta',
      language: 'node',
      checks: ['lint'],
      versionArgs: ['--version'],
      local: 'node',
      install: { kind: 'node', pkg: 'lint-a' },
    },
    {
      name: 'lintB',
      bin: 'lintb',
      language: 'node',
      checks: ['lint'],
      versionArgs: ['--version'],
      local: 'node',
      install: { kind: 'node', pkg: 'lint-b' },
    },
    {
      name: 'tester',
      bin: 'tester',
      language: 'node',
      checks: ['test'],
      versionArgs: null,
      local: 'node',
      install: { kind: 'node', pkg: 'tester' },
    },
    {
      name: 'pylint',
      bin: 'pylint',
      language: 'python',
      checks: ['lint'],
      versionArgs: ['--version'],
      install: { kind: 'python', pkg: 'pylint' },
    },
  ];

  function project() {
    const root = files(tmp(), { 'package.json': '{}', 'pnpm-lock.yaml': '' });
    mkdirSync(join(root, '.git'));
    const pathDir = join(root, 'pathbin');
    fakeBin(pathDir, 'git-fake', 'git version 2.40.0');
    fakeBin(join(root, 'node_modules', '.bin'), 'lintb', 'lintb 1.0.0');
    return { root, env: { PATH: [pathDir].join(delimiter) } };
  }

  it('reports availability, versions and install commands for the project languages', async () => {
    const { root, env } = project();
    const tools = await detectTools(await detectProject(root), { env, catalog });
    expect(tools.map((t) => [t.name, t.available, t.version, t.install])).toEqual([
      ['git', true, '2.40.0', 'install git'],
      ['lintA', false, undefined, 'pnpm add -D lint-a'],
      ['lintB', true, '1.0.0', 'pnpm add -D lint-b'],
      ['tester', false, undefined, 'pnpm add -D tester'],
    ]);
  });

  it('marks a check satisfied by any available tool and suggests the preferred one otherwise', async () => {
    const { root, env } = project();
    const r = await runDoctor(root, { env, catalog });
    expect(r.checks).toEqual([
      { language: 'any', check: 'scope', satisfiedBy: 'git' },
      { language: 'node', check: 'lint', satisfiedBy: 'lintB' },
      { language: 'node', check: 'test', suggest: { tool: 'tester', install: 'pnpm add -D tester' } },
    ]);
    expect(r.missing).toEqual([{ tool: 'tester', install: 'pnpm add -D tester', neededFor: ['node test'] }]);
    expect(r.ok).toBe(false);
  });

  it('restricts to the configured checks and flags missing git', async () => {
    const { root } = project();
    const r = await runDoctor(root, { env: { PATH: '' }, catalog, checks: ['lint'] });
    expect(r.checks.map((c) => c.check)).toEqual(['scope', 'lint']);
    expect(r.missing.map((m) => m.tool)).toEqual(['git']);
  });

  it('formats doctor output for agents, humans and machines', async () => {
    const { root, env } = project();
    const r = await runDoctor(root, { env, catalog });
    expect(formatDoctor(r, 'agent')).toBe(
      [
        'VVKIT DOCTOR: 1 missing tool (languages: node · package manager: pnpm · git: yes)',
        '- tester (node test): pnpm add -D tester',
        'Available: git 2.40.0, lintB 1.0.0',
      ].join('\n'),
    );
    const pretty = formatDoctor(r, 'pretty');
    expect(pretty).toContain('✔ lintB');
    expect(pretty).toContain('node_modules/.bin/lintb');
    expect(pretty).toContain('node   test        ✖ missing → pnpm add -D tester');
    expect(pretty).toContain('Missing tools (1). Install with:\n  pnpm add -D tester');
    expect(JSON.parse(formatDoctor(r, 'json')).ok).toBe(false);
  });

  it('says so when no language is detected and everything else is fine', async () => {
    const root = tmp();
    const pathDir = join(root, 'bin');
    fakeBin(pathDir, 'git-fake', 'git version 2.40.0');
    const r = await runDoctor(root, { env: { PATH: pathDir }, catalog });
    expect(r.ok).toBe(true);
    expect(formatDoctor(r, 'agent')).toContain('No supported language detected');
    expect(formatDoctor(r, 'pretty')).toContain('All tools needed by the configured checks are available.');
  });
});

describe('catalog', () => {
  it('has unique names and an install command for every tool', () => {
    const names = TOOL_CATALOG.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOL_CATALOG) {
      expect(installCommand(t, { packageManager: null, pythonManager: null }).length).toBeGreaterThan(5);
    }
  });

  it.each([
    ['pnpm', null, 'eslint', 'pnpm add -D eslint'],
    ['yarn', null, 'eslint', 'yarn add -D eslint'],
    ['bun', null, 'eslint', 'bun add -d eslint'],
    [null, null, 'eslint', 'npm i -D eslint'],
    [null, 'uv', 'ruff', 'uv add --dev ruff'],
    [null, 'poetry', 'ruff', 'poetry add --group dev ruff'],
    [null, null, 'ruff', 'pip install ruff'],
    [null, null, 'gremlins', 'go install github.com/go-gremlins/gremlins/cmd/gremlins@latest'],
  ] as const)('install with pm=%s py=%s for %s → %s', (pm, py, tool, cmd) => {
    const def = TOOL_CATALOG.find((t) => t.name === tool)!;
    expect(installCommand(def, { packageManager: pm, pythonManager: py })).toBe(cmd);
  });
});
