import { z } from 'zod';
import { userConfigSchema } from './config/schema.js';
import { reportSchema, REPORT_VERSION } from './report/model.js';

const BASE = 'https://unpkg.com/vvkit/schema';

/** JSON Schema for vvkit.config.yaml (editor autocompletion; docs/04 §6). */
export function configJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(userConfigSchema, { io: 'input', target: 'draft-2020-12' }),
    $id: `${BASE}/config.schema.json`,
    title: 'vvkit configuration',
  };
}

/** JSON Schema for the JSON report (stable contract for CI, MCP, dashboards; docs/02 §6). */
export function reportJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(reportSchema, { io: 'output', target: 'draft-2020-12' }),
    $id: `${BASE}/report.schema.json`,
    title: `vvkit report v${REPORT_VERSION}`,
  };
}

export function schemaFiles(): Record<string, string> {
  return {
    'config.schema.json': JSON.stringify(configJsonSchema(), null, 2) + '\n',
    'report.schema.json': JSON.stringify(reportJsonSchema(), null, 2) + '\n',
  };
}
