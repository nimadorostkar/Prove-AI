import { createRequire } from 'node:module';
import { CommanderError, Command, Option } from 'commander';
import { ConfigError, EnvironmentError, UsageError } from '@vvkit/core';
import { doctorCommand } from './commands/doctor.js';
import { initCommand } from './commands/init.js';
import type { IO } from './io.js';

export type { IO } from './io.js';

export const EXIT = { pass: 0, fail: 1, usage: 2, environment: 3, interrupted: 130 } as const;

const pkg = createRequire(import.meta.url)('../package.json') as { version: string };
export const VERSION = pkg.version;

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
