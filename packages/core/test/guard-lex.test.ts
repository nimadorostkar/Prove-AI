import { describe, expect, it } from 'vitest';
import { entropy, firstString, freshState, isTestFile, langOf, lexLine } from '../src/ai-guards/lex.js';

describe('langOf / isTestFile', () => {
  it.each([
    ['a.ts', 'js'],
    ['a.TSX', 'js'],
    ['a.mjs', 'js'],
    ['a.py', 'py'],
    ['a.go', 'go'],
    ['a.md', null],
    ['Makefile', null],
  ])('langOf(%s) = %s', (p, l) => expect(langOf(p)).toBe(l));

  it.each([
    ['src/a.test.ts', true],
    ['src/a.spec.js', true],
    ['src/__tests__/a.ts', true],
    ['test/helpers.ts', true],
    ['packages/x/test/a.ts', true],
    ['src/latest.ts', false],
    ['tests/test_a.py', true],
    ['pkg/a_test.py', true],
    ['conftest.py', true],
    ['src/a.py', false],
    ['x/a_test.go', true],
    ['x/a.go', false],
    ['README.md', false],
  ])('isTestFile(%s) = %s', (p, t) => expect(isTestFile(p)).toBe(t));

  it('honors configured test patterns', () => {
    expect(isTestFile('src/a.check.ts', { node: ['**/*.check.ts'] })).toBe(true);
    expect(isTestFile('src/a.test.ts', { node: ['**/*.check.ts'] })).toBe(false);
  });
});

describe('lexLine', () => {
  const lex = (lines: string[], lang: 'js' | 'py' | 'go') => {
    const st = freshState();
    return lines.map((l) => lexLine(l, lang, st));
  };

  it.each([
    ['const a = "x // y"; // real', 'const a = ""; ', ' real'],
    ["it.skip('name', () => {})", "it.skip('', () => {})", ''],
    ['a /* c */ b', 'a  b', ' c '],
    ['s = "esc \\" still"', 's = ""', ''],
  ])('js: %j → code %j comment %j', (line, code, comment) => {
    expect(lex([line], 'js')[0]).toEqual({ code, comment });
  });

  it('tracks block comments and template literals across lines', () => {
    const r = lex(['x /* start', 'still comment', 'end */ y', 'const t = `a', 'b ${c}', 'd`; z'], 'js');
    expect(r.map((l) => l.code)).toEqual(['x ', '', ' y', 'const t = `', '', '`; z']);
    expect(r[1]!.comment).toBe('still comment');
  });

  it('python: # comments, quotes and triple-quoted strings', () => {
    const r = lex(['x = "a # b"  # noqa', 'doc = """', 'pass # not code', '"""', 'pass'], 'py');
    expect(r[0]).toEqual({ code: 'x = ""  ', comment: ' noqa' });
    expect(r[2]!.code).toBe('');
    expect(r[4]!.code).toBe('pass');
  });

  it('go: rune literals and raw strings', () => {
    const r = lex(["c := '\"' // q", 'r := `raw // not comment`'], 'go');
    expect(r[0]).toEqual({ code: "c := '' ", comment: ' q' });
    expect(r[1]!.comment).toBe('');
  });
});

describe('helpers', () => {
  it('firstString extracts the first literal', () => {
    expect(firstString(`it.skip("applies bulk discount", () => {})`)).toBe('applies bulk discount');
    expect(firstString('no strings')).toBeUndefined();
  });

  it('entropy is low for repetitive and high for random strings', () => {
    expect(entropy('')).toBe(0);
    expect(entropy('aaaaaaaa')).toBe(0);
    expect(entropy('aB3$kL9@pQ2!zX7&')).toBeGreaterThan(3.9);
  });
});
