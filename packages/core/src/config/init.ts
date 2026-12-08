import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectProject } from '../detect/project.js';
import { UsageError } from '../errors.js';
import type { Language } from '../ids.js';
import { CONFIG_FILE_NAMES, DEFAULT_GATES, DEFAULT_PROTECTED } from './defaults.js';

const SCHEMA_URL = 'https://unpkg.com/vvkit/schema/config.schema.json';

function flow(obj: Record<string, unknown>): string {
  return `{ ${Object.entries(obj)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(', ')} }`;
}

/** The starter vvkit.config.yaml written by `vvkit init`. */
export function renderInitConfig(opts: { languages: Language[]; base: string }): string {
  const lines = [
    `# yaml-language-server: $schema=${SCHEMA_URL}`,
    '# vvkit configuration. Reference: docs/04-CLI.md §6',
    'version: 1',
    '',
    'project:',
    ...(opts.languages.length
      ? [`  languages: [${opts.languages.join(', ')}]`]
      : ['  # languages: auto-detected']),
    `  base: ${opts.base}`,
    '  ignore: []',
    '',
    '# Built-in profiles: fast (after each edit), standard (before "done"), full (CI).',
    '# Override one or add your own, for example:',
    '# profiles:',
    '#   standard:',
    '#     extends: fast',
    '#     checks: [test, coverage, assertions, test-smells, mutation, trace]',
    '#     timeoutSec: 180',
    '',
    'gates:',
    ...Object.entries(DEFAULT_GATES).map(([id, gate]) => `  ${id}: ${flow(gate as Record<string, unknown>)}`),
    '',
    '# Files the AI agent may not edit (enforced by the Claude Code plugin).',
    'protected:',
    ...DEFAULT_PROTECTED.map((p) => `  - ${JSON.stringify(p)}`),
    '',
  ];
  return lines.join('\n');
}

/** origin/HEAD's target when git has it recorded, else origin/main. */
export function detectDefaultBase(gitRoot: string | null): string {
  if (!gitRoot) return 'origin/main';
  const head = join(gitRoot, '.git', 'refs', 'remotes', 'origin', 'HEAD');
  if (!existsSync(head)) return 'origin/main';
  const m = /^ref: refs\/remotes\/(.+)$/m.exec(readFileSync(head, 'utf8'));
  return m?.[1]?.trim() ?? 'origin/main';
}

export type GitignoreResult = 'created' | 'added' | 'present';

/** Make sure `.vvkit/` (cache, session state) is gitignored. */
export function ensureGitignore(root: string, entry = '.vvkit/'): GitignoreResult {
  const file = join(root, '.gitignore');
  if (!existsSync(file)) {
    writeFileSync(file, `${entry}\n`);
    return 'created';
  }
  const text = readFileSync(file, 'utf8');
  const bare = entry.replace(/^\/|\/$/g, '');
  const present = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => !l.startsWith('#') && l.replace(/^\/|\/$/g, '') === bare);
  if (present) return 'present';
  writeFileSync(file, `${text}${text.endsWith('\n') || text === '' ? '' : '\n'}${entry}\n`);
  return 'added';
}

export interface InitResult {
  configPath: string;
  languages: Language[];
  base: string;
  gitignore: GitignoreResult;
  overwritten: boolean;
}

/** `vvkit init`: detect the project, write vvkit.config.yaml, gitignore .vvkit/. */
export async function initProject(cwd: string, opts: { force?: boolean } = {}): Promise<InitResult> {
  const project = await detectProject(cwd);
  const existing = CONFIG_FILE_NAMES.map((n) => join(project.root, n)).find((p) => existsSync(p));
  if (existing && !opts.force) {
    const name = existing.slice(project.root.length + 1);
    throw new UsageError(`${name} already exists; use --force to overwrite it`);
  }
  const base = detectDefaultBase(project.gitRoot);
  const configPath = join(project.root, 'vvkit.config.yaml');
  writeFileSync(configPath, renderInitConfig({ languages: project.languages, base }));
  return {
    configPath,
    languages: project.languages,
    base,
    gitignore: ensureGitignore(project.root),
    overwritten: existing !== undefined,
  };
}
