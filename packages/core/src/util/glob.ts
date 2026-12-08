/**
 * Minimal gitignore-style glob → RegExp. Supports `*`, `**`, `?`, `[...]`, `[!...]` and `{a,b}`.
 * Paths are POSIX-style and relative; `*` never crosses `/`; dotfiles are matched.
 */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  let i = 0;
  const g = glob.replace(/^\.\//, '');
  while (i < g.length) {
    const c = g[i]!;
    if (c === '*') {
      if (g[i + 1] === '*') {
        const atStart = i === 0 || g[i - 1] === '/';
        const atEnd = i + 2 === g.length || g[i + 2] === '/';
        if (atStart && atEnd) {
          if (i + 2 === g.length) {
            re += '.*';
            i += 2;
          } else {
            re += '(?:.*/)?';
            i += 3;
          }
          continue;
        }
        re += '.*';
        i += 2;
        continue;
      }
      re += '[^/]*';
      i++;
    } else if (c === '?') {
      re += '[^/]';
      i++;
    } else if (c === '[') {
      const end = g.indexOf(']', i + 1);
      if (end === -1) {
        re += '\\[';
        i++;
        continue;
      }
      let body = g.slice(i + 1, end);
      if (body.startsWith('!')) body = `^${body.slice(1)}`;
      re += `[${body.replace(/\\/g, '\\\\')}]`;
      i = end + 1;
    } else if (c === '{') {
      const end = g.indexOf('}', i + 1);
      if (end === -1) {
        re += '\\{';
        i++;
        continue;
      }
      const alts = g
        .slice(i + 1, end)
        .split(',')
        .map((a) => globToRegExp(a).source.slice(1, -1));
      re += `(?:${alts.join('|')})`;
      i = end + 1;
    } else {
      re += /[\\^$.|+()]/.test(c) ? `\\${c}` : c;
      i++;
    }
  }
  return new RegExp(`^${re}$`);
}

const cache = new Map<string, RegExp>();

export function normalizePath(p: string): string {
  return p.replaceAll('\\', '/').replace(/^\.\//, '');
}

export function matchesAny(path: string, globs: readonly string[]): boolean {
  const p = normalizePath(path);
  return globs.some((g) => {
    let re = cache.get(g);
    if (!re) {
      re = globToRegExp(g);
      cache.set(g, re);
    }
    return re.test(p);
  });
}
