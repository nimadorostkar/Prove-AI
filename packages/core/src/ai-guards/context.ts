import type { Config } from '../config/index.js';
import { makeFinding, type Finding, type Severity } from '../report/model.js';
import { ruleHint } from '../rules/catalog.js';
import type { DiffFile } from '../scope/diff.js';
import { freshState, isTestFile, langOf, lexLine, type CodeLang } from './lex.js';

export interface GuardLine {
  file: string;
  /** New-side line number (added) or old-side (removed). */
  line: number;
  text: string;
  code: string;
  comment: string;
}

export interface GuardFile {
  path: string;
  oldPath: string | null;
  status: DiffFile['status'];
  lang: CodeLang | null;
  isTest: boolean;
  binary: boolean;
  added: GuardLine[];
  removed: GuardLine[];
}

export interface GuardContext {
  root: string;
  config: Config;
  files: GuardFile[];
  /** Read a file in the working tree (relative to root); undefined if missing. */
  readFile(path: string): string | undefined;
  noNetwork: boolean;
  fetch?: typeof fetch;
  /** Workspace package directories (for monorepo package names). */
  workspaces?: string[];
}

export interface GuardRule {
  id: string;
  run(ctx: GuardContext): Finding[] | Promise<Finding[]>;
}

/** Lex every added/removed line of a diff, per hunk (lexer state resets at hunk boundaries). */
export function buildGuardFiles(diff: DiffFile[], config: Config): GuardFile[] {
  return diff.map((f) => {
    const path = (f.newPath ?? f.oldPath)!;
    const lang = langOf(path);
    const gf: GuardFile = {
      path,
      oldPath: f.oldPath,
      status: f.status,
      lang,
      isTest:
        isTestFile(path, config.project.testPatterns) ||
        (f.oldPath !== null && isTestFile(f.oldPath, config.project.testPatterns)),
      binary: f.binary,
      added: [],
      removed: [],
    };
    for (const h of f.hunks) {
      const addState = freshState();
      const remState = freshState();
      for (const l of h.lines) {
        const lexed = lang
          ? lexLine(l.text, lang, l.type === '+' ? addState : remState)
          : { code: l.text, comment: '' };
        if (l.type === '+') gf.added.push({ file: path, line: l.newLine, text: l.text, ...lexed });
        else gf.removed.push({ file: f.oldPath ?? path, line: l.oldLine, text: l.text, ...lexed });
      }
    }
    return gf;
  });
}

/** Trimmed text of every removed line in the diff: an added line found here was moved, not newly written. */
export function removedTexts(files: GuardFile[]): Set<string> {
  return new Set(files.flatMap((f) => f.removed.map((l) => l.text.trim())).filter(Boolean));
}

export function finding(
  ruleId: string,
  severity: Severity,
  message: string,
  location?: { file: string; line?: number },
  evidence?: string,
): Finding {
  const hint = ruleHint(ruleId);
  return makeFinding({
    checkId: 'ai-guard',
    ruleId,
    severity,
    message,
    ...(location ? { location: { file: location.file, startLine: location.line ?? 0 } } : {}),
    ...(hint ? { fixHint: hint } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
  });
}
