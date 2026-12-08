import { CommanderError, Command, InvalidArgumentError, Option } from 'commander';
import {
  CHECK_IDS,
  ConfigError,
  EnvironmentError,
  OUTPUT_FORMATS,
  UsageError,
  type OutputFormat,
} from '@vvkit/core';
import { checkCommand, type CheckOptions } from './commands/check.js';
import { doctorCommand } from './commands/doctor.js';
import { explainCommand } from './commands/explain.js';
import { initCommand } from './commands/init.js';
import { reportCommand } from './commands/report.js';
import type { IO } from './io.js';
import { VERSION } from './version.js';

export type { IO } from './io.js';

export const EXIT = { pass: 0, fail: 1, usage: 2, environment: 3, interrupted: 130 } as const;

export { VERSION } from './version.js';

const positiveInt = (name: string) => (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError(`${name} must be a positive integer`);
  return n;
};
const nonNegativeInt = (name: string) => (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError(`${name} must be a non-negative integer`);
  return n;
};
const positiveNumber = (name: string) => (v: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new InvalidArgumentError(`${name} must be a positive number`);
  return n;
};
/** Comma-separated list; the option may also be repeated. */
const list = (v: string, prev: string[] = []) => [
  ...prev,
  ...v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
];

export interface GlobalOptions {
  config?: string;
  quiet?: boolean;
  verbose?: boolean;
  debug?: boolean;
}

function buildProgram(io: IO, setCode: (code: number) => void): Command {
  const program = new Command('vvkit')
    .description('Verification & validation gates for AI-written code')
    .version(VERSION, '-V, --version')
    .option('--config <path>', 'config file (default: vvkit.config.yaml, searched up to the git root)')
    .option('-q, --quiet', 'print only errors')
    .option('--verbose', 'print more detail')
    .option('--debug', 'print debug information (stack traces)')
    .showHelpAfterError('(run `vvkit --help` for usage)')
    .exitOverride()
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr });

  const globals = () => program.opts<GlobalOptions>();

  program
    .command('init')
    .description(
      'detect languages and tools; write vvkit.config.yaml; gitignore .vvkit/; print what is missing',
    )
    .option('--force', 'overwrite an existing config file')
    .action(async (opts: { force?: boolean }) => setCode(await initCommand(io, { ...globals(), ...opts })));

  program
    .command('doctor')
    .description('show detected tools and versions, and the exact install command for missing ones')
    .addOption(new Option('--format <format>', 'output format').choices(['pretty', 'json', 'agent']))
    .action(async (opts: { format?: 'pretty' | 'json' | 'agent' }) =>
      setCode(await doctorCommand(io, { ...globals(), ...opts })),
    );

  program
    .command('check')
    .description('run the checks of a profile on the changed code and print the report')
    .option(
      '--profile <name>',
      'fast | standard | full | a custom profile (default: $VVKIT_PROFILE or standard)',
    )
    .option('--files <a,b,c>', 'explicit scope instead of the git diff (repeatable)', list)
    .option('--base <ref>', 'diff base (default: merge-base with origin/main)')
    .option('--all', 'ignore the diff and check the whole repository')
    .option('--only <ids>', `run only these checks (${CHECK_IDS.join(', ')})`, list)
    .option('--skip <ids>', 'skip these checks', list)
    .addOption(new Option('--format <format>', 'pretty (TTY) / json (otherwise)').choices(OUTPUT_FORMATS))
    .option('--out <file>', 'write the report to a file; stdout shows a summary line')
    .option(
      '--max-findings <n>',
      'limit findings in agent output (default 15)',
      nonNegativeInt('--max-findings'),
    )
    .option('--budget-tokens <n>', 'agent output token budget (default 1500)', positiveInt('--budget-tokens'))
    .addOption(new Option('--fail-on <level>', 'severity that fails a gate').choices(['error', 'warning']))
    .option('--no-cache', 'do not read or write the result cache')
    .option('--concurrency <n>', 'parallel checks (default: CPUs - 1)', positiveInt('--concurrency'))
    .option(
      '--seed <n>',
      'seed for property and mutation tests (recorded in the report)',
      nonNegativeInt('--seed'),
    )
    .option(
      '--timeout <sec>',
      'per-check timeout in seconds (overrides the profile)',
      positiveNumber('--timeout'),
    )
    .option('--allow-missing', 'missing tools are skipped, even in the full profile and on CI')
    .action(async (opts: CheckOptions) => setCode(await checkCommand(io, { ...globals(), ...opts })));

  program
    .command('explain')
    .description('explain a rule: why it exists, bad and good examples, the fix, the forbidden fix')
    .argument('[ruleId]', 'e.g. vvkit/test-skipped (omit to list all rules)')
    .addOption(new Option('--format <format>', 'output format').choices(['pretty', 'json']))
    .action((ruleId: string | undefined, opts: { format?: 'pretty' | 'json' }) =>
      setCode(explainCommand(io, ruleId, opts)),
    );

  program
    .command('report')
    .description('re-format a saved JSON report')
    .argument('<file>', 'a report written by `vvkit check --format json --out <file>`')
    .addOption(new Option('--format <format>', 'output format (default pretty)').choices(OUTPUT_FORMATS))
    .option('--max-findings <n>', 'limit findings in agent output', nonNegativeInt('--max-findings'))
    .option('--budget-tokens <n>', 'agent output token budget', positiveInt('--budget-tokens'))
    .action((file: string, opts: { format?: OutputFormat; maxFindings?: number; budgetTokens?: number }) =>
      setCode(reportCommand(io, file, opts)),
    );

  return program;
}

/** Run the CLI and return the exit code (0 pass · 1 gate failed · 2 usage/config · 3 environment · 130 interrupted). */
export async function main(argv: readonly string[], io: IO): Promise<number> {
  let code: number = EXIT.pass;
  const program = buildProgram(io, (c) => (code = c));
  try {
    await program.parseAsync([...argv], { from: 'user' });
    if (io.signal.aborted) return EXIT.interrupted;
    return code;
  } catch (e) {
    if (io.signal.aborted) return EXIT.interrupted;
    if (e instanceof CommanderError) {
      // --help and --version exit 0; every parse error is a usage error.
      return e.exitCode === 0 ? EXIT.pass : EXIT.usage;
    }
    if (e instanceof ConfigError || e instanceof UsageError) {
      io.stderr(`vvkit: ${e.message}\n`);
      return EXIT.usage;
    }
    if (e instanceof EnvironmentError) {
      io.stderr(`vvkit: ${e.message}\n`);
      return EXIT.environment;
    }
    const err = e instanceof Error ? e : new Error(String(e));
    io.stderr(`vvkit: internal error: ${err.message}\n`);
    if (program.opts<GlobalOptions>().debug && err.stack) io.stderr(`${err.stack}\n`);
    return EXIT.environment;
  }
}
