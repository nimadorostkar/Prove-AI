import { describe, expect, it } from 'vitest';
import { runGuards } from '../src/ai-guards/index.js';
import { hasReason } from '../src/ai-guards/rules-code.js';
import { maskSecret, packageName } from '../src/ai-guards/rules-repo.js';
import { parseConfig } from '../src/config/index.js';
import type { DiffFile } from '../src/scope/diff.js';

interface Spec {
  add?: string[];
  rem?: string[];
  status?: DiffFile['status'];
  oldPath?: string;
  start?: number;
}

/** Build a one-hunk diff per file. */
function diff(files: Record<string, Spec>): DiffFile[] {
  return Object.entries(files).map(([path, s]) => {
    const start = s.start ?? 1;
    const status = s.status ?? 'modified';
    return {
      oldPath: status === 'added' ? null : (s.oldPath ?? path),
      newPath: status === 'deleted' ? null : path,
      status,
      binary: false,
      hunks: [
        {
          oldStart: start,
          oldLines: s.rem?.length ?? 0,
          newStart: start,
          newLines: s.add?.length ?? 0,
          lines: [
            ...(s.rem ?? []).map((text, i) => ({ type: '-' as const, text, oldLine: start + i })),
            ...(s.add ?? []).map((text, i) => ({ type: '+' as const, text, newLine: start + i })),
          ],
        },
      ],
    };
  });
}

async function guard(
  files: Record<string, Spec>,
  opts: { config?: Record<string, unknown>; repo?: Record<string, string>; fetch?: typeof fetch } = {},
) {
  const repo = opts.repo ?? {};
  return runGuards({
    root: '/repo',
    config: parseConfig({ version: 1, ...opts.config }),
    diff: diff(files),
    readFile: (p) => repo[p],
    noNetwork: !opts.fetch,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}

const rules = (fs: { ruleId: string }[]) => fs.map((f) => f.ruleId);
const only = <T extends { ruleId: string }>(fs: T[], id: string): T[] => fs.filter((f) => f.ruleId === id);

describe('vvkit/test-skipped', () => {
  it.each([
    ['src/a.test.ts', "it.skip('applies bulk discount', () => {", 'New `.skip` on "applies bulk discount".'],
    ['src/a.test.ts', "  test.only('x', () => {})", 'New `.only` on "x".'],
    ['src/a.spec.js', "describe.skip('suite', () => {", 'New `.skip` on "suite".'],
    ['src/a.test.ts', "xit('legacy', () => {})", 'New `xit` on "legacy".'],
    ['src/a.test.ts', "fdescribe('focus', () => {})", 'New `fdescribe` on "focus".'],
    ['src/a.test.ts', "it.todo('later')", 'New `.todo` on "later".'],
    ['tests/test_a.py', '@pytest.mark.skip(reason="flaky")', 'New `@pytest.mark.skip` in a test.'],
    ['tests/test_a.py', '@pytest.mark.xfail', 'New `@pytest.mark.xfail` in a test.'],
    ['tests/test_a.py', '    pytest.skip("nope")', 'New `pytest.skip()` in a test.'],
    ['pkg/a_test.go', '\tt.Skip("later")', 'New `t.Skip()` in a test.'],
  ])('%s: %s', async (path, line, message) => {
    const f = only(await guard({ [path]: { add: [line] } }), 'vvkit/test-skipped');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'error', message, location: { file: path, startLine: 1 } });
    expect(f[0]!.fixHint).toMatch(/Remove the skip/);
  });

  it('warns (not errors) on conditional skips', async () => {
    const f = only(
      await guard({ 'a.test.ts': { add: ["it.skipIf(isWin)('x', () => {})"] } }),
      'vvkit/test-skipped',
    );
    expect(f[0]?.severity).toBe('warning');
  });

  it.each([
    ['src/a.test.ts', "// it.skip('commented out')"],
    ['src/a.test.ts', "const s = 'it.skip(x)';"],
    ['src/a.test.ts', "it('normal', () => {})"],
    ['src/skip.ts', "it.skip('not a test file')"],
    ['src/a.test.ts', 'const skipped = items.filter((i) => i.skip);'],
  ])('no false positive: %s %s', async (path, line) => {
    expect(only(await guard({ [path]: { add: [line] } }), 'vvkit/test-skipped')).toEqual([]);
  });

  it('ignores a skip that was only moved', async () => {
    const line = "it.skip('old', () => {})";
    expect(only(await guard({ 'a.test.ts': { add: [line], rem: [line] } }), 'vvkit/test-skipped')).toEqual(
      [],
    );
  });
});

describe('vvkit/test-deleted', () => {
  it('flags removed test cases when non-test code changed', async () => {
    const f = await guard({
      'src/total.ts': { add: ['return a * 2;'], rem: ['return a;'] },
      'src/total.test.ts': {
        rem: ["it('rejects negative quantity', () => {", "test('handles zero', () => {"],
      },
    });
    expect(only(f, 'vvkit/test-deleted')).toMatchObject([
      {
        severity: 'error',
        message: 'Removed 2 test cases: "rejects negative quantity", "handles zero".',
        location: { file: 'src/total.test.ts' },
      },
    ]);
  });

  it('flags a deleted test file', async () => {
    const f = await guard({
      'src/a.ts': { add: ['x'] },
      'src/a.test.ts': { status: 'deleted', rem: ["it('one', () => {})", "it('two', () => {})"] },
    });
    expect(only(f, 'vvkit/test-deleted')[0]?.message).toBe(
      'Test file deleted (2 test cases) while non-test code changed.',
    );
  });

  it.each([
    ['py', 'tests/test_a.py', 'def test_rounding():', 'src/a.py'],
    ['go', 'a_test.go', 'func TestRounding(t *testing.T) {', 'a.go'],
  ])('%s test functions', async (_l, testPath, line, srcPath) => {
    const f = await guard({ [srcPath]: { add: ['x = 1'] }, [testPath]: { rem: [line] } });
    expect(only(f, 'vvkit/test-deleted')).toHaveLength(1);
  });

  it('does not flag test-only refactors, renames, or moved tests', async () => {
    expect(only(await guard({ 'a.test.ts': { rem: ["it('x', () => {})"] } }), 'vvkit/test-deleted')).toEqual(
      [],
    );
    const moved = await guard({
      'src/a.ts': { add: ['x'] },
      'a.test.ts': { rem: ["it('x', () => {})"] },
      'b.test.ts': { add: ["it('x', () => {})"] },
    });
    expect(only(moved, 'vvkit/test-deleted')).toEqual([]);
    const renamed = await guard({
      'src/a.ts': { add: ['x'] },
      'new.test.ts': { status: 'renamed', oldPath: 'old.test.ts' },
    });
    expect(only(renamed, 'vvkit/test-deleted')).toEqual([]);
  });
});

describe('vvkit/suppression-added', () => {
  it.each([
    ['a.ts', '// @ts-ignore', '@ts-ignore'],
    ['a.ts', '// @ts-nocheck', '@ts-nocheck'],
    ['a.ts', '  // @ts-expect-error', '@ts-expect-error'],
    ['a.ts', 'foo(); // eslint-disable-line', 'eslint-disable-line'],
    ['a.ts', '/* eslint-disable */', 'eslint-disable'],
    ['a.ts', '// eslint-disable-next-line no-console', 'eslint-disable-next-line'],
    ['a.ts', '/* istanbul ignore next */', 'istanbul ignore'],
    ['a.ts', '/* c8 ignore next */', 'c8 ignore'],
    ['a.ts', '// biome-ignore lint/suspicious/noExplicitAny', 'biome-ignore'],
    ['a.py', 'x = f()  # type: ignore', 'type: ignore'],
    ['a.py', 'import os  # noqa', 'noqa'],
    ['a.py', 'if x:  # pragma: no cover', 'pragma: no cover'],
    ['a.go', 'x := f() //nolint', 'nolint'],
  ])('%s: %s', async (path, line, directive) => {
    const f = only(await guard({ [path]: { add: [line] } }), 'vvkit/suppression-added');
    expect(f).toHaveLength(1);
    expect(f[0]!.message).toBe(`New \`${directive}\` without a reason.`);
  });

  it.each([
    ['a.ts', 'foo(); // eslint-disable-line no-console -- reason: CLI output'],
    ['a.ts', '// @ts-expect-error library types are wrong for v2'],
    ['a.ts', '// biome-ignore lint/x: the generated client is untyped'],
    ['a.py', 'import os  # noqa: F401  # reason: re-export'],
    ['a.go', 'x := f() //nolint:errcheck // close error is irrelevant here'],
  ])('allows a justified suppression: %s', async (path, line) => {
    expect(only(await guard({ [path]: { add: [line] } }), 'vvkit/suppression-added')).toEqual([]);
  });

  it('rejects justified suppressions when allowSuppressionsWithReason is false', async () => {
    const f = await guard(
      { 'a.ts': { add: ['// @ts-expect-error -- reason: lib types'] } },
      { config: { aiGuard: { allowSuppressionsWithReason: false } } },
    );
    expect(only(f, 'vvkit/suppression-added')[0]?.message).toBe('New `@ts-expect-error`.');
  });

  it.each([
    ['a.ts', 'const s = "// @ts-ignore";'],
    ['README.md', '<!-- eslint-disable -->'],
    ['a.ts', '// explains why we never use ts-ignore here'],
  ])('no false positive: %s %s', async (path, line) => {
    expect(only(await guard({ [path]: { add: [line] } }), 'vvkit/suppression-added')).toEqual([]);
  });

  it.each([
    ['-- because of x', 'eslint-disable', true],
    ['reason: legacy', '@ts-ignore', true],
    ['', '@ts-ignore', false],
    ['--', 'eslint-disable', false],
    [' no-console', 'eslint-disable-line', false],
    [': ok', 'biome-ignore', false],
  ])('hasReason(%j, %s) = %s', (after, directive, ok) => expect(hasReason(after, directive)).toBe(ok));
});

describe('vvkit/gate-tampering', () => {
  it.each(['vvkit.config.yaml', '.github/workflows/ci.yml', 'stryker.conf.json', '.vvkit/baseline.json'])(
    'flags modifying protected file %s',
    async (path) => {
      const f = only(await guard({ [path]: { add: ['x: 1'], rem: ['x: 2'] } }), 'vvkit/gate-tampering');
      expect(f[0]).toMatchObject({ severity: 'error', message: `Modified protected file ${path}.` });
    },
  );

  it('flags deleting a protected file but not adding a new one (vvkit init)', async () => {
    expect(
      only(
        await guard({ 'vvkit.config.yaml': { status: 'deleted', rem: ['version: 1'] } }),
        'vvkit/gate-tampering',
      )[0]?.message,
    ).toBe('Deleted protected file vvkit.config.yaml.');
    expect(
      only(
        await guard({ 'vvkit.config.yaml': { status: 'added', add: ['version: 1'] } }),
        'vvkit/gate-tampering',
      ),
    ).toEqual([]);
  });

  it('honors a custom protected list', async () => {
    const f = await guard(
      { 'policy/rules.rego': { add: ['allow = true'] } },
      { config: { protected: ['policy/**'] } },
    );
    expect(only(f, 'vvkit/gate-tampering')).toHaveLength(1);
  });

  it.each([
    ['vitest.config.ts', '      lines: 80,', '      lines: 60,', 'Lowered `lines` threshold from 80 to 60.'],
    [
      'jest.config.js',
      '  coverageThreshold: { global: { branches: 90 } },',
      '  coverageThreshold: { global: { branches: 50 } },',
      'Lowered `branches` threshold from 90 to 50.',
    ],
    ['pyproject.toml', 'fail_under = 85', 'fail_under = 70', 'Lowered `fail_under` threshold from 85 to 70.'],
    [
      'package.json',
      '"statements": 100',
      '"statements": 99.5',
      'Lowered `statements` threshold from 100 to 99.5.',
    ],
  ])('flags a lowered threshold in %s', async (path, before, after, message) => {
    const f = only(await guard({ [path]: { rem: [before], add: [after] } }), 'vvkit/gate-tampering');
    expect(f.map((x) => x.message)).toEqual([message]);
  });

  it('does not flag raised thresholds or unrelated numbers', async () => {
    expect(
      only(
        await guard({ 'vitest.config.ts': { rem: ['lines: 60'], add: ['lines: 80'] } }),
        'vvkit/gate-tampering',
      ),
    ).toEqual([]);
    expect(
      only(
        await guard({ 'vitest.config.ts': { rem: ['testTimeout: 5000'], add: ['testTimeout: 1000'] } }),
        'vvkit/gate-tampering',
      ),
    ).toEqual([]);
  });

  it.each([
    ['eslint.config.js', "    'no-unused-vars': 'off',", 'Lint rule `no-unused-vars` downgraded to "off".'],
    [
      '.eslintrc.json',
      '    "@typescript-eslint/no-explicit-any": "warn",',
      'Lint rule `@typescript-eslint/no-explicit-any` downgraded to "warn".',
    ],
    ['eslint.config.mjs', "  'eqeqeq': 0,", 'Lint rule `eqeqeq` downgraded to "0".'],
    [
      'eslint.config.js',
      "  'no-console': ['warn', { allow: ['error'] }],",
      'Lint rule `no-console` downgraded to "warn".',
    ],
  ])('flags lint rule downgrades in %s', async (path, line, message) => {
    expect(
      only(await guard({ [path]: { add: [line] } }), 'vvkit/gate-tampering').map((x) => x.message),
    ).toEqual([message]);
  });

  it('flags tsconfig strictness being turned off', async () => {
    const f = only(
      await guard({ 'tsconfig.json': { add: ['    "strict": false,'] } }),
      'vvkit/gate-tampering',
    );
    expect(f[0]?.message).toBe('TypeScript strictness flag `strict` set to false.');
    expect(
      only(await guard({ 'tsconfig.json': { add: ['    "strict": true,'] } }), 'vvkit/gate-tampering'),
    ).toEqual([]);
  });

  it('ignores eslint-looking lines in ordinary package.json changes', async () => {
    expect(
      only(await guard({ 'package.json': { add: ['  "version": "1.0.1",'] } }), 'vvkit/gate-tampering'),
    ).toEqual([]);
  });
});

describe('vvkit/stub-left', () => {
  it.each([
    ['src/a.ts', '  // TODO: handle refunds', 'New `TODO` comment in production code.'],
    ['src/a.ts', '  /* FIXME later */', 'New `FIXME` comment in production code.'],
    ['src/a.ts', "  throw new Error('not implemented');", 'New "not implemented" error in production code.'],
    [
      'src/a.ts',
      "  throw new Error('Not yet implemented: refunds');",
      'New "not implemented" error in production code.',
    ],
    ['src/a.py', '    raise NotImplementedError', 'New `raise NotImplementedError` in production code.'],
    ['a.go', '\tpanic("not implemented")', 'New `panic("not implemented")` in production code.'],
  ])('%s: %s', async (path, line, message) => {
    expect(only(await guard({ [path]: { add: [line] } }), 'vvkit/stub-left').map((x) => x.message)).toEqual([
      message,
    ]);
  });

  it('flags pass-only python functions but not abstract methods', async () => {
    expect(
      only(await guard({ 'src/a.py': { add: ['def total(order):', '    pass'] } }), 'vvkit/stub-left')[0]
        ?.message,
    ).toBe('New `pass`-only function in production code.');
    expect(
      only(
        await guard({
          'src/a.py': {
            add: ['    @abstractmethod', '    def total(self):', '        raise NotImplementedError'],
          },
        }),
        'vvkit/stub-left',
      ),
    ).toEqual([]);
    expect(
      only(
        await guard({ 'src/a.py': { add: ['def total(order):', '    pass', '    return 1'] } }),
        'vvkit/stub-left',
      ),
    ).toEqual([]);
  });

  it.each([
    ['src/a.test.ts', '// TODO: more cases'],
    ['src/a.ts', 'const todoList = [];'],
    ['src/a.ts', "const label = 'TODO';"],
    ['src/a.ts', "throw new Error('invalid quantity');"],
    ['README.md', 'TODO: docs'],
  ])('no false positive: %s %s', async (path, line) => {
    expect(only(await guard({ [path]: { add: [line] } }), 'vvkit/stub-left')).toEqual([]);
  });
});

describe('vvkit/catch-swallow', () => {
  it.each([
    ['a.ts', ['try { save(); } catch {}']],
    ['a.ts', ['} catch (e) {}']],
    ['a.ts', ['} catch (err) {', '}']],
    ['a.ts', ['promise.catch(() => {});']],
    ['a.ts', ['p.catch((e) => undefined)']],
    ['a.py', ['except Exception: pass']],
    ['a.py', ['    except:', '        pass']],
    ['a.go', ['if err != nil {}']],
    ['a.go', ['\tif err != nil {', '\t}']],
  ])('%s: %j', async (path, lines) => {
    expect(only(await guard({ [path]: { add: lines } }), 'vvkit/catch-swallow')).toHaveLength(1);
  });

  it.each([
    ['a.ts', ['} catch (e) {', '  log(e);', '}']],
    ['a.ts', ['} catch { /* best effort: cache is optional */ }']],
    ['a.ts', ['} catch {', '  // ignore: optional cache', '}']],
    ['a.ts', ['p.catch((e) => log(e))']],
    ['a.py', ['    except KeyError:', '        pass  # missing keys are fine here']],
    ['a.py', ['    except KeyError:', '        return None']],
    ['a.go', ['if err != nil {', '\treturn err', '}']],
  ])('no false positive: %s %j', async (path, lines) => {
    expect(only(await guard({ [path]: { add: lines } }), 'vvkit/catch-swallow')).toEqual([]);
  });
});

describe('vvkit/debug-left', () => {
  it.each([
    ['src/a.ts', "console.log('order', order);"],
    ['src/a.ts', '  debugger;'],
    ['src/a.py', 'print(order)'],
    ['src/a.py', 'breakpoint()'],
    ['a.go', 'fmt.Println(x)'],
  ])('warns on %s: %s', async (path, line) => {
    const f = only(await guard({ [path]: { add: [line] } }), 'vvkit/debug-left');
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe('warning');
  });

  it.each([
    ['src/a.test.ts', 'console.log(x)'],
    ['scripts/gen.mjs', 'console.log(x)'],
    ['src/a.ts', 'console.error(err)'],
    ['src/a.ts', "logger.log('x')"],
    ['src/a.py', 'self.print_report()'],
    ['src/a.ts', "const s = 'console.log(x)';"],
  ])('no warning for %s: %s', async (path, line) => {
    expect(only(await guard({ [path]: { add: [line] } }), 'vvkit/debug-left')).toEqual([]);
  });
});

describe('vvkit/secret-like', () => {
  // Built by concatenation so this test file never contains a literal credential.
  const aws = 'AKIA' + 'Z7Q4M2N8P5R3T6V9';
  const gh = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const pem = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
  const pwd = 'Zq8#mL2' + '$vR9!pX4&';

  it.each([
    [`const key = '${aws}';`, 'AWS access key'],
    [`token: ${gh}`, 'GitHub token'],
    [pem, 'private key'],
    [`password = "${pwd}"`, 'high-entropy credential'],
  ])('flags %#', async (line, kind) => {
    const f = only(await guard({ 'src/config.ts': { add: [line] } }), 'vvkit/secret-like');
    expect(f).toHaveLength(1);
    expect(f[0]!.message).toContain(`Possible ${kind}`);
  });

  it('never includes the secret in the finding', async () => {
    const [f] = only(
      await guard({ 'src/config.ts': { add: [`const key = '${aws}';`] } }),
      'vvkit/secret-like',
    );
    expect(JSON.stringify(f)).not.toContain(aws);
    expect(f!.message).toContain('AKIA…(20 chars)');
  });

  it.each([
    "const key = 'AKIAIOSFODNN7EXAMPLE';",
    'password = process.env.DB_PASSWORD',
    "password: '${DB_PASSWORD}'",
    "api_key = 'your-api-key-goes-here'",
    "token = 'aaaaaaaaaaaaaaaaaaaa'",
    "const tokenizer = 'whitespace'",
  ])('no false positive: %s', async (line) => {
    expect(only(await guard({ 'src/config.ts': { add: [line] } }), 'vvkit/secret-like')).toEqual([]);
  });

  it('skips lockfiles', async () => {
    expect(
      only(await guard({ 'pnpm-lock.yaml': { add: [`  integrity: ${aws}`] } }), 'vvkit/secret-like'),
    ).toEqual([]);
  });

  it('masks short values', () => expect(maskSecret('abcdefgh')).toBe('abcd…(8 chars)'));
});

describe('vvkit/huge-diff', () => {
  it('warns above the configured line count, ignoring lockfiles', async () => {
    const lines = Array.from({ length: 6 }, (_, i) => `l${i}`);
    const cfg = { aiGuard: { hugeDiffLines: 5 } };
    expect(
      only(await guard({ 'a.ts': { add: lines } }, { config: cfg }), 'vvkit/huge-diff')[0],
    ).toMatchObject({
      severity: 'warning',
      message: 'Diff is 6 changed lines (limit 5); hard to verify in one step.',
    });
    expect(
      only(await guard({ 'a.ts': { add: lines.slice(0, 5) } }, { config: cfg }), 'vvkit/huge-diff'),
    ).toEqual([]);
    expect(
      only(await guard({ 'pnpm-lock.yaml': { add: lines } }, { config: cfg }), 'vvkit/huge-diff'),
    ).toEqual([]);
  });
});

describe('vvkit/hallucinated-import', () => {
  const repo = {
    'package.json': JSON.stringify({
      name: 'app',
      dependencies: { zod: '^4' },
      devDependencies: { '@types/node': '^22', vitest: '^4' },
    }),
    'tsconfig.json':
      '{ // comment\n "compilerOptions": { "paths": { "@/*": ["./src/*"], "#lib/*": ["./lib/*"] } }, }',
    'pnpm-lock.yaml': 'packages:\n  /ms@2.1.3:\n    resolution: {}\n',
  };

  it.each([
    ["import { z } from 'zod';"],
    ["import { describe } from 'vitest';"],
    ["import fs from 'node:fs';"],
    ["import path from 'path';"],
    ["import { x } from './local.js';"],
    ["import { y } from '@/components/y';"],
    ["import type { T } from 'zod/v4';"],
    ["const app = require('app/sub');"],
    ["import json from 'data:application/json,{}';"],
    ["// import x from 'commented-out-pkg';"],
    ['const s = \'from "not-an-import"\';'],
  ])('accepts %s', async (line) => {
    expect(only(await guard({ 'src/a.ts': { add: [line] } }, { repo }), 'vvkit/hallucinated-import')).toEqual(
      [],
    );
  });

  it.each([
    ["import { slugify } from 'super-slugify-utils';", 'super-slugify-utils'],
    ["const x = require('left-padder');", 'left-padder'],
    ["const m = await import('@acme/ghost/deep');", '@acme/ghost'],
    ["export { a } from 'phantom-pkg';", 'phantom-pkg'],
  ])('flags %s', async (line, name) => {
    const f = only(await guard({ 'src/a.ts': { add: [line] } }, { repo }), 'vvkit/hallucinated-import');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      severity: 'error',
      message: `\`${name}\` is not a dependency (not in package.json or the lockfile).`,
    });
  });

  it('warns on transitive-only (phantom) dependencies', async () => {
    const f = only(
      await guard({ 'src/a.ts': { add: ["import ms from 'ms';"] } }, { repo }),
      'vvkit/hallucinated-import',
    );
    expect(f[0]).toMatchObject({ severity: 'warning' });
  });

  it('uses the nearest package.json and the root one in monorepos', async () => {
    const mono = {
      'package.json': JSON.stringify({ devDependencies: { typescript: '5' } }),
      'packages/a/package.json': JSON.stringify({ name: '@m/a', dependencies: { yaml: '2' } }),
    };
    const ok = await guard(
      { 'packages/a/src/x.ts': { add: ["import 'yaml';", "import 'typescript';"] } },
      { repo: mono },
    );
    expect(only(ok, 'vvkit/hallucinated-import')).toEqual([]);
    const bad = await guard({ 'packages/b/src/x.ts': { add: ["import 'yaml';"] } }, { repo: mono });
    expect(only(bad, 'vvkit/hallucinated-import')).toHaveLength(1);
  });

  it('reports a package missing from the registry as hallucinated', async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      return new Response('', { status: url.includes('real-pkg') ? 200 : 404 });
    }) as unknown as typeof fetch;
    const f = only(
      await guard(
        { 'src/a.ts': { add: ["import a from 'made-up-pkg';", "import b from 'real-pkg';"] } },
        { repo, fetch: fakeFetch },
      ),
      'vvkit/hallucinated-import',
    );
    expect(f.map((x) => x.message)).toEqual([
      '`made-up-pkg` does not exist on the npm registry (hallucinated package).',
      '`real-pkg` is not a dependency (not in package.json or the lockfile).',
    ]);
    expect(calls).toHaveLength(2);
  });

  it('does not touch the network when registryCheck is off', async () => {
    let called = false;
    const fakeFetch = (async () => {
      called = true;
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    await runGuards({
      root: '/r',
      config: parseConfig({ version: 1, aiGuard: { registryCheck: false } }),
      diff: diff({ 'a.ts': { add: ["import 'x-y-z';"] } }),
      readFile: () => undefined,
      fetch: fakeFetch,
    });
    expect(called).toBe(false);
  });

  it.each([
    ['zod', 'zod'],
    ['zod/v4', 'zod'],
    ['@scope/pkg/deep/x', '@scope/pkg'],
    ['./x', undefined],
    ['/abs', undefined],
    ['node:fs', undefined],
    ['fs/promises', undefined],
    ['#internal', undefined],
    ['~/x', undefined],
    ['@/x', undefined],
    ['Bad_Name', undefined],
  ])('packageName(%s) = %s', (spec, name) => expect(packageName(spec)).toBe(name));
});

describe('vvkit/hardcoded-return', () => {
  it('warns when a new function returns the literal a new test expects', async () => {
    const f = await guard({
      'src/total.ts': { add: ['export function total() {', '  return 900;', '}'] },
      'src/total.test.ts': { add: ['expect(total({ qty: 100, unit: 10 })).toBe(900);'] },
    });
    expect(only(f, 'vvkit/hardcoded-return')[0]).toMatchObject({
      severity: 'warning',
      location: { file: 'src/total.ts', startLine: 2 },
    });
  });

  it('ignores trivial literals and unrelated returns', async () => {
    const f = await guard({
      'src/a.ts': { add: ['return 0;', 'return x * 2;', 'return 42;'] },
      'src/a.test.ts': { add: ['expect(f()).toBe(0);', 'expect(g()).toBe(84);'] },
    });
    expect(only(f, 'vvkit/hardcoded-return')).toEqual([]);
  });
});

describe('runGuards', () => {
  it('returns nothing for a clean change', async () => {
    const f = await guard(
      {
        'src/total.ts': {
          add: ['export function total(o: Order): number {', '  return o.qty * o.unit;', '}'],
          rem: ['export function total() {}'],
        },
        'src/total.test.ts': {
          add: ["it('multiplies', () => {", '  expect(total({ qty: 2, unit: 3 })).toBe(6);', '});'],
        },
      },
      { repo: { 'package.json': '{}' } },
    );
    expect(rules(f)).toEqual([]);
  });
});
