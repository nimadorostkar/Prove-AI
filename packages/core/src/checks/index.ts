import {
  prepareCoverage,
  prepareFormat,
  prepareLint,
  prepareTest,
  prepareTypecheck,
} from '../adapters/node/index.js';
import { runGuards } from '../ai-guards/index.js';
import { CHECK_IDS, type CheckId, type Language } from '../ids.js';
import { makeFinding } from '../report/model.js';
import { runTool } from '../runner/exec.js';
import type { Check, CheckCategory, CheckContext, CheckRun, Prepared } from './types.js';

export type { Check, CheckCategory, CheckContext, CheckRun, Prepared } from './types.js';
export { computeDiffCoverage, type DiffCoverageResult } from './diff-coverage.js';

/** Checks that are part of the catalog but not implemented yet; they are skipped with this note. */
const NOT_YET: Partial<Record<CheckId, string>> = {
  secrets:
    'gitleaks integration is not implemented yet; the vvkit/secret-like guard (ai-guard) still scans the diff',
};

const CATEGORY: Record<CheckId, CheckCategory> = {
  typecheck: 'static',
  'ai-guard': 'ai-guard',
  secrets: 'security',
  lint: 'static',
  format: 'static',
  build: 'static',
  test: 'dynamic',
  acceptance: 'validation',
  property: 'dynamic',
  assertions: 'test-quality',
  'test-smells': 'test-quality',
  flaky: 'test-quality',
  coverage: 'dynamic',
  mutation: 'test-quality',
  trace: 'validation',
  sast: 'security',
  deps: 'security',
  license: 'security',
  complexity: 'static',
  duplication: 'static',
};

const DESCRIPTION: Record<CheckId, string> = {
  typecheck: 'Type errors, including invented fields and imports',
  'ai-guard':
    'Diff guards against gaming: skipped/deleted tests, suppressions, gate tampering, stubs, secrets',
  secrets: 'Secrets in the diff (gitleaks)',
  lint: 'Linter errors',
  format: 'Formatter differences',
  build: 'The project builds',
  test: 'Impacted tests pass',
  acceptance: 'Acceptance tests for requirements pass',
  property: 'Property-based tests pass',
  assertions: 'Tests actually assert something',
  'test-smells': 'Weak or misleading tests',
  flaky: 'New tests pass repeatedly and in random order',
  coverage: 'Changed lines are executed by tests (diff coverage)',
  mutation: 'Tests detect injected faults (mutation score)',
  trace: 'Every requirement has a passing test',
  sast: 'Static security analysis',
  deps: 'Known-vulnerable dependencies',
  license: 'Dependency licenses',
  complexity: 'Function complexity',
  duplication: 'Copy-paste duplication',
};

type Prepare = (ctx: CheckContext) => Promise<Prepared>;

const NODE: Partial<Record<CheckId, Prepare>> = {
  format: prepareFormat,
  lint: prepareLint,
  typecheck: prepareTypecheck,
  test: prepareTest,
  coverage: prepareCoverage,
};

export const languagesOf = (ctx: CheckContext): Language[] =>
  ctx.config.project.languages ?? ctx.project.languages;

/** A check implemented by language adapters. Phase 1 ships the Node adapter. */
function languageCheck(id: CheckId): Prepare {
  return async (ctx) => {
    const langs = languagesOf(ctx);
    const node = NODE[id];
    if (langs.includes('node') && node) return node(ctx);
    const others = langs.filter((l) => l !== 'node');
    return {
      kind: 'skip',
      reason: others.length
        ? `${others.join('/')} support is not implemented yet`
        : 'no supported language detected (Node, Python, Go)',
    };
  };
}

/** `tools.<check>.<lang>.command` override: run it as-is; exit 0 = pass. */
function overrideCheck(id: CheckId, fallback: Prepare): Prepare {
  return async (ctx) => {
    const lang = languagesOf(ctx).find((l) => ctx.config.tools[id]?.[l]);
    const command = lang ? ctx.config.tools[id]?.[lang]?.command : undefined;
    if (!command) return fallback(ctx);
    return {
      kind: 'run',
      tool: { name: command[0]! },
      cacheParts: command,
      run: async (signal): Promise<CheckRun> => {
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(ctx.env)) if (v !== undefined) env[k] = v;
        const out = await runTool(command, { cwd: ctx.root, signal, env });
        if (out.aborted || out.timedOut) throw new Error(out.timedOut ? 'timed out' : 'aborted');
        if (out.spawnError)
          return { findings: [], error: `${command[0]} could not start: ${out.spawnError}` };
        if (out.exitCode === 0) return { findings: [] };
        return {
          findings: [
            makeFinding({
              checkId: id,
              ruleId: `${id}/command-failed`,
              severity: 'error',
              message: `\`${command.join(' ')}\` exited ${out.exitCode}.`,
              evidence: `${out.stderr}\n${out.stdout}`.trim().slice(-400),
            }),
          ],
        };
      },
    };
  };
}

const aiGuard: Prepare = async (ctx) => {
  if (ctx.scope.mode === 'full-fallback')
    return { kind: 'skip', reason: 'not a git repository: guards need a diff' };
  return {
    kind: 'run',
    cacheParts: [String(ctx.noNetwork)],
    run: async () => {
      const findings = await runGuards({
        root: ctx.root,
        config: ctx.config,
        diff: ctx.scope.diff,
        workspaces: ctx.project.workspaces,
        noNetwork: ctx.noNetwork,
        ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
      });
      return {
        findings,
        message: `${ctx.scope.diff.length} changed file${ctx.scope.diff.length === 1 ? '' : 's'} scanned`,
      };
    },
  };
};

const notYet =
  (id: CheckId): Prepare =>
  async () => ({ kind: 'skip', reason: NOT_YET[id] ?? 'not implemented yet' });

function prepareFor(id: CheckId): Prepare {
  if (id === 'ai-guard') return aiGuard;
  if (NODE[id]) return overrideCheck(id, languageCheck(id));
  return overrideCheck(id, notYet(id));
}

/** The registry: every check in the catalog, in priority order. */
export const CHECKS: Readonly<Record<CheckId, Check>> = Object.fromEntries(
  CHECK_IDS.map((id) => [
    id,
    { id, category: CATEGORY[id], description: DESCRIPTION[id], prepare: prepareFor(id) } satisfies Check,
  ]),
) as Record<CheckId, Check>;
