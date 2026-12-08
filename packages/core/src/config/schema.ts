import { z } from 'zod';
import { CHECK_IDS, LANGUAGES } from '../ids.js';

const regexString = z.string().refine(
  (s) => {
    try {
      new RegExp(s);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Invalid regular expression' },
);

const checkIdSchema = z.enum(CHECK_IDS);
const languageSchema = z.enum(LANGUAGES);
const severityLevel = z.enum(['low', 'medium', 'high', 'critical']);

export const profileSchema = z.strictObject({
  extends: z.string().optional(),
  checks: z.array(checkIdSchema),
  timeoutSec: z.number().positive().optional(),
  failFast: z.boolean().optional(),
  mutation: z.strictObject({ sample: z.number().gt(0).lte(1) }).optional(),
});

export const gateSchema = z.strictObject({
  maxErrors: z.number().int().min(0).optional(),
  maxWarnings: z.number().int().min(0).optional(),
  maxFailures: z.number().int().min(0).optional(),
  maxFindings: z.number().int().min(0).optional(),
  allowSkippedNew: z.boolean().optional(),
  minDiffCoverage: z.number().min(0).max(100).optional(),
  minTotalDelta: z.number().max(0).optional(),
  minScore: z.number().min(0).max(100).optional(),
  scope: z.enum(['diff', 'all']).optional(),
  maxSeverity: severityLevel.optional(),
  requireAllReqsCovered: z.boolean().optional(),
});

const toolOverrideSchema = z.strictObject({ command: z.array(z.string()).min(1) });

/** The config as a user writes it (all optional except version). */
export const userConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal(1),
  project: z
    .strictObject({
      languages: z.array(languageSchema).optional(),
      base: z.string().optional(),
      ignore: z.array(z.string()).optional(),
      testPatterns: z.partialRecord(languageSchema, z.array(z.string())).optional(),
    })
    .optional(),
  profiles: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), profileSchema).optional(),
  gates: z.partialRecord(checkIdSchema, gateSchema).optional(),
  tools: z.partialRecord(checkIdSchema, z.partialRecord(languageSchema, toolOverrideSchema)).optional(),
  aiGuard: z
    .strictObject({
      allowSuppressionsWithReason: z.boolean().optional(),
      hugeDiffLines: z.number().int().positive().optional(),
      registryCheck: z.boolean().optional(),
    })
    .optional(),
  trace: z
    .strictObject({
      specFiles: z.array(z.string()).optional(),
      reqPattern: regexString.optional(),
      testTagPattern: regexString.optional(),
    })
    .optional(),
  protected: z.array(z.string()).optional(),
  assurance: z.enum(['L1', 'L2', 'L3']).optional(),
});

export type UserConfig = z.infer<typeof userConfigSchema>;
export type ProfileConfig = z.infer<typeof profileSchema>;
export type Gate = z.infer<typeof gateSchema>;
