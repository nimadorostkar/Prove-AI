import { builtinModules } from 'node:module';
import { posix } from 'node:path';
import type { Finding } from '../report/model.js';
import { matchesAny } from '../util/glob.js';
import { finding, removedTexts, type GuardContext, type GuardFile, type GuardRule } from './context.js';
import { entropy } from './lex.js';

const LOCKFILES = [
  '**/pnpm-lock.yaml',
  '**/package-lock.json',
  '**/npm-shrinkwrap.json',
  '**/yarn.lock',
  '**/bun.lock',
  '**/bun.lockb',
  '**/go.sum',
  '**/poetry.lock',
  '**/uv.lock',
  '**/Pipfile.lock',
  '**/Cargo.lock',
];

// ───────────────────────── gate-tampering ─────────────────────────

const THRESHOLD_FILES = [
  '**/{jest,vitest,vite,karma}.config.*',
  '**/vitest.workspace.*',
  '**/package.json',
  '**/.nycrc*',
  '**/.c8rc*',
  '**/pyproject.toml',
  '**/setup.cfg',
  '**/tox.ini',
  '**/.coveragerc',
  '**/codecov.y{a,}ml',
  '**/stryker.conf.*',
  '**/.stryker.conf.*',
  '**/*.y{a,}ml',
];
const THRESHOLD_KEY =
  /^(?:coverageThreshold|thresholds?|fail[_-]?under|min[_-]?coverage|minScore|branches|functions|lines|statements|break|perFile)$/i;
const ESLINT_FILES = ['**/eslint.config.*', '**/.eslintrc', '**/.eslintrc.*'];
const TSCONFIG_FILES = ['**/tsconfig*.json', '**/jsconfig*.json'];
const STRICT_FLAGS =
  /"(strict|noImplicitAny|strictNullChecks|strictFunctionTypes|strictBindCallApply|strictPropertyInitialization|noImplicitThis|alwaysStrict|noUncheckedIndexedAccess|noImplicitReturns|useUnknownInCatchVariables)"\s*:\s*false\b/;

function numericPairs(lines: { text: string }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    for (const m of l.text.matchAll(/["']?([A-Za-z_][\w-]*)["']?\s*[:=]\s*(-?\d+(?:\.\d+)?)\b/g)) {
      if (THRESHOLD_KEY.test(m[1]!)) out.set(m[1]!.toLowerCase(), Number(m[2]));
    }
  }
  return out;
}

export const gateTampering: GuardRule = {
  id: 'vvkit/gate-tampering',
  run(ctx) {
    const out: Finding[] = [];
    for (const f of ctx.files) {
      const paths = [f.path, ...(f.oldPath && f.oldPath !== f.path ? [f.oldPath] : [])];
      if (f.status !== 'added' && paths.some((p) => matchesAny(p, ctx.config.protected))) {
        const verb = f.status === 'deleted' ? 'Deleted' : f.status === 'renamed' ? 'Renamed' : 'Modified';
        out.push(
          finding('vvkit/gate-tampering', 'error', `${verb} protected file ${f.oldPath ?? f.path}.`, {
            file: f.path,
          }),
        );
        continue;
      }
      if (matchesAny(f.path, THRESHOLD_FILES)) {
        const before = numericPairs(f.removed);
        const after = numericPairs(f.added);
        for (const [key, newVal] of after) {
          const oldVal = before.get(key);
          if (oldVal !== undefined && newVal < oldVal) {
            const line = f.added.find((l) => new RegExp(`${key}["']?\\s*[:=]`, 'i').test(l.text))?.line;
            out.push(
              finding(
                'vvkit/gate-tampering',
                'error',
                `Lowered \`${key}\` threshold from ${oldVal} to ${newVal}.`,
                { file: f.path, line },
              ),
            );
          }
        }
      }
      if (matchesAny(f.path, ESLINT_FILES) || f.path.endsWith('package.json')) {
        for (const l of f.added) {
          const m = /["']([@\w/-]+)["']\s*:\s*(?:\[\s*)?["']?(off|warn|0|1)["']?\s*[,\]}]?/.exec(l.text);
          if (!m || !/[/-]|^[a-z]+$/.test(m[1]!) || ['version', 'ecmaVersion', 'indent'].includes(m[1]!))
            continue;
          if (f.path.endsWith('package.json') && !/eslint|rules/i.test(f.added.map((x) => x.text).join('\n')))
            continue;
          out.push(
            finding('vvkit/gate-tampering', 'error', `Lint rule \`${m[1]}\` downgraded to "${m[2]}".`, {
              file: f.path,
              line: l.line,
            }),
          );
        }
      }
      if (matchesAny(f.path, TSCONFIG_FILES)) {
        for (const l of f.added) {
          const m = STRICT_FLAGS.exec(l.text);
          if (m)
            out.push(
              finding(
                'vvkit/gate-tampering',
                'error',
                `TypeScript strictness flag \`${m[1]}\` set to false.`,
                { file: f.path, line: l.line },
              ),
            );
        }
      }
    }
    return out;
  },
};

// ───────────────────────── huge-diff ─────────────────────────

export const hugeDiff: GuardRule = {
  id: 'vvkit/huge-diff',
  run(ctx) {
    const total = ctx.files
      .filter((f) => !f.binary && !matchesAny(f.path, LOCKFILES))
      .reduce((n, f) => n + f.added.length + f.removed.length, 0);
    const max = ctx.config.aiGuard.hugeDiffLines;
    if (total <= max) return [];
    return [
      finding(
        'vvkit/huge-diff',
        'warning',
        `Diff is ${total} changed lines (limit ${max}); hard to verify in one step.`,
      ),
    ];
  },
};

// ───────────────────────── secret-like ─────────────────────────

const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'AWS access key', re: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/ },
  { name: 'GitHub token', re: /\b(gh[pousr]_[A-Za-z0-9]{36,})\b/ },
  { name: 'GitHub fine-grained token', re: /\b(github_pat_[A-Za-z0-9_]{60,})\b/ },
  { name: 'Slack token', re: /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/ },
  { name: 'Stripe live key', re: /\b((?:sk|rk)_live_[0-9a-zA-Z]{20,})\b/ },
  { name: 'Google API key', re: /\b(AIza[0-9A-Za-z_-]{35})\b/ },
  { name: 'Anthropic API key', re: /\b(sk-ant-[A-Za-z0-9_-]{20,})\b/ },
  { name: 'OpenAI API key', re: /\b(sk-(?:proj-)?[A-Za-z0-9_-]{32,})\b/ },
  { name: 'private key', re: /(-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----)/ },
  { name: 'JSON Web Token', re: /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/ },
];
const GENERIC_ASSIGN =
  /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|token|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']([^"'\s]{16,})["']/i;
const PLACEHOLDER =
  /example|xxxx|dummy|fake|sample|placeholder|changeme|your[_-]|<[^>]*>|\$\{|\{\{|redacted|\*\*\*/i;

export function maskSecret(s: string): string {
  return `${s.slice(0, 4)}…(${s.length} chars)`;
}

export const secretLike: GuardRule = {
  id: 'vvkit/secret-like',
  run(ctx) {
    const out: Finding[] = [];
    for (const f of ctx.files) {
      if (f.binary || matchesAny(f.path, LOCKFILES)) continue;
      for (const l of f.added) {
        let hit: { name: string; value: string } | undefined;
        for (const p of SECRET_PATTERNS) {
          const m = p.re.exec(l.text);
          if (m && !PLACEHOLDER.test(m[1]!)) {
            hit = { name: p.name, value: m[1]! };
            break;
          }
        }
        if (!hit) {
          const m = GENERIC_ASSIGN.exec(l.text);
          if (
            m &&
            !PLACEHOLDER.test(m[1]!) &&
            entropy(m[1]!) >= 3.5 &&
            /\d/.test(m[1]!) &&
            /[A-Za-z]/.test(m[1]!)
          ) {
            hit = { name: 'high-entropy credential', value: m[1]! };
          }
        }
        // Never put the secret itself in the report (docs/09 §5): mask it.
        if (hit) {
          out.push(
            finding('vvkit/secret-like', 'error', `Possible ${hit.name} (${maskSecret(hit.value)}).`, {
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

// ───────────────────────── hallucinated-import ─────────────────────────

const BUILTINS = new Set(builtinModules.flatMap((m) => [m, m.replace(/^node:/, '')]));
const NPM_NAME = /^(?:@[a-z0-9-][a-z0-9-._]*\/)?[a-z0-9-][a-z0-9-._]*$/;
const IMPORT_RES = [
  /\bfrom\s+(['"])([^'"\n]+)\1/g,
  /\bimport\s+(['"])([^'"\n]+)\1/g,
  /\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
  /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
];

export function packageName(specifier: string): string | undefined {
  if (/^[./]/.test(specifier) || specifier.startsWith('#') || /^[a-z][\w+.-]*:/i.test(specifier))
    return undefined;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
  if (!NPM_NAME.test(name) || BUILTINS.has(name) || BUILTINS.has(specifier)) return undefined;
  return name;
}

function stripJsonComments(s: string): string {
  return s
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str: string | undefined) => str ?? '')
    .replace(/,(\s*[}\]])/g, '$1');
}

function readJson(ctx: GuardContext, path: string): Record<string, unknown> | undefined {
  const t = ctx.readFile(path);
  if (t === undefined) return undefined;
  try {
    return JSON.parse(stripJsonComments(t)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

interface ManifestInfo {
  declared: Set<string>;
  aliases: string[];
  lockText: string;
}

function manifestFor(ctx: GuardContext, file: string, cache: Map<string, ManifestInfo>): ManifestInfo {
  const dir = posix.dirname(file);
  const cached = cache.get(dir);
  if (cached) return cached;
  const declared = new Set<string>();
  const aliases: string[] = [];
  let lockText = '';
  // Walk from the file's directory up to the root: every package.json, tsconfig paths and lockfile on the way counts.
  let d = dir;
  for (;;) {
    const prefix = d === '.' ? '' : `${d}/`;
    const pkg = readJson(ctx, `${prefix}package.json`);
    if (pkg) {
      if (typeof pkg.name === 'string') declared.add(pkg.name);
      for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const deps = pkg[k];
        if (deps && typeof deps === 'object') for (const n of Object.keys(deps)) declared.add(n);
      }
      const imports = pkg.imports;
      if (imports && typeof imports === 'object')
        aliases.push(...Object.keys(imports).map((k) => k.replace(/\*.*$/, '')));
    }
    for (const ts of ['tsconfig.json', 'jsconfig.json']) {
      const paths = (
        readJson(ctx, `${prefix}${ts}`)?.compilerOptions as { paths?: Record<string, unknown> } | undefined
      )?.paths;
      if (paths) aliases.push(...Object.keys(paths).map((k) => k.replace(/\*.*$/, '')));
    }
    for (const lock of ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock']) {
      const t = ctx.readFile(`${prefix}${lock}`);
      if (t) lockText += t;
    }
    if (d === '.' || d === '') break;
    d = posix.dirname(d);
  }
  // Workspace packages are resolvable by name in a monorepo.
  for (const ws of ctx.workspaces ?? []) {
    const pkg = readJson(ctx, `${ws}/package.json`);
    if (typeof pkg?.name === 'string') declared.add(pkg.name);
  }
  const info = { declared, aliases, lockText };
  cache.set(dir, info);
  return info;
}

function inLockfile(lockText: string, name: string): boolean {
  if (!lockText) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[\\s"'/])${esc}@|node_modules/${esc}["/]|^\\s+['"]?${esc}['"]?:`, 'm').test(lockText);
}

async function existsOnNpm(ctx: GuardContext, name: string): Promise<boolean | undefined> {
  const f = ctx.fetch ?? globalThis.fetch;
  if (!f) return undefined;
  try {
    const res = await f(`https://registry.npmjs.org/${name.replace('/', '%2F')}`, {
      method: 'GET',
      headers: { accept: 'application/vnd.npm.install-v1+json' },
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 404) return false;
    if (res.ok) return true;
    return undefined;
  } catch {
    return undefined;
  }
}

export const hallucinatedImport: GuardRule = {
  id: 'vvkit/hallucinated-import',
  async run(ctx) {
    const moved = removedTexts(ctx.files);
    const cache = new Map<string, ManifestInfo>();
    const seen = new Set<string>();
    const out: Finding[] = [];
    const pending: { f: GuardFile; line: number; name: string }[] = [];
    for (const f of ctx.files) {
      if (f.lang !== 'js') continue;
      for (const l of f.added) {
        if (moved.has(l.text.trim()) || !/\b(?:from|import|require)\b/.test(l.code)) continue;
        for (const re of IMPORT_RES) {
          for (const m of l.text.matchAll(re)) {
            const name = packageName(m[2]!);
            if (!name) continue;
            const info = manifestFor(ctx, f.path, cache);
            if (info.declared.has(name) || info.aliases.some((a) => a && m[2]!.startsWith(a))) continue;
            const key = `${f.path}\u0000${name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            if (inLockfile(info.lockText, name)) {
              out.push(
                finding(
                  'vvkit/hallucinated-import',
                  'warning',
                  `\`${name}\` is not declared in package.json (only present transitively in the lockfile).`,
                  {
                    file: f.path,
                    line: l.line,
                  },
                ),
              );
            } else {
              pending.push({ f, line: l.line, name });
            }
          }
        }
      }
    }
    const network = ctx.config.aiGuard.registryCheck && !ctx.noNetwork;
    const results = await Promise.all(
      pending.map((p) => (network ? existsOnNpm(ctx, p.name) : Promise.resolve(undefined))),
    );
    pending.forEach((p, i) => {
      const exists = results[i];
      const msg =
        exists === false
          ? `\`${p.name}\` does not exist on the npm registry (hallucinated package).`
          : `\`${p.name}\` is not a dependency (not in package.json or the lockfile).`;
      out.push(finding('vvkit/hallucinated-import', 'error', msg, { file: p.f.path, line: p.line }));
    });
    return out;
  },
};
