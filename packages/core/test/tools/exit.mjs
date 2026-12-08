// Writes argv[3] to stderr and exits with code argv[2].
process.stderr.write(process.argv[3] ?? '');
process.exit(Number(process.argv[2] ?? 0));
