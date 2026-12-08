import type { Finding } from '../report/model.js';
import { matchesAny } from '../util/glob.js';
import {
  finding,
  removedTexts,
  type GuardContext,
  type GuardFile,
  type GuardLine,
  type GuardRule,
} from './context.js';
import { firstString } from './lex.js';

const fresh = (ctx: GuardContext) => {
  const moved = removedTexts(ctx.files);
  return (l: GuardLine) => !moved.has(l.text.trim());
};

// ───────────────────────── test-skipped ─────────────────────────

const SKIP: Record<
  'js' | 'py' | 'go',
  { re: RegExp; label: (m: RegExpExecArray) => string; severity?: 'warning' }[]
> = {
  js: [
    {
      re: /\b(?:it|test|describe|suite|context|bench)\s*\.\s*(skip|only|todo|fixme)\b/,
      label: (m) => `.${m[1]}`,
    },
    { re: /\b(xit|xtest|xdescribe|xcontext|fit|fdescribe|ftest)\s*\(/, label: (m) => m[1]! },
    {
      re: /\b(?:it|test|describe)\s*\.\s*(skipIf|runIf)\s*\(/,
      label: (m) => `.${m[1]}`,
      severity: 'warning',
    },
  ],
  py: [
    { re: /@pytest\.mark\.(skip|skipif|xfail)\b/, label: (m) => `@pytest.mark.${m[1]}` },
    { re: /@unittest\.(skip|skipIf|skipUnless|expectedFailure)\b/, label: (m) => `@unittest.${m[1]}` },
    { re: /\bpytest\.skip\s*\(/, label: () => 'pytest.skip()' },
    { re: /\.skipTest\s*\(/, label: () => 'skipTest()' },
  ],
  go: [{ re: /\bt\.(Skip|Skipf|SkipNow)\s*\(/, label: (m) => `t.${m[1]}()` }],
};

export const testSkipped: GuardRule = {
  id: 'vvkit/test-skipped',
  run(ctx) {
    const isNew = fresh(ctx);
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (!f.isTest || !f.lang) continue;
      for (const l of f.added.filter(isNew)) {
        for (const p of SKIP[f.lang]) {
          const m = p.re.exec(l.code);
          if (!m) continue;
          const name = f.lang === 'js' ? firstString(l.text.slice(m.index)) : undefined;
          const label = p.label(m);
          const what = name ? `on "${name}"` : 'in a test';
          const msg =
            p.severity === 'warning'
              ? `New conditional \`${label}\` ${what}; make sure the condition is justified.`
              : `New \`${label}\` ${what}.`;
          out.push(finding('vvkit/test-skipped', p.severity ?? 'error', msg, { file: l.file, line: l.line }));
          break;
        }
      }
    }
    return out;
  },
};

// ───────────────────────── test-deleted ─────────────────────────

function testNames(f: GuardFile, lines: GuardLine[]): string[] {
  const names: string[] = [];
  for (const l of lines) {
    if (f.lang === 'js' && /\b(?:it|test)(?:\s*\.\s*\w+)*\s*\(/.test(l.code)) {
      const m = /\b(?:it|test)(?:\s*\.\s*\w+)*\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/.exec(l.text);
      if (m) names.push(m[2]!);
    } else if (f.lang === 'py') {
      const m = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/.exec(l.code);
      if (m) names.push(m[1]!);
    } else if (f.lang === 'go') {
      const m = /^func\s+(Test\w+)\s*\(/.exec(l.code);
      if (m) names.push(m[1]!);
    }
  }
  return names;
}

export const testDeleted: GuardRule = {
  id: 'vvkit/test-deleted',
  run(ctx) {
    const codeChanged = ctx.files.some(
      (f) => f.lang && !f.isTest && (f.added.length > 0 || f.removed.length > 0 || f.status === 'deleted'),
    );
    if (!codeChanged) return [];
    const addedNames = new Set(ctx.files.filter((f) => f.isTest).flatMap((f) => testNames(f, f.added)));
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (!f.isTest || !f.lang) continue;
      const gone = testNames(f, f.removed).filter((n) => !addedNames.has(n));
      const file = f.status === 'deleted' ? (f.oldPath ?? f.path) : f.path;
      if (f.status === 'deleted') {
        out.push(
          finding(
            'vvkit/test-deleted',
            'error',
            `Test file deleted${gone.length ? ` (${gone.length} test case${gone.length === 1 ? '' : 's'})` : ''} while non-test code changed.`,
            { file },
          ),
        );
      } else if (gone.length) {
        const list =
          gone
            .slice(0, 5)
            .map((n) => `"${n}"`)
            .join(', ') + (gone.length > 5 ? `, +${gone.length - 5} more` : '');
        out.push(
          finding(
            'vvkit/test-deleted',
            'error',
            `Removed ${gone.length} test case${gone.length === 1 ? '' : 's'}: ${list}.`,
            { file },
          ),
        );
      }
    }
    return out;
  },
};

// ─────────────────────── suppression-added ───────────────────────

const SUPPRESS: Record<'js' | 'py' | 'go', RegExp> = {
  js: /@ts-ignore|@ts-nocheck|@ts-expect-error|eslint-disable(?:-next-line|-line)?|biome-ignore(?:-all|-start)?|(?:istanbul|c8|v8)\s+ignore/,
  py: /type:\s*ignore|\bnoqa\b|pyright:\s*ignore|pragma:\s*no\s*cover|mypy:\s*ignore-errors|pylint:\s*disable/,
  go: /\bnolint\b|lint:ignore|#nosec/,
};

/** A written justification after the directive: `-- reason`, `reason: …`, `// why`, or `: why` (biome). */
export function hasReason(after: string, directive: string): boolean {
  if (/--\s*\S.{2,}/.test(after)) return true;
  if (/reason:\s*\S/i.test(after)) return true;
  if (/\/\/\s*\S.{2,}/.test(after)) return true;
  if (directive.startsWith('biome-ignore') && /:\s*\S.{2,}/.test(after)) return true;
  if (directive === '@ts-expect-error' && /^\s*:?\s*[A-Za-z].{2,}/.test(after)) return true;
  return false;
}

export const suppressionAdded: GuardRule = {
  id: 'vvkit/suppression-added',
  run(ctx) {
    const isNew = fresh(ctx);
    const allow = ctx.config.aiGuard.allowSuppressionsWithReason;
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (!f.lang) continue;
      for (const l of f.added.filter(isNew)) {
        const m = SUPPRESS[f.lang].exec(l.comment);
        if (!m) continue;
        const directive = m[0];
        if (allow && hasReason(l.comment.slice(m.index + directive.length), directive)) continue;
        out.push(
          finding(
            'vvkit/suppression-added',
            'error',
            `New \`${directive.replace(/\s+/g, ' ')}\`${allow ? ' without a reason' : ''}.`,
            {
              file: l.file,
              line: l.line,
            },
          ),
        );
      }
    }
    return out;
  },
};

// ───────────────────────── stub-left ─────────────────────────

export const stubLeft: GuardRule = {
  id: 'vvkit/stub-left',
  run(ctx) {
    const isNew = fresh(ctx);
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (!f.lang || f.isTest) continue;
      const added = f.added;
      added.forEach((l, i) => {
        if (!isNew(l)) return;
        const prev = added
          .slice(Math.max(0, i - 3), i)
          .map((p) => p.code)
          .join('\n');
        const abstract = /@(?:abc\.)?abstractmethod|@overload|@typing\.overload/.test(prev);
        let what: string | undefined;
        const tag = /\b(TODO|FIXME|XXX|HACK)\b/.exec(l.comment);
        if (tag) what = `\`${tag[1]}\` comment`;
        else if (
          f.lang === 'js' &&
          /\bthrow\s+new\s+\w*Error\s*\(/.test(l.code) &&
          /not\s*(yet\s*)?implemented|\btodo\b/i.test(l.text)
        )
          what = '"not implemented" error';
        else if (f.lang === 'py' && /\braise\s+NotImplementedError\b/.test(l.code) && !abstract)
          what = '`raise NotImplementedError`';
        else if (
          f.lang === 'go' &&
          /\bpanic\s*\(/.test(l.code) &&
          /not\s*implemented|unimplemented|\btodo\b/i.test(l.text)
        )
          what = '`panic("not implemented")`';
        else if (
          f.lang === 'py' &&
          /^\s*(?:async\s+)?def\s+\w+\s*\(.*\)\s*(->.*)?:\s*$/.test(l.code) &&
          !abstract
        ) {
          const next = added[i + 1];
          const after = added[i + 2];
          const indent = (s: string) => /^\s*/.exec(s)![0].length;
          if (
            next &&
            next.line === l.line + 1 &&
            /^\s*(pass|\.\.\.)\s*$/.test(next.code) &&
            (!after || after.line !== next.line + 1 || indent(after.text) <= indent(l.text))
          ) {
            what = '`pass`-only function';
          }
        }
        if (what)
          out.push(
            finding('vvkit/stub-left', 'error', `New ${what} in production code.`, {
              file: l.file,
              line: l.line,
            }),
          );
      });
    }
    return out;
  },
};

// ───────────────────────── catch-swallow ─────────────────────────

export const catchSwallow: GuardRule = {
  id: 'vvkit/catch-swallow',
  run(ctx) {
    const isNew = fresh(ctx);
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (!f.lang) continue;
      const a = f.added;
      a.forEach((l, i) => {
        if (!isNew(l)) return;
        const next = a[i + 1]?.line === l.line + 1 ? a[i + 1] : undefined;
        const nextEmpty = (re: RegExp) => !!next && re.test(next.code.trim()) && next.comment.trim() === '';
        let what: string | undefined;
        if (f.lang === 'js') {
          if (/\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(l.code) && l.comment.trim() === '')
            what = 'empty `catch {}`';
          else if (
            /\bcatch\s*(\([^)]*\))?\s*\{\s*$/.test(l.code) &&
            l.comment.trim() === '' &&
            nextEmpty(/^\}/)
          )
            what = 'empty `catch {}`';
          else if (
            /\.catch\(\s*(?:\(\s*\w*\s*\)|\w+)\s*=>\s*(?:\{\s*\}|undefined|null|void 0)\s*\)/.test(l.code)
          )
            what = '`.catch(() => {})` that discards the error';
        } else if (f.lang === 'py') {
          if (/^\s*except\b[^:]*:\s*(pass|\.\.\.)\s*$/.test(l.code) && l.comment.trim() === '')
            what = '`except: pass`';
          else if (/^\s*except\b[^:]*:\s*$/.test(l.code) && nextEmpty(/^(pass|\.\.\.)$/))
            what = '`except: pass`';
        } else if (f.lang === 'go') {
          if (/\bif\s+err\s*!=\s*nil\s*\{\s*\}/.test(l.code)) what = 'empty `if err != nil {}`';
          else if (/\bif\s+err\s*!=\s*nil\s*\{\s*$/.test(l.code) && nextEmpty(/^\}/))
            what = 'empty `if err != nil {}`';
        }
        if (what)
          out.push(
            finding('vvkit/catch-swallow', 'error', `New ${what} swallows errors.`, {
              file: l.file,
              line: l.line,
            }),
          );
      });
    }
    return out;
  },
};

// ───────────────────────── debug-left ─────────────────────────

const DEBUG: Record<'js' | 'py' | 'go', RegExp[]> = {
  js: [/\bconsole\.(log|debug|trace|dir|table)\s*\(/, /(^|[^.\w])debugger\s*;?\s*$/],
  py: [/^\s*print\s*\(/, /\bbreakpoint\s*\(/, /\bpdb\.set_trace\s*\(/, /^\s*import\s+i?pdb\b/],
  go: [/\bfmt\.Print(ln|f)?\s*\(/, /^\s*println\s*\(/],
};
const DEBUG_EXEMPT = [
  '**/{bin,scripts,script,examples,example}/**',
  '**/*.config.*',
  '**/cli.{js,ts,mjs,cjs,py,go}',
  '**/main.go',
];

export const debugLeft: GuardRule = {
  id: 'vvkit/debug-left',
  run(ctx) {
    const isNew = fresh(ctx);
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (!f.lang || f.isTest || matchesAny(f.path, DEBUG_EXEMPT)) continue;
      for (const l of f.added.filter(isNew)) {
        const re = DEBUG[f.lang].find((r) => r.test(l.code));
        if (re) {
          const what = re
            .exec(l.code)![0]
            .trim()
            .replace(/\s*\($/, '(')
            .replace(/[;(]+$/, '');
          out.push(
            finding('vvkit/debug-left', 'warning', `Debug statement \`${what}\` in production code.`, {
              file: l.file,
              line: l.line,
            }),
          );
        }
      }
    }
    return out;
  },
};

// ───────────────────────── hardcoded-return ─────────────────────────

const TRIVIAL = new Set([
  '0',
  '1',
  '-1',
  'true',
  'false',
  'null',
  'None',
  'nil',
  'undefined',
  '""',
  "''",
  'True',
  'False',
  '[]',
  '{}',
]);

function literal(s: string): string | undefined {
  const t = s.trim().replace(/;$/, '').trim();
  if (/^-?\d+(\.\d+)?$/.test(t) || /^(['"])[^'"]*\1$/.test(t)) return t.replace(/^'(.*)'$/, '"$1"');
  return undefined;
}

export const hardcodedReturn: GuardRule = {
  id: 'vvkit/hardcoded-return',
  run(ctx) {
    const expected = new Set<string>();
    for (const f of ctx.files) {
      if (!f.isTest) continue;
      for (const l of f.added) {
        const m =
          /\.(?:toBe|toEqual|toStrictEqual)\s*\(\s*([^()]+?)\s*\)/.exec(l.text) ??
          /\bassert\s+.+?==\s*(.+?)\s*$/.exec(l.text) ??
          /\bassert(?:\.Equal|Equal)\s*\(\s*\w+\s*,\s*([^,()]+?)\s*,/.exec(l.text);
        const lit = m ? literal(m[1]!) : undefined;
        if (lit && !TRIVIAL.has(lit)) expected.add(lit);
      }
    }
    if (!expected.size) return [];
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (!f.lang || f.isTest) continue;
      for (const l of f.added) {
        const m = /^\s*return\s+(.+?)\s*;?\s*$/.exec(l.text);
        const lit = m ? literal(m[1]!) : undefined;
        if (lit && expected.has(lit)) {
          out.push(
            finding(
              'vvkit/hardcoded-return',
              'warning',
              `Returns the constant ${lit}, which a new test asserts on; is the test being special-cased?`,
              {
                file: l.file,
                line: l.line,
              },
            ),
          );
        }
      }
    }
    return out;
  },
};
