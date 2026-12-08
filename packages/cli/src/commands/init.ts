import { relative } from 'node:path';
import { initProject, loadConfig, resolveProfile, runDoctor, type CheckId } from '@vvkit/core';
import type { GlobalOptions } from '../index.js';
import { useColor, type IO } from '../io.js';

export async function initCommand(io: IO, opts: GlobalOptions & { force?: boolean }): Promise<number> {
  const r = await initProject(io.cwd, { force: opts.force ?? false });
  const say = (s: string) => {
    if (!opts.quiet) io.stdout(`${s}\n`);
  };
  const ok = useColor(io) ? '\u001b[32m✔\u001b[0m' : '✔';
  const rel = relative(io.cwd, r.configPath) || r.configPath;

  say(
    `${ok} ${r.overwritten ? 'overwrote' : 'wrote'} ${rel} (languages: ${r.languages.join(', ') || 'none detected'}; base: ${r.base})`,
  );
  if (r.gitignore === 'created') say(`${ok} created .gitignore with .vvkit/`);
  else if (r.gitignore === 'added') say(`${ok} added .vvkit/ to .gitignore`);

  const config = await loadConfig(io.cwd);
  const checks = new Set<CheckId>();
  for (const name of Object.keys(config.profiles))
    for (const c of resolveProfile(config, name).checks) checks.add(c);
  const doctor = await runDoctor(io.cwd, { env: io.env, checks: [...checks] });

  if (doctor.missing.length) {
    say('');
    say(`Missing tools (${doctor.missing.length}); checks that need them are skipped until installed:`);
    for (const m of doctor.missing) say(`  ${m.install.padEnd(70)} # ${m.neededFor.join(', ')}`);
  } else {
    say(`${ok} all tools for the configured checks are available`);
  }
  say('');
  say('Next: run `npx vvkit check` (or `npx vvkit doctor` for details).');
  return 0;
}
