import { describe, expect, it } from 'vitest';
import { filterRecords, parseSince } from '../src/adapters/index.js';
import { dayKey, groupBy, summarize, topSessions } from '../src/aggregator.js';
import { generateDemoRecords } from '../src/demo.js';
import { bar, formatTokens, formatUsd, renderJson, renderMarkdown, renderTable, shouldUseColor, visibleLength } from '../src/render.js';
import type { AgentId, UsageRecord } from '../src/types.js';

function r(agent: AgentId, model: string, project: string, timestamp: string, input: number, output: number, sessionId?: string): UsageRecord {
  const rec: UsageRecord = { agent, model, project, timestamp, inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 };
  if (sessionId) rec.sessionId = sessionId;
  return rec;
}

// sonnet-4-5: $3 in / $15 out; gpt-4o: $2.5 / $10; haiku-4-5: $1 / $5
const RECORDS: UsageRecord[] = [
  r('claude-code', 'claude-sonnet-4-5', 'web', '2026-12-01T10:00:00.000Z', 1_000_000, 0, 'a'), // $3
  r('claude-code', 'claude-sonnet-4-5', 'web', '2026-12-01T11:00:00.000Z', 0, 100_000, 'a'), // $1.5
  r('cursor', 'gpt-4o', 'api', '2026-12-02T09:00:00.000Z', 400_000, 0, 'b'), // $1
  r('codex', 'claude-haiku-4-5', 'api', '2026-12-03T23:30:00.000Z', 500_000, 0, 'c'), // $0.5
  r('codex', 'unknown-model-x', 'ml', '2026-12-03T23:45:00.000Z', 1000, 1000), // $0, unpriced, no session
];

describe('summarize', () => {
  it('computes totals, active agents, top project and unpriced models', () => {
    const s = summarize(RECORDS);
    expect(s.costUsd).toBeCloseTo(6, 10);
    expect(s.totalTokens).toBe(1_000_000 + 100_000 + 400_000 + 500_000 + 2000);
    expect(s.requests).toBe(5);
    expect(s.activeAgents).toEqual(['claude-code', 'codex', 'cursor']);
    expect(s.topProject).toEqual({ name: 'web', costUsd: expect.closeTo(4.5, 10) as number });
    expect(s.unpricedModels).toEqual(['unknown-model-x']);
    expect(s.firstTimestamp).toBe('2026-12-01T10:00:00.000Z');
    expect(s.lastTimestamp).toBe('2026-12-03T23:45:00.000Z');
  });

  it('handles an empty dataset', () => {
    const s = summarize([]);
    expect(s).toMatchObject({ costUsd: 0, totalTokens: 0, activeAgents: [], topProject: null, firstTimestamp: null });
  });
});

describe('groupBy', () => {
  it('by agent, sorted by cost with shares', () => {
    const rows = groupBy(RECORDS, 'agent');
    expect(rows.map((x) => x.key)).toEqual(['claude-code', 'cursor', 'codex']);
    expect(rows.map((x) => Number(x.share.toFixed(4)))).toEqual([0.75, 0.1667, 0.0833]);
    expect(rows.reduce((a, x) => a + x.share, 0)).toBeCloseTo(1, 10);
  });

  it('by project', () => {
    const rows = groupBy(RECORDS, 'project');
    expect(rows.map((x) => [x.key, Number(x.costUsd.toFixed(4))])).toEqual([
      ['web', 4.5],
      ['api', 1.5],
      ['ml', 0],
    ]);
  });

  it('by model', () => {
    const rows = groupBy(RECORDS, 'model');
    expect(rows[0]?.key).toBe('claude-sonnet-4-5');
    expect(rows[0]?.requests).toBe(2);
    expect(rows.map((x) => x.key)).toContain('unknown-model-x');
  });

  it('by day, chronological (UTC days)', () => {
    const rows = groupBy(RECORDS, 'day');
    expect(rows.map((x) => [x.key, x.requests])).toEqual([
      ['2026-12-01', 2],
      ['2026-12-02', 1],
      ['2026-12-03', 2],
    ]);
    expect(dayKey('not a date')).toBe('unknown');
  });
});

describe('topSessions', () => {
  it('ranks sessions by cost and buckets records without session ids', () => {
    const top = topSessions(RECORDS, 3);
    expect(top.map((s) => s.sessionId)).toEqual(['a', 'b', 'c']);
    expect(top[0]).toMatchObject({ agent: 'claude-code', requests: 2, start: '2026-12-01T10:00:00.000Z', end: '2026-12-01T11:00:00.000Z' });
    expect(topSessions(RECORDS, 10)).toHaveLength(4);
    expect(topSessions(RECORDS, 0)).toEqual([]);
  });
});

describe('--since window filtering', () => {
  it('keeps only records inside the window', () => {
    const now = new Date('2026-12-04T00:00:00.000Z');
    expect(filterRecords(RECORDS, { since: parseSince('24h', now) })).toHaveLength(2);
    expect(filterRecords(RECORDS, { since: parseSince('2d', now) })).toHaveLength(3);
    expect(filterRecords(RECORDS, { since: parseSince('all', now) })).toHaveLength(5);
    expect(filterRecords(RECORDS, { agents: ['cursor'] })).toHaveLength(1);
  });
});

describe('demo dataset', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const demo = generateDemoRecords(now);

  it('is deterministic and covers 3 agents x 3 projects over 7 days', () => {
    expect(generateDemoRecords(now)).toEqual(demo);
    expect(new Set(demo.map((x) => x.agent))).toEqual(new Set(['claude-code', 'cursor', 'codex']));
    expect(new Set(demo.map((x) => x.project)).size).toBe(3);
    const cutoff = parseSince('7d', now)?.getTime() ?? 0;
    for (const x of demo) {
      const t = Date.parse(x.timestamp);
      expect(t).toBeGreaterThanOrEqual(cutoff);
      expect(t).toBeLessThan(now.getTime());
    }
  });

  it('only uses priced models', () => {
    expect(summarize(demo).unpricedModels).toEqual([]);
    expect(summarize(demo).costUsd).toBeGreaterThan(1);
  });
});

describe('render', () => {
  const report = { window: 'last 7d', by: 'agent' as const, summary: summarize(RECORDS), breakdown: groupBy(RECORDS, 'agent'), sessions: topSessions(RECORDS, 2) };

  it('formats numbers', () => {
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(12_345)).toBe('12.3K');
    expect(formatTokens(4_560_000)).toBe('4.6M');
    expect(formatUsd(1234.5)).toBe('$1,234.50');
    expect(formatUsd(0.004)).toBe('<$0.01');
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('draws fixed-width bars', () => {
    expect(bar(1, 10)).toBe('█'.repeat(10));
    expect(bar(0, 10)).toBe(' '.repeat(10));
    expect(visibleLength(bar(0.33, 10))).toBe(10);
    expect(visibleLength(bar(Number.NaN, 10))).toBe(10);
  });

  it('table output has aligned box rows and no ANSI when color is off', () => {
    const out = renderTable(report, false);
    expect(out).not.toMatch(/\x1b\[/);
    expect(out).toContain('┌');
    expect(out).toContain('claude-code');
    expect(out).toContain('$6.00');
    expect(out).toContain('Unpriced models');
    for (const block of out.split('\n\n')) {
      const widths = new Set(block.split('\n').filter((l) => /^[┌│├└]/.test(l)).map(visibleLength));
      expect(widths.size).toBeLessThanOrEqual(1);
    }
    expect(renderTable(report, true)).toMatch(/\x1b\[/);
  });

  it('respects NO_COLOR and FORCE_COLOR', () => {
    expect(shouldUseColor({}, true)).toBe(true);
    expect(shouldUseColor({}, false)).toBe(false);
    expect(shouldUseColor({ NO_COLOR: '1' }, true)).toBe(false);
    expect(shouldUseColor({ NO_COLOR: '1', FORCE_COLOR: '1' }, true)).toBe(false);
    expect(shouldUseColor({ FORCE_COLOR: '1' }, false)).toBe(true);
  });

  it('json and markdown outputs are well-formed', () => {
    const json = JSON.parse(renderJson(report)) as { summary: { costUsd: number }; breakdown: unknown[] };
    expect(json.summary.costUsd).toBeCloseTo(6, 6);
    expect(json.breakdown).toHaveLength(3);
    const md = renderMarkdown(report);
    expect(md).toMatch(/^\| Agent \| Cost \|/m);
    expect(md).toMatch(/^\| --- \| ---: \|/m);
  });
});
