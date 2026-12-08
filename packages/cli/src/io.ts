/** Everything a command touches outside its arguments; injectable for in-process tests. */
export interface IO {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  stdoutIsTTY: boolean;
  /** Aborted on SIGINT. */
  signal: AbortSignal;
}

/** Colors only on a TTY, and never when NO_COLOR is set or FORCE_COLOR=0 (https://no-color.org). */
export function useColor(io: IO): boolean {
  if (io.env.NO_COLOR !== undefined && io.env.NO_COLOR !== '') return false;
  if (io.env.FORCE_COLOR === '0') return false;
  if (io.env.FORCE_COLOR !== undefined && io.env.FORCE_COLOR !== '') return true;
  return io.stdoutIsTTY;
}

/** Default report format: pretty for humans at a TTY, json for machines (and always json when CI=true). */
export function defaultFormat(io: IO): 'pretty' | 'json' {
  return io.stdoutIsTTY && io.env.CI !== 'true' && io.env.CI !== '1' ? 'pretty' : 'json';
}
