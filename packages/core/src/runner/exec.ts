import { execa } from 'execa';

export const DEFAULT_MAX_OUTPUT_BYTES = 5 * 1024 * 1024;

export interface RunToolOptions {
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  /** Per-stream capture cap; the rest is drained and dropped. */
  maxOutputBytes?: number;
  input?: string;
}

export interface ToolOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  /** Set when the process could not be started (e.g. ENOENT). */
  spawnError?: string;
}

class CappedBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  constructor(private readonly max: number) {}
  push(chunk: Buffer): void {
    if (this.size >= this.max) {
      if (chunk.length > 0) this.truncated = true;
      return;
    }
    const room = this.max - this.size;
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room));
      this.size = this.max;
      this.truncated = true;
    } else {
      this.chunks.push(chunk);
      this.size += chunk.length;
    }
  }
  text(): string {
    const s = Buffer.concat(this.chunks).toString('utf8');
    return this.truncated ? `${s}\n…[vvkit: output truncated at ${this.max} bytes]` : s;
  }
}

/**
 * Run an external tool. argv only — never a shell string, never `shell: true`.
 * Never throws for tool failures: exit codes, timeouts, aborts and spawn errors are all in the result.
 */
export async function runTool(argv: readonly string[], opts: RunToolOptions): Promise<ToolOutput> {
  const [file, ...args] = argv;
  if (file === undefined) throw new Error('runTool: empty argv');
  const max = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const out = new CappedBuffer(max);
  const err = new CappedBuffer(max);
  const started = performance.now();

  const sub = execa(file, args, {
    cwd: opts.cwd,
    reject: false,
    buffer: false,
    extendEnv: true,
    env: { CI: '1', FORCE_COLOR: '0', ...opts.env },
    windowsHide: true,
    forceKillAfterDelay: 2000,
    ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
    ...(opts.signal ? { cancelSignal: opts.signal } : {}),
    ...(opts.input !== undefined ? { input: opts.input } : { stdin: 'ignore' as const }),
  });
  sub.stdout?.on('data', (c: Buffer) => out.push(c));
  sub.stderr?.on('data', (c: Buffer) => err.push(c));

  const r = await sub;
  const durationMs = Math.round(performance.now() - started);
  const spawned = typeof r.exitCode === 'number' || r.isTerminated;
  const result: ToolOutput = {
    exitCode: typeof r.exitCode === 'number' ? r.exitCode : null,
    stdout: out.text(),
    stderr: err.text(),
    durationMs,
    timedOut: r.timedOut === true,
    aborted: r.isCanceled === true,
    truncated: out.truncated || err.truncated,
  };
  if (!spawned && !result.timedOut && !result.aborted) {
    result.spawnError = (r as { code?: string }).code ?? r.shortMessage ?? 'failed to start';
  }
  return result;
}
