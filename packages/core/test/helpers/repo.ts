import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'vvkit-test',
  GIT_AUTHOR_EMAIL: 'test@vvkit.invalid',
  GIT_COMMITTER_NAME: 'vvkit-test',
  GIT_COMMITTER_EMAIL: 'test@vvkit.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};

export interface TestRepo {
  dir: string;
  git(...args: string[]): string;
  write(files: Record<string, string>): void;
  remove(...paths: string[]): void;
  commit(message?: string): string;
}

/** A throwaway git repo with an initial commit of `files` on branch main. */
export function makeRepo(files: Record<string, string> = {}, opts: { commit?: boolean } = {}): TestRepo {
  const dir = mkdtempSync(join(tmpdir(), 'vvkit-repo-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      env: GIT_ENV,
      encoding: 'utf8',
    });
  const repo: TestRepo = {
    dir,
    git,
    write(spec) {
      for (const [rel, content] of Object.entries(spec)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), content);
      }
    },
    remove(...paths) {
      for (const p of paths) rmSync(join(dir, p), { force: true, recursive: true });
    },
    commit(message = 'commit') {
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', message);
      return git('rev-parse', 'HEAD').trim();
    },
  };
  git('init', '-q');
  repo.write(files);
  if (opts.commit !== false) repo.commit('base');
  return repo;
}
