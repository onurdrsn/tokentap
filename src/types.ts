export type AgentId = 'claude-code' | 'cursor' | 'codex' | 'copilot' | 'aider';

export const AGENT_IDS: readonly AgentId[] = ['claude-code', 'cursor', 'codex', 'copilot', 'aider'];

export interface UsageRecord {
  agent: AgentId;
  model: string;
  project: string;
  timestamp: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  sessionId?: string;
  /** Pre-computed USD cost reported by the agent itself (e.g. Aider). Used when the model is unpriced. */
  reportedCostUsd?: number;
}

export interface PricingRate {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
}

export interface ParseOptions {
  /** Home directory used to resolve default log locations. */
  home: string;
  /** Environment variables (injectable for tests). */
  env: Readonly<Record<string, string | undefined>>;
  /** Current working directory (for project-local logs such as Aider's). */
  cwd: string;
  /** Only keep records at or after this instant. */
  since?: Date;
  verbose: boolean;
  /** Diagnostic sink; only called when verbose is enabled. */
  log: (message: string) => void;
}
