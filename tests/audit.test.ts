import { describe, expect, it } from 'vitest';
import {
  LOOP_MIN_TURNS,
  buildAudit,
  cacheHitRatio,
  cacheScore,
  detectLoops,
  findLowCacheSessions,
  midTierFor,
  missedCacheUsd,
  renderAudit,
  whatIfSavings,
} from '../src/audit.js';
import { generateDemoRecords } from '../src/demo.js';
import type { UsageRecord } from '../src/types.js';
import { at, rec } from './helpers/records.js';

// claude-sonnet-4-5: $3 in / $15 out / $0.30 cache read.  claude-opus-4-1: $15 / $75.
describe('cache efficiency', () => {
  it('scores the cache-read share of cacheable prompt tokens (0–100)', () => {
    expect(cacheScore([rec({ timestamp: at(0), inputTokens: 10_000, cacheReadTokens: 90_000 })])).toBe(90);
    expect(cacheScore([rec({ timestamp: at(0), inputTokens: 100_000 })])).toBe(0);
    expect(cacheScore([])).toBe(0);
    expect(cacheHitRatio([rec({ timestamp: at(0), inputTokens: 1, cacheReadTokens: 3 })])).toBeCloseTo(0.75, 10);
  });

  it('prices missed caching against an 80% target hit rate', () => {
    // 80k of 100k uncached input should have been cache reads: 80k * ($3 - $0.30) / 1M
    expect(missedCacheUsd(rec({ timestamp: at(0), inputTokens: 100_000 }))).toBeCloseTo(0.216, 10);
    // Already above target -> nothing lost.
    expect(missedCacheUsd(rec({ timestamp: at(0), inputTokens: 10_000, cacheReadTokens: 90_000 }))).toBe(0);
    // Unpriced models are never charged.
    expect(missedCacheUsd(rec({ timestamp: at(0), model: 'mystery-1', inputTokens: 100_000 }))).toBe(0);
  });

  it('flags only sizeable sessions below the threshold, most expensive first', () => {
    const records: UsageRecord[] = [
      rec({ timestamp: at(0), sessionId: 'cold', inputTokens: 50_000 }),
      rec({ timestamp: at(1), sessionId: 'cold', inputTokens: 50_000 }),
      rec({ timestamp: at(0), sessionId: 'warm', inputTokens: 5_000, cacheReadTokens: 95_000 }),
      rec({ timestamp: at(0), sessionId: 'tiny', inputTokens: 5_000 }),
      rec({ timestamp: at(0), sessionId: 'cooler', agent: 'cursor', inputTokens: 30_000, cacheReadTokens: 10_000 }),
    ];
    const found = findLowCacheSessions(records);
    expect(found.map((f) => f.sessionId)).toEqual(['cold', 'cooler']);
    expect(found[0]).toMatchObject({ agent: 'claude-code', score: 0, promptTokens: 100_000 });
    expect(found[0]?.lostUsd).toBeCloseTo(0.216, 10);
    expect(found[1]?.score).toBe(25);
  });
});

describe('agent loop detection', () => {
  const loopTurn = (i: number, prompt: number, session = 'loop', output = 50) =>
    rec({ timestamp: at(i), sessionId: session, outputTokens: output, inputTokens: 100, cacheReadTokens: prompt - 100 });

  it('flags growing prompts with tiny output', () => {
    const records = [10_000, 15_000, 20_000, 25_000, 30_000].map((p, i) => loopTurn(i, p));
    const [loop, ...rest] = detectLoops(records);
    expect(rest).toHaveLength(0);
    expect(loop).toMatchObject({ sessionId: 'loop', turns: 5, firstPromptTokens: 10_000, lastPromptTokens: 30_000, outputTokens: 250 });
    expect(loop?.costUsd).toBeGreaterThan(0);
    expect(loop?.start).toBe(at(0));
    expect(loop?.end).toBe(at(4));
  });

  it('ignores healthy sessions, flat prompts and interrupted runs', () => {
    const healthy = [10_000, 20_000, 30_000, 40_000, 50_000].map((p, i) => loopTurn(i, p, 'healthy', 1_500));
    const flat = [10_000, 10_500, 11_000, 11_500, 12_000].map((p, i) => loopTurn(i, p, 'flat'));
    const interrupted = [
      ...[10_000, 20_000, 30_000].map((p, i) => loopTurn(i, p, 'interrupted')),
      loopTurn(3, 40_000, 'interrupted', 3_000),
      ...[50_000, 60_000, 70_000].map((p, i) => loopTurn(4 + i, p, 'interrupted')),
    ];
    const shrinking = [10_000, 20_000, 5_000, 15_000, 25_000].map((p, i) => loopTurn(i, p, 'shrinking'));
    expect(detectLoops([...healthy, ...flat, ...interrupted, ...shrinking])).toEqual([]);
    expect(LOOP_MIN_TURNS).toBe(4);
  });

  it('reports the longest run within a session even when records arrive out of order', () => {
    const turns = [8_000, 12_000, 16_000, 20_000, 24_000, 28_000].map((p, i) => loopTurn(i, p));
    const loops = detectLoops([...turns].reverse());
    expect(loops).toHaveLength(1);
    expect(loops[0]?.turns).toBe(6);
  });
});

describe('what-if model savings', () => {
  it('maps flagship pricing keys to a cheaper mid-tier model', () => {
    expect(midTierFor('claude-opus-4-1')).toBe('claude-sonnet-4-5');
    expect(midTierFor('claude-opus-5-5')).toBe('claude-sonnet-5-5');
    expect(midTierFor('claude-fable-5-2')).toBe('claude-sonnet-5-5');
    expect(midTierFor('o3')).toBe('gpt-4-1-mini');
    expect(midTierFor('gpt-4-1')).toBe('gpt-4-1-mini');
    expect(midTierFor('gemini-2-5-pro')).toBe('gemini-2-5-flash');
    expect(midTierFor('claude-sonnet-4-5')).toBeNull();
    expect(midTierFor('gpt-4-1-mini')).toBeNull();
  });

  it('re-prices only routine flagship turns', () => {
    const records = [
      // routine opus turn: $1.5 + $0.075 = $1.575 -> sonnet $0.3 + $0.015 = $0.315
      rec({ timestamp: at(0), model: 'claude-opus-4-1-20250805', inputTokens: 100_000, outputTokens: 1_000 }),
      // long-form opus turn: not routine
      rec({ timestamp: at(1), model: 'claude-opus-4-1-20250805', inputTokens: 100_000, outputTokens: 5_000 }),
      // already mid-tier
      rec({ timestamp: at(2), model: 'claude-sonnet-4-5', inputTokens: 100_000, outputTokens: 100 }),
      // o3 ($2/$8) -> gpt-4.1-mini ($0.40/$1.60)
      rec({ timestamp: at(3), agent: 'codex', model: 'o3', inputTokens: 1_000_000, outputTokens: 0 }),
    ];
    const w = whatIfSavings(records);
    expect(w.turns).toBe(2);
    expect(w.rows.map((r) => `${r.from}>${r.to}`)).toEqual(['o3>gpt-4-1-mini', 'claude-opus-4-1>claude-sonnet-4-5']);
    expect(w.rows[1]?.savingsUsd).toBeCloseTo(1.26, 10);
    expect(w.rows[0]?.savingsUsd).toBeCloseTo(1.6, 10);
    expect(w.savingsUsd).toBeCloseTo(2.86, 10);
  });
});

describe('buildAudit + renderers', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const audit = buildAudit(generateDemoRecords(now), { window: 'last 7d', demo: true });

  it('finds the seeded waste in the demo dataset', () => {
    expect(audit.loops.sessions.map((l) => l.sessionId)).toContain('f00d1e55-demo-loop');
    expect(audit.cache.lowSessions[0]?.sessionId).toBe('c0ld0ca7-demo-nocache');
    expect(audit.whatIf.savingsUsd).toBeGreaterThan(0);
    expect(audit.cache.score).toBeGreaterThan(0);
    expect(audit.potentialSavingsUsd).toBeCloseTo(audit.cache.lostUsd + audit.loops.costUsd + audit.whatIf.savingsUsd, 10);
  });

  it('handles an empty window', () => {
    const empty = buildAudit([], { window: 'last 24h' });
    expect(empty).toMatchObject({ records: 0, totalCostUsd: 0, potentialSavingsUsd: 0, cache: { score: null, lowSessions: [] } });
    expect(renderAudit(empty, 'table', false)).toContain('No waste detected');
  });

  it('renders table, json and markdown', () => {
    const table = renderAudit(audit, 'table', false);
    expect(table).toContain('Cache efficiency');
    expect(table).toContain('Possible agent loops');
    expect(table).toContain('What if routine turns');
    expect(table).not.toMatch(/\x1b\[/);
    expect(renderAudit(audit, 'table', true)).toMatch(/\x1b\[/);

    const json = JSON.parse(renderAudit(audit, 'json', false)) as { kind: string; cache: { score: number }; loops: { sessions: unknown[] } };
    expect(json.kind).toBe('audit');
    expect(json.cache.score).toBe(audit.cache.score);
    expect(json.loops.sessions.length).toBe(audit.loops.sessions.length);

    const md = renderAudit(audit, 'markdown', false);
    expect(md).toContain('### tokentap audit demo');
    expect(md).toContain('| Metric | Value |');
  });
});
