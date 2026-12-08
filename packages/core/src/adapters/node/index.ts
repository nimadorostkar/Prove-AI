import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isTestFile } from '../../ai-guards/lex.js';
import type { CheckContext, CheckRun, Prepared } from '../../checks/types.js';
import { computeDiffCoverage } from '../../checks/diff-coverage.js';
import { installCommand, TOOL_CATALOG, type ToolDef } from '../../detect/catalog.js';
import type { ToolInfo } from '../../detect/tools.js';
import {
  parseBiomeJson,
  parseEslintJson,
  parseJestJson,
  parseJUnit,
  parseLcov,
  parsePrettierList,
  parseTsc,
  summarizeTests,
  testFindings,
  type FileCoverage,
  type TestCaseResult,
} from '../../parsers/index.js';
import { makeFinding, type Finding } from '../../report/model.js';
import { runTool, type ToolOutput } from '../../runner/exec.js';

const JS_EXT = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/;
const TS_EXT = /\.(?:ts|tsx|mts|cts)$/;

export const isNodeCode = (p: string) => JS_EXT.test(p) && !/\.d\.[cm]?ts$/.test(p);

const ESLINT_CONFIGS = [
  ...['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map((e) => `eslint.config.${e}`),
  ...['', '.js', '.cjs', '.json', '.yml', '.yaml'].map((e) => `.eslintrc${e}`),
];
const BIOME_CONFIGS = ['biome.json', 'biome.jsonc'];
const VITEST_CONFIGS = ['vitest', 'vite'].flatMap((n) =>
  ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((e) => `${n}.config.${e}`),
);
const JEST_CONFIGS = ['ts', 'js', 'mjs', 'cjs', 'json'].map((e) => `jest.config.${e}`);

// ───────────────────────── helpers ─────────────────────────

/** Walk from `start` up to `stop` (inclusive) and return the first directory containing one of `names`. */
function findUp(start: string, stop: string | null, names: readonly string[]): string | undefined {
  let dir = resolve(start);
  for (;;) {
    for (const n of names) if (existsSync(join(dir, n))) return join(dir, n);
    if (stop && resolve(stop) === dir) return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function packageJsonHas(root: string, key: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    return key in pkg;
  } catch {
    return false;
  }
}

const defOf = (name: string): ToolDef | undefined => TOOL_CATALOG.find((d) => d.name === name);

/**
 * argv prefix for a Node tool. Runs the package's JS entry with the current Node
 * (`node <pkg>/bin.js`) instead of the `node_modules/.bin` shim, so Windows `.cmd`
 * shims are never spawned and no shell is needed (DECISIONS D-003).
 */
export function nodeToolArgv(tool: ToolInfo): string[] {
  const def = defOf(tool.name);
  if (!tool.path) return [tool.name];
  if (def?.install.kind === 'node') {
    const nodeModules = dirname(dirname(tool.path));
    const pkgDir = join(nodeModules, def.install.pkg);
    try {
      const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
        bin?: string | Record<string, string>;
      };
      const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[def.bin];
      if (rel && existsSync(join(pkgDir, rel))) return [process.execPath, join(pkgDir, rel)];
    } catch {
      /* fall back to the shim */
    }
  }
  return [tool.path];
}

function toolEnv(ctx: CheckContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx.env)) if (v !== undefined) out[k] = v;
  return out;
}

async function exec(
  ctx: CheckContext,
  argv: string[],
  signal: AbortSignal,
  cwd = ctx.root,
): Promise<ToolOutput> {
  const out = await runTool(argv, { cwd, signal, env: toolEnv(ctx) });
  if (out.aborted || out.timedOut) throw new Error(out.timedOut ? 'timed out' : 'aborted');
  return out;
}

const tail = (s: string, n = 600) => {
  const t = s.trim();
  return t.length > n ? `…${t.slice(-n)}` : t;
};

const failure = (name: string, out: ToolOutput, why?: string): CheckRun => ({
  findings: [],
  error: out.spawnError
    ? `${name} could not start: ${out.spawnError}`
    : `${name} ${why ?? `exited ${out.exitCode}`}${out.truncated ? ' (output truncated)' : ''}: ${tail(`${out.stderr}\n${out.stdout}`) || '(no output)'}`,
});

function tryParse<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

const available = (ctx: CheckContext, name: string) => ctx.tools.find((t) => t.name === name && t.available);

function missing(ctx: CheckContext, name: string): Prepared {
  const t = ctx.tools.find((x) => x.name === name);
  const def = defOf(name);
  return {
    kind: 'missing',
    tool: name,
    install: t?.install ?? (def ? installCommand(def, ctx.project) : `install ${name}`),
  };
}

const toolRef = (t: ToolInfo) => ({ name: t.name, ...(t.version ? { version: t.version } : {}) });

const runsAll = (ctx: CheckContext) => ctx.scope.mode === 'all' || ctx.scope.mode === 'full-fallback';

/** Files to hand to a file-scoped tool, or ['.'] when the whole project is in scope. */
function targets(ctx: CheckContext, filter: (p: string) => boolean = () => true): string[] {
  return runsAll(ctx) ? ['.'] : ctx.scope.files.filter(filter);
}

// ───────────────────────── format ─────────────────────────

export async function prepareFormat(ctx: CheckContext): Promise<Prepared> {
  const stop = ctx.project.gitRoot;
  const biome = available(ctx, 'biome');
  const useBiome = biome && findUp(ctx.root, stop, BIOME_CONFIGS);
  const tool = useBiome ? biome : (available(ctx, 'prettier') ?? biome);
  if (!tool) return missing(ctx, 'prettier');
  const files = targets(ctx);
  if (!files.length) return { kind: 'skip', reason: 'no files in scope' };

  if (tool.name === 'biome') {
    const argv = [...nodeToolArgv(tool), 'format', '--reporter=json', '--no-errors-on-unmatched', ...files];
    return {
      kind: 'run',
      tool: toolRef(tool),
      cacheParts: argv.slice(1),
      run: async (signal) => {
        const out = await exec(ctx, argv, signal);
        const findings = tryParse(() => parseBiomeJson(out.stdout, ctx.root, 'format'));
        return findings ? { findings } : failure('biome format', out, 'produced unreadable output');
      },
    };
  }

  const argv = [
    ...nodeToolArgv(tool),
    '--list-different',
    '--ignore-unknown',
    '--no-error-on-unmatched-pattern',
    ...files,
  ];
  return {
    kind: 'run',
    tool: toolRef(tool),
    cacheParts: argv.slice(1),
    run: async (signal) => {
      const out = await exec(ctx, argv, signal);
      if (out.exitCode === 0 || out.exitCode === 1)
        return { findings: parsePrettierList(out.stdout, ctx.root) };
      // Exit 2: some files could not be parsed. Report those as findings; anything else is a tool error.
      const parseErrors: Finding[] = [];
      for (const line of out.stderr.split(/\r?\n/)) {
        const m = /^\[error\] (.+?): (SyntaxError.*)$/.exec(line);
        if (m)
          parseErrors.push(
            makeFinding({
              checkId: 'format',
              ruleId: 'format/parse-error',
              severity: 'error',
              message: m[2]!,
              location: {
                file: m[1]!.replaceAll('\\', '/'),
                startLine: Number(/\((\d+):\d+\)/.exec(m[2]!)?.[1] ?? 0),
              },
              fixHint: 'Fix the syntax error.',
            }),
          );
      }
      if (parseErrors.length)
        return { findings: [...parsePrettierList(out.stdout, ctx.root), ...parseErrors] };
      return failure('prettier', out);
    },
  };
}

// ───────────────────────── lint ─────────────────────────

export async function prepareLint(ctx: CheckContext): Promise<Prepared> {
  const stop = ctx.project.gitRoot;
  const eslint = available(ctx, 'eslint');
  const biome = available(ctx, 'biome');
  const eslintConfigured =
    findUp(ctx.root, stop, ESLINT_CONFIGS) !== undefined || packageJsonHas(ctx.root, 'eslintConfig');
  const biomeConfigured = findUp(ctx.root, stop, BIOME_CONFIGS) !== undefined;
  const tool = eslint && eslintConfigured ? eslint : biome && biomeConfigured ? biome : undefined;
  if (!tool) {
    if (eslintConfigured) return missing(ctx, 'eslint');
    if (biomeConfigured) return missing(ctx, 'biome');
    return { kind: 'skip', reason: 'no linter configured (add eslint.config.js or biome.json)' };
  }
  const files = targets(ctx, (p) => JS_EXT.test(p));
  if (!files.length) return { kind: 'skip', reason: 'no JS/TS files in scope' };

  if (tool.name === 'biome') {
    const argv = [...nodeToolArgv(tool), 'lint', '--reporter=json', '--no-errors-on-unmatched', ...files];
    return {
      kind: 'run',
      tool: toolRef(tool),
      cacheParts: argv.slice(1),
      run: async (signal) => {
        const out = await exec(ctx, argv, signal);
        const findings = tryParse(() => parseBiomeJson(out.stdout, ctx.root, 'lint'));
        return findings ? { findings } : failure('biome lint', out, 'produced unreadable output');
      },
    };
  }

  const major = Number(tool.version?.split('.')[0] ?? 9);
  const argv = [
    ...nodeToolArgv(tool),
    '--format',
    'json',
    ...(major >= 9 ? ['--no-warn-ignored'] : []),
    ...files,
  ];
  return {
    kind: 'run',
    tool: toolRef(tool),
    cacheParts: argv.slice(1),
    run: async (signal) => {
      const out = await exec(ctx, argv, signal);
      if (out.exitCode !== 0 && out.exitCode !== 1) return failure('eslint', out);
      const findings = tryParse(() => parseEslintJson(out.stdout, ctx.root));
      return findings ? { findings } : failure('eslint', out, 'produced unreadable output');
    },
  };
}

// ───────────────────────── typecheck ─────────────────────────

/** tsconfig.json files to run: the nearest one for each changed file, or root + workspaces for a full run. */
export function tsconfigsFor(ctx: CheckContext): string[] {
  const out = new Set<string>();
  if (runsAll(ctx)) {
    for (const dir of [ctx.root, ...ctx.project.workspaces.map((w) => join(ctx.root, w))]) {
      if (existsSync(join(dir, 'tsconfig.json'))) out.add(join(dir, 'tsconfig.json'));
    }
    return [...out];
  }
  for (const f of ctx.scope.files.filter((p) => JS_EXT.test(p))) {
    const found = findUp(dirname(join(ctx.root, f)), ctx.root, ['tsconfig.json']);
    if (found) out.add(found);
  }
  return [...out].sort();
}

export async function prepareTypecheck(ctx: CheckContext): Promise<Prepared> {
  const configs = tsconfigsFor(ctx);
  if (!configs.length) {
    const anyTs = runsAll(ctx) || ctx.scope.files.some((p) => TS_EXT.test(p));
    return {
      kind: 'skip',
      reason: anyTs ? 'no tsconfig.json covers the files in scope' : 'no TypeScript in scope',
    };
  }
  const tsc = available(ctx, 'tsc');
  if (!tsc) return missing(ctx, 'tsc');
  const base = nodeToolArgv(tsc);
  return {
    kind: 'run',
    tool: toolRef(tsc),
    cacheParts: configs,
    run: async (signal) => {
      const seen = new Set<string>();
      const findings: Finding[] = [];
      for (const cfg of configs) {
        const cwd = dirname(cfg);
        const out = await exec(ctx, [...base, '--noEmit', '--pretty', 'false', '-p', cfg], signal, cwd);
        if (out.exitCode === 0) continue;
        const found = parseTsc(out.stdout, ctx.root, cwd);
        if (!found.length) return failure(`tsc -p ${cfg}`, out);
        for (const f of found) {
          const key = `${f.fingerprint}:${f.location?.startLine}:${f.location?.startCol}`;
          if (!seen.has(key)) {
            seen.add(key);
            findings.push(f);
          }
        }
      }
      return { findings, message: `${configs.length} tsconfig${configs.length === 1 ? '' : 's'} checked` };
    },
  };
}

// ───────────────────────── tests + coverage ─────────────────────────

interface TestRun {
  tool: ToolInfo;
  cases: TestCaseResult[];
  coverage: Map<string, FileCoverage> | null;
  /** Changed files the run was scoped to; null = the whole suite. */
  related: string[] | null;
  error?: string;
}

interface TestPlan {
  tool: ToolInfo;
  /** Coverage provider package when coverage can be collected, else null. */
  coverage: { ok: true } | { ok: false; pkg: string };
  related: string[] | null;
  sources: string[];
}

function pickTestRunner(ctx: CheckContext): { tool?: ToolInfo; want: string } {
  const stop = ctx.project.gitRoot;
  const vitest = available(ctx, 'vitest');
  const jest = available(ctx, 'jest');
  const prefersJest = findUp(ctx.root, stop, JEST_CONFIGS) !== undefined || packageJsonHas(ctx.root, 'jest');
  const prefersVitest = findUp(ctx.root, stop, VITEST_CONFIGS) !== undefined;
  if (prefersJest && !prefersVitest) return jest ? { tool: jest, want: 'jest' } : { want: 'jest' };
  if (vitest) return { tool: vitest, want: 'vitest' };
  if (jest) return { tool: jest, want: 'jest' };
  return { want: 'vitest' };
}

function planTests(ctx: CheckContext): TestPlan | Prepared {
  const { tool, want } = pickTestRunner(ctx);
  if (!tool) return missing(ctx, want);
  const all = runsAll(ctx) || ctx.profile.name === 'full';
  const changed = ctx.scope.files.filter(isNodeCode);
  if (!all && !changed.length) return { kind: 'skip', reason: 'no JS/TS changes in scope' };
  const sources = changed.filter((f) => !isTestFile(f, ctx.config.project.testPatterns));
  let coverage: TestPlan['coverage'] = { ok: true };
  if (tool.name === 'vitest') {
    const provider = ['@vitest/coverage-v8', '@vitest/coverage-istanbul'].some((p) =>
      findUp(ctx.root, ctx.project.gitRoot, [join('node_modules', p, 'package.json')]),
    );
    if (!provider) coverage = { ok: false, pkg: '@vitest/coverage-v8' };
  }
  return { tool, coverage, related: all ? null : changed, sources };
}

const isPlan = (p: TestPlan | Prepared): p is TestPlan => 'tool' in p && !('kind' in p);

/** One test-runner invocation per vvkit run, shared by the `test` and `coverage` checks. */
function getTestRun(ctx: CheckContext, plan: TestPlan, signal: AbortSignal): Promise<TestRun> {
  const key = 'node:test-run';
  let p = ctx.shared.get(key) as Promise<TestRun> | undefined;
  if (!p) {
    p = runTests(ctx, plan, signal);
    ctx.shared.set(key, p);
  }
  return p;
}

async function runTests(ctx: CheckContext, plan: TestPlan, signal: AbortSignal): Promise<TestRun> {
  const { tool, related, sources } = plan;
  const dir = join(ctx.tmpDir, 'node-tests');
  const covDir = join(dir, 'coverage');
  const withCoverage = plan.coverage.ok;
  const base: TestRun = { tool, cases: [], coverage: null, related };

  let argv: string[];
  let reportFile: string;
  if (tool.name === 'jest') {
    reportFile = join(dir, 'jest.json');
    argv = [
      ...nodeToolArgv(tool),
      '--ci',
      '--json',
      `--outputFile=${reportFile}`,
      '--passWithNoTests',
      ...(withCoverage
        ? [
            '--coverage',
            '--coverageReporters=lcov',
            `--coverageDirectory=${covDir}`,
            ...(runsAll(ctx) ? [] : sources.map((f) => `--collectCoverageFrom=${f}`)),
          ]
        : []),
      ...(related ? ['--findRelatedTests', ...related] : []),
    ];
  } else {
    reportFile = join(dir, 'junit.xml');
    argv = [
      ...nodeToolArgv(tool),
      ...(related ? ['related', ...related, '--run'] : ['run']),
      '--passWithNoTests',
      '--reporter=junit',
      `--outputFile=${reportFile}`,
      ...(withCoverage
        ? [
            '--coverage.enabled=true',
            '--coverage.reporter=lcov',
            `--coverage.reportsDirectory=${covDir}`,
            '--coverage.reportOnFailure=true',
            ...(runsAll(ctx) ? [] : sources.map((f) => `--coverage.include=${f}`)),
          ]
        : []),
    ];
  }

  const out = await exec(ctx, argv, signal);
  if (!existsSync(reportFile))
    return {
      ...base,
      error: failure(tool.name, out, `produced no test report (exit ${out.exitCode})`).error!,
    };
  const text = readFileSync(reportFile, 'utf8');
  const cases = tryParse(() =>
    tool.name === 'jest' ? parseJestJson(text, ctx.root) : parseJUnit(text, ctx.root),
  );
  if (!cases) return { ...base, error: `${tool.name} wrote an unreadable test report` };
  const lcovFile = join(covDir, 'lcov.info');
  const coverage =
    withCoverage && existsSync(lcovFile) ? parseLcov(readFileSync(lcovFile, 'utf8'), ctx.root) : null;
  const failed = cases.some((c) => c.status === 'failed' || c.status === 'error');
  if (out.exitCode !== 0 && !failed) {
    return {
      ...base,
      cases,
      coverage,
      error: failure(tool.name, out, `exited ${out.exitCode} although no test failed`).error!,
    };
  }
  return { ...base, cases, coverage };
}

export async function prepareTest(ctx: CheckContext): Promise<Prepared> {
  const plan = planTests(ctx);
  if (!isPlan(plan)) return plan;
  ctx.scope.impactedTests = plan.related ?? [];
  return {
    kind: 'run',
    tool: toolRef(plan.tool),
    cacheParts: [plan.tool.name, String(plan.coverage.ok), ...(plan.related ?? ['<all>'])],
    run: async (signal) => {
      const r = await getTestRun(ctx, plan, signal);
      if (r.error) return { findings: [], error: r.error };
      const s = summarizeTests(r.cases);
      const added = new Set(
        ctx.scope.diff.filter((f) => f.status === 'added' && f.newPath).map((f) => f.newPath!),
      );
      const skippedNew = r.cases.filter((c) => c.status === 'skipped' && c.file && added.has(c.file)).length;
      const scopeNote = r.related
        ? ` (related to ${r.related.length} changed file${r.related.length === 1 ? '' : 's'})`
        : '';
      return {
        findings: testFindings(r.cases, ctx.root),
        metrics: { passed: s.passed, failed: s.failed, skipped: s.skipped, total: s.total, skippedNew },
        message:
          s.total === 0
            ? `no tests found${scopeNote}`
            : `${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped${scopeNote}`,
      };
    },
  };
}

export async function prepareCoverage(ctx: CheckContext): Promise<Prepared> {
  const plan = planTests(ctx);
  if (!isPlan(plan)) return plan;
  if (!plan.coverage.ok) {
    const pkg = plan.coverage.pkg;
    return {
      kind: 'missing',
      tool: pkg,
      install: installCommand(
        {
          name: pkg,
          bin: pkg,
          language: 'node',
          checks: [],
          versionArgs: null,
          install: { kind: 'node', pkg },
        },
        ctx.project,
      ),
    };
  }
  if (!plan.sources.length && ctx.scope.mode !== 'all')
    return { kind: 'skip', reason: 'no changed source files (only tests or config)' };
  return {
    kind: 'run',
    tool: toolRef(plan.tool),
    cacheParts: [plan.tool.name, ...(plan.related ?? ['<all>'])],
    run: async (signal) => {
      const r = await getTestRun(ctx, plan, signal);
      if (r.error) return { findings: [], error: r.error };
      if (!r.coverage) return { findings: [], error: `${plan.tool.name} wrote no lcov coverage report` };
      const sources = runsAll(ctx)
        ? Object.keys(ctx.scope.hunks).filter(
            (f) => isNodeCode(f) && !isTestFile(f, ctx.config.project.testPatterns),
          )
        : plan.sources;
      const dc = computeDiffCoverage(ctx.scope.hunks, r.coverage, sources);
      const note = dc.unknown.length ? `; no coverage data for ${dc.unknown.join(', ')}` : '';
      return {
        findings: dc.findings,
        metrics: {
          ...(dc.percent !== null ? { diffCoverage: dc.percent } : {}),
          coveredLines: dc.covered,
          executableLines: dc.executable,
        },
        message:
          dc.percent === null
            ? `no executable changed lines${note}`
            : `diff coverage ${dc.percent}% (${dc.covered}/${dc.executable} lines)${note}`,
      };
    },
  };
}
