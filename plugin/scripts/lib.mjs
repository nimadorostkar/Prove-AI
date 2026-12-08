// Shared helpers for vvkit's Claude Code hook scripts.
// Rules (docs/05, DECISIONS D-003, D-019): no dependencies, never `shell: true`, always exit 0
// with JSON on stdout, never forward the vvkit exit code, never block on vvkit's own failures.
import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** Hook input from stdin; `{}` when absent or malformed. */
export function readInput() {
  try {
    const text = readFileSync(0, 'utf8');
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export function projectDir(input, env = process.env) {
  return resolve(env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
}

/** Print one JSON object and exit 0. Hooks never exit non-zero (exit 2 would mean "block"). */
export function emit(obj = {}) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

/** Path of the edited file relative to the project (POSIX), or null when it is outside it. */
export function relativeToProject(cwd, file) {
  if (typeof file !== 'string' || !file) return null;
  const abs = isAbsolute(file) ? file : resolve(cwd, file);
  const rel = relative(cwd, abs).replaceAll('\\', '/');
  if (!rel || rel.startsWith('../') || rel === '..' || isAbsolute(rel)) return null;
  return rel;
}

/** The file an Edit / Write / NotebookEdit call touches. */
export function editedFile(input) {
  const ti = input.tool_input || {};
  return ti.file_path || ti.notebook_path || ti.path || null;
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function binOfPackage(pkgDir) {
  try {
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin && pkg.bin.vvkit;
    return rel && isFile(join(pkgDir, rel)) ? join(pkgDir, rel) : null;
  } catch {
    return null;
  }
}

/**
 * How to run vvkit, as argv without the vvkit arguments, or null when it cannot be found.
 * Order (DECISIONS D-042): $VVKIT_BIN → the project's node_modules/vvkit (walking up) →
 * `vvkit` on PATH (POSIX) → npx shipped with this Node. Windows `.cmd` shims are never spawned:
 * JS entry points run with the current Node.
 */
export function resolveVvkit(cwd, env = process.env) {
  const node = process.execPath;
  if (env.VVKIT_BIN) {
    const bin = resolve(cwd, env.VVKIT_BIN);
    if (!isFile(bin)) return null;
    return /\.[cm]?js$/.test(bin) ? [node, bin] : [bin];
  }
  for (let dir = cwd; ; dir = dirname(dir)) {
    const bin = binOfPackage(join(dir, 'node_modules', 'vvkit'));
    if (bin) return [node, bin];
    if (dirname(dir) === dir) break;
  }
  if (process.platform !== 'win32') {
    for (const dir of (env.PATH || '').split(delimiter).filter(Boolean)) {
      const p = join(dir, 'vvkit');
      try {
        accessSync(p, constants.X_OK);
        if (isFile(p)) return [p];
      } catch {
        /* keep looking */
      }
    }
  }
  if (env.VVKIT_NO_NPX !== '1') {
    const prefix = dirname(node);
    for (const npx of [
      join(prefix, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
      join(prefix, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    ]) {
      if (isFile(npx)) return [node, npx, '--yes', 'vvkit@^0'];
    }
  }
  return null;
}

/**
 * Run vvkit. Never throws. `code` is the CLI exit code, or null when it could not start,
 * timed out or was killed.
 */
export function vvkit(args, cwd, timeoutMs, env = process.env) {
  const cmd = resolveVvkit(cwd, env);
  if (!cmd) return { code: null, stdout: '', stderr: '', missing: true, timedOut: false };
  const [file, ...pre] = cmd;
  const r = spawnSync(file, [...pre, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...env, NO_COLOR: '1', FORCE_COLOR: '0' },
    windowsHide: true,
  });
  const timedOut = r.error?.code === 'ETIMEDOUT' || (r.status === null && r.signal === 'SIGKILL');
  return {
    code: r.error && !timedOut ? null : r.status,
    stdout: r.stdout || '',
    stderr: r.stderr || (r.error && !timedOut ? String(r.error.message) : ''),
    missing: false,
    timedOut,
  };
}

/** Timeout for a vvkit run: $VVKIT_HOOK_TIMEOUT_MS (tests) or the default. */
export function timeoutMs(defaultMs, env = process.env) {
  const v = Number(env.VVKIT_HOOK_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : defaultMs;
}

/** Short description of why vvkit could not give a verdict. */
export function problem(r) {
  if (r.missing) return 'vvkit is not installed (add it with `npm i -D vvkit`, or set VVKIT_BIN)';
  if (r.timedOut) return 'vvkit timed out';
  const detail = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ').slice(0, 300);
  return `vvkit exited ${r.code === null ? 'abnormally' : r.code}${detail ? `: ${detail}` : ''}`;
}

/** Session state in .vvkit/session.json (gitignored). Corrupt or unwritable state is ignored. */
export function state(cwd) {
  const file = join(cwd, '.vvkit', 'session.json');
  let data = {};
  try {
    if (existsSync(file)) data = JSON.parse(readFileSync(file, 'utf8')) || {};
  } catch {
    data = {};
  }
  return {
    data,
    save() {
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(data, null, 2));
        renameSync(tmp, file);
      } catch {
        /* state is best effort */
      }
    },
  };
}

// ───────────── protected paths (same semantics as @vvkit/core util/glob) ─────────────

export const DEFAULT_PROTECTED = [
  'vvkit.config.yaml',
  'vvkit.config.yml',
  'vvkit.config.json',
  '.vvkit/baseline.json',
  '.github/workflows/**',
  '**/stryker.conf.*',
];

/** gitignore-style glob → RegExp: `*`, `**`, `?`, `[...]`, `[!...]`, `{a,b}`; anchored to the whole path. */
export function globToRegExp(glob) {
  let re = '';
  let i = 0;
  const g = glob.replace(/^\.\//, '');
  while (i < g.length) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        const atStart = i === 0 || g[i - 1] === '/';
        const atEnd = i + 2 === g.length || g[i + 2] === '/';
        if (atStart && atEnd) {
          if (i + 2 === g.length) {
            re += '.*';
            i += 2;
          } else {
            re += '(?:.*/)?';
            i += 3;
          }
          continue;
        }
        re += '.*';
        i += 2;
        continue;
      }
      re += '[^/]*';
      i++;
    } else if (c === '?') {
      re += '[^/]';
      i++;
    } else if (c === '[') {
      const end = g.indexOf(']', i + 1);
      if (end === -1) {
        re += '\\[';
        i++;
        continue;
      }
      let body = g.slice(i + 1, end);
      if (body.startsWith('!')) body = `^${body.slice(1)}`;
      re += `[${body.replace(/\\/g, '\\\\')}]`;
      i = end + 1;
    } else if (c === '{') {
      const end = g.indexOf('}', i + 1);
      if (end === -1) {
        re += '\\{';
        i++;
        continue;
      }
      const alts = g
        .slice(i + 1, end)
        .split(',')
        .map((a) => globToRegExp(a).source.slice(1, -1));
      re += `(?:${alts.join('|')})`;
      i = end + 1;
    } else {
      re += /[\\^$.|+()]/.test(c) ? `\\${c}` : c;
      i++;
    }
  }
  return new RegExp(`^${re}$`);
}

export function matchesAny(path, globs) {
  const p = path.replaceAll('\\', '/').replace(/^\.\//, '');
  return globs.some((g) => globToRegExp(g).test(p));
}

const unquote = (s) => {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
};

/**
 * The `protected:` list of a vvkit config (YAML block or flow sequence, or JSON), else the defaults.
 * A tiny reader on purpose: hooks have no dependencies, and only this one key is needed.
 */
export function readProtected(cwd) {
  for (const name of ['vvkit.config.yaml', 'vvkit.config.yml', 'vvkit.config.json']) {
    const file = join(cwd, name);
    if (!existsSync(file)) continue;
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return DEFAULT_PROTECTED;
    }
    if (name.endsWith('.json')) {
      try {
        const v = JSON.parse(text).protected;
        return Array.isArray(v) ? v.map(String) : DEFAULT_PROTECTED;
      } catch {
        return DEFAULT_PROTECTED;
      }
    }
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => /^protected\s*:/.test(l));
    if (at === -1) return DEFAULT_PROTECTED;
    const rest = lines[at].replace(/^protected\s*:\s*/, '').replace(/\s+#.*$/, '');
    if (rest.startsWith('[')) {
      const body = rest.slice(1, rest.lastIndexOf(']'));
      return body.split(',').map(unquote).filter(Boolean);
    }
    const out = [];
    for (const l of lines.slice(at + 1)) {
      if (/^\s*(#.*)?$/.test(l)) continue;
      const m = /^\s+-\s+(.*?)\s*(#.*)?$/.exec(l);
      if (!m) break;
      out.push(unquote(m[1]));
    }
    return out;
  }
  return DEFAULT_PROTECTED;
}
