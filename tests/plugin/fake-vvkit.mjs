// Stand-in for the vvkit CLI in hook tests. Behaviour comes from env vars:
//   FAKE_LOG        append {argv, cwd} as one JSON line per call
//   FAKE_STDOUT     text to print     FAKE_STDERR  text for stderr
//   FAKE_EXIT       exit code (default 0)   FAKE_SLEEP_MS  delay before exiting
import { appendFileSync } from 'node:fs';

if (process.env.FAKE_LOG) {
  appendFileSync(
    process.env.FAKE_LOG,
    `${JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() })}\n`,
  );
}
const finish = () => {
  if (process.env.FAKE_STDOUT) process.stdout.write(process.env.FAKE_STDOUT);
  if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
  process.exit(Number(process.env.FAKE_EXIT ?? 0));
};
const ms = Number(process.env.FAKE_SLEEP_MS ?? 0);
if (ms > 0) setTimeout(finish, ms);
else finish();
