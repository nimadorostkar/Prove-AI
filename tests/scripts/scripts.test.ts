import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatRuleTable } from '../../packages/core/src/index.js';
import { afterAll, describe, expect, it } from 'vitest';
import { cli } from '../../fixtures/build.mjs';
import { generate, REFERENCE, withRuleTable } from '../../scripts/gen-plugin.mjs';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'vvkit-scripts-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('gen-plugin', () => {
  it.each([
    [
      'replaces the table between markers',
      'a\n<!-- rules:start -->\nold\n<!-- rules:end -->\nz',
      'a\n<!-- rules:start -->\nT\n<!-- rules:end -->\nz',
    ],
    [
      'works on an empty table',
      '<!-- rules:start --><!-- rules:end -->',
      '<!-- rules:start -->\nT\n<!-- rules:end -->',
    ],
  ])('%s', (_name, input, want) => {
    expect(withRuleTable(input, 'T')).toBe(want);
  });

  it.each([
    ['no markers', 'text'],
    ['only start', '<!-- rules:start -->'],
    ['reversed', '<!-- rules:end --> <!-- rules:start -->'],
  ])('throws on %s', (_name, input) => {
    expect(() => withRuleTable(input, 'T', 'x.md')).toThrow('x.md: rule table markers missing');
  });

  it('generate writes only when the table changes', () => {
    const f = join(tmp(), 'ref.md');
    writeFileSync(f, '# R\n<!-- rules:start -->\n<!-- rules:end -->\n');
    expect(generate(f, 'T1')).toBe(true);
    expect(readFileSync(f, 'utf8')).toBe('# R\n<!-- rules:start -->\nT1\n<!-- rules:end -->\n');
    expect(generate(f, 'T1')).toBe(false);
  });

  it('the committed reference.md is up to date with the catalog', () => {
    const text = readFileSync(REFERENCE, 'utf8');
    expect(withRuleTable(text, formatRuleTable())).toBe(text);
  });
});

describe('fixtures/build.mjs cli', () => {
  it('prints usage and returns 2 without a case', () => {
    const err: string[] = [];
    expect(
      cli(
        [],
        () => {},
        (s) => err.push(s),
      ),
    ).toBe(2);
    expect(err[0]).toMatch(/^usage:/);
    expect(err[1]).toContain('node/clean');
  });

  it('builds a case into dest and prints its path', () => {
    const dest = join(tmp(), 'fx');
    const out: string[] = [];
    expect(cli(['node/clean', dest], (s) => out.push(s))).toBe(0);
    expect(out).toEqual([dest]);
    expect(existsSync(join(dest, '.git'))).toBe(true);
  });

  it('rejects an unknown case', () => {
    expect(() => cli(['node/nope', join(tmp(), 'x')], () => {})).toThrow('unknown fixture node/nope');
  });
});
