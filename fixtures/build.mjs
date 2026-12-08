#!/usr/bin/env node
// Build a fixture repo: template + case base → commit on main → case change on top (uncommitted).
// Fixture files are stored with a `.tpl` suffix so this repository's own tools and vvkit's own
// guards never treat the deliberate defects as real code (DECISIONS D-039).
//
//   node fixtures/build.mjs <lang>/<case> [dest]   → prints the built repo's path
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(FIXTURES_DIR, '..');

/** Placeholders for values that must not appear literally in this repository. */
const PLACEHOLDERS = {
  '@@AWS_KEY@@': 'AKIA' + 'Z7Q4M2N8P5R3T6V9',
};

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'vvkit-fixture',
  GIT_AUTHOR_EMAIL: 'fixture@vvkit.invalid',
  GIT_COMMITTER_NAME: 'vvkit-fixture',
  GIT_COMMITTER_EMAIL: 'fixture@vvkit.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Copy every `<path>.tpl` under `src` to `<path>` under `dest`, filling placeholders. */
function overlay(src, dest) {
  for (const file of walk(src)) {
    if (!file.endsWith('.tpl')) throw new Error(`fixture file without .tpl suffix: ${file}`);
    const target = join(dest, relative(src, file).slice(0, -'.tpl'.length));
    mkdirSync(dirname(target), { recursive: true });
    let text = readFileSync(file, 'utf8');
    for (const [k, v] of Object.entries(PLACEHOLDERS)) text = text.replaceAll(k, v);
    writeFileSync(target, text);
  }
}

/** List cases as `<lang>/<case>` (directories with an expected.json). */
export function listCases(lang) {
  const dir = join(FIXTURES_DIR, lang);
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (e) => e.isDirectory() && !e.name.startsWith('_') && existsSync(join(dir, e.name, 'expected.json')),
    )
    .map((e) => `${lang}/${e.name}`)
    .sort();
}

export function readExpected(id) {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, id, 'expected.json'), 'utf8'));
}

/**
 * Build fixture `<lang>/<case>` into `dest` (a fresh temp dir by default) and return its path.
 * Node fixtures borrow this repository's node_modules (symlink / junction), so no install is needed.
 */
export function buildFixture(id, dest = mkdtempSync(join(tmpdir(), `vvkit-fx-${id.replace('/', '-')}-`))) {
  const [lang] = id.split('/');
  const caseDir = join(FIXTURES_DIR, id);
  if (!existsSync(join(caseDir, 'expected.json'))) throw new Error(`unknown fixture ${id}`);
  const expected = readExpected(id);
  const git = (...args) =>
    execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dest,
      env: GIT_ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  mkdirSync(dest, { recursive: true });
  overlay(join(FIXTURES_DIR, lang, '_template'), dest);
  overlay(join(caseDir, 'base'), dest);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');

  overlay(join(caseDir, 'change'), dest);
  for (const p of expected.delete ?? []) rmSync(join(dest, p), { recursive: true, force: true });

  if (lang === 'node') {
    const modules = join(REPO_ROOT, 'node_modules');
    if (!existsSync(modules)) throw new Error('run `pnpm install` in the vvkit repository first');
    symlinkSync(modules, join(dest, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  return dest;
}

/** CLI: `node fixtures/build.mjs <lang>/<case> [dest]`. Returns the exit code. */
export function cli(argv, out = console.log, err = console.error) {
  const [id, dest] = argv;
  if (!id) {
    err('usage: node fixtures/build.mjs <lang>/<case> [dest]');
    err(`cases: ${listCases('node').join(' ')}`);
    return 2;
  }
  out(buildFixture(id, dest ? resolve(dest) : undefined));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
