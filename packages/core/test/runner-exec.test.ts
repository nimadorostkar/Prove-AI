import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runTool } from '../src/runner/exec.js';

const tool = (name: string) => join(import.meta.dirname, 'tools', name);
const node = process.execPath;

describe('runTool', () => {
  it('passes argv verbatim (no shell interpretation) and sets CI env', async () => {
    const weird = ['a b', '$(echo pwned)', '; rm -rf /', '"quoted"', '*.ts'];
    const r = await runTool([node, tool('echo.mjs'), ...weird], {
      cwd: import.meta.dirname,
      env: { X: 'y' },
    });
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.args).toEqual(weird);
    expect(out.CI).toBe('1');
    expect(out.FORCE_COLOR).toBe('0');
    expect(out.X).toBe('y');
    expect(r.timedOut).toBe(false);
    expect(r.truncated).toBe(false);
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('reports non-zero exit codes and stderr without throwing', async () => {
    const r = await runTool([node, tool('exit.mjs'), '3', 'boom'], { cwd: import.meta.dirname });
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toBe('boom');
    expect(r.spawnError).toBeUndefined();
  });

  it('kills the process on timeout and flags it', async () => {
    const r = await runTool([node, tool('sleep.mjs'), '10000'], { cwd: import.meta.dirname, timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(r.stdout).toBe('');
    expect(r.durationMs).toBeLessThan(5000);
  });

  it('cancels on abort signal', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const r = await runTool([node, tool('sleep.mjs'), '10000'], {
      cwd: import.meta.dirname,
      signal: ac.signal,
    });
    expect(r.aborted).toBe(true);
    expect(r.timedOut).toBe(false);
  });

  it('caps captured output and marks truncation on each stream', async () => {
    const r = await runTool([node, tool('spam.mjs'), '300000', '200000'], {
      cwd: import.meta.dirname,
      maxOutputBytes: 100_000,
    });
    expect(r.exitCode).toBe(0);
    expect(r.truncated).toBe(true);
    expect(r.stdout.startsWith('a'.repeat(100_000))).toBe(true);
    expect(r.stdout).toContain('[vvkit: output truncated at 100000 bytes]');
    expect(r.stderr.startsWith('b'.repeat(100_000))).toBe(true);
    expect(r.stderr.length).toBeLessThan(100_100);
  });

  it('does not truncate output exactly at the cap', async () => {
    const r = await runTool([node, tool('spam.mjs'), '1000'], {
      cwd: import.meta.dirname,
      maxOutputBytes: 1000,
    });
    expect(r.truncated).toBe(false);
    expect(r.stdout).toBe('a'.repeat(1000));
  });

  it('reports a spawn error for a missing binary', async () => {
    const r = await runTool(['definitely-not-a-real-binary-vvkit'], { cwd: import.meta.dirname });
    expect(r.exitCode).toBeNull();
    expect(r.spawnError).toMatch(/ENOENT|not found/i);
  });

  it('feeds stdin when input is given', async () => {
    const r = await runTool([node, tool('stdin.mjs')], { cwd: import.meta.dirname, input: 'hello' });
    expect(r.stdout).toBe('HELLO');
  });

  it('rejects an empty argv', async () => {
    await expect(runTool([], { cwd: '.' })).rejects.toThrow(/empty argv/);
  });
});
