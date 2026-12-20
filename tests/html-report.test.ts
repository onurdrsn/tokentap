import { describe, expect, it } from 'vitest';
import { groupBy } from '../src/aggregator.js';
import { generateDemoRecords } from '../src/demo.js';
import { barChartSvg, compactLabel, heatLevel, heatmapSvg, renderHtmlReport } from '../src/html-report.js';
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

  it('is fully self-contained: one inline script, no external URLs, fonts or imports', () => {
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/\/\/[a-z0-9.-]+\.[a-z]{2,}/i); // protocol-relative URLs
    expect(html.match(/<script\b[^>]*>/gi)).toEqual(['<script>']); // exactly one, inline, no src
    expect(html).not.toMatch(/<link/i);
    expect(html).not.toMatch(/@import|url\(/i);
    expect(html).not.toMatch(/\b(?:src|href|action|formaction)=/i);
    expect(html).not.toMatch(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|innerHTML|eval)\b/);
  });

  it('CSP allows the inline script but blocks every network request', () => {
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("script-src 'unsafe-inline'");
    expect(csp).not.toMatch(/https?:|\*|data:[^;]*script|'self'/);
  });

  it('has a sticky filter bar, sortable sessions and tabbed findings', () => {
    expect(html).toContain('<nav class="filters"');
    expect(html).toContain('id="q"');
    expect(html).toContain('data-agent="all" aria-pressed="true">All</button>');
    expect(html).toContain('data-agent="claude-code"');
    for (const key of ['cost', 'tokens', 'start']) expect(html).toContain(`data-sort="${key}"`);
    for (const tab of ['All', 'Missed Caching', 'Agent Loops', 'Model Right-Sizing']) expect(html).toContain(`>${tab} <span>`);
    expect(html).toMatch(/<div class="usd">\$[\d.,]+ <span>lost<\/span>/);
    expect(html).toMatch(/<div class="usd">\$[\d.,]+ <span>saved<\/span>/);
    expect(html).toContain('data-kind="loop"');
  });

  it('lists up to 25 sessions and hides all but the first 10 behind "Show all"', () => {
    const rows = html.match(/<tr data-agent=/g) ?? [];
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.length).toBeLessThanOrEqual(25);
    expect((html.match(/<tr data-agent=[^>]* hidden>/g) ?? []).length).toBe(rows.length - 10);
    expect(html).toContain(`id="more">Show all ${rows.length}</button>`);
  });

  it('contains every section with inline SVG charts', () => {
    for (const heading of ['Daily spend', 'By agent', 'By project', 'By model', 'most expensive sessions', 'Audit findings']) {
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
    expect(out.match(/<script\b[^>]*>/gi)).toEqual(['<script>']); // only our own inline script
    expect(out).not.toContain('<script>alert');
    expect(out).not.toContain('<img');
    expect(out).not.toMatch(/(?:data-q|data-agent|title)="[^"]*</); // attribute values stay escaped
    expect(out).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(unbalancedTags(out, true)).toEqual([]);
  });

  it('compacts UUID project names and keeps the full value in a tooltip', () => {
    const uuid = 'c6300417-68a3-4d55-b7c8-d41556b3915a';
    const out = renderHtmlReport([rec({ timestamp: at(0), project: uuid, inputTokens: 1_000 })], { window: 'all', now: new Date(at(60)) });
    expect(out).toContain(`<span title="${uuid}">c6300417…3915a</span>`);
    expect(out).toContain('>c6300417…3915a</text>');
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
    expect(svg).toMatch(/<title>2026-12-20: \$[\d.,]+ spent<\/title>/);
    expect(unbalancedTags(svg)).toEqual([]);
  });

  it('bar chart lists at most `limit` rows', () => {
    const rows = groupBy(generateDemoRecords(NOW), 'model');
    const svg = barChartSvg(rows, 'model', 2);
    expect((svg.match(/<g>/g) ?? []).length).toBe(2);
  });

  it('compactLabel shortens UUIDs anywhere in a label and truncates long names', () => {
    expect(compactLabel('c6300417-68a3-4d55-b7c8-d41556b3915a')).toBe('c6300417…3915a');
    expect(compactLabel('repo-C6300417-68A3-4D55-B7C8-D41556B3915A')).toBe('repo-C6300417…3915A');
    expect(compactLabel('acme-web')).toBe('acme-web');
    expect(compactLabel('x'.repeat(40), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('escapeHtml covers the five XML specials and strips control characters', () => {
    expect(escapeHtml(`&<>"'\u0001ok`)).toBe('&amp;&lt;&gt;&quot;&#39;ok');
  });
});
