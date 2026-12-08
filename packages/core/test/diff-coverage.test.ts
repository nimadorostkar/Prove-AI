import { describe, expect, it } from 'vitest';
import { computeDiffCoverage } from '../src/checks/diff-coverage.js';
import type { FileCoverage } from '../src/parsers/index.js';

const cov = (entries: Record<string, [number, number][]>) =>
  new Map<string, FileCoverage>(Object.entries(entries).map(([f, ls]) => [f, { lines: new Map(ls) }]));

describe('computeDiffCoverage', () => {
  const cases: {
    name: string;
    hunks: Record<string, [number, number][]>;
    coverage: Record<string, [number, number][]>;
    files: string[];
    percent: number | null;
    covered: number;
    executable: number;
    unknown?: string[];
    findings?: string[];
  }[] = [
    {
      name: 'all changed lines covered',
      hunks: { 'a.ts': [[1, 3]] },
      coverage: {
        'a.ts': [
          [1, 1],
          [2, 4],
          [3, 1],
        ],
      },
      files: ['a.ts'],
      percent: 100,
      covered: 3,
      executable: 3,
    },
    {
      name: 'non-executable changed lines are ignored',
      hunks: { 'a.ts': [[1, 5]] },
      coverage: {
        'a.ts': [
          [2, 1],
          [9, 0],
        ],
      },
      files: ['a.ts'],
      percent: 100,
      covered: 1,
      executable: 1,
    },
    {
      name: 'uncovered lines become one finding per file with ranges',
      hunks: { 'a.ts': [[1, 6]] },
      coverage: {
        'a.ts': [
          [1, 1],
          [2, 0],
          [3, 0],
          [5, 0],
          [6, 2],
        ],
      },
      files: ['a.ts'],
      percent: 40,
      covered: 2,
      executable: 5,
      findings: ['a.ts:2 3 changed lines not executed by any test: L2–3, L5.'],
    },
    {
      name: 'rounds to one decimal across files',
      hunks: { 'a.ts': [[1, 2]], 'b.ts': [[1, 1]] },
      coverage: {
        'a.ts': [
          [1, 1],
          [2, 0],
        ],
        'b.ts': [[1, 0]],
      },
      files: ['b.ts', 'a.ts'],
      percent: 33.3,
      covered: 1,
      executable: 3,
      findings: [
        'a.ts:2 1 changed line not executed by any test: L2.',
        'b.ts:1 1 changed line not executed by any test: L1.',
      ],
    },
    {
      name: 'no executable changed lines → null',
      hunks: { 'types.ts': [[1, 4]] },
      coverage: { 'types.ts': [] },
      files: ['types.ts'],
      percent: null,
      covered: 0,
      executable: 0,
    },
    {
      name: 'files without coverage data are reported as unknown, not counted',
      hunks: { 'a.ts': [[1, 1]], 'x.d.ts': [[1, 1]] },
      coverage: { 'a.ts': [[1, 1]] },
      files: ['a.ts', 'x.d.ts'],
      percent: 100,
      covered: 1,
      executable: 1,
      unknown: ['x.d.ts'],
    },
    {
      name: 'only the given source files count (tests excluded by the caller)',
      hunks: { 'a.ts': [[1, 1]], 'a.test.ts': [[1, 1]] },
      coverage: { 'a.ts': [[1, 0]], 'a.test.ts': [[1, 1]] },
      files: ['a.ts'],
      percent: 0,
      covered: 0,
      executable: 1,
      findings: ['a.ts:1 1 changed line not executed by any test: L1.'],
    },
  ];

  it.each(cases)('$name', (c) => {
    const r = computeDiffCoverage(c.hunks, cov(c.coverage), c.files);
    expect(r.percent).toBe(c.percent);
    expect(r.covered).toBe(c.covered);
    expect(r.executable).toBe(c.executable);
    expect(r.unknown).toEqual(c.unknown ?? []);
    expect(r.findings.map((f) => `${f.location?.file}:${f.location?.startLine} ${f.message}`)).toEqual(
      c.findings ?? [],
    );
    for (const f of r.findings)
      expect(f).toMatchObject({ checkId: 'coverage', ruleId: 'coverage/diff-below', severity: 'warning' });
  });
});
