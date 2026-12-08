import { describe, expect, it } from 'vitest';
import {
  REPORT_VERSION,
  buildReport,
  fingerprint,
  makeFinding,
  reportSchema,
  summarize,
  ulid,
  verdictOf,
  type CheckResult,
} from '../src/report/model.js';

const check = (over: Partial<CheckResult> & Pick<CheckResult, 'id' | 'status'>): CheckResult => ({
  durationMs: 1,
  cached: false,
  findings: [],
  ...over,
});

describe('fingerprint', () => {
  it('is stable for the same inputs and ignores line numbers', () => {
    const a = fingerprint({
      checkId: 'lint',
      ruleId: 'eslint/x',
      message: 'm',
      location: { file: 'a.ts', startLine: 1 },
    });
    const b = fingerprint({
      checkId: 'lint',
      ruleId: 'eslint/x',
      message: 'm',
      location: { file: 'a.ts', startLine: 9 },
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it.each([
    [{ checkId: 'lint', ruleId: 'eslint/y', message: 'm' }],
    [{ checkId: 'typecheck', ruleId: 'eslint/x', message: 'm' }],
    [{ checkId: 'lint', ruleId: 'eslint/x', message: 'other' }],
    [{ checkId: 'lint', ruleId: 'eslint/x', message: 'm', location: { file: 'b.ts', startLine: 1 } }],
  ])('differs when an identity field changes: %j', (other) => {
    const base = fingerprint({ checkId: 'lint', ruleId: 'eslint/x', message: 'm' });
    expect(fingerprint(other)).not.toBe(base);
  });

  it('normalizes Windows path separators', () => {
    const a = fingerprint({
      checkId: 'lint',
      ruleId: 'r',
      message: 'm',
      location: { file: 'src\\a.ts', startLine: 1 },
    });
    const b = fingerprint({
      checkId: 'lint',
      ruleId: 'r',
      message: 'm',
      location: { file: 'src/a.ts', startLine: 1 },
    });
    expect(a).toBe(b);
  });
});

describe('makeFinding', () => {
  it('fills the fingerprint and trims evidence to 400 chars', () => {
    const f = makeFinding({
      checkId: 'lint',
      ruleId: 'r',
      severity: 'error',
      message: 'm',
      evidence: 'x'.repeat(1000),
    });
    expect(f.fingerprint).toHaveLength(16);
    expect(f.evidence).toHaveLength(400);
    expect(f.evidence?.endsWith('…')).toBe(true);
  });

  it('keeps short evidence untouched and omits absent evidence', () => {
    expect(
      makeFinding({ checkId: 'lint', ruleId: 'r', severity: 'info', message: 'm', evidence: 'abc' }).evidence,
    ).toBe('abc');
    expect('evidence' in makeFinding({ checkId: 'lint', ruleId: 'r', severity: 'info', message: 'm' })).toBe(
      false,
    );
  });
});

describe('ulid', () => {
  it('produces 26 Crockford base32 chars that sort by time', () => {
    const a = ulid(1_000, () => 0.5);
    const b = ulid(2_000, () => 0.5);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a < b).toBe(true);
  });

  it('encodes time 0 as zeros and uses randomness for the tail', () => {
    expect(ulid(0, () => 0)).toBe('0'.repeat(26));
    expect(ulid(0, () => 0.999999).slice(10)).toBe('Z'.repeat(16));
  });
});

describe('summarize / verdictOf', () => {
  const err = makeFinding({ checkId: 'lint', ruleId: 'r', severity: 'error', message: 'e' });
  const warn = makeFinding({ checkId: 'lint', ruleId: 'r', severity: 'warning', message: 'w' });
  const info = makeFinding({ checkId: 'lint', ruleId: 'r', severity: 'info', message: 'i' });

  it('counts findings by severity and lists failed gates', () => {
    const s = summarize([
      check({ id: 'lint', status: 'fail', findings: [err, warn, info] }),
      check({ id: 'typecheck', status: 'pass', findings: [warn] }),
      check({ id: 'mutation', status: 'fail' }),
    ]);
    expect(s).toEqual({
      errors: 1,
      warnings: 2,
      failedGates: ['lint', 'mutation'],
      errored: [],
      skipped: [],
    });
  });

  it.each([
    [[], 'pass'],
    [[check({ id: 'lint', status: 'pass' })], 'pass'],
    [[check({ id: 'lint', status: 'skipped' })], 'pass'],
    [[check({ id: 'lint', status: 'fail' })], 'fail'],
    [[check({ id: 'lint', status: 'error' })], 'error'],
    [[check({ id: 'lint', status: 'error' }), check({ id: 'test', status: 'fail' })], 'fail'],
  ] as const)('verdict of %j is %s', (checks, verdict) => {
    expect(verdictOf([...checks])).toBe(verdict);
  });
});

describe('buildReport', () => {
  it('produces a report that validates against the schema', () => {
    const r = buildReport({
      toolVersion: '0.0.0',
      profile: 'fast',
      startedAt: new Date('2026-12-08T10:00:00Z'),
      durationMs: 42,
      scope: { mode: 'diff', base: 'abc', files: 2, impactedTests: 0 },
      checks: [
        check({
          id: 'lint',
          status: 'fail',
          findings: [makeFinding({ checkId: 'lint', ruleId: 'r', severity: 'error', message: 'm' })],
        }),
      ],
      seed: 7,
      runId: 'ID',
    });
    expect(r.reportVersion).toBe(REPORT_VERSION);
    expect(r.verdict).toBe('fail');
    expect(r.run).toMatchObject({
      id: 'ID',
      startedAt: '2026-12-08T10:00:00.000Z',
      seed: 7,
      profile: 'fast',
    });
    expect(r.trustScore).toBeNull();
    expect(reportSchema.parse(r)).toEqual(r);
  });

  it('rejects malformed reports', () => {
    expect(reportSchema.safeParse({ reportVersion: '1.0' }).success).toBe(false);
  });
});
