// Hook scripts tested without Claude: recorded hook JSON piped in, stdout JSON asserted (docs/05 §8).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { globToRegExp as coreGlob } from '../../packages/core/src/util/glob.js';
import { buildFixture } from '../../fixtures/build.mjs';
// @ts-expect-error -- dependency-free .mjs without type declarations
import * as hooks from '../../plugin/scripts/hooks.mjs';
// @ts-expect-error -- dependency-free .mjs without type declarations
import * as lib from '../../plugin/scripts/lib.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const SCRIPTS = join(ROOT, 'plugin', 'scripts');
const FAKE = join(import.meta.dirname, 'fake-vvkit.mjs');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'bin.js');

type Json = Record<string, unknown>;
const recorded = (name: string): Json =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'recorded', `${name}.json`), 'utf8')) as Json;

/** A git project with one commit, like a user's repo. */
function project(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'vvkit-hook-'));
  for (const [rel, text] of Object.entries({ 'src/price.ts': 'export const price = 0;\n', ...files })) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const git = (...a: string[]) =>
    spawnSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...a], {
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
  return dir;
}

interface HookRun {
  status: number | null;
  out: Json;
  raw: string;
  calls: { argv: string[]; cwd: string }[];
}

/** Run a hook script like Claude Code does: JSON on stdin, project dir in the env. */
type Handler = (input: Json, env: Record<string, string>) => Json;
const HANDLERS: Record<string, [string, Handler]> = {
  'guard-edit.mjs': ['guard-edit', hooks.guardEdit as Handler],
  'post-edit.mjs': ['post-edit', hooks.postEdit as Handler],
  'stop-gate.mjs': ['stop-gate', hooks.stopGate as Handler],
  'session-start.mjs': ['session-start', hooks.sessionStart as Handler],
};

/**
 * Run a hook. JSON input runs the hook's logic in-process (so coverage sees it); a string input
 * (raw stdin) or `process: true` spawns the real entry script like Claude Code does.
 */
function hook(
  script: string,
  input: Json | string,
  dir: string,
  env: Record<string, string> = {},
  opts: { process?: boolean } = {},
): HookRun {
  const log = join(dir, '.fake-calls.jsonl');
  const fullEnv = {
    PATH: process.env.PATH ?? '',
    CLAUDE_PROJECT_DIR: dir,
    CLAUDE_PLUGIN_ROOT: join(ROOT, 'plugin'),
    VVKIT_BIN: FAKE,
    VVKIT_NO_NPX: '1',
    FAKE_LOG: log,
    ...env,
  };
  let status: number | null = 0;
  let raw: string;
  if (typeof input === 'string' || opts.process) {
    const r = spawnSync(process.execPath, [join(SCRIPTS, script)], {
      input: typeof input === 'string' ? input : JSON.stringify({ ...input, cwd: dir }),
      encoding: 'utf8',
      env: fullEnv,
      timeout: 60_000,
    });
    status = r.status;
    raw = r.stdout;
  } else {
    const [name, fn] = HANDLERS[script]!;
    const handle = hooks.handle as (n: string, f: Handler, i: Json, e: Record<string, string>) => Json;
    raw = JSON.stringify(handle(name, fn, { ...input, cwd: dir }, fullEnv));
  }
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { argv: string[]; cwd: string })
    : [];
  writeFileSync(log, '');
  return { status, out: JSON.parse(raw || 'null') as Json, raw, calls };
}

const edit = (file: string, tool = 'Edit'): Json => ({
  ...recorded('post-tool-use-write'),
  tool_name: tool,
  tool_input: tool === 'NotebookEdit' ? { notebook_path: file } : { file_path: file },
});

describe('guard-edit (PreToolUse)', () => {
  const deny = (r: HookRun) => (r.out.hookSpecificOutput as Json | undefined)?.permissionDecision === 'deny';

  it('denies the recorded edit of vvkit.config.yaml with the documented output shape', () => {
    const dir = project();
    const input = recorded('pre-tool-use-edit');
    const r = hook(
      'guard-edit.mjs',
      { ...input, tool_input: { file_path: join(dir, 'vvkit.config.yaml') } },
      dir,
    );
    expect(r.status).toBe(0);
    expect(r.out).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringMatching(
          /^vvkit\.config\.yaml is protected by vvkit/,
        ) as string,
      },
    });
  });

  it.each([
    ['vvkit.config.yaml', true],
    ['.github/workflows/ci.yml', true],
    ['packages/x/stryker.conf.json', true],
    ['.vvkit/baseline.json', true],
    ['src/price.ts', false],
    ['docs/vvkit.config.yaml', false],
  ])('default protected list: %s → deny=%s', (rel, denied) => {
    const dir = project();
    expect(
      deny(
        hook(
          'guard-edit.mjs',
          { ...recorded('pre-tool-use-edit'), tool_input: { file_path: join(dir, rel) } },
          dir,
        ),
      ),
    ).toBe(denied);
  });

  it.each([
    ['block list', 'version: 1\nprotected:\n  - "secrets/**"   # keep\n  - Makefile\ngates: {}\n'],
    ['flow list', "version: 1\nprotected: ['secrets/**', Makefile]\n"],
  ])('reads the protected list from vvkit.config.yaml (%s)', (_name, yaml) => {
    const dir = project({ 'vvkit.config.yaml': yaml });
    const at = (rel: string) => deny(hook('guard-edit.mjs', edit(join(dir, rel)), dir));
    expect(at('secrets/key.txt')).toBe(true);
    expect(at('Makefile')).toBe(true);
    expect(at('.github/workflows/ci.yml')).toBe(false); // replaced, not merged
  });

  it('reads vvkit.config.json and NotebookEdit paths', () => {
    const dir = project({ 'vvkit.config.json': '{"version":1,"protected":["notebooks/**"]}' });
    expect(deny(hook('guard-edit.mjs', edit(join(dir, 'notebooks/a.ipynb'), 'NotebookEdit'), dir))).toBe(
      true,
    );
  });

  it.each([
    ['a file outside the project', (dir: string) => edit(join(dir, '..', 'elsewhere', 'vvkit.config.yaml'))],
    ['no tool_input', () => ({ hook_event_name: 'PreToolUse' })],
    ['malformed stdin', () => '{not json'],
    ['empty stdin', () => ''],
  ])('allows %s (exit 0, {})', (_name, make) => {
    const dir = project();
    const r = hook('guard-edit.mjs', make(dir), dir);
    expect(r.status).toBe(0);
    expect(r.out).toEqual({});
  });

  it.each([
    ['vvkit.config.yaml', 'vvkit.config.yaml'],
    ['.github/workflows/**', '.github/workflows/a/b.yml'],
    ['**/stryker.conf.*', 'stryker.conf.js'],
    ['**/stryker.conf.*', 'a/b/stryker.conf.mjs'],
    ['src/*.ts', 'src/a/b.ts'],
    ['src/{a,b}.ts', 'src/b.ts'],
    ['file[0-9].txt', 'file7.txt'],
    ['file[!0-9].txt', 'fileA.txt'],
    ['a?c', 'abc'],
    ['**', 'anything/at/all'],
  ])('glob %s on %s matches exactly like @vvkit/core', (glob, path) => {
    const hookRe = (lib.globToRegExp as (g: string) => RegExp)(glob);
    expect(hookRe.source).toBe(coreGlob(glob).source);
    expect(hookRe.test(path)).toBe(coreGlob(glob).test(path));
  });
});

describe('post-edit (PostToolUse)', () => {
  it('pass: runs the fast profile on the edited file and stays silent', () => {
    const dir = project();
    const r = hook('post-edit.mjs', edit(join(dir, 'src/price.ts'), 'Write'), dir, { FAKE_EXIT: '0' });
    expect(r.status).toBe(0);
    expect(r.out).toEqual({});
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.argv).toEqual([
      'check',
      '--profile',
      'fast',
      '--files',
      'src/price.ts',
      '--format',
      'agent',
      '--budget-tokens',
      '800',
    ]);
  });

  it('fail (exit 1): blocks with the agent report as the reason', () => {
    const dir = project();
    const report =
      'VVKIT: FAIL (profile=fast, 1 error, 0 warnings, 0.4s)\n1. [lint eslint/no-unused-vars] src/price.ts:1 — x';
    const r = hook('post-edit.mjs', edit(join(dir, 'src/price.ts')), dir, {
      FAKE_EXIT: '1',
      FAKE_STDOUT: `${report}\n`,
    });
    expect(r.status).toBe(0);
    expect(r.out).toEqual({ decision: 'block', reason: report });
  });

  it.each([
    [
      'config error (exit 2)',
      { FAKE_EXIT: '2', FAKE_STDERR: 'vvkit: vvkit.config.yaml: gates: bad' },
      /vvkit exited 2: vvkit: vvkit.config.yaml: gates: bad/,
    ],
    [
      'environment error (exit 3)',
      { FAKE_EXIT: '3', FAKE_STDERR: 'tsc crashed' },
      /vvkit exited 3: tsc crashed/,
    ],
    ['timeout', { FAKE_SLEEP_MS: '5000', VVKIT_HOOK_TIMEOUT_MS: '300' }, /vvkit timed out/],
  ])('%s: warns the user, never blocks, exit 0', (_name, env, msg) => {
    const dir = project();
    const r = hook('post-edit.mjs', edit(join(dir, 'src/price.ts')), dir, env);
    expect(r.status).toBe(0);
    expect(r.out.decision).toBeUndefined();
    expect(r.out.systemMessage).toMatch(msg);
  });

  it('tool missing: warns once per session, then stays silent', () => {
    const dir = project();
    const env = { VVKIT_BIN: join(dir, 'no-such-vvkit.mjs') };
    const first = hook('post-edit.mjs', edit(join(dir, 'src/price.ts')), dir, env);
    expect(first.status).toBe(0);
    expect(first.out).toEqual({ systemMessage: expect.stringMatching(/vvkit is not installed/) as string });
    expect(hook('post-edit.mjs', edit(join(dir, 'src/price.ts')), dir, env).out).toEqual({});
  });

  it.each([
    ['outside the project', (dir: string) => join(dir, '..', 'x.ts')],
    ['inside .vvkit/', (dir: string) => join(dir, '.vvkit', 'session.json')],
  ])('ignores files %s without running vvkit', (_name, file) => {
    const dir = project();
    const r = hook('post-edit.mjs', edit(file(dir)), dir);
    expect(r.out).toEqual({});
    expect(r.calls).toEqual([]);
  });
});

describe('stop-gate (Stop)', () => {
  const stop = (active: boolean, session = 'rec-session-1'): Json => ({
    ...recorded('stop'),
    session_id: session,
    stop_hook_active: active,
  });
  const failing = { FAKE_EXIT: '1', FAKE_STDOUT: 'VVKIT: FAIL (profile=standard, 1 error)\n' };

  it('pass: lets Claude stop silently', () => {
    const dir = project();
    const r = hook('stop-gate.mjs', stop(false), dir);
    expect(r.out).toEqual({});
    expect(r.calls[0]!.argv.slice(0, 5)).toEqual(['check', '--profile', 'standard', '--format', 'agent']);
  });

  it('fail: blocks, then caps the loop after 3 attempts and warns the human', () => {
    const dir = project();
    const outs = [false, true, true, true].map(
      (active) => hook('stop-gate.mjs', stop(active), dir, failing).out,
    );
    expect(outs.slice(0, 3).map((o) => o.decision)).toEqual(['block', 'block', 'block']);
    expect(outs.slice(0, 3).map((o) => /attempt (\d)\/3/.exec(String(o.reason))?.[1])).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(String(outs[0]!.reason)).toContain('Fix the implementation, not the tests or the gates.');
    expect(outs[3]!.decision).toBeUndefined();
    expect(outs[3]!.systemMessage).toMatch(/still fail after 3 attempts/);
    // After the cap the counter starts over.
    expect(hook('stop-gate.mjs', stop(true), dir, failing).out.reason).toMatch(/attempt 1\/3/);
  });

  it('a stop that is not a continuation (stop_hook_active false) resets the counter', () => {
    const dir = project();
    hook('stop-gate.mjs', stop(false), dir, failing);
    hook('stop-gate.mjs', stop(true), dir, failing);
    expect(hook('stop-gate.mjs', stop(false), dir, failing).out.reason).toMatch(/attempt 1\/3/);
  });

  it('a new session does not inherit the counter', () => {
    const dir = project();
    hook('stop-gate.mjs', stop(false, 'a'), dir, failing);
    hook('stop-gate.mjs', stop(true, 'a'), dir, failing);
    expect(hook('stop-gate.mjs', stop(true, 'b'), dir, failing).out.reason).toMatch(/attempt 1\/3/);
  });

  it.each([
    [
      'environment error (exit 3)',
      { FAKE_EXIT: '3', FAKE_STDERR: 'boom' },
      /gate not enforced this turn: vvkit exited 3: boom/,
    ],
    [
      'timeout',
      { FAKE_SLEEP_MS: '5000', VVKIT_HOOK_TIMEOUT_MS: '300' },
      /gate not enforced this turn: vvkit timed out/,
    ],
    ['tool missing', { VVKIT_BIN: '/no/such/vvkit.mjs' }, /vvkit is not installed/],
  ])('%s: never blocks', (_name, env, msg) => {
    const dir = project();
    const r = hook('stop-gate.mjs', stop(false), dir, env);
    expect(r.status).toBe(0);
    expect(r.out).toEqual({ systemMessage: expect.stringMatching(msg) as string });
  });

  it('survives a corrupt session file', () => {
    const dir = project({ '.vvkit/session.json': '{oops' });
    expect(hook('stop-gate.mjs', stop(false), dir, failing).out.decision).toBe('block');
  });

  it('checks the session diff: --base is the commit recorded at SessionStart', () => {
    const dir = project();
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
    hook('session-start.mjs', recorded('session-start'), dir);
    expect(hook('stop-gate.mjs', stop(false), dir).calls[0]!.argv).toEqual([
      'check',
      '--profile',
      'standard',
      '--format',
      'agent',
      '--base',
      head,
    ]);
    expect(hook('stop-gate.mjs', stop(false, 'other-session'), dir).calls[0]!.argv).not.toContain('--base');
  });
});

describe('session-start (SessionStart)', () => {
  it('records the session and adds vvkit context', () => {
    const dir = project();
    const r = hook('session-start.mjs', recorded('session-start'), dir, { FAKE_STDOUT: 'DOCTOR OK\n' });
    expect(r.status).toBe(0);
    const ctx = (r.out.hookSpecificOutput as Json).additionalContext as string;
    expect((r.out.hookSpecificOutput as Json).hookEventName).toBe('SessionStart');
    expect(ctx).toMatch(/^vvkit is active/);
    expect(ctx).toContain('DOCTOR OK');
    expect(r.calls[0]!.argv).toEqual(['doctor', '--format', 'agent']);
    const st = JSON.parse(readFileSync(join(dir, '.vvkit', 'session.json'), 'utf8')) as Json;
    expect(st).toMatchObject({
      sessionId: 'rec-session-1',
      stopAttempts: 0,
      baseCommit: expect.stringMatching(/^[0-9a-f]{40}$/) as string,
    });
  });

  it('tells Claude and the user when vvkit is unavailable', () => {
    const dir = project();
    const r = hook('session-start.mjs', recorded('session-start'), dir, { VVKIT_BIN: '/no/such/vvkit.mjs' });
    expect(r.status).toBe(0);
    expect(r.out.systemMessage).toMatch(/vvkit is not active in this session: vvkit is not installed/);
    expect((r.out.hookSpecificOutput as Json).additionalContext).toMatch(
      /^vvkit verification is unavailable/,
    );
  });
});

describe('entry scripts (real process: stdin → stdout, always exit 0)', () => {
  it.each([
    ['guard-edit.mjs', 'pre-tool-use-edit', {}],
    ['post-edit.mjs', 'post-tool-use-write', { FAKE_EXIT: '1', FAKE_STDOUT: 'VVKIT: FAIL' }],
    ['stop-gate.mjs', 'stop', { FAKE_EXIT: '3' }],
    ['session-start.mjs', 'session-start', {}],
  ])('%s answers recorded input with one JSON object', (script, rec, env) => {
    const dir = project();
    const input = recorded(rec);
    const ti = input.tool_input as Json | undefined;
    if (ti?.file_path) ti.file_path = join(dir, String(ti.file_path).replace('/home/user/demo/', ''));
    const r = hook(script, input, dir, env, { process: true });
    expect(r.status).toBe(0);
    expect(r.out).toEqual(hook(script, input, dir, env).out);
  });

  it('a crashing hook never blocks: guard-edit allows, others warn', () => {
    const boom = () => {
      throw new Error('boom');
    };
    const handle = hooks.handle as (n: string, f: () => never, i: Json) => Json;
    expect(handle('guard-edit', boom, {})).toEqual({});
    expect(handle('stop-gate', boom, {})).toEqual({ systemMessage: 'vvkit hook error (stop-gate): boom' });
  });
});

describe('resolveVvkit', () => {
  it('finds the project-local vvkit package and runs its JS entry with Node', () => {
    const cmd = (lib.resolveVvkit as (cwd: string, env: Json) => string[] | null)(ROOT, {
      PATH: '',
      VVKIT_NO_NPX: '1',
    });
    expect(cmd).toEqual([process.execPath, join(ROOT, 'node_modules', 'vvkit', 'dist', 'bin.js')]);
  });

  it('honours VVKIT_BIN and reports a missing one as missing (no fallback)', () => {
    const resolveVvkit = lib.resolveVvkit as (cwd: string, env: Json) => string[] | null;
    expect(resolveVvkit(ROOT, { VVKIT_BIN: FAKE })).toEqual([process.execPath, FAKE]);
    expect(resolveVvkit(ROOT, { VVKIT_BIN: '/no/such/file.mjs' })).toBeNull();
  });

  it('returns null when nothing is found', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vvkit-nobin-'));
    expect(
      (lib.resolveVvkit as (cwd: string, env: Json) => string[] | null)(dir, { PATH: '', VVKIT_NO_NPX: '1' }),
    ).toBeNull();
  });
});

describe('hooks with the real CLI on fixtures', () => {
  const real = { VVKIT_BIN: CLI, VVKIT_NO_NETWORK: '1' };

  it('post-edit blocks a lint error and passes a clean edit', () => {
    const bad = buildFixture('node/lint-error');
    const r = hook('post-edit.mjs', edit(join(bad, 'src/price.ts')), bad, real);
    expect(r.out.decision).toBe('block');
    expect(String(r.out.reason)).toMatch(/^VVKIT: FAIL \(profile=fast/);
    expect(String(r.out.reason)).toContain('eslint/@typescript-eslint/no-unused-vars');

    const good = buildFixture('node/clean');
    expect(hook('post-edit.mjs', edit(join(good, 'src/shipping.ts')), good, real).out).toEqual({});
  });

  it('stop-gate blocks a failing test and lets a clean change stop', () => {
    const bad = buildFixture('node/test-failure');
    const r = hook('stop-gate.mjs', { ...recorded('stop'), stop_hook_active: false }, bad, real);
    expect(r.out.decision).toBe('block');
    expect(String(r.out.reason)).toContain('test/failed');

    const good = buildFixture('node/clean');
    expect(hook('stop-gate.mjs', { ...recorded('stop'), stop_hook_active: false }, good, real).out).toEqual(
      {},
    );
  });
});
