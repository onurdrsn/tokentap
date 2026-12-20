import type { AgentId, UsageRecord } from '../../src/types.js';

/** Build a UsageRecord with zero defaults. */
export function rec(partial: Partial<UsageRecord> & { timestamp: string }): UsageRecord {
  return {
    agent: 'claude-code' as AgentId,
    model: 'claude-sonnet-4-5',
    project: 'web',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ...partial,
  };
}

/** ISO timestamp `minutes` after a fixed base instant. */
export function at(minutes: number, base = Date.parse('2026-12-10T10:00:00.000Z')): string {
  return new Date(base + minutes * 60_000).toISOString();
}
