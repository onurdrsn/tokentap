import { describe, expect, it } from 'vitest';
import { dailyCosts, groupBy, summarize, topSessions } from '../src/aggregator.js';
import { resolveGroupBy } from '../src/cli.js';
import { renderJson, renderMarkdown, renderTable, sparkline, type Report } from '../src/render.js';
import { rec } from './helpers/records.js';

describe('sparkline', () => {
  it('scales to the maximum with eight levels', () => {
    expect(sparkline([0, 1, 2, 3, 4, 5, 6, 7, 8])).toBe('▁▁▂▃▄▅▆▇█');
    expect(sparkline([5, 5])).toBe('██');
    expect(sparkline([0, 0, 0])).toBe('▁▁▁');
    expect(sparkline([])).toBe('');
  });
});

describe('dailyCosts', () => {
  it('fills a fixed 7-day window ending today with zeros for idle days', () => {
    const records = [
      rec({ timestamp: '2026-12-14T10:00:00.000Z', inputTokens: 1_000_000 }), // $3, 6 days ago
      rec({ timestamp: '2026-12-20T08:00:00.000Z', inputTokens: 2_000_000 }), // $6, today
      rec({ timestamp: '2026-12-01T08:00:00.000Z', inputTokens: 2_000_000 }), // outside window
    ];
    const days = dailyCosts(records, new Date('2026-12-20T12:00:00.000Z'), 7);
    expect(days).toHaveLength(7);
    expect(days[0]).toBeCloseTo(3, 10);
    expect(days[6]).toBeCloseTo(6, 10);
    expect(days.slice(1, 6)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('summary box polish', () => {
  const records = [rec({ timestamp: '2026-12-20T08:00:00.000Z', sessionId: 'x', inputTokens: 10_000, cacheReadTokens: 30_000 })];
  const report: Report = {
    window: 'last 7d',
    by: 'project',
    summary: summarize(records),
    breakdown: groupBy(records, 'project'),
    sessions: topSessions(records, 5),
    trend: [0, 1, 2, 3, 4, 5, 8],
  };

  it('shows the cache hit percentage and the daily trend sparkline', () => {
    const table = renderTable(report, false);
    expect(table).toMatch(/Cache savings \$0\.08 \(75\.0% hit\)/);
    expect(table).toContain('Daily trend   ▁▁▂▃▄▅█');
    expect(renderMarkdown(report)).toContain('(75.0% hit)');
    expect((JSON.parse(renderJson(report)) as { summary: { cacheHitRatio: number } }).summary.cacheHitRatio).toBe(0.75);
  });

  it('omits the trend line when no trend is given', () => {
    expect(renderTable({ ...report, trend: undefined }, false)).not.toContain('Daily trend');
  });
});

describe('smart default grouping', () => {
  const one = [rec({ timestamp: '2026-12-20T08:00:00.000Z' })];
  const two = [...one, rec({ timestamp: '2026-12-20T09:00:00.000Z', agent: 'codex' })];
  it('uses project for a single agent and agent for 2+', () => {
    expect(resolveGroupBy(undefined, one)).toBe('project');
    expect(resolveGroupBy(undefined, [])).toBe('project');
    expect(resolveGroupBy(undefined, two)).toBe('agent');
  });
  it('an explicit --by always wins', () => {
    expect(resolveGroupBy('agent', one)).toBe('agent');
    expect(resolveGroupBy('day', two)).toBe('day');
  });
});
