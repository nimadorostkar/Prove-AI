import { relative, sep } from 'node:path';
import type { CheckId, Language } from '../ids.js';
import { TOOL_CATALOG, type ToolDef } from './catalog.js';
import { detectProject, type ProjectInfo } from './project.js';
import { detectTools, type DetectToolsOptions, type ToolInfo } from './tools.js';

export interface CheckCoverage {
  language: Language | 'any';
  check: CheckId | 'scope';
  /** Name of the tool that will be used, when one is available. */
  satisfiedBy?: string;
  /** Preferred tool to install when none is available. */
  suggest?: { tool: string; install: string };
}

export interface MissingTool {
  tool: string;
  install: string;
  /** What it is needed for, e.g. "node test". */
  neededFor: string[];
}

export interface DoctorReport {
  project: ProjectInfo;
  tools: ToolInfo[];
  checks: CheckCoverage[];
  missing: MissingTool[];
  ok: boolean;
}

export interface DoctorOptions extends DetectToolsOptions {
  /** Only report checks in this list (e.g. the union of the configured profiles). */
  checks?: readonly CheckId[];
}

export async function runDoctor(cwd: string, opts: DoctorOptions = {}): Promise<DoctorReport> {
  const project = await detectProject(cwd);
  const catalog: readonly ToolDef[] = opts.catalog ?? TOOL_CATALOG;
  const tools = await detectTools(project, { ...opts, catalog });
  const byName = new Map(tools.map((t) => [t.name, t]));

  const coverage: CheckCoverage[] = [];
  const missing = new Map<string, MissingTool>();
  const need = (tool: ToolInfo, what: string) => {
    const m = missing.get(tool.name) ?? { tool: tool.name, install: tool.install, neededFor: [] };
    m.neededFor.push(what);
    missing.set(tool.name, m);
  };

  const git = byName.get('git');
  if (git) {
    coverage.push({
      language: 'any',
      check: 'scope',
      ...(git.available ? { satisfiedBy: 'git' } : { suggest: { tool: 'git', install: git.install } }),
    });
    if (!git.available) need(git, 'scope (git diff)');
  }

  for (const lang of ['any', ...(opts.languages ?? project.languages)] as const) {
    const defs = catalog.filter((d) => d.language === lang);
    const checks = [...new Set(defs.flatMap((d) => d.checks))].filter(
      (c) => !opts.checks || opts.checks.includes(c),
    );
    for (const check of checks) {
      const candidates = defs.filter((d) => d.checks.includes(check)).map((d) => byName.get(d.name)!);
      const found = candidates.find((t) => t.available);
      if (found) {
        coverage.push({ language: lang, check, satisfiedBy: found.name });
      } else {
        const first = candidates[0]!;
        coverage.push({ language: lang, check, suggest: { tool: first.name, install: first.install } });
        need(first, lang === 'any' ? check : `${lang} ${check}`);
      }
    }
  }
  const missingList = [...missing.values()];
  return { project, tools, checks: coverage, missing: missingList, ok: missingList.length === 0 };
}

function shortPath(p: string, root: string): string {
  const rel = relative(root, p);
  return rel && !rel.startsWith('..') && !rel.startsWith(sep) ? rel.replaceAll('\\', '/') : p;
}

function projectLine(r: DoctorReport): string {
  const p = r.project;
  const parts = [
    `languages: ${p.languages.length ? p.languages.join(', ') : 'none detected'}`,
    ...(p.packageManager ? [`package manager: ${p.packageManager}`] : []),
    ...(p.workspaces.length ? [`workspaces: ${p.workspaces.length}`] : []),
    `git: ${p.gitRoot ? 'yes' : 'no'}`,
  ];
  return parts.join(' · ');
}

export function formatDoctor(
  r: DoctorReport,
  format: 'pretty' | 'json' | 'agent',
  opts: { color?: boolean } = {},
): string {
  if (format === 'json') return JSON.stringify(r, null, 2);
  if (format === 'agent') {
    const head = r.ok
      ? `VVKIT DOCTOR: OK (${projectLine(r)})`
      : `VVKIT DOCTOR: ${r.missing.length} missing tool${r.missing.length === 1 ? '' : 's'} (${projectLine(r)})`;
    const lines = [head];
    for (const m of r.missing) lines.push(`- ${m.tool} (${m.neededFor.join(', ')}): ${m.install}`);
    const avail = r.tools
      .filter((t) => t.available)
      .map((t) => (t.version ? `${t.name} ${t.version}` : t.name));
    if (avail.length) lines.push(`Available: ${avail.join(', ')}`);
    if (!r.project.languages.length) lines.push('No supported language detected (node, python, go).');
    return lines.join('\n');
  }

  const c = (code: number, s: string) => (opts.color ? `\u001b[${code}m${s}\u001b[0m` : s);
  const ok = c(32, '✔');
  const bad = c(31, '✖');
  const lines = ['vvkit doctor', `${r.project.root}`, projectLine(r), '', 'Tools'];
  const w = Math.max(...r.tools.map((t) => t.name.length), 4);
  for (const t of r.tools) {
    lines.push(
      t.available
        ? `  ${ok} ${t.name.padEnd(w)}  ${(t.version ?? '?').padEnd(10)} ${shortPath(t.path ?? '', r.project.root)}`
        : `  ${bad} ${t.name.padEnd(w)}  ${c(2, 'missing')}`,
    );
  }
  lines.push('', 'Checks');
  for (const cov of r.checks) {
    const label = `  ${cov.language.padEnd(6)} ${cov.check.padEnd(11)}`;
    lines.push(
      cov.satisfiedBy
        ? `${label} ${ok} ${cov.satisfiedBy}`
        : `${label} ${bad} missing → ${cov.suggest?.install ?? '?'}`,
    );
  }
  if (!r.project.languages.length) lines.push('', 'No supported language detected (node, python, go).');
  if (r.missing.length) {
    lines.push('', `Missing tools (${r.missing.length}). Install with:`);
    for (const m of r.missing) lines.push(`  ${m.install}`);
  } else {
    lines.push('', 'All tools needed by the configured checks are available.');
  }
  return lines.join('\n');
}
