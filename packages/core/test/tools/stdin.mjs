// Echoes stdin to stdout.
let s = '';
process.stdin.on('data', (d) => (s += d)).on('end', () => process.stdout.write(s.toUpperCase()));
