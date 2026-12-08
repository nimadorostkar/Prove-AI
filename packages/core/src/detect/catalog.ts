import type { CheckId, Language } from '../ids.js';

export type PackageManager = 'pnpm' | 'yarn' | 'npm' | 'bun';
export type PythonManager = 'uv' | 'poetry' | 'pip';

/** How a tool is installed. */
export type Install =
  | { kind: 'node'; pkg: string }
  | { kind: 'python'; pkg: string }
  | { kind: 'go'; module: string }
  | { kind: 'text'; text: string };

export interface ToolDef {
  name: string;
  bin: string;
  /** Which language's checks it serves ('any' = language-independent). */
  language: Language | 'any';
  checks: CheckId[];
  /** Args that print the version; null when the tool has no version flag. */
  versionArgs: string[] | null;
  /** Resolve from node_modules/.bin (node tools) or a project virtualenv (python tools) before PATH. */
  local?: 'node' | 'python';
  install: Install;
}

/**
 * Known tools, in preference order per (language, check) — the first available one is used.
 * docs/02 §3 default tool map.
 */
export const TOOL_CATALOG: readonly ToolDef[] = [
  {
    name: 'git',
    bin: 'git',
    language: 'any',
    checks: [],
    versionArgs: ['--version'],
    install: { kind: 'text', text: 'install git: https://git-scm.com/downloads' },
  },
  {
    name: 'gitleaks',
    bin: 'gitleaks',
    language: 'any',
    checks: ['secrets'],
    versionArgs: ['version'],
    install: { kind: 'go', module: 'github.com/zricethezav/gitleaks/v8@latest' },
  },
  {
    name: 'semgrep',
    bin: 'semgrep',
    language: 'any',
    checks: ['sast'],
    versionArgs: ['--version'],
    install: { kind: 'text', text: 'pipx install semgrep' },
  },
  {
    name: 'osv-scanner',
    bin: 'osv-scanner',
    language: 'any',
    checks: ['deps'],
    versionArgs: ['--version'],
    install: { kind: 'go', module: 'github.com/google/osv-scanner/v2/cmd/osv-scanner@latest' },
  },

  {
    name: 'prettier',
    bin: 'prettier',
    language: 'node',
    checks: ['format'],
    versionArgs: ['--version'],
    local: 'node',
    install: { kind: 'node', pkg: 'prettier' },
  },
  {
    name: 'biome',
    bin: 'biome',
    language: 'node',
    checks: ['format', 'lint'],
    versionArgs: ['--version'],
    local: 'node',
    install: { kind: 'node', pkg: '@biomejs/biome' },
  },
  {
    name: 'eslint',
    bin: 'eslint',
    language: 'node',
    checks: ['lint'],
    versionArgs: ['--version'],
    local: 'node',
    install: { kind: 'node', pkg: 'eslint' },
  },
  {
    name: 'tsc',
    bin: 'tsc',
    language: 'node',
    checks: ['typecheck'],
    versionArgs: ['--version'],
    local: 'node',
    install: { kind: 'node', pkg: 'typescript' },
  },
  {
    name: 'vitest',
    bin: 'vitest',
    language: 'node',
    checks: ['test', 'coverage'],
    versionArgs: ['--version'],
    local: 'node',
    install: { kind: 'node', pkg: 'vitest' },
  },
  {
    name: 'jest',
    bin: 'jest',
    language: 'node',
    checks: ['test', 'coverage'],
    versionArgs: ['--version'],
    local: 'node',
    install: { kind: 'node', pkg: 'jest' },
  },
  {
    name: 'stryker',
    bin: 'stryker',
    language: 'node',
    checks: ['mutation'],
    versionArgs: ['--version'],
    local: 'node',
    install: { kind: 'node', pkg: '@stryker-mutator/core' },
  },

  {
    name: 'ruff',
    bin: 'ruff',
    language: 'python',
    checks: ['format', 'lint'],
    versionArgs: ['--version'],
    local: 'python',
    install: { kind: 'python', pkg: 'ruff' },
  },
  {
    name: 'black',
    bin: 'black',
    language: 'python',
    checks: ['format'],
    versionArgs: ['--version'],
    local: 'python',
    install: { kind: 'python', pkg: 'black' },
  },
  {
    name: 'mypy',
    bin: 'mypy',
    language: 'python',
    checks: ['typecheck'],
    versionArgs: ['--version'],
    local: 'python',
    install: { kind: 'python', pkg: 'mypy' },
  },
  {
    name: 'pyright',
    bin: 'pyright',
    language: 'python',
    checks: ['typecheck'],
    versionArgs: ['--version'],
    local: 'python',
    install: { kind: 'python', pkg: 'pyright' },
  },
  {
    name: 'pytest',
    bin: 'pytest',
    language: 'python',
    checks: ['test'],
    versionArgs: ['--version'],
    local: 'python',
    install: { kind: 'python', pkg: 'pytest' },
  },
  {
    name: 'coverage',
    bin: 'coverage',
    language: 'python',
    checks: ['coverage'],
    versionArgs: ['--version'],
    local: 'python',
    install: { kind: 'python', pkg: 'coverage' },
  },
  {
    name: 'mutmut',
    bin: 'mutmut',
    language: 'python',
    checks: ['mutation'],
    versionArgs: ['--version'],
    local: 'python',
    install: { kind: 'python', pkg: 'mutmut' },
  },

  {
    name: 'go',
    bin: 'go',
    language: 'go',
    checks: ['typecheck', 'test', 'coverage', 'build'],
    versionArgs: ['version'],
    install: { kind: 'text', text: 'install Go: https://go.dev/dl/' },
  },
  {
    name: 'gofmt',
    bin: 'gofmt',
    language: 'go',
    checks: ['format'],
    versionArgs: null,
    install: { kind: 'text', text: 'install Go: https://go.dev/dl/' },
  },
  {
    name: 'golangci-lint',
    bin: 'golangci-lint',
    language: 'go',
    checks: ['lint'],
    versionArgs: ['--version'],
    install: { kind: 'go', module: 'github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest' },
  },
  {
    name: 'gremlins',
    bin: 'gremlins',
    language: 'go',
    checks: ['mutation'],
    versionArgs: ['--version'],
    install: { kind: 'go', module: 'github.com/go-gremlins/gremlins/cmd/gremlins@latest' },
  },
  {
    name: 'govulncheck',
    bin: 'govulncheck',
    language: 'go',
    checks: ['deps'],
    versionArgs: ['-version'],
    install: { kind: 'go', module: 'golang.org/x/vuln/cmd/govulncheck@latest' },
  },
];

const NODE_ADD: Record<PackageManager, string> = {
  pnpm: 'pnpm add -D',
  yarn: 'yarn add -D',
  npm: 'npm i -D',
  bun: 'bun add -d',
};

const PY_ADD: Record<PythonManager, string> = {
  uv: 'uv add --dev',
  poetry: 'poetry add --group dev',
  pip: 'pip install',
};

/** The exact command a user should run to install a tool in this project. */
export function installCommand(
  def: ToolDef,
  project: { packageManager: PackageManager | null; pythonManager: PythonManager | null },
): string {
  switch (def.install.kind) {
    case 'node':
      return `${NODE_ADD[project.packageManager ?? 'npm']} ${def.install.pkg}`;
    case 'python':
      return `${PY_ADD[project.pythonManager ?? 'pip']} ${def.install.pkg}`;
    case 'go':
      return `go install ${def.install.module}`;
    case 'text':
      return def.install.text;
  }
}
