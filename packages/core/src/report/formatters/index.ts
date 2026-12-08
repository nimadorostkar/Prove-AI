import { UsageError } from '../../errors.js';
import type { Report } from '../model.js';
import { formatAgent, type AgentFormatOptions } from './agent.js';
import { formatJunit } from './junit.js';
import { formatMarkdown, type MarkdownFormatOptions } from './markdown.js';
import { formatPretty, type PrettyFormatOptions } from './pretty.js';
import { formatSarif } from './sarif.js';

export {
  formatAgent,
  ANTI_GAMING_LINE,
  AGENT_DEFAULT_BUDGET_TOKENS,
  AGENT_DEFAULT_MAX_FINDINGS,
} from './agent.js';
export { formatPretty } from './pretty.js';
export { formatSarif, sarifUri, SARIF_SCHEMA } from './sarif.js';
export { formatJunit, escapeXml } from './junit.js';
export { formatMarkdown, mdCode, mdText, MD_DEFAULT_MAX_FINDINGS } from './markdown.js';
export { formatDuration, plural } from './util.js';

export const OUTPUT_FORMATS = ['pretty', 'json', 'sarif', 'junit', 'md', 'agent'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];
export type FormatOptions = AgentFormatOptions & PrettyFormatOptions & MarkdownFormatOptions;

export function formatReport(report: Report, format: OutputFormat, opts: FormatOptions = {}): string {
  switch (format) {
    case 'json':
      return JSON.stringify(report, null, 2);
    case 'agent':
      return formatAgent(report, opts);
    case 'pretty':
      return formatPretty(report, opts);
    case 'sarif':
      return formatSarif(report);
    case 'junit':
      return formatJunit(report);
    case 'md':
      return formatMarkdown(report, opts);
    default:
      throw new UsageError(
        `format "${String(format)}" is not available (use one of: ${OUTPUT_FORMATS.join(', ')})`,
      );
  }
}
