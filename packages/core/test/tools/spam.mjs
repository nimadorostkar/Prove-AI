// Writes argv[2] bytes of "a" to stdout and argv[3] bytes of "b" to stderr.
const out = Number(process.argv[2] ?? 0);
const err = Number(process.argv[3] ?? 0);
const chunk = 64 * 1024;
for (let i = 0; i < out; i += chunk) process.stdout.write('a'.repeat(Math.min(chunk, out - i)));
for (let i = 0; i < err; i += chunk) process.stderr.write('b'.repeat(Math.min(chunk, err - i)));
