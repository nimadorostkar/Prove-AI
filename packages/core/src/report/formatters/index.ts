import { UsageError } from '../../errors.js';
import type { Report } from '../model.js';
import { formatAgent, type AgentFormatOptions } from './agent.js';
import { formatPretty, type PrettyFormatOptions } from './pretty.js';

export {
  formatAgent,
  ANTI_GAMING_LINE,
  AGENT_DEFAULT_BUDGET_TOKENS,
  AGENT_DEFAULT_MAX_FINDINGS,
} from './agent.js';
export { formatPretty } from './pretty.js';
export { formatDuration, plural } from './util.js';

export const OUTPUT_FORMATS = ['pretty', 'json', 'sarif', 'junit', 'md', 'agent'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];
export type FormatOptions = AgentFormatOptions & PrettyFormatOptions;

export function formatReport(report: Report, format: OutputFormat, opts: FormatOptions = {}): string {
  switch (format) {
    case 'json':
      return JSON.stringify(report, null, 2);
    case 'agent':
      return formatAgent(report, opts);
    case 'pretty':
      return formatPretty(report, opts);
    case 'sarif':
    case 'junit':
    case 'md':
      throw new UsageError(`format "${format}" is not available yet (planned for phase 2)`);
  }
}
