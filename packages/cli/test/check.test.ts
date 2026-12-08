import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT, main, type IO } from '../src/index.js';

function harness(cwd: string, over: Partial<IO> = {}) {
  let out = '';
  let err = '';
  const io: IO = {
    cwd,
    env: { PATH: process.env.PATH ?? '', NO_COLOR: '1', VVKIT_NO_NETWORK: '1' },
    stdout: (s) => (out += s),
    stderr: (s) => (err += s),
    stdoutIsTTY: false,
    signal: new AbortController().signal,
    ...over,
  };
  return { io, out: () => out, err: () => err };
}

/** A git repo with one commit on main, then `change` written on top (uncommitted). */
function repo(base: Record<string, string>, change: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'vvkit-cli-check-'));
  const write = (files: Record<string, string>) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@vvkit.invalid',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@vvkit.invalid',
      },
    });
  git('init', '-q');
  write({ 'package.json': '{"name":"demo","private":true}\n', 'vvkit.config.yaml': 'version: 1\n', ...base });
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  write(change);
  return dir;
}

const clean = () => repo({ 'src/a.ts': 'export const a = 1;\n' }, { 'src/a.ts': 'export const a = 2;\n' });
const skipped = () =>
  repo({ 'src/a.test.ts': "it('a', () => {});\n" }, { 'src/a.test.ts': "it.skip('a', () => {});\n" });

describe('vvkit check', () => {
  it('passes a clean change (json on non-TTY) and keeps the latest report in .vvkit/', async () => {
    const dir = clean();
    const h = harness(dir);
    expect(await main(['check', '--only', 'ai-guard', '--seed', '7'], h.io)).toBe(EXIT.pass);
    const report = JSON.parse(h.out()) as { verdict: string; run: { seed: number } };
    expect(report.verdict).toBe('pass');
    expect(report.run.seed).toBe(7);
    expect(JSON.parse(readFileSync(join(dir, '.vvkit', 'reports', 'latest.json'), 'utf8'))).toEqual(report);
  });

  it('fails with the agent format and exit 1 on a gamed test', async () => {
    const h = harness(skipped());
    expect(await main(['check', '--only', 'ai-guard', '--format', 'agent'], h.io)).toBe(EXIT.fail);
    expect(h.out()).toMatch(/^VVKIT: FAIL \(profile=standard, 1 error/);
    expect(h.out()).toContain('[ai-guard vvkit/test-skipped] src/a.test.ts:1');
  });

  it('--out writes the report file and prints one summary line', async () => {
    const dir = skipped();
    const h = harness(dir);
    expect(await main(['check', '--only', 'ai-guard', '--out', 'out/r.json'], h.io)).toBe(EXIT.fail);
    expect(h.out()).toBe('vvkit: FAIL — 1 error · 0 warnings · failed: ai-guard · report: out/r.json\n');
    expect(JSON.parse(readFileSync(join(dir, 'out', 'r.json'), 'utf8'))).toMatchObject({ verdict: 'fail' });
  });

  it('--quiet prints nothing on pass', async () => {
    const h = harness(clean());
    expect(await main(['check', '--only', 'ai-guard', '--quiet'], h.io)).toBe(EXIT.pass);
    expect(h.out()).toBe('');
  });

  it('--files restricts the scope', async () => {
    const dir = repo(
      { 'src/a.test.ts': "it('a', () => {});\n", 'src/b.ts': 'export const b = 1;\n' },
      { 'src/a.test.ts': "it.skip('a', () => {});\n", 'src/b.ts': 'export const b = 2;\n' },
    );
    const h = harness(dir);
    expect(await main(['check', '--only', 'ai-guard', '--files', 'src/b.ts'], h.io)).toBe(EXIT.pass);
    expect(JSON.parse(h.out())).toMatchObject({ run: { scope: { mode: 'files', files: 1 } } });
  });

  it.each([
    [['check', '--only', 'bogus']],
    [['check', '--format', 'xml']],
    [['check', '--fail-on', 'info']],
    [['check', '--max-findings', '-1']],
    [['check', '--concurrency', '0']],
    [['check', '--timeout', 'soon']],
    [['check', '--files', 'a.ts', '--all']],
    [['check', '--profile', 'nope']],
    [['check', '--base', 'no-such-ref']],
  ])('usage error %j → exit 2', async (argv) => {
    const h = harness(clean());
    expect(await main(argv, h.io)).toBe(EXIT.usage);
    expect(h.err()).not.toBe('');
  });

  it('returns 130 when interrupted', async () => {
    const ac = new AbortController();
    ac.abort();
    const h = harness(clean(), { signal: ac.signal });
    expect(await main(['check', '--only', 'ai-guard'], h.io)).toBe(EXIT.interrupted);
  });
});

describe('vvkit explain', () => {
  it('explains a vvkit rule', async () => {
    const h = harness(tmpdir());
    expect(await main(['explain', 'vvkit/test-skipped'], h.io)).toBe(EXIT.pass);
    expect(h.out()).toMatch(/^vvkit\/test-skipped — /);
  });

  it('lists all rules without an argument, and supports json', async () => {
    const h = harness(tmpdir());
    expect(await main(['explain'], h.io)).toBe(EXIT.pass);
    expect(h.out()).toContain('vvkit/gate-tampering');
    const j = harness(tmpdir());
    expect(await main(['explain', 'coverage/diff-below', '--format', 'json'], j.io)).toBe(EXIT.pass);
    expect(JSON.parse(j.out())).toMatchObject({ id: 'coverage/diff-below' });
  });

  it.each([
    ['vvkit/test-skiped', /unknown rule "vvkit\/test-skiped"/],
    ['eslint/no-unused-vars', /comes from eslint, not vvkit/],
  ])('rejects %s with exit 2', async (id, msg) => {
    const h = harness(tmpdir());
    expect(await main(['explain', id], h.io)).toBe(EXIT.usage);
    expect(h.err()).toMatch(msg);
  });
});

describe('vvkit report', () => {
  it('re-formats a saved report', async () => {
    const dir = skipped();
    await main(['check', '--only', 'ai-guard', '--out', 'r.json'], harness(dir).io);
    const h = harness(dir);
    expect(await main(['report', 'r.json', '--format', 'agent'], h.io)).toBe(EXIT.pass);
    expect(h.out()).toMatch(/^VVKIT: FAIL/);
    const p = harness(dir);
    expect(await main(['report', 'r.json'], p.io)).toBe(EXIT.pass);
    expect(p.out()).toContain('vvkit  FAIL');
  });

  it.each([
    ['missing.json', /not found/],
    ['bad.json', /not valid JSON/],
    ['other.json', /not a vvkit report/],
  ])('%s → exit 2', async (file, msg) => {
    const dir = mkdtempSync(join(tmpdir(), 'vvkit-cli-report-'));
    writeFileSync(join(dir, 'bad.json'), '{');
    writeFileSync(join(dir, 'other.json'), '{"hello":1}');
    const h = harness(dir);
    expect(await main(['report', file], h.io)).toBe(EXIT.usage);
    expect(h.err()).toMatch(msg);
    expect(existsSync(join(dir, '.vvkit'))).toBe(false);
  });
});
