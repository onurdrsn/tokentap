import { describe, expect, it } from 'vitest';
import { groupBy } from '../src/aggregator.js';
import { generateDemoRecords } from '../src/demo.js';
import { barChartSvg, heatLevel, heatmapSvg, renderHtmlReport } from '../src/html-report.js';
import { escapeHtml } from '../src/util/escape.js';
import { unbalancedTags } from './helpers/markup.js';
import { at, rec } from './helpers/records.js';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const XSS = '<script>alert("x")</script><img src=x onerror=alert(1)>&\'';

describe('renderHtmlReport', () => {
  const html = renderHtmlReport(generateDemoRecords(NOW), { window: 'last 7d', demo: true, now: NOW });

  it('is a complete, well-formed HTML document', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html.trimEnd().endsWith('</html>')).toBe(true);
    expect(unbalancedTags(html, true)).toEqual([]);
  });

  it('is fully self-contained: no scripts, external URLs, fonts or imports', () => {
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<link/i);
    expect(html).not.toMatch(/@import|url\(/i);
    expect(html).not.toMatch(/\b(?:src|href)=/i);
    expect(html).toContain("default-src 'none'"); // CSP blocks any network load
  });

  it('contains every section with inline SVG charts', () => {
    for (const heading of ['Daily spend', 'By agent', 'By project', 'By model', 'Top 5 most expensive sessions', 'Audit findings']) {
      expect(html).toContain(heading);
    }
    expect((html.match(/<svg /g) ?? []).length).toBe(4);
    expect(html).toContain('demo data');
    expect(html).toContain('acme-web');
    expect(html).toContain('loop');
  });

  it('escapes user-derived strings (XSS)', () => {
    const records = [rec({ timestamp: at(0), project: XSS, model: XSS, sessionId: XSS, inputTokens: 1_000 })];
    const out = renderHtmlReport(records, { window: XSS, now: new Date(at(60)) });
    expect(out).not.toContain('<script>');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(unbalancedTags(out, true)).toEqual([]);
  });

  it('renders an empty dataset without crashing', () => {
    const out = renderHtmlReport([], { window: 'last 7d', now: NOW });
    expect(out).toContain('No data.');
    expect(out).toContain('No sessions.');
    expect(unbalancedTags(out, true)).toEqual([]);
  });
});

describe('charts', () => {
  it('heatLevel buckets spend relative to the max', () => {
    expect(heatLevel(0, 10)).toBe(0);
    expect(heatLevel(0.1, 10)).toBe(1);
    expect(heatLevel(5, 10)).toBe(2);
    expect(heatLevel(10, 10)).toBe(4);
    expect(heatLevel(5, 0)).toBe(0);
  });

  it('heatmap has one cell per day up to today, at least 12 weeks', () => {
    const svg = heatmapSvg(groupBy(generateDemoRecords(NOW), 'day'), NOW);
    const cells = (svg.match(/<rect [^>]*><title>/g) ?? []).length;
    // 2026-12-20 is a Sunday: 11 full weeks + 1 day.
    expect(cells).toBe(11 * 7 + 1);
    expect(svg).toContain('2026-12-20: $');
    expect(unbalancedTags(svg)).toEqual([]);
  });

  it('bar chart lists at most `limit` rows', () => {
    const rows = groupBy(generateDemoRecords(NOW), 'model');
    const svg = barChartSvg(rows, 'model', 2);
    expect((svg.match(/<g>/g) ?? []).length).toBe(2);
  });

  it('escapeHtml covers the five XML specials and strips control characters', () => {
    expect(escapeHtml(`&<>"'\u0001ok`)).toBe('&amp;&lt;&gt;&quot;&#39;ok');
  });
});
