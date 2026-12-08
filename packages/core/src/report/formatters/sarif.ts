import { RULE_DOCS } from '../../rules/catalog.js';
import type { CheckResult, Finding, Report, Severity } from '../model.js';

export const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
const INFO_URI = 'https://github.com/vvkit/vvkit';

const LEVEL: Record<Severity, 'error' | 'warning' | 'note'> = {
  error: 'error',
  warning: 'warning',
  info: 'note',
};

/** Relative POSIX path → SARIF URI reference (each segment percent-encoded). */
export function sarifUri(file: string): string {
  return file.replaceAll('\\', '/').replace(/^\.\//, '').split('/').map(encodeURIComponent).join('/');
}

function ruleOf(id: string, checkId: string, severity: Severity) {
  const doc = RULE_DOCS.get(id);
  return {
    id,
    shortDescription: { text: doc?.title ?? id },
    ...(doc
      ? {
          fullDescription: { text: doc.why },
          help: { text: `${doc.fix}\nForbidden fix: ${doc.forbidden}`, markdown: helpMarkdown(id) },
        }
      : {}),
    defaultConfiguration: { level: LEVEL[doc?.severity ?? severity] },
    properties: { checkId },
  };
}

function helpMarkdown(id: string): string {
  const d = RULE_DOCS.get(id)!;
  return [
    `**${d.title}**`,
    '',
    d.why,
    '',
    `**Fix:** ${d.fix}`,
    '',
    `**Forbidden fix:** ${d.forbidden}`,
    '',
    `Run \`vvkit explain ${id}\` for examples.`,
  ].join('\n');
}

function resultOf(f: Finding, ruleIndex: number) {
  const text = f.fixHint ? `${f.message}\nHint: ${f.fixHint}` : f.message;
  const loc = f.location;
  return {
    ruleId: f.ruleId,
    ruleIndex,
    level: LEVEL[f.severity],
    message: { text },
    ...(loc
      ? {
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: sarifUri(loc.file), uriBaseId: '%SRCROOT%' },
                ...(loc.startLine > 0
                  ? {
                      region: {
                        startLine: loc.startLine,
                        ...(loc.endLine !== undefined && loc.endLine >= loc.startLine
                          ? { endLine: loc.endLine }
                          : {}),
                        ...(loc.startCol !== undefined && loc.startCol > 0
                          ? { startColumn: loc.startCol }
                          : {}),
                      },
                    }
                  : {}),
              },
            },
          ],
        }
      : {}),
    partialFingerprints: { 'vvkitFingerprint/v1': f.fingerprint },
    ...(f.evidence ? { properties: { evidence: f.evidence } } : {}),
  };
}

function runOf(report: Report, c: CheckResult) {
  const ruleIds: string[] = [];
  const rules: ReturnType<typeof ruleOf>[] = [];
  const results = c.findings.map((f) => {
    let i = ruleIds.indexOf(f.ruleId);
    if (i === -1) {
      i = ruleIds.push(f.ruleId) - 1;
      rules.push(ruleOf(f.ruleId, c.id, f.severity));
    }
    return resultOf(f, i);
  });
  const notifications =
    c.status === 'error' || c.status === 'skipped' || (c.status === 'fail' && c.message)
      ? [
          {
            level: c.status === 'skipped' ? 'note' : 'error',
            message: { text: `${c.id} ${c.status}${c.message ? `: ${c.message}` : ''}` },
          },
        ]
      : [];
  return {
    tool: {
      driver: {
        // A distinct driver per check: GitHub code scanning rejects several runs that share
        // a tool name and category in one file (DECISIONS D-049).
        name: `vvkit-${c.id}`,
        fullName: c.tool ? `vvkit ${c.id} (${c.tool.name})` : `vvkit ${c.id}`,
        version: report.tool.version,
        semanticVersion: report.tool.version,
        informationUri: INFO_URI,
        rules,
      },
    },
    automationDetails: { id: `vvkit/${c.id}/` },
    invocations: [
      {
        executionSuccessful: c.status !== 'error',
        ...(notifications.length ? { toolExecutionNotifications: notifications } : {}),
      },
    ],
    results,
    properties: {
      status: c.status,
      durationMs: c.durationMs,
      ...(c.message ? { message: c.message } : {}),
      ...(c.metrics ? { metrics: c.metrics } : {}),
      ...(c.tool ? { tool: c.tool } : {}),
      runId: report.run.id,
      profile: report.run.profile,
      verdict: report.verdict,
    },
  };
}

/** SARIF 2.1.0 for GitHub code scanning and IDEs: one run per check (docs/04 §5). */
export function formatSarif(report: Report): string {
  return JSON.stringify(
    { $schema: SARIF_SCHEMA, version: '2.1.0', runs: report.checks.map((c) => runOf(report, c)) },
    null,
    2,
  );
}
