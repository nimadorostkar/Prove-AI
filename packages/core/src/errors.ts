import { basename } from 'node:path';

export interface ConfigIssue {
  path: string;
  message: string;
}

/** Invalid config or flags. CLI exit code 2. */
export class ConfigError extends Error {
  readonly exitCode = 2;
  constructor(
    readonly issues: ConfigIssue[],
    readonly source: string | null = null,
  ) {
    const prefix = source ? `${basename(source)}: ` : 'config: ';
    super(issues.map((i) => `${prefix}${i.path}: ${i.message}`).join('\n'));
    this.name = 'ConfigError';
  }
}

/** Bad command-line usage. CLI exit code 2. */
export class UsageError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** Environment problem: tool crash, timeout, missing required tool. CLI exit code 3. */
export class EnvironmentError extends Error {
  readonly exitCode = 3;
  constructor(message: string) {
    super(message);
    this.name = 'EnvironmentError';
  }
}
