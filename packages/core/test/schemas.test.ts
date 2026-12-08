import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { schemaFiles } from '../src/schemas.js';

const root = join(import.meta.dirname, '..', '..', '..', 'schema');

describe('published JSON Schemas', () => {
  it.each(Object.entries(schemaFiles()))('schema/%s is up to date (run `pnpm schema`)', (name, text) => {
    expect(readFileSync(join(root, name), 'utf8')).toBe(text);
  });

  it('config schema rejects unknown top-level keys', () => {
    const s = JSON.parse(schemaFiles()['config.schema.json']!);
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(['version']);
  });
});
