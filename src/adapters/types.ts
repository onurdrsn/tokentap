import type { AgentId, ParseOptions, UsageRecord } from '../types.js';

export interface AgentAdapter {
  readonly id: AgentId;
  readonly displayName: string;
  /** Candidate log locations this adapter inspects (absolute, unmasked). */
  paths(options: ParseOptions): string[];
  /** True if at least one candidate location exists. */
  detect(options: ParseOptions): Promise<boolean>;
  /** Parse usage metadata. Must never throw for missing/corrupted data. */
  parse(options: ParseOptions): Promise<UsageRecord[]>;
}
