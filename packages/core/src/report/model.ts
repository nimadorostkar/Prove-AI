import { createHash, randomInt } from 'node:crypto';
import { z } from 'zod';

/** Report schema version; a breaking change bumps the major (docs/02 §6). */
export const REPORT_VERSION = '1.0';

export const severitySchema = z.enum(['error', 'warning', 'info']);
export const checkStatusSchema = z.enum(['pass', 'fail', 'error', 'skipped']);
export const verdictSchema = z.enum(['pass', 'fail', 'error']);

export const locationSchema = z.object({
  file: z.string(),
  startLine: z.number().int().min(0),
  endLine: z.number().int().min(0).optional(),
  startCol: z.number().int().min(0).optional(),
});

export const findingSchema = z.object({
  checkId: z.string(),
  ruleId: z.string(),
  severity: severitySchema,
  message: z.string(),
  location: locationSchema.optional(),
  fixHint: z.string().optional(),
  evidence: z.string().optional(),
  fingerprint: z.string(),
});

export const checkResultSchema = z.object({
  id: z.string(),
  status: checkStatusSchema,
  durationMs: z.number().min(0),
  cached: z.boolean(),
  /** Why a check was skipped/errored, or a one-line gate explanation (e.g. "diff coverage 62% < 80%"). */
  message: z.string().optional(),
  gate: z.record(z.string(), z.unknown()).optional(),
  metrics: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
  findings: z.array(findingSchema),
  tool: z.object({ name: z.string(), version: z.string().optional() }).optional(),
});

export const scopeSummarySchema = z.object({
  mode: z.enum(['diff', 'files', 'all', 'full-fallback']),
  base: z.string().optional(),
  files: z.number().int().min(0),
  impactedTests: z.number().int().min(0),
});

export const reportSchema = z.object({
  reportVersion: z.string(),
  tool: z.object({ name: z.literal('vvkit'), version: z.string() }),
  run: z.object({
    id: z.string(),
    startedAt: z.string(),
    durationMs: z.number().min(0),
    profile: z.string(),
    scope: scopeSummarySchema,
    seed: z.number().int().optional(),
    interrupted: z.boolean().optional(),
  }),
  verdict: verdictSchema,
  /** 0–100, informational only; null until scoring is enabled. Never overrides a gate. */
  trustScore: z.number().min(0).max(100).nullable(),
  checks: z.array(checkResultSchema),
  summary: z.object({
    errors: z.number().int().min(0),
    warnings: z.number().int().min(0),
    failedGates: z.array(z.string()),
    errored: z.array(z.string()),
    skipped: z.array(z.string()),
  }),
});

export type Severity = z.infer<typeof severitySchema>;
export type CheckStatus = z.infer<typeof checkStatusSchema>;
export type Verdict = z.infer<typeof verdictSchema>;
export type Location = z.infer<typeof locationSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type CheckResult = z.infer<typeof checkResultSchema>;
export type ScopeSummary = z.infer<typeof scopeSummarySchema>;
export type Report = z.infer<typeof reportSchema>;
export type ReportSummary = Report['summary'];

const EVIDENCE_MAX = 400;

/** Stable identity of a finding, independent of line numbers so it survives unrelated edits. */
export function fingerprint(f: {
  checkId: string;
  ruleId: string;
  message: string;
  location?: Partial<Location> & { file: string };
}): string {
  const file = f.location?.file.replaceAll('\\', '/') ?? '';
  return createHash('sha256')
    .update([f.checkId, f.ruleId, file, f.message].join('\u0000'))
    .digest('hex')
    .slice(0, 16);
}

export function makeFinding(f: Omit<Finding, 'fingerprint'>): Finding {
  const out: Finding = { ...f, fingerprint: fingerprint(f) };
  if (f.evidence !== undefined && f.evidence.length > EVIDENCE_MAX) {
    out.evidence = f.evidence.slice(0, EVIDENCE_MAX - 1) + '…';
  }
  return out;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** ULID: 48-bit ms timestamp + 80 bits of randomness, Crockford base32. */
export function ulid(
  now: number = Date.now(),
  random: () => number = () => randomInt(0, 2 ** 32) / 2 ** 32,
): string {
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[Math.floor(random() * 32)];
  return time + rand;
}

export function summarize(checks: CheckResult[]): ReportSummary {
  let errors = 0;
  let warnings = 0;
  for (const c of checks) {
    for (const f of c.findings) {
      if (f.severity === 'error') errors++;
      else if (f.severity === 'warning') warnings++;
    }
  }
  const ids = (s: CheckStatus) => checks.filter((c) => c.status === s).map((c) => c.id);
  return { errors, warnings, failedGates: ids('fail'), errored: ids('error'), skipped: ids('skipped') };
}

/** A failed gate wins over a tool error: the agent must still fix what is known to be wrong (DECISIONS D-011). */
export function verdictOf(checks: CheckResult[]): Verdict {
  if (checks.some((c) => c.status === 'fail')) return 'fail';
  if (checks.some((c) => c.status === 'error')) return 'error';
  return 'pass';
}

export interface BuildReportInput {
  toolVersion: string;
  profile: string;
  startedAt: Date;
  durationMs: number;
  scope: ScopeSummary;
  checks: CheckResult[];
  seed?: number;
  runId?: string;
  interrupted?: boolean;
  trustScore?: number | null;
}

export function buildReport(i: BuildReportInput): Report {
  return {
    reportVersion: REPORT_VERSION,
    tool: { name: 'vvkit', version: i.toolVersion },
    run: {
      id: i.runId ?? ulid(i.startedAt.getTime()),
      startedAt: i.startedAt.toISOString(),
      durationMs: i.durationMs,
      profile: i.profile,
      scope: i.scope,
      ...(i.seed !== undefined ? { seed: i.seed } : {}),
      ...(i.interrupted ? { interrupted: true } : {}),
    },
    verdict: verdictOf(i.checks),
    trustScore: i.trustScore ?? null,
    checks: i.checks,
    summary: summarize(i.checks),
  };
}
