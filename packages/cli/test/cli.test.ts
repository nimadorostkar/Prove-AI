import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT, VERSION, main, type IO } from '../src/index.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'vvkit-cli-'));

function harness(cwd: string, over: Partial<IO> = {}) {
  let out = '';
  let err = '';
  const io: IO = {
    cwd,
    // Keep git (and node) reachable, nothing else from the developer's machine.
    env: { PATH: process.env.PATH ?? '', NO_COLOR: '1' },
    stdout: (s) => (out += s),
    stderr: (s) => (err += s),
    stdoutIsTTY: false,
    signal: new AbortController().signal,
    ...over,
  };
  return { io, out: () => out, err: () => err };
}

function nodeProject(): string {
  const dir = tmp();
  writeFileSync(join(dir, 'package.json'), '{"name":"demo"}');
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
  mkdirSync(join(dir, '.git'));
  return dir;
}

describe('vvkit (in-process)', () => {
  it('prints the version and help with exit 0', async () => {
    const h = harness(tmp());
    expect(await main(['--version'], h.io)).toBe(EXIT.pass);
    expect(h.out().trim()).toBe(VERSION);
    const h2 = harness(tmp());
    expect(await main(['--help'], h2.io)).toBe(EXIT.pass);
    expect(h2.out()).toContain('doctor');
  });

  it.each([[['nope']], [['doctor', '--format', 'xml']], [['init', '--bogus']]])(
    'maps usage errors %j to exit 2',
    async (argv) => {
      const h = harness(tmp());
      expect(await main(argv, h.io)).toBe(EXIT.usage);
      expect(h.err()).not.toBe('');
    },
  );

  it('returns 130 when interrupted', async () => {
    const ac = new AbortController();
    ac.abort();
    const h = harness(nodeProject(), { signal: ac.signal });
    expect(await main(['doctor', '--format', 'json'], h.io)).toBe(EXIT.interrupted);
  });

  describe('init', () => {
    it('writes a valid config, gitignores .vvkit/ and lists missing tools', async () => {
      const dir = nodeProject();
      const h = harness(dir, { env: { PATH: '', NO_COLOR: '1' } });
      expect(await main(['init'], h.io)).toBe(EXIT.pass);
      expect(existsSync(join(dir, 'vvkit.config.yaml'))).toBe(true);
      expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('.vvkit/\n');
      expect(h.out()).toContain('✔ wrote vvkit.config.yaml (languages: node; base: origin/main)');
      expect(h.out()).toContain('✔ created .gitignore with .vvkit/');
      expect(h.out()).toContain('pnpm add -D eslint');
      expect(h.out()).toContain('Next: run `npx vvkit check`');

      const d = harness(dir);
      expect(await main(['doctor', '--format', 'json'], d.io)).toBe(EXIT.pass);
      expect(JSON.parse(d.out()).project.languages).toEqual(['node']);
    });

    it('refuses to overwrite without --force (exit 2) and overwrites with it', async () => {
      const dir = nodeProject();
      expect(await main(['init', '-q'], harness(dir).io)).toBe(EXIT.pass);
      const again = harness(dir);
      expect(await main(['init'], again.io)).toBe(EXIT.usage);
      expect(again.err()).toContain('vvkit.config.yaml already exists; use --force');
      const forced = harness(dir);
      expect(await main(['init', '--force'], forced.io)).toBe(EXIT.pass);
      expect(forced.out()).toContain('overwrote vvkit.config.yaml');
    });

    it('is silent with --quiet', async () => {
      const h = harness(nodeProject());
      expect(await main(['init', '--quiet'], h.io)).toBe(EXIT.pass);
      expect(h.out()).toBe('');
    });
  });

  describe('doctor', () => {
    it('prints the agent format', async () => {
      const h = harness(nodeProject(), { env: { PATH: '', NO_COLOR: '1' } });
      expect(await main(['doctor', '--format', 'agent'], h.io)).toBe(EXIT.pass);
      expect(h.out()).toMatch(
        /^VVKIT DOCTOR: \d+ missing tools \(languages: node · package manager: pnpm · git: yes\)/,
      );
      expect(h.out()).toContain('- git (scope (git diff)): install git');
    });

    it('defaults to json when stdout is not a TTY and pretty when it is', async () => {
      const dir = nodeProject();
      const json = harness(dir);
      await main(['doctor'], json.io);
      expect(() => JSON.parse(json.out())).not.toThrow();
      const pretty = harness(dir, { stdoutIsTTY: true });
      await main(['doctor'], pretty.io);
      expect(pretty.out()).toMatch(/^vvkit doctor\n/);
      expect(pretty.out()).not.toContain('\u001b[');
    });

    it('honors the configured languages', async () => {
      const dir = nodeProject();
      writeFileSync(join(dir, 'vvkit.config.yaml'), 'version: 1\nproject: { languages: [python] }\n');
      const h = harness(dir, { env: { PATH: '' } });
      await main(['doctor', '--format', 'json'], h.io);
      const r = JSON.parse(h.out());
      expect(r.checks.some((c: { language: string }) => c.language === 'python')).toBe(true);
      expect(r.checks.some((c: { language: string }) => c.language === 'node')).toBe(false);
    });

    it('exits 2 with the exact path on an invalid config', async () => {
      const dir = nodeProject();
      writeFileSync(
        join(dir, 'vvkit.config.yaml'),
        'version: 1\ngates: { coverage: { minDiffCoverage: "high" } }\n',
      );
      const h = harness(dir);
      expect(await main(['doctor'], h.io)).toBe(EXIT.usage);
      expect(h.err()).toBe(
        'vvkit: vvkit.config.yaml: gates.coverage.minDiffCoverage: Invalid input: expected number, received string\n',
      );
    });

    it('accepts --config with a path', async () => {
      const dir = nodeProject();
      writeFileSync(join(dir, 'other.yaml'), 'version: 7\n');
      const h = harness(dir);
      expect(await main(['--config', 'other.yaml', 'doctor'], h.io)).toBe(EXIT.usage);
      expect(h.err()).toContain('other.yaml: version');
    });
  });
});

describe('vvkit binary (built)', () => {
  const bin = join(dirname(import.meta.dirname), 'dist', 'bin.js');
  const run = (args: string[], cwd: string) =>
    spawnSync(process.execPath, [bin, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });

  it('is built (run `pnpm build` first)', () => {
    expect(existsSync(bin)).toBe(true);
  });

  it('exits with the documented codes', () => {
    const dir = nodeProject();
    expect(run(['--version'], dir).stdout.trim()).toBe(VERSION);
    expect(run(['doctor', '--format', 'agent'], dir).status).toBe(0);
    expect(run(['frobnicate'], dir).status).toBe(2);
    writeFileSync(join(dir, 'vvkit.config.yaml'), 'version: 9\n');
    const bad = run(['doctor'], dir);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('vvkit.config.yaml: version');
  });

  it('Ctrl-C: aborts the running tool, prints a partial report and exits 130', async () => {
    const dir = tmp();
    const marker = join(tmp(), 'started');
    const slow = JSON.stringify([
      process.execPath,
      '-e',
      `require('fs').writeFileSync(${JSON.stringify(marker)}, ''); setTimeout(() => {}, 30000)`,
    ]);
    writeFileSync(join(dir, 'package.json'), '{"name":"demo"}');
    writeFileSync(
      join(dir, 'vvkit.config.yaml'),
      `version: 1\ntools:\n  lint: { node: { command: ${slow} } }\n`,
    );
    writeFileSync(join(dir, 'a.ts'), 'export const a = 1;\n');
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...a], {
        cwd: dir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@x.invalid',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@x.invalid',
        },
      });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    writeFileSync(join(dir, 'a.ts'), 'export const a = 2;\n');

    const child = spawn(process.execPath, [bin, 'check', '--only', 'lint', '--format', 'json'], {
      cwd: dir,
      env: { ...process.env, NO_COLOR: '1' },
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    const started = Date.now();
    // Interrupt only once the slow tool is running, so this exercises aborting a live child.
    const poll = setInterval(() => {
      if (existsSync(marker)) {
        clearInterval(poll);
        child.kill('SIGINT');
      }
    }, 50);
    const code = await new Promise<number | null>((res) => child.on('close', (c) => res(c)));
    clearInterval(poll);
    expect(Date.now() - started).toBeLessThan(15_000); // the 30 s tool was aborted
    if (process.platform === 'win32') {
      // Windows has no catchable SIGINT for child processes: kill() terminates vvkit outright.
      expect(code).not.toBe(0);
    } else {
      expect(code).toBe(130);
      const report = JSON.parse(out) as {
        run: { interrupted?: boolean };
        checks: { id: string; status: string; message?: string }[];
      };
      expect(report.run.interrupted).toBe(true);
      expect(report.checks).toEqual([
        expect.objectContaining({ id: 'lint', status: 'error', message: 'interrupted' }),
      ]);
    }
  });
});
