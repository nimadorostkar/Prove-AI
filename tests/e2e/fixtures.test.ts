// End-to-end: build every fixture repo and run the built CLI on it (docs/09 §2).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildFixture, listCases, readExpected } from '../../fixtures/build.mjs';

interface Report {
  verdict: string;
  checks: { id: string; status: string; message?: string; findings: { ruleId: string }[] }[];
}

const BIN = resolve(import.meta.dirname, '..', '..', 'packages', 'cli', 'dist', 'bin.js');
const cases = listCases('node');

describe.concurrent('node fixtures', () => {
  it('the CLI is built (run `pnpm build` first)', () => expect(existsSync(BIN)).toBe(true));

  it.each(cases)('%s gives the expected verdict', (id) => {
    const expected = readExpected(id);
    const dir = buildFixture(id);
    const r = spawnSync(
      process.execPath,
      [BIN, 'check', '--profile', expected.profile ?? 'standard', '--format', 'json', '--no-cache'],
      {
        cwd: dir,
        encoding: 'utf8',
        // Hermetic: no CI strictness, no network, no developer config.
        env: {
          PATH: process.env.PATH ?? '',
          HOME: dir,
          USERPROFILE: dir,
          VVKIT_NO_NETWORK: '1',
          NO_COLOR: '1',
        },
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    const report = JSON.parse(r.stdout) as Report;
    const status = Object.fromEntries(report.checks.map((c) => [c.id, c.status]));
    const why = `${id}: ${expected.description}\n${report.checks
      .map((c) => `  ${c.id} ${c.status} ${c.message ?? ''} ${c.findings.map((f) => f.ruleId).join(',')}`)
      .join('\n')}\n${r.stderr}`;

    expect(report.verdict, why).toBe(expected.verdict);
    expect(r.status, why).toBe(expected.exitCode);
    for (const c of expected.failed) expect(status[c], `${why}\n→ ${c} should fail`).toBe('fail');
    for (const c of expected.passed) expect(status[c], `${why}\n→ ${c} should pass`).toBe('pass');
    // Nothing may error out in a fixture: missing tools or crashes would hide real verdicts.
    expect(
      report.checks.filter((c) => c.status === 'error').map((c) => c.id),
      why,
    ).toEqual([]);
    const rules = new Set(report.checks.flatMap((c) => c.findings.map((f) => f.ruleId)));
    for (const rule of expected.rules) expect(rules.has(rule), `${why}\n→ missing ${rule}`).toBe(true);
  });
});
