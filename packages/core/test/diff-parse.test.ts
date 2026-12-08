import { describe, expect, it } from 'vitest';
import { addedLineNumbers, parseUnifiedDiff, toRanges, unquoteGitPath } from '../src/scope/diff.js';

const modified = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3,2 @@ export function f() {
-  return 1;
+  const x = 2;
+  return x;
@@ -10,0 +12 @@ export function g() {
+  // new comment
`;

describe('parseUnifiedDiff', () => {
  it('parses a modified file with -U0 hunks and line numbers', () => {
    const [f] = parseUnifiedDiff(modified);
    expect(f).toMatchObject({ oldPath: 'src/a.ts', newPath: 'src/a.ts', status: 'modified', binary: false });
    expect(f!.hunks).toHaveLength(2);
    expect(f!.hunks[0]).toMatchObject({ oldStart: 3, oldLines: 1, newStart: 3, newLines: 2 });
    expect(f!.hunks[0]!.lines).toEqual([
      { type: '-', text: '  return 1;', oldLine: 3 },
      { type: '+', text: '  const x = 2;', newLine: 3 },
      { type: '+', text: '  return x;', newLine: 4 },
    ]);
    expect(f!.hunks[1]).toMatchObject({ oldStart: 10, oldLines: 0, newStart: 12, newLines: 1 });
    expect(addedLineNumbers(f!)).toEqual([3, 4, 12]);
  });

  it('parses added, deleted, renamed and binary files', () => {
    const diff = `diff --git a/new.ts b/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new.ts
@@ -0,0 +1,2 @@
+export const a = 1;
+export const b = 2;
diff --git a/old.test.ts b/old.test.ts
deleted file mode 100644
index 4444444..0000000
--- a/old.test.ts
+++ /dev/null
@@ -1 +0,0 @@
-it('x', () => {});
diff --git a/from.ts b/to.ts
similarity index 90%
rename from from.ts
rename to to.ts
index 5555555..6666666 100644
--- a/from.ts
+++ b/to.ts
@@ -1 +1 @@
-a
+b
diff --git a/pure-rename.ts b/renamed.ts
similarity index 100%
rename from pure-rename.ts
rename to renamed.ts
diff --git a/img.png b/img.png
index 7777777..8888888 100644
Binary files a/img.png and b/img.png differ
`;
    const files = parseUnifiedDiff(diff);
    expect(files.map((f) => [f.status, f.oldPath, f.newPath, f.binary])).toEqual([
      ['added', null, 'new.ts', false],
      ['deleted', 'old.test.ts', null, false],
      ['renamed', 'from.ts', 'to.ts', false],
      ['renamed', 'pure-rename.ts', 'renamed.ts', false],
      ['modified', 'img.png', 'img.png', true],
    ]);
    expect(files[0]!.hunks[0]!.lines.map((l) => (l.type === '+' ? l.newLine : undefined))).toEqual([1, 2]);
    expect(files[1]!.hunks[0]!.lines[0]).toEqual({ type: '-', text: "it('x', () => {});", oldLine: 1 });
  });

  it('handles quoted paths with spaces and escapes, and no-newline markers', () => {
    const diff = `diff --git "a/sp ace/\\303\\251.ts" "b/sp ace/\\303\\251.ts"
index 1..2 100644
--- "a/sp ace/\\303\\251.ts"
+++ "b/sp ace/\\303\\251.ts"
@@ -1 +1 @@
-a
\\ No newline at end of file
+b
\\ No newline at end of file
`;
    const [f] = parseUnifiedDiff(diff);
    expect(f!.newPath).toBe('sp ace/é.ts');
    expect(f!.hunks[0]!.lines).toHaveLength(2);
  });

  it('handles mode-only changes and empty input', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    const [f] = parseUnifiedDiff('diff --git a/x.sh b/x.sh\nold mode 100644\nnew mode 100755\n');
    expect(f).toMatchObject({ newPath: 'x.sh', status: 'modified', hunks: [] });
  });

  it('keeps lines that look like headers inside hunks', () => {
    const diff = `diff --git a/a.md b/a.md
--- a/a.md
+++ b/a.md
@@ -1,0 +1,2 @@
+--- not a header
++++ also content
`;
    const [f] = parseUnifiedDiff(diff);
    expect(f!.hunks[0]!.lines.map((l) => l.text)).toEqual(['--- not a header', '+++ also content']);
  });
});

describe('helpers', () => {
  it.each([
    ['plain/path.ts', 'plain/path.ts'],
    ['"a\\tb"', 'a\tb'],
    ['"q\\"uote"', 'q"uote'],
    ['"\\303\\251"', 'é'],
  ])('unquoteGitPath(%s) = %j', (raw, out) => expect(unquoteGitPath(raw)).toBe(out));

  it.each([
    [[], []],
    [[1], [[1, 1]]],
    [
      [1, 2, 3, 7, 9, 10],
      [
        [1, 3],
        [7, 7],
        [9, 10],
      ],
    ],
    [[5, 3, 4], [[3, 5]]],
  ])('toRanges(%j) = %j', (lines, ranges) => expect(toRanges(lines)).toEqual(ranges));
});
