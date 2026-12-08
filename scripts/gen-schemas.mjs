// Regenerate schema/*.json from the zod schemas in @vvkit/core (run `pnpm schema`).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { schemaFiles } from '../packages/core/dist/index.js';

const root = join(import.meta.dirname, '..', 'schema');
for (const [name, text] of Object.entries(schemaFiles())) {
  writeFileSync(join(root, name), text);
  console.log(`wrote schema/${name}`);
}
