import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Language } from '../ids.js';
import type { PackageManager, PythonManager } from './catalog.js';

export interface ProjectInfo {
  /** Directory the project was detected from (absolute). */
  root: string;
  /** Nearest directory containing `.git`, or null when not in a git repo. */
  gitRoot: string | null;
  languages: Language[];
  packageManager: PackageManager | null;
  pythonManager: PythonManager | null;
  /** Workspace package directories, relative to root, sorted. */
  workspaces: string[];
}

export function findGitRoot(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const has = (root: string, ...names: string[]) => names.some((n) => existsSync(join(root, n)));

export function detectLanguages(root: string): Language[] {
  const out: Language[] = [];
  if (has(root, 'package.json')) out.push('node');
  if (has(root, 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile')) out.push('python');
  if (has(root, 'go.mod', 'go.work')) out.push('go');
  return out;
}

export function detectPackageManager(root: string): PackageManager | null {
  const pkg = readJson(join(root, 'package.json'));
  const field = typeof pkg?.packageManager === 'string' ? pkg.packageManager.split('@')[0] : undefined;
  if (field === 'pnpm' || field === 'yarn' || field === 'npm' || field === 'bun') return field;
  if (has(root, 'pnpm-lock.yaml', 'pnpm-workspace.yaml')) return 'pnpm';
  if (has(root, 'yarn.lock')) return 'yarn';
  if (has(root, 'bun.lockb', 'bun.lock')) return 'bun';
  if (has(root, 'package-lock.json')) return 'npm';
  return has(root, 'package.json') ? 'npm' : null;
}

export function detectPythonManager(root: string): PythonManager | null {
  if (has(root, 'uv.lock')) return 'uv';
  if (has(root, 'poetry.lock')) return 'poetry';
  return detectLanguages(root).includes('python') ? 'pip' : null;
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '.venv']);

/** Expand a workspace glob. Supports literal paths, `dir/*` and `dir/**`. */
export function expandWorkspaceGlob(root: string, pattern: string): string[] {
  const clean = pattern.replace(/^\.\//, '').replace(/\/$/, '');
  const parts = clean.split('/');
  let dirs = [''];
  for (const part of parts) {
    const next: string[] = [];
    for (const d of dirs) {
      if (part === '*' || part === '**') {
        const walk = (rel: string, depth: number) => {
          for (const e of readdirSafe(join(root, rel))) {
            if (SKIP_DIRS.has(e) || e.startsWith('.')) continue;
            const child = rel ? `${rel}/${e}` : e;
            if (!isDir(join(root, child))) continue;
            next.push(child);
            if (part === '**' && depth < 3) walk(child, depth + 1);
          }
        };
        walk(d, 1);
      } else {
        const child = d ? `${d}/${part}` : part;
        if (isDir(join(root, child))) next.push(child);
      }
    }
    dirs = next;
  }
  return dirs;
}

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

export function detectWorkspaces(root: string): string[] {
  const patterns: string[] = [];
  if (existsSync(join(root, 'pnpm-workspace.yaml'))) {
    try {
      const y = parseYaml(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'), {
        logLevel: 'silent',
      }) as {
        packages?: unknown;
      } | null;
      if (Array.isArray(y?.packages))
        patterns.push(...y.packages.filter((p): p is string => typeof p === 'string'));
    } catch {
      /* unreadable workspace file: treat as no workspaces */
    }
  }
  const pkg = readJson(join(root, 'package.json'));
  const ws = pkg?.workspaces;
  const wsList = Array.isArray(ws) ? ws : (ws as { packages?: unknown } | undefined)?.packages;
  if (Array.isArray(wsList)) patterns.push(...wsList.filter((p): p is string => typeof p === 'string'));

  const excluded = new Set<string>();
  const found = new Set<string>();
  for (const p of patterns) {
    if (p.startsWith('!')) {
      for (const d of expandWorkspaceGlob(root, p.slice(1))) excluded.add(d);
      continue;
    }
    for (const d of expandWorkspaceGlob(root, p)) if (existsSync(join(root, d, 'package.json'))) found.add(d);
  }

  if (existsSync(join(root, 'go.work'))) {
    const text = readFileSync(join(root, 'go.work'), 'utf8');
    const uses = [...text.matchAll(/^\s*use\s+(?:\(\s*([\s\S]*?)\)|(\S+))/gm)].flatMap((m) =>
      (m[1] ?? m[2] ?? '').split(/\s+/).filter(Boolean),
    );
    for (const u of uses) {
      const d = relative(root, resolve(root, u)).replaceAll('\\', '/');
      if (d && isDir(join(root, d))) found.add(d);
    }
  }
  return [...found].filter((d) => !excluded.has(d)).sort();
}

export async function detectProject(cwd: string): Promise<ProjectInfo> {
  const root = resolve(cwd);
  return {
    root,
    gitRoot: findGitRoot(root),
    languages: detectLanguages(root),
    packageManager: detectPackageManager(root),
    pythonManager: detectPythonManager(root),
    workspaces: detectWorkspaces(root),
  };
}
