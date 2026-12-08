// Prints its argv and selected env as JSON.
process.stdout.write(
  JSON.stringify({
    args: process.argv.slice(2),
    CI: process.env.CI,
    FORCE_COLOR: process.env.FORCE_COLOR,
    cwd: process.cwd(),
    X: process.env.X,
  }),
);
