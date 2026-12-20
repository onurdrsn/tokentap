import { describe, expect, it } from 'vitest';
import { CARD_HEIGHT, CARD_WIDTH, periodLabel, renderCard } from '../src/card.js';
import { generateDemoRecords } from '../src/demo.js';
import { unbalancedTags } from './helpers/markup.js';
import { at, rec } from './helpers/records.js';

const NOW = new Date('2026-12-20T12:00:00.000Z');

describe('renderCard', () => {
  const svg = renderCard(generateDemoRecords(NOW), { sinceRaw: '7d', demo: true });

  it('is a standalone, well-formed SVG of the declared size', () => {
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain(`width="${CARD_WIDTH}" height="${CARD_HEIGHT}"`);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect(unbalancedTags(svg)).toEqual([]);
  });

  it('references nothing external (README-safe)', () => {
    const withoutNamespace = svg.replace('xmlns="http://www.w3.org/2000/svg"', '');
    expect(withoutNamespace).not.toMatch(/https?:\/\//);
    expect(svg).not.toMatch(/<script|<image|<foreignObject|href=|@import/i);
  });

  it('shows the period, key stats and a breakdown bar', () => {
    for (const label of ['Last 7 Days', 'Total Spend', 'Total Tokens', 'Cache Saved', 'Top Agent', 'Top Project', 'claude-code', 'acme-web']) {
      expect(svg).toContain(label);
    }
    expect(svg).toMatch(/\$\d+\.\d{2}/);
    expect((svg.match(/<circle /g) ?? []).length).toBe(3); // one legend dot per demo agent
  });

  it('XML-escapes every dynamic string', () => {
    const evil = '</text><script>alert(1)</script>&"\'';
    const out = renderCard([rec({ timestamp: at(0), project: evil, inputTokens: 1_000_000 })], { sinceRaw: '24h' });
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;/text&gt;');
    expect(unbalancedTags(out)).toEqual([]);
  });

  it('renders an empty dataset', () => {
    const out = renderCard([], { sinceRaw: 'all' });
    expect(out).toContain('All Time');
    expect(out).toContain('$0.00');
    expect(unbalancedTags(out)).toEqual([]);
  });
});

describe('periodLabel', () => {
  it.each([
    ['7d', 'Last 7 Days'],
    ['24h', 'Last 24 Hours'],
    ['1d', 'Last Day'],
    ['2w', 'Last 2 Weeks'],
    ['all', 'All Time'],
  ])('%s -> %s', (raw, label) => expect(periodLabel(raw)).toBe(label));
});
