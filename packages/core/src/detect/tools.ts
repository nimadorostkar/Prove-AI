import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import type { CheckId, Language } from '../ids.js';
import { runTool } from '../runner/exec.js';
import { TOOL_CATALOG, installCommand, type ToolDef } from './catalog.js';
import type { ProjectInfo } from './project.js';

export interface ToolInfo {
  name: string;
  language: Language | 'any';
  checks: CheckId[];
  available: boolean;
  path?: string;
  version?: string;
  install: string;
}

export interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

function isExecutableFile(p: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (platform !== 'win32') accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function candidates(dir: string, bin: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform !== 'win32') return [join(dir, bin)];
  const exts = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  return [
    ...exts.map((e) => join(dir, bin + e.toLowerCase())),
    ...exts.map((e) => join(dir, bin + e)),
    join(dir, bin),
  ];
}

/** Search PATH for an executable (no `which`, no shell). */
export function findOnPath(bin: string, opts: ResolveOptions = {}): string | undefined {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const path = env.PATH ?? env.Path ?? '';
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const c of candidates(dir, bin, platform, env)) if (isExecutableFile(c, platform)) return c;
  }
  return undefined;
}

/** Walk up from cwd (to the git root or filesystem root) looking in node_modules/.bin. */
export function findNodeBin(
  bin: string,
  cwd: string,
  stopAt: string | null,
  opts: ResolveOptions = {},
): string | undefined {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  let dir = resolve(cwd);
  for (;;) {
    for (const c of candidates(join(dir, 'node_modules', '.bin'), bin, platform, env)) {
      if (isExecutableFile(c, platform)) return c;
    }
    if (stopAt && resolve(stopAt) === dir) return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Look in the project's virtualenv (.venv / venv). */
export function findPythonBin(bin: string, root: string, opts: ResolveOptions = {}): string | undefined {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const sub = platform === 'win32' ? 'Scripts' : 'bin';
  for (const venv of ['.venv', 'venv']) {
    for (const c of candidates(join(root, venv, sub), bin, platform, env))
      if (isExecutableFile(c, platform)) return c;
  }
  return undefined;
}

export function resolveTool(
  def: ToolDef,
  project: ProjectInfo,
  opts: ResolveOptions = {},
): string | undefined {
  if (def.local === 'node') {
    const local = findNodeBin(def.bin, project.root, project.gitRoot, opts);
    if (local) return local;
  }
  if (def.local === 'python') {
    const local = findPythonBin(def.bin, project.root, opts);
    if (local) return local;
  }
  return findOnPath(def.bin, opts);
}

export function parseVersion(text: string): string | undefined {
  return /(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.]+)?)/.exec(text)?.[1];
}

type VersionCache = Record<string, string>;
const memo = new Map<string, string | undefined>();

/** `<tool> --version`, cached per binary (path + mtime + size) in memory and in the cache dir. */
export async function toolVersion(
  path: string,
  args: string[],
  cacheDir?: string,
): Promise<string | undefined> {
  let stamp = path;
  try {
    const s = statSync(path);
    stamp = `${path}|${s.mtimeMs}|${s.size}|${args.join(' ')}`;
  } catch {
    /* fall back to the path */
  }
  if (memo.has(stamp)) return memo.get(stamp);
  const file = cacheDir ? join(cacheDir, 'tool-versions.json') : undefined;
  let disk: VersionCache = {};
  if (file && existsSync(file)) {
    try {
      disk = JSON.parse(readFileSync(file, 'utf8')) as VersionCache;
    } catch {
      disk = {};
    }
  }
  if (disk[stamp] !== undefined) {
    memo.set(stamp, disk[stamp]);
    return disk[stamp];
  }
  const r = await runTool([path, ...args], {
    cwd: dirname(path),
    timeoutMs: 10_000,
    maxOutputBytes: 64 * 1024,
  });
  const v = r.exitCode === null ? undefined : parseVersion(`${r.stdout}\n${r.stderr}`);
  memo.set(stamp, v);
  if (file && v !== undefined) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...disk, [stamp]: v }, null, 2));
    } catch {
      /* cache is best-effort */
    }
  }
  return v;
}

export interface DetectToolsOptions extends ResolveOptions {
  /** Restrict to these languages (default: the project's languages); 'any' tools are always included. */
  languages?: Language[];
  cacheDir?: string;
  catalog?: readonly ToolDef[];
}

export async function detectTools(project: ProjectInfo, opts: DetectToolsOptions = {}): Promise<ToolInfo[]> {
  const langs = opts.languages ?? project.languages;
  const defs = (opts.catalog ?? TOOL_CATALOG).filter(
    (d) => d.language === 'any' || langs.includes(d.language),
  );
  return Promise.all(
    defs.map(async (def) => {
      const path = resolveTool(def, project, opts);
      const info: ToolInfo = {
        name: def.name,
        language: def.language,
        checks: def.checks,
        available: path !== undefined,
        install: installCommand(def, project),
      };
      if (path) {
        info.path = path;
        const v = def.versionArgs ? await toolVersion(path, def.versionArgs, opts.cacheDir) : undefined;
        if (v) info.version = v;
      }
      return info;
    }),
  );
}
