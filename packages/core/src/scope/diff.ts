export type DiffLine =
  | { type: '+'; text: string; newLine: number }
  | { type: '-'; text: string; oldLine: number };

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffFile {
  /** null for added files. */
  oldPath: string | null;
  /** null for deleted files. */
  newPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  hunks: DiffHunk[];
}

/** Undo git's C-style path quoting ("a\303\251" → "aé"). */
export function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, b: 8, f: 12, a: 7, v: 11, '\\': 92, '"': 34 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const n = body[i + 1]!;
    if (/[0-7]/.test(n)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(simple[n] ?? n.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function stripPrefix(p: string): string | null {
  const path = unquoteGitPath(p.trim());
  if (path === '/dev/null') return null;
  return path.replace(/^[ab]\//, '');
}

/** Split `a/x b/y` (possibly quoted) from a `diff --git` header. */
function headerPaths(rest: string): [string, string] | null {
  const quoted = /^("(?:[^"\\]|\\.)*")\s+("(?:[^"\\]|\\.)*")$/.exec(rest);
  if (quoted) return [stripPrefix(quoted[1]!)!, stripPrefix(quoted[2]!)!];
  // Unquoted: paths are equal length on both sides unless renamed; split on " b/".
  const idx = rest.indexOf(' b/');
  if (idx === -1) return null;
  return [stripPrefix(rest.slice(0, idx))!, stripPrefix(rest.slice(idx + 1))!];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Parse `git diff` output (any -U context; context lines are skipped). */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let remainingOld = 0;
  let remainingNew = 0;

  for (const line of text.split('\n')) {
    const inHunk = hunk !== null && (remainingOld > 0 || remainingNew > 0);
    if (inHunk && hunk) {
      const t = line[0];
      if (t === '+') {
        hunk.lines.push({ type: '+', text: line.slice(1), newLine: newLine++ });
        remainingNew--;
        continue;
      }
      if (t === '-') {
        hunk.lines.push({ type: '-', text: line.slice(1), oldLine: oldLine++ });
        remainingOld--;
        continue;
      }
      if (t === ' ') {
        oldLine++;
        newLine++;
        remainingOld--;
        remainingNew--;
        continue;
      }
      if (t === '\\') continue;
    }
    if (line.startsWith('\\')) continue;

    if (line.startsWith('diff --git ')) {
      const paths = headerPaths(line.slice('diff --git '.length));
      file = {
        oldPath: paths?.[0] ?? null,
        newPath: paths?.[1] ?? null,
        status: 'modified',
        binary: false,
        hunks: [],
      };
      if (file.oldPath !== file.newPath) file.status = 'renamed';
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (line.startsWith('new file mode')) {
      file.status = 'added';
      file.oldPath = null;
    } else if (line.startsWith('deleted file mode')) {
      file.status = 'deleted';
      file.newPath = null;
    } else if (line.startsWith('rename from ')) {
      file.status = 'renamed';
      file.oldPath = unquoteGitPath(line.slice('rename from '.length));
    } else if (line.startsWith('rename to ')) {
      file.status = 'renamed';
      file.newPath = unquoteGitPath(line.slice('rename to '.length));
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      file.binary = true;
    } else if (line.startsWith('--- ')) {
      if (file.status !== 'added') file.oldPath = stripPrefix(line.slice(4)) ?? file.oldPath;
    } else if (line.startsWith('+++ ')) {
      if (file.status !== 'deleted') file.newPath = stripPrefix(line.slice(4)) ?? file.newPath;
    } else {
      const m = HUNK_RE.exec(line);
      if (m) {
        hunk = {
          oldStart: Number(m[1]),
          oldLines: m[2] === undefined ? 1 : Number(m[2]),
          newStart: Number(m[3]),
          newLines: m[4] === undefined ? 1 : Number(m[4]),
          lines: [],
        };
        oldLine = hunk.oldStart;
        newLine = hunk.newStart;
        remainingOld = hunk.oldLines;
        remainingNew = hunk.newLines;
        file.hunks.push(hunk);
      }
    }
  }
  return files;
}

/** New-side line numbers added in this file, ascending. */
export function addedLineNumbers(f: DiffFile): number[] {
  return f.hunks.flatMap((h) => h.lines.flatMap((l) => (l.type === '+' ? [l.newLine] : [])));
}

/** [1,2,3,7] → [[1,3],[7,7]]. */
export function toRanges(lines: readonly number[]): [number, number][] {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}
