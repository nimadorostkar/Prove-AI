// Plugin layout and formats as verified against the official Claude Code docs (DECISIONS D-017..D-023).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatRuleTable } from '../../packages/core/src/rules/catalog.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const PLUGIN = join(ROOT, 'plugin');
const read = (...p: string[]) => readFileSync(join(...p), 'utf8');
const json = (...p: string[]) => JSON.parse(read(...p)) as Record<string, unknown>;

function frontmatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error('no frontmatter');
  return Object.fromEntries(
    m[1]!.split('\n').map((l) => {
      const i = l.indexOf(':');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
  );
}

describe('plugin structure', () => {
  it('only the manifest lives in .claude-plugin/', () => {
    expect(readdirSync(join(PLUGIN, '.claude-plugin'))).toEqual(['plugin.json']);
    for (const d of ['skills', 'agents', 'commands', 'hooks', 'scripts'])
      expect(existsSync(join(PLUGIN, d))).toBe(true);
  });

  it('manifest and marketplace agree on the plugin name', () => {
    const manifest = json(PLUGIN, '.claude-plugin', 'plugin.json');
    expect(manifest).toMatchObject({
      name: 'vvkit',
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/) as string,
    });
    const market = json(ROOT, '.claude-plugin', 'marketplace.json') as {
      plugins: { name: string; source: string }[];
    };
    expect(market.plugins).toEqual([expect.objectContaining({ name: manifest.name, source: './plugin' })]);
  });

  it('hooks.json: only the "hooks" wrapper, documented events, matcher without MultiEdit, scripts exist', () => {
    const file = json(PLUGIN, 'hooks', 'hooks.json');
    expect(Object.keys(file)).toEqual(['hooks']);
    const hooks = file.hooks as Record<
      string,
      { matcher?: string; hooks: { type: string; command: string; timeout: number }[] }[]
    >;
    expect(Object.keys(hooks)).toEqual(['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop']);
    expect(hooks.PreToolUse![0]!.matcher).toBe('Edit|Write|NotebookEdit');
    expect(hooks.PostToolUse![0]!.matcher).toBe('Edit|Write|NotebookEdit');
    for (const groups of Object.values(hooks)) {
      for (const h of groups.flatMap((g) => g.hooks)) {
        expect(h.type).toBe('command');
        const m = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([\w-]+\.mjs)"$/.exec(h.command);
        expect(m, h.command).not.toBeNull();
        expect(existsSync(join(PLUGIN, 'scripts', m![1]!))).toBe(true);
        expect(h.timeout).toBeGreaterThan(0);
      }
    }
  });

  it('hook scripts are dependency-free and never use a shell', () => {
    for (const f of readdirSync(join(PLUGIN, 'scripts'))) {
      const src = read(PLUGIN, 'scripts', f);
      for (const m of src.matchAll(/^import .* from '([^']+)';$/gm)) expect(m[1]).toMatch(/^(node:|\.\/)/);
      const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l));
      expect(code.join('\n'), f).not.toMatch(/shell:\s*true/);
    }
  });

  it('the verifier agent is read-only and uses only frontmatter plugin agents support', () => {
    const fm = frontmatter(read(PLUGIN, 'agents', 'verifier.md'));
    expect(fm.name).toBe('verifier');
    expect(fm.disallowedTools).toBe('Edit, Write, NotebookEdit');
    for (const k of ['hooks', 'mcpServers', 'permissionMode']) expect(fm).not.toHaveProperty(k);
  });

  it('skills have name + description; commands have a description and no ${ARGUMENTS:-…}', () => {
    for (const s of readdirSync(join(PLUGIN, 'skills'))) {
      const fm = frontmatter(read(PLUGIN, 'skills', s, 'SKILL.md'));
      expect(fm.name).toBe(s);
      expect(fm.description!.length).toBeGreaterThan(50);
    }
    for (const c of readdirSync(join(PLUGIN, 'commands'))) {
      const text = read(PLUGIN, 'commands', c);
      expect(frontmatter(text).description).toBeTruthy();
      expect(text).not.toContain('${ARGUMENTS');
    }
  });

  it('reference.md rule table matches the rule catalog (run `pnpm gen:plugin`)', () => {
    const text = read(PLUGIN, 'skills', 'verify', 'reference.md');
    const table = /<!-- rules:start -->\n([\s\S]*?)\n<!-- rules:end -->/.exec(text)?.[1];
    expect(table).toBe(formatRuleTable());
  });
});
