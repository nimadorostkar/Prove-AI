export declare const FIXTURES_DIR: string;
export interface FixtureExpected {
  description: string;
  profile?: string;
  verdict: 'pass' | 'fail' | 'error';
  exitCode: number;
  failed: string[];
  passed: string[];
  rules: string[];
  delete?: string[];
}
export declare function listCases(lang: string): string[];
export declare function readExpected(id: string): FixtureExpected;
export declare function buildFixture(id: string, dest?: string): string;
export declare function cli(argv: string[], out?: (s: string) => void, err?: (s: string) => void): number;
