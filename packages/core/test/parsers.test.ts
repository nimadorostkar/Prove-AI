import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failureLine,
  parseBiomeJson,
  parseEslintJson,
  parseJestJson,
  parseJUnit,
  parseLcov,
  parsePrettierList,
  parseTsc,
  summarizeTests,
  testFindings,
} from '../src/parsers/index.js';
import { decodeEntities, findAll, parseXml } from '../src/util/xml.js';

const golden = (name: string) => readFileSync(join(import.meta.dirname, 'golden', 'node', name), 'utf8');
const ROOT = '/ROOT';

describe('xml', () => {
  it('parses elements, attributes, entities, CDATA and comments', () => {
    const doc = parseXml(
      `<?xml version="1.0"?><!DOCTYPE x><a k="1 &amp; 2" q='s'><!-- c --><b/><b>t &lt;x&gt;</b><c><![CDATA[<raw>]]></c></a>`,
    );
    const a = doc.children[0]!;
    expect(a.attrs).toEqual({ k: '1 & 2', q: 's' });
    expect(findAll(doc, 'b').map((b) => b.text)).toEqual(['', 't <x>']);
    expect(findAll(doc, 'c')[0]!.text).toBe('<raw>');
  });

  it('handles > inside attribute values', () => {
    expect(parseXml('<a m="x > y"/>').children[0]!.attrs.m).toBe('x > y');
  });

  it.each(['<a><b></a>', '<a>', '</a>'])('rejects unbalanced XML %s', (x) => {
    expect(() => parseXml(x)).toThrow(/XML/);
  });

  it('decodes numeric entities', () => expect(decodeEntities('&#65;&#x42;&bogus;')).toBe('AB&bogus;'));
});

describe('JUnit (vitest golden)', () => {
  const cases = parseJUnit(golden('vitest-junit.xml'), ROOT);

  it('reads every test case with status and file', () => {
    expect(cases.map((c) => [c.file, c.name, c.status])).toEqual([
      ['src/math.test.js', 'math > adds', 'passed'],
      ['src/math.test.js', 'math > fails on purpose', 'failed'],
      ['src/math.test.js', 'math > skipped one', 'skipped'],
      ['src/math.test.js', 'math > clamps low', 'passed'],
    ]);
    expect(summarizeTests(cases)).toEqual({ passed: 2, failed: 1, skipped: 1, total: 4 });
  });

  it('turns failures into findings located at the failing line', () => {
    const [f] = testFindings(cases, ROOT);
    expect(f).toMatchObject({
      checkId: 'test',
      ruleId: 'test/failed',
      severity: 'error',
      message: 'Test failed: "math > fails on purpose" — expected 4 to be 5 // Object.is equality',
      location: { file: 'src/math.test.js', startLine: 5 },
    });
    expect(f!.fixHint).toMatch(/Fix the implementation/);
  });

  it('treats <error> as a failure and ignores non-path classnames', () => {
    const c = parseJUnit(
      '<testsuite><testcase classname="Suite" name="x"><error message="boom"/></testcase></testsuite>',
    );
    expect(c).toEqual([{ name: 'x', status: 'error', message: 'boom' }]);
    expect(summarizeTests(c).failed).toBe(1);
  });
});

describe('jest JSON (golden)', () => {
  const cases = parseJestJson(golden('jest.json'), ROOT);

  it('reads assertion results', () => {
    expect(cases.map((c) => [c.file, c.name, c.status])).toEqual([
      ['jt/math.test.cjs', 'math adds', 'passed'],
      ['jt/math.test.cjs', 'math fails on purpose', 'failed'],
      ['jt/math.test.cjs', 'math skipped one', 'skipped'],
    ]);
  });

  it('locates failures from the stack trace', () => {
    expect(testFindings(cases, ROOT)[0]!.location).toEqual({ file: 'jt/math.test.cjs', startLine: 4 });
  });

  it('reports a suite that failed to run', () => {
    const c = parseJestJson(
      JSON.stringify({
        testResults: [
          { name: '/ROOT/a.test.js', status: 'failed', message: 'SyntaxError', assertionResults: [] },
        ],
      }),
      ROOT,
    );
    expect(c).toEqual([
      { file: 'a.test.js', name: '(test file failed to run)', status: 'error', details: 'SyntaxError' },
    ]);
  });

  it.each([
    ['    at x (/ROOT/a.test.ts:12:5)', 'a.test.ts', 12],
    ['❯ src/a.test.ts:7:3', 'src/a.test.ts', 7],
    ['no location', 'a.ts', undefined],
  ])('failureLine(%j)', (details, file, line) => expect(failureLine(details, file)).toBe(line));
});

describe('lcov (vitest golden)', () => {
  it('maps executable lines to hit counts', () => {
    const cov = parseLcov(golden('lcov.info'), ROOT);
    expect([...cov.keys()]).toEqual(['src/math.js']);
    expect([...cov.get('src/math.js')!.lines]).toEqual([
      [1, 2],
      [3, 1],
      [4, 0],
      [5, 0],
    ]);
  });

  it('merges duplicate records for the same file (max hits)', () => {
    const cov = parseLcov('SF:a.js\nDA:1,0\nend_of_record\nSF:a.js\nDA:1,3\nend_of_record\n', ROOT);
    expect(cov.get('a.js')!.lines.get(1)).toBe(3);
  });
});

describe('eslint JSON (golden)', () => {
  it('maps messages to findings', () => {
    expect(parseEslintJson(golden('eslint.json'), ROOT)).toMatchObject([
      {
        checkId: 'lint',
        ruleId: 'eslint/no-unused-vars',
        severity: 'error',
        message: "'unused' is assigned a value but never used.",
        location: { file: 'src/lint.js', startLine: 1, startCol: 7, endLine: 1 },
      },
    ]);
  });

  it('maps warnings and fatal parse errors', () => {
    const f = parseEslintJson(
      JSON.stringify([
        {
          filePath: '/ROOT/a.js',
          messages: [{ ruleId: null, fatal: true, severity: 2, message: 'Parsing error', line: 3 }],
        },
        {
          filePath: '/ROOT/b.js',
          messages: [{ ruleId: 'no-console', severity: 1, message: 'Unexpected console', line: 1 }],
        },
      ]),
      ROOT,
    );
    expect(f.map((x) => [x.ruleId, x.severity])).toEqual([
      ['eslint/parse-error', 'error'],
      ['eslint/no-console', 'warning'],
    ]);
  });
});

describe('biome JSON (golden)', () => {
  it('lint diagnostics', () => {
    expect(parseBiomeJson(golden('biome-lint.json'), ROOT, 'lint')).toMatchObject([
      {
        ruleId: 'biome/lint/correctness/noUnusedVariables',
        severity: 'warning',
        location: { file: 'src/lint.js', startLine: 1 },
      },
    ]);
  });

  it('format diagnostics', () => {
    expect(parseBiomeJson(golden('biome-format.json'), ROOT, 'format')).toMatchObject([
      { checkId: 'format', ruleId: 'format/unformatted', location: { file: 'src/ugly.js' } },
    ]);
  });
});

describe('prettier --list-different (golden)', () => {
  it('one finding per listed file', () => {
    expect(parsePrettierList(golden('prettier.txt'), ROOT).map((f) => [f.ruleId, f.location?.file])).toEqual([
      ['format/unformatted', 'src/ugly.js'],
      ['format/unformatted', 'src/math.js'],
    ]);
  });

  it('ignores prettier warnings and blank lines', () => {
    expect(parsePrettierList('[warn] something odd\n\n', ROOT)).toEqual([]);
  });
});

describe('tsc (golden)', () => {
  it('parses diagnostics with locations and flags hallucination codes', () => {
    const [f] = parseTsc(golden('tsc.txt'), ROOT);
    expect(f).toMatchObject({
      checkId: 'typecheck',
      ruleId: 'tsc/TS2551',
      severity: 'error',
      message: "Property 'discountRate' does not exist on type 'Order'. Did you mean 'discount'?",
      location: { file: 'src/total.ts', startLine: 3, startCol: 18 },
    });
    expect(f!.fixHint).toMatch(/Do not invent fields/);
  });

  it('joins continuation lines, resolves paths against the tsc cwd, and keeps global errors', () => {
    const out = parseTsc(
      "src/a.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.\n  Details here.\nerror TS5023: Unknown compiler option 'foo'.\n",
      '/ROOT',
      '/ROOT/packages/x',
    );
    expect(out.map((f) => [f.ruleId, f.location?.file, f.message])).toEqual([
      [
        'tsc/TS2322',
        'packages/x/src/a.ts',
        "Type 'string' is not assignable to type 'number'. Details here.",
      ],
      ['tsc/TS5023', undefined, "Unknown compiler option 'foo'."],
    ]);
  });
});
