import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@vvkit/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)) } },
  test: { name: 'cli', include: ['test/**/*.test.ts'], testTimeout: 30000 },
});
