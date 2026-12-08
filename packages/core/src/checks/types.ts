import type { Config, ResolvedProfile } from '../config/index.js';
import type { ProjectInfo } from '../detect/project.js';
import type { ToolInfo } from '../detect/tools.js';
import type { CheckId } from '../ids.js';
import type { Finding } from '../report/model.js';
import type { Scope } from '../scope/index.js';
import type { FailOn, Metrics } from '../score/gates.js';

export type CheckCategory = 'static' | 'dynamic' | 'test-quality' | 'security' | 'validation' | 'ai-guard';

export interface CheckContext {
  /** Project root; every path in scope and findings is relative to it. */
  root: string;
  config: Config;
  profile: ResolvedProfile;
  project: ProjectInfo;
  scope: Scope;
  tools: ToolInfo[];
  env: NodeJS.ProcessEnv;
  failOn: FailOn;
  /** Missing tools are errors (full profile / CI) instead of skips. */
  strictMissing: boolean;
  noNetwork: boolean;
  /** Per-run scratch directory, removed after the run. */
  tmpDir: string;
  /** Work shared between checks in one run (e.g. one test run feeds `test` and `coverage`). */
  shared: Map<string, Promise<unknown>>;
  seed: number;
  fetch?: typeof fetch;
}

/** What a check's run produces; the engine evaluates the gate on it. */
export interface CheckRun {
  findings: Finding[];
  metrics?: Metrics;
  /** One-line summary shown when the gate passes (e.g. "12 passed, 1 skipped"). */
  message?: string;
  /** Set when the tool crashed or its output could not be parsed: the check becomes `error`. */
  error?: string;
}

export type Prepared =
  | { kind: 'skip'; reason: string }
  | { kind: 'missing'; tool: string; install: string }
  | { kind: 'error'; reason: string }
  | {
      kind: 'run';
      tool?: { name: string; version?: string };
      /** Extra inputs for the cache key (tool argv, config files…). */
      cacheParts?: string[];
      run(signal: AbortSignal): Promise<CheckRun>;
    };

/**
 * One check (docs/02 §2). `prepare` decides cheaply whether and how the check runs
 * (language present, files in scope, tool available); `run` does the work.
 * See DECISIONS D-027 for how this maps to the docs' plan/parse split.
 */
export interface Check {
  id: CheckId;
  category: CheckCategory;
  description: string;
  prepare(ctx: CheckContext): Promise<Prepared>;
}
