import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectDefaultBase, ensureGitignore, initProject, renderInitConfig } from '../src/config/init.js';
import { loadConfig } from '../src/config/index.js';
import { DEFAULT_GATES } from '../src/config/defaults.js';
import { ConfigError, UsageError } from '../src/errors.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'vvkit-init-'));

describe('renderInitConfig', () => {
  it.each([[['node']], [['node', 'python', 'go']], [[]]] as const)(
    'renders a valid config for languages %j',
    async (languages) => {
      const dir = tmp();
      writeFileSync(
        join(dir, 'vvkit.config.yaml'),
        renderInitConfig({ languages: [...languages], base: 'origin/main' }),
      );
      const c = await loadConfig(dir);
      expect(c.project.languages ?? []).toEqual(languages);
      expect(c.project.base).toBe('origin/main');
      expect(c.gates).toEqual(DEFAULT_GATES);
    },
  );

  it('starts with the schema comment for editor autocompletion', () => {
    expect(renderInitConfig({ languages: ['node'], base: 'origin/main' })).toMatch(
      /^# yaml-language-server: \$schema=https:\/\/unpkg\.com\/vvkit\/schema\/config\.schema\.json\n/,
    );
  });
});

describe('detectDefaultBase', () => {
  it('uses origin/HEAD when git knows it, else origin/main', () => {
    const root = tmp();
    expect(detectDefaultBase(null)).toBe('origin/main');
    mkdirSync(join(root, '.git', 'refs', 'remotes', 'origin'), { recursive: true });
    expect(detectDefaultBase(root)).toBe('origin/main');
    writeFileSync(
      join(root, '.git', 'refs', 'remotes', 'origin', 'HEAD'),
      'ref: refs/remotes/origin/develop\n',
    );
    expect(detectDefaultBase(root)).toBe('origin/develop');
  });
});

describe('ensureGitignore', () => {
  it('creates, appends once, and detects an existing entry', () => {
    const dir = tmp();
    expect(ensureGitignore(dir)).toBe('created');
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('.vvkit/\n');
    expect(ensureGitignore(dir)).toBe('present');

    const other = tmp();
    writeFileSync(join(other, '.gitignore'), 'node_modules');
    expect(ensureGitignore(other)).toBe('added');
    expect(readFileSync(join(other, '.gitignore'), 'utf8')).toBe('node_modules\n.vvkit/\n');
  });

  it.each(['.vvkit', '/.vvkit/', '.vvkit/', '  .vvkit/  '])('treats %j as already present', (line) => {
    const dir = tmp();
    writeFileSync(join(dir, '.gitignore'), `dist\n${line}\n`);
    expect(ensureGitignore(dir)).toBe('present');
  });

  it('does not mistake a commented line for an entry', () => {
    const dir = tmp();
    writeFileSync(join(dir, '.gitignore'), '# .vvkit/\n');
    expect(ensureGitignore(dir)).toBe('added');
  });
});

describe('initProject', () => {
  it('writes the config and gitignore entry, and refuses to overwrite without force', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'package.json'), '{}');
    const r = await initProject(dir);
    expect(r.configPath).toBe(join(dir, 'vvkit.config.yaml'));
    expect(r.languages).toEqual(['node']);
    expect(r.gitignore).toBe('created');
    expect((await loadConfig(dir)).project.languages).toEqual(['node']);

    await expect(initProject(dir)).rejects.toBeInstanceOf(UsageError);
    await expect(initProject(dir)).rejects.toThrow(/already exists.*--force/);
    const again = await initProject(dir, { force: true });
    expect(again.overwritten).toBe(true);
  });

  it('refuses when another config file name already exists', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'vvkit.config.json'), '{"version":1}');
    await expect(initProject(dir)).rejects.toThrow(/vvkit\.config\.json already exists/);
  });

  it('is never a ConfigError (the existing config is not parsed)', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'vvkit.config.yaml'), 'garbage: [');
    await expect(initProject(dir)).rejects.not.toBeInstanceOf(ConfigError);
  });
});
