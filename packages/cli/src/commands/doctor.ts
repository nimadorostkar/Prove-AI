import { formatDoctor, loadConfig, resolveProfile, runDoctor, type CheckId } from '@vvkit/core';
import type { GlobalOptions } from '../index.js';
import { defaultFormat, useColor, type IO } from '../io.js';

/** `vvkit doctor`: informational, exits 0 even when tools are missing (exit 2 on a bad config). */
export async function doctorCommand(
  io: IO,
  opts: GlobalOptions & { format?: 'pretty' | 'json' | 'agent' },
): Promise<number> {
  const config = await loadConfig(io.cwd, opts.config);
  const checks = new Set<CheckId>();
  for (const name of Object.keys(config.profiles))
    for (const c of resolveProfile(config, name).checks) checks.add(c);

  const cacheDir = io.env.VVKIT_CACHE_DIR;
  const report = await runDoctor(io.cwd, {
    env: io.env,
    checks: [...checks],
    ...(cacheDir ? { cacheDir } : {}),
    ...(config.project.languages ? { languages: config.project.languages } : {}),
  });
  const format = opts.format ?? defaultFormat(io);
  io.stdout(`${formatDoctor(report, format, { color: useColor(io) })}\n`);
  return 0;
}
