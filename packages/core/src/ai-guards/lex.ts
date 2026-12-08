import { matchesAny } from '../util/glob.js';

export type CodeLang = 'js' | 'py' | 'go';

const EXT: Record<string, CodeLang> = {
  js: 'js',
  jsx: 'js',
  ts: 'js',
  tsx: 'js',
  mjs: 'js',
  cjs: 'js',
  mts: 'js',
  cts: 'js',
  py: 'py',
  go: 'go',
};

export function langOf(path: string): CodeLang | null {
  const m = /\.([a-z]+)$/i.exec(path);
  return (m && EXT[m[1]!.toLowerCase()]) ?? null;
}

export const DEFAULT_TEST_PATTERNS: Record<CodeLang, string[]> = {
  js: [
    '**/*.{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
    '**/__tests__/**',
    '{test,tests}/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
    '**/{test,tests}/**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
  ],
  py: ['**/test_*.py', '**/*_test.py', '**/conftest.py', '{test,tests}/**/*.py', '**/{test,tests}/**/*.py'],
  go: ['**/*_test.go'],
};

const CONFIG_KEY: Record<CodeLang, 'node' | 'python' | 'go'> = { js: 'node', py: 'python', go: 'go' };

export function isTestFile(
  path: string,
  testPatterns: Partial<Record<'node' | 'python' | 'go', string[]>> = {},
): boolean {
  const lang = langOf(path);
  if (!lang) return false;
  return matchesAny(path, testPatterns[CONFIG_KEY[lang]] ?? DEFAULT_TEST_PATTERNS[lang]);
}

/** Lexer state carried across consecutive lines (block comments, multi-line strings). */
export interface LexState {
  block: boolean;
  /** Open multi-line string delimiter: '`', '"""' or "'''". */
  str: string | null;
}

export const freshState = (): LexState => ({ block: false, str: null });

export interface LexedLine {
  /** The line with comments removed and string contents blanked (quotes kept). */
  code: string;
  /** Concatenated comment text on this line. */
  comment: string;
}

/** Split one line into code and comment parts for a language. Approximate but string- and comment-aware. */
export function lexLine(line: string, lang: CodeLang, state: LexState): LexedLine {
  let code = '';
  let comment = '';
  let i = 0;
  const lineComment = lang === 'py' ? '#' : '//';
  while (i < line.length) {
    if (state.block) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        comment += line.slice(i);
        return { code, comment };
      }
      comment += line.slice(i, end);
      i = end + 2;
      state.block = false;
      continue;
    }
    if (state.str) {
      const d = state.str;
      let j = i;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line.startsWith(d, j)) break;
        j++;
      }
      if (j >= line.length) return { code, comment };
      code += d;
      i = j + d.length;
      state.str = null;
      continue;
    }
    const c = line[i]!;
    if (line.startsWith(lineComment, i)) {
      comment += line.slice(i + lineComment.length);
      break;
    }
    if (lang !== 'py' && line.startsWith('/*', i)) {
      state.block = true;
      i += 2;
      continue;
    }
    if (lang === 'py' && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
      const d = line.slice(i, i + 3);
      code += d;
      state.str = d;
      i += 3;
      continue;
    }
    if (c === '`' && lang !== 'py') {
      code += c;
      state.str = '`';
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      if (lang === 'go' && c === "'") {
        // rune literal
        const end = line.indexOf("'", i + (line[i + 1] === '\\' ? 3 : 2));
        code += "''";
        i = end === -1 ? line.length : end + 1;
        continue;
      }
      let j = i + 1;
      while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1;
      code += c + c;
      i = j + 1;
      continue;
    }
    code += c;
    i++;
  }
  return { code, comment };
}

/** First string literal on the line (raw text), used for test names. */
export function firstString(text: string): string | undefined {
  const m = /(['"`])((?:\\.|(?!\1).)*)\1/.exec(text);
  return m?.[2];
}

/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}
