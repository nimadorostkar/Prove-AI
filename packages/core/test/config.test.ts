import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEFAULT_PROTECTED,
  findConfigFile,
  loadConfig,
  parseConfig,
  resolveProfile,
} from '../src/config/index.js';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'vvkit-config-'));
}

describe('parseConfig', () => {
  it('accepts an empty config and fills defaults', () => {
    const c = parseConfig({ version: 1 });
    expect(c.version).toBe(1);
    expect(Object.keys(c.profiles).sort()).toEqual(['fast', 'full', 'standard']);
    expect(c.gates.lint).toEqual({ maxErrors: 0 });
    expect(c.gates.mutation?.minScore).toBe(70);
    expect(c.protected).toEqual(DEFAULT_PROTECTED);
    expect(c.aiGuard.hugeDiffLines).toBe(800);
    expect(c.trace.reqPattern).toBe('REQ-[0-9]{3,}');
    expect(c.project.ignore).toEqual([]);
  });

  it('accepts the full example config from docs/04 §6', () => {
    const c = parseConfig({
      version: 1,
      project: {
        languages: ['node', 'python'],
        base: 'origin/main',
        ignore: ['dist/**'],
        testPatterns: { node: ['**/*.test.ts'], python: ['tests/**/test_*.py'] },
      },
      profiles: {
        fast: {
          checks: ['format', 'lint', 'typecheck', 'ai-guard', 'secrets'],
          timeoutSec: 20,
          failFast: true,
        },
        standard: {
          extends: 'fast',
          checks: ['test', 'coverage'],
          timeoutSec: 180,
          mutation: { sample: 0.4 },
        },
      },
      gates: { coverage: { minDiffCoverage: 80, minTotalDelta: -0.5 }, sast: { maxSeverity: 'medium' } },
      tools: { test: { node: { command: ['pnpm', 'vitest', 'run'] } } },
      aiGuard: { allowSuppressionsWithReason: true, hugeDiffLines: 800, registryCheck: true },
      trace: {
        specFiles: ['specs/**/*.md'],
        reqPattern: 'REQ-[0-9]{3,}',
        testTagPattern: '@req\\s+(REQ-[0-9]{3,})',
      },
      protected: ['vvkit.config.yaml'],
    });
    expect(c.project.languages).toEqual(['node', 'python']);
    expect(c.tools.test?.node?.command).toEqual(['pnpm', 'vitest', 'run']);
    expect(c.protected).toEqual(['vvkit.config.yaml']);
  });

  it('merges user gates over default gates per key', () => {
    const c = parseConfig({ version: 1, gates: { coverage: { minDiffCoverage: 90 } } });
    expect(c.gates.coverage).toEqual({ minDiffCoverage: 90, minTotalDelta: -0.5 });
    expect(c.gates.lint).toEqual({ maxErrors: 0 });
  });

  it('replaces a built-in profile with a user profile of the same name', () => {
    const c = parseConfig({ version: 1, profiles: { fast: { checks: ['lint'] } } });
    expect(c.profiles.fast?.checks).toEqual(['lint']);
    expect(c.profiles.standard?.extends).toBe('fast');
  });

  it.each([
    [{ version: 2 }, 'version'],
    [{ version: 1, profiles: { fast: { checks: 'lint' } } }, 'profiles.fast.checks'],
    [{ version: 1, profiles: { fast: { checks: [], timeoutSec: 'x' } } }, 'profiles.fast.timeoutSec'],
    [{ version: 1, gates: { coverage: { minDiffCoverage: 120 } } }, 'gates.coverage.minDiffCoverage'],
    [{ version: 1, gates: { lint: { maxErorrs: 0 } } }, 'gates.lint'],
    [{ version: 1, unknownKey: true }, '(root)'],
    [{ version: 1, aiGuard: { hugeDiffLines: -1 } }, 'aiGuard.hugeDiffLines'],
    [{ version: 1, project: { languages: ['cobol'] } }, 'project.languages.0'],
    [{ version: 1, assurance: 'L9' }, 'assurance'],
    [{ version: 1, tools: { test: { node: { command: 'npm test' } } } }, 'tools.test.node.command'],
    [{ version: 1, trace: { reqPattern: '(' } }, 'trace.reqPattern'],
  ])('rejects %j with an error at %s', (input, path) => {
    try {
      parseConfig(input);
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const err = e as ConfigError;
      expect(err.issues.map((i) => i.path)).toContain(path);
      expect(err.message).toContain(path);
    }
  });

  it('includes the source file name in the error message', () => {
    expect(() => parseConfig({ version: 3 }, 'my.yaml')).toThrow(/my\.yaml: version/);
  });

  it('rejects non-object input', () => {
    expect(() => parseConfig('hello')).toThrow(ConfigError);
    expect(() => parseConfig(null)).toThrow(ConfigError);
  });
});

describe('resolveProfile', () => {
  const config = parseConfig({ version: 1 });

  it('resolves fast without extends', () => {
    const p = resolveProfile(config, 'fast');
    expect(p.name).toBe('fast');
    expect(p.checks).toEqual(['format', 'lint', 'typecheck', 'ai-guard', 'secrets']);
    expect(p.timeoutSec).toBe(20);
    expect(p.failFast).toBe(true);
  });

  it('unions checks through extends and overrides scalars', () => {
    const p = resolveProfile(config, 'standard');
    expect(p.checks).toEqual([
      'format',
      'lint',
      'typecheck',
      'ai-guard',
      'secrets',
      'test',
      'coverage',
      'assertions',
      'test-smells',
      'mutation',
      'trace',
    ]);
    expect(p.timeoutSec).toBe(180);
    expect(p.failFast).toBe(false);
    expect(p.mutation.sample).toBe(0.4);
  });

  it('resolves full through two levels of extends', () => {
    const p = resolveProfile(config, 'full');
    expect(p.checks).toContain('format');
    expect(p.checks).toContain('mutation');
    expect(p.checks).toContain('sast');
    expect(new Set(p.checks).size).toBe(p.checks.length);
    expect(p.mutation.sample).toBe(1);
    expect(p.timeoutSec).toBe(180);
  });

  it('throws a ConfigError for an unknown profile', () => {
    expect(() => resolveProfile(config, 'nope')).toThrow(/unknown profile "nope"/);
  });

  it('throws a ConfigError for an unknown extends target', () => {
    const c = parseConfig({ version: 1, profiles: { x: { extends: 'ghost', checks: [] } } });
    expect(() => resolveProfile(c, 'x')).toThrow(/profiles\.x\.extends.*ghost/);
  });

  it('detects extends cycles', () => {
    const c = parseConfig({
      version: 1,
      profiles: { a: { extends: 'b', checks: [] }, b: { extends: 'a', checks: [] } },
    });
    expect(() => resolveProfile(c, 'a')).toThrow(/cycle/);
  });
});

describe('findConfigFile / loadConfig', () => {
  it('returns built-in defaults when no config exists', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.git'));
    expect(findConfigFile(dir)).toBeNull();
    const c = await loadConfig(dir);
    expect(c.version).toBe(1);
  });

  it('prefers yaml over yml over json in the same directory', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'vvkit.config.json'), '{"version":1}');
    writeFileSync(join(dir, 'vvkit.config.yml'), 'version: 1');
    expect(findConfigFile(dir)).toBe(join(dir, 'vvkit.config.yml'));
    writeFileSync(join(dir, 'vvkit.config.yaml'), 'version: 1');
    expect(findConfigFile(dir)).toBe(join(dir, 'vvkit.config.yaml'));
  });

  it('walks up to the git root but not beyond', async () => {
    const outer = tmp();
    writeFileSync(join(outer, 'vvkit.config.yaml'), 'version: 1\naiGuard: { hugeDiffLines: 5 }\n');
    const repo = join(outer, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, 'a', 'b'), { recursive: true });
    expect(findConfigFile(join(repo, 'a', 'b'))).toBeNull();
    writeFileSync(join(repo, 'vvkit.config.yaml'), 'version: 1\naiGuard: { hugeDiffLines: 7 }\n');
    expect(findConfigFile(join(repo, 'a', 'b'))).toBe(join(repo, 'vvkit.config.yaml'));
    const c = await loadConfig(join(repo, 'a', 'b'));
    expect(c.aiGuard.hugeDiffLines).toBe(7);
  });

  it('loads JSON configs', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.git'));
    writeFileSync(
      join(dir, 'vvkit.config.json'),
      JSON.stringify({ version: 1, aiGuard: { hugeDiffLines: 9 } }),
    );
    expect((await loadConfig(dir)).aiGuard.hugeDiffLines).toBe(9);
  });

  it('uses an explicit path relative to cwd', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'custom.yaml'), 'version: 1\naiGuard: { hugeDiffLines: 3 }\n');
    expect((await loadConfig(dir, 'custom.yaml')).aiGuard.hugeDiffLines).toBe(3);
  });

  it('fails with ConfigError for a missing explicit path', async () => {
    await expect(loadConfig(tmp(), 'missing.yaml')).rejects.toThrow(/config file not found/);
  });

  it('fails with ConfigError on invalid YAML syntax', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'vvkit.config.yaml'), 'version: [1\n');
    await expect(loadConfig(dir)).rejects.toBeInstanceOf(ConfigError);
  });

  it('fails with ConfigError on invalid JSON syntax', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'vvkit.config.json'), '{version');
    await expect(loadConfig(dir)).rejects.toThrow(/vvkit\.config\.json/);
  });

  it('treats an empty YAML file as a validation error (version is required)', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'vvkit.config.yaml'), '');
    await expect(loadConfig(dir)).rejects.toThrow(/version/);
  });

  it('never evaluates YAML tags as code', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'vvkit.config.yaml'), 'version: 1\nprotected: !!js/function "function(){}"\n');
    await expect(loadConfig(dir)).rejects.toBeInstanceOf(ConfigError);
  });
});
