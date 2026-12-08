import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Config } from '../config/index.js';
import { UsageError } from '../errors.js';
import type { ScopeSummary } from '../report/model.js';
import { runTool } from '../runner/exec.js';
import { matchesAny, normalizePath } from '../util/glob.js';
import { addedLineNumbers, parseUnifiedDiff, toRanges, type DiffFile } from './diff.js';

export * from './diff.js';

/** Git's well-known empty tree: the base when a repo has no commits yet. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const ALWAYS_IGNORED = ['.vvkit/**', '.git/**'];
const MAX_UNTRACKED_BYTES = 1024 * 1024;
const FALLBACK_SKIP = new Set([
  'node_modules',
  '.git',
  '.vvkit',
  'dist',
  'build',
  'coverage',
  '.venv',
  'venv',
  'vendor',
]);

export interface Scope {
  mode: ScopeSummary['mode'];
  /** Directory paths are relative to (the project root). */
  root: string;
  /** The base ref as resolved by name (e.g. "origin/main"), when in a git repo. */
  base?: string;
  /** The commit (or empty tree) the diff is computed against. */
  baseSha?: string;
  /** Existing files in scope, POSIX-relative to root, sorted. */
  files: string[];
  /** Files deleted relative to the base. */
  deleted: string[];
  untracked: string[];
  /** Diff vs base, restricted to the scope in `files` mode. */
  diff: DiffFile[];
  /** Changed (added) new-side line ranges per file. */
  hunks: Record<string, [number, number][]>;
  /** Filled by the language adapter during planning. */
  impactedTests: string[];
}

export interface ScopeOptions {
  cwd: string;
  config: Config;
  files?: string[];
  all?: boolean;
  base?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

async function git(cwd: string, args: string[], signal?: AbortSignal) {
  return runTool(['git', '-c', 'core.quotepath=off', ...args], {
    cwd,
    timeoutMs: 60_000,
    maxOutputBytes: 64 * 1024 * 1024,
    ...(signal ? { signal } : {}),
    env: { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
  });
}

async function isGitRepo(cwd: string): Promise<boolean> {
  const r = await git(cwd, ['rev-parse', '--is-inside-work-tree']);
  return r.exitCode === 0 && r.stdout.trim() === 'true';
}

async function revParse(cwd: string, ref: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.exitCode === 0 ? r.stdout.trim() : undefined;
}

/** Resolve the base: explicit → VVKIT_BASE → config → origin/main → main → master → HEAD. */
async function resolveBase(
  cwd: string,
  opts: ScopeOptions,
): Promise<{ base: string; baseSha: string } | null> {
  const explicit = opts.base ?? opts.env?.VVKIT_BASE ?? undefined;
  const candidates = explicit
    ? [explicit]
    : [opts.config.project.base, 'origin/main', 'main', 'master'].filter((c): c is string => !!c);
  const head = await revParse(cwd, 'HEAD');
  for (const ref of candidates) {
    const sha = await revParse(cwd, ref);
    if (!sha) continue;
    if (head) {
      const mb = await git(cwd, ['merge-base', 'HEAD', sha]);
      if (mb.exitCode === 0 && mb.stdout.trim()) return { base: ref, baseSha: mb.stdout.trim() };
    }
    return { base: ref, baseSha: sha };
  }
  if (explicit) {
    throw new UsageError(
      `unknown base ref "${explicit}" (check --base / VVKIT_BASE; fetch the branch first?)`,
    );
  }
  return head ? { base: 'HEAD', baseSha: head } : null;
}

function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0);
}

/** Diff entry for an untracked file: everything is added. */
function untrackedDiff(root: string, path: string): DiffFile {
  const abs = join(root, path);
  const size = statSync(abs).size;
  const file: DiffFile = { oldPath: null, newPath: path, status: 'added', binary: false, hunks: [] };
  if (size > MAX_UNTRACKED_BYTES) {
    file.binary = true;
    return file;
  }
  const buf = readFileSync(abs);
  if (isBinary(buf)) {
    file.binary = true;
    return file;
  }
  const text = buf.toString('utf8');
  const lines = text.length === 0 ? [] : text.replace(/\n$/, '').split('\n');
  if (lines.length) {
    file.hunks.push({
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: lines.length,
      lines: lines.map((t, i) => ({ type: '+' as const, text: t.replace(/\r$/, ''), newLine: i + 1 })),
    });
  }
  return file;
}

function walk(root: string, rel = '', out: string[] = []): string[] {
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (FALLBACK_SKIP.has(e.name)) continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const splitZ = (s: string) => s.split('\0').filter(Boolean).map(normalizePath);

export async function computeScope(opts: ScopeOptions): Promise<Scope> {
  const root = resolve(opts.cwd);
  const ignore = [...ALWAYS_IGNORED, ...opts.config.project.ignore];
  const keep = (p: string) => !matchesAny(p, ignore);

  const explicitFiles = opts.files
    ?.map((f) => normalizePath(relative(root, isAbsolute(f) ? f : resolve(root, f))))
    .filter((f) => f && !f.startsWith('../') && !isAbsolute(f) && existsSync(join(root, f)));

  if (!(await isGitRepo(root))) {
    const files = (explicitFiles ?? walk(root)).filter(keep).sort();
    return {
      mode: explicitFiles ? 'files' : 'full-fallback',
      root,
      files,
      deleted: [],
      untracked: [],
      diff: [],
      hunks: {},
      impactedTests: [],
    };
  }

  const resolved = await resolveBase(root, opts);
  const baseSha = resolved?.baseSha ?? EMPTY_TREE;
  const d = await git(
    root,
    [
      'diff',
      '-U0',
      '-M',
      '--no-color',
      '--no-ext-diff',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--relative',
      baseSha,
      '--',
    ],
    opts.signal,
  );
  if (d.exitCode !== 0) throw new UsageError(`git diff failed: ${d.stderr.trim()}`);
  const untrackedOut = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  const untracked = splitZ(untrackedOut.stdout).filter(keep).sort();

  let diff = [...parseUnifiedDiff(d.stdout), ...untracked.map((p) => untrackedDiff(root, p))].filter((f) =>
    keep(f.newPath ?? f.oldPath ?? ''),
  );

  let files: string[];
  let mode: Scope['mode'];
  if (explicitFiles) {
    mode = 'files';
    files = explicitFiles.filter(keep);
    const set = new Set(files);
    diff = diff.filter((f) => f.newPath !== null && set.has(f.newPath));
  } else if (opts.all) {
    mode = 'all';
    const ls = await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
    files = splitZ(ls.stdout).filter((p) => keep(p) && existsSync(join(root, p)));
  } else {
    mode = 'diff';
    files = diff.flatMap((f) => (f.newPath ? [f.newPath] : []));
  }

  const hunks: Scope['hunks'] = {};
  for (const f of diff) {
    if (!f.newPath || f.binary) continue;
    const ranges = toRanges(addedLineNumbers(f));
    if (ranges.length) hunks[f.newPath] = ranges;
  }

  return {
    mode,
    root,
    ...(resolved ? { base: resolved.base } : {}),
    baseSha,
    files: [...new Set(files)].sort(),
    deleted: diff.flatMap((f) => (f.status === 'deleted' && f.oldPath ? [f.oldPath] : [])).sort(),
    untracked,
    diff,
    hunks,
    impactedTests: [],
  };
}

export function scopeSummary(s: Scope): ScopeSummary {
  return {
    mode: s.mode,
    ...(s.baseSha ? { base: s.baseSha.slice(0, 12) } : {}),
    files: s.files.length,
    impactedTests: s.impactedTests.length,
  };
}

/** Contents of a file at the base commit, or undefined if it did not exist there. */
export async function readAtBase(scope: Scope, path: string): Promise<string | undefined> {
  if (!scope.baseSha || scope.baseSha === EMPTY_TREE) return undefined;
  const r = await git(scope.root, ['show', `${scope.baseSha}:./${path}`]);
  return r.exitCode === 0 ? r.stdout : undefined;
}
