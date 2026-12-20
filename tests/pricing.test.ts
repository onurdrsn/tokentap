import { describe, expect, it } from 'vitest';
import { estimateCostUsd, normalizeModel, PRICING, resolveRate } from '../src/pricing.js';
import type { UsageRecord } from '../src/types.js';

function rec(model: string, t: Partial<UsageRecord> = {}): UsageRecord {
  return {
    agent: 'claude-code',
    model,
    project: 'p',
    timestamp: '2026-12-01T00:00:00.000Z',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ...t,
  };
}

describe('estimateCostUsd', () => {
  it('computes exact cost for every token category', () => {
    const r = rec('claude-sonnet-4-5', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    });
    const c = estimateCostUsd(r);
    // 3 + 15 + 0.3 + 3.75
    expect(c.totalUsd).toBeCloseTo(22.05, 10);
    expect(c.unpriced).toBe(false);
  });

  it('computes cache savings as cacheRead x (input rate - cache read rate)', () => {
    const c = estimateCostUsd(rec('claude-sonnet-4-5', { cacheReadTokens: 2_000_000 }));
    expect(c.cacheSavedUsd).toBeCloseTo(2 * (3 - 0.3), 10);
    expect(c.totalUsd).toBeCloseTo(0.6, 10);
  });

  it('defaults cache rates to the input rate when unspecified (no savings)', () => {
    const c = estimateCostUsd(rec('deepseek-r1', { cacheWriteTokens: 1_000_000 }));
    expect(c.totalUsd).toBeCloseTo(PRICING['deepseek-r1']?.inputPer1M ?? NaN, 10);
    expect(c.cacheSavedUsd).toBe(0);
  });

  it('prices small realistic requests', () => {
    const c = estimateCostUsd(rec('gpt-4o', { inputTokens: 1200, outputTokens: 300 }));
    expect(c.totalUsd).toBeCloseTo((1200 * 2.5 + 300 * 10) / 1e6, 12);
  });

  it('applies long-prompt pricing above the threshold (Haiku 5.5)', () => {
    const small = estimateCostUsd(rec('claude-haiku-5-5', { inputTokens: 100_000 }));
    const large = estimateCostUsd(rec('claude-haiku-5-5', { inputTokens: 60_000, cacheReadTokens: 50_000 }));
    expect(small.totalUsd).toBeCloseTo(0.01, 10);
    expect(large.totalUsd).toBeCloseTo((60_000 * 0.5 + 50_000 * 0.05) / 1e6, 10);
  });

  it('falls back to $0 and flags unknown models as unpriced', () => {
    const c = estimateCostUsd(rec('totally-unknown-model', { inputTokens: 5_000, outputTokens: 5_000 }));
    expect(c).toEqual({ totalUsd: 0, cacheSavedUsd: 0, unpriced: true });
  });

  it('uses an agent-reported cost for unknown models', () => {
    const c = estimateCostUsd(rec('local-llama', { inputTokens: 10, reportedCostUsd: 0.42 }));
    expect(c).toEqual({ totalUsd: 0.42, cacheSavedUsd: 0, unpriced: false });
  });
});

describe('model matching', () => {
  it.each([
    ['claude-sonnet-4-5-20250929', 'claude-sonnet-4-5'],
    ['claude-3-5-sonnet-20241022', 'claude-sonnet-3-5'],
    ['claude-3-7-sonnet-latest', 'claude-sonnet-3-7'],
    ['us.anthropic.claude-3-7-sonnet-20250219-v1:0', 'claude-sonnet-3-7'],
    ['anthropic/claude-opus-4.1', 'claude-opus-4-1'],
    ['claude-4-sonnet', 'claude-sonnet-4'],
    ['claude-opus-5-5[1m]', 'claude-opus-5-5'],
    ['claude-opus-4-6', 'claude-opus-4-6'],
    ['claude-fable-5-2', 'claude-fable-5-2'],
    ['claude-haiku-4-5-20251001', 'claude-haiku-4-5'],
    ['gpt-5-codex', 'gpt-5'],
    ['GPT-4.1-mini', 'gpt-4-1-mini'],
    ['openai/gpt-4o-mini-2024-07-18', 'gpt-4o-mini'],
    ['o4-mini-high', 'o4-mini'],
    ['codex-mini-latest', 'codex-mini'],
    ['gemini-2.5-pro-preview', 'gemini-2-5-pro'],
    ['gemini-2.5-flash', 'gemini-2-5-flash'],
    ['deepseek-reasoner', 'deepseek-r1'],
    ['deepseek-chat', 'deepseek-v3'],
    ['my-proxy-gpt-4o-mini', 'gpt-4o-mini'],
  ])('%s -> %s', (model, key) => {
    expect(resolveRate(model)?.key).toBe(key);
  });

  it('prefers the longest matching key', () => {
    expect(resolveRate('gpt-4o-mini-2024-07-18')?.key).toBe('gpt-4o-mini');
    expect(resolveRate('claude-opus-4-1-20250805')?.key).toBe('claude-opus-4-1');
  });

  it('returns null for unknown models', () => {
    expect(resolveRate('mystery-model')).toBeNull();
    expect(resolveRate('')).toBeNull();
  });

  it('normalizes separators, case and suffixes', () => {
    expect(normalizeModel('  Claude-3.5-Sonnet-20241022  ')).toBe('claude-sonnet-3-5');
    expect(normalizeModel('gemini-2.0-flash-exp')).toBe('gemini-2-0-flash');
  });
});
