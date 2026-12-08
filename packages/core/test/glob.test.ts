import { describe, expect, it } from 'vitest';
import { globToRegExp, matchesAny } from '../src/util/glob.js';

describe('globToRegExp', () => {
  it.each([
    ['vvkit.config.yaml', 'vvkit.config.yaml', true],
    ['vvkit.config.yaml', 'sub/vvkit.config.yaml', false],
    ['*.ts', 'a.ts', true],
    ['*.ts', 'src/a.ts', false],
    ['**/*.ts', 'a.ts', true],
    ['**/*.ts', 'src/deep/a.ts', true],
    ['src/**', 'src/a/b.ts', true],
    ['src/**', 'src', false],
    ['src/**/x.ts', 'src/x.ts', true],
    ['src/**/x.ts', 'src/a/b/x.ts', true],
    ['.github/workflows/**', '.github/workflows/ci.yml', true],
    ['**/stryker.conf.*', 'stryker.conf.js', true],
    ['**/stryker.conf.*', 'pkg/stryker.conf.mjs', true],
    ['**/*.generated.*', 'src/api.generated.ts', true],
    ['dist/**', 'packages/dist/x.js', false],
    ['**/*.{test,spec}.ts', 'a/b.spec.ts', true],
    ['**/*.{test,spec}.ts', 'a/b.unit.ts', false],
    ['file?.ts', 'file1.ts', true],
    ['file?.ts', 'file/.ts', false],
    ['[ab].ts', 'a.ts', true],
    ['[!ab].ts', 'a.ts', false],
    ['[!ab].ts', 'c.ts', true],
    ['a.b', 'axb', false],
    ['(x)+.ts', '(x)+.ts', true],
    ['**/__tests__/**', 'src/__tests__/a.ts', true],
    ['**', '.hidden/file', true],
  ])('%s matches %s → %s', (glob, path, expected) => {
    expect(globToRegExp(glob).test(path)).toBe(expected);
  });

  it('matchesAny normalizes backslashes and leading ./', () => {
    expect(matchesAny('src\\a.test.ts', ['**/*.test.ts'])).toBe(true);
    expect(matchesAny('./vvkit.config.yaml', ['vvkit.config.yaml'])).toBe(true);
    expect(matchesAny('x.js', [])).toBe(false);
  });
});
