import { groupBy, summarize, type GroupRow } from './aggregator.js';
import { formatPercent, formatTokens, formatUsd, truncate } from './render.js';
import type { UsageRecord } from './types.js';
import { escapeXml as x } from './util/escape.js';

export interface CardOptions {
  /** Raw --since value (e.g. "7d", "24h", "all"); rendered as "Last 7 Days". */
  sinceRaw: string;
  demo?: boolean;
}

export const CARD_WIDTH = 540;
export const CARD_HEIGHT = 230;
const COLORS = ['#58a6ff', '#bc8cff', '#3fb950', '#d29922', '#6e7681'] as const;

/** "7d" -> "Last 7 Days", "24h" -> "Last 24 Hours", "1w" -> "Last Week", "all" -> "All Time". */
export function periodLabel(sinceRaw: string): string {
  const v = sinceRaw.trim().toLowerCase();
  if (v === 'all') return 'All Time';
  const m = /^(\d+)\s*([hdw])$/.exec(v);
  if (!m?.[1] || !m[2]) return v;
  const n = Number(m[1]);
  const unit = m[2] === 'h' ? 'Hour' : m[2] === 'd' ? 'Day' : 'Week';
  return n === 1 ? `Last ${unit}` : `Last ${n} ${unit}s`;
}

/** Up to four largest groups plus an "other" bucket. */
function segments(rows: readonly GroupRow[]): { key: string; share: number }[] {
  const head = rows.slice(0, 4).map((r) => ({ key: r.key, share: r.share }));
  const rest = rows.slice(4).reduce((n, r) => n + r.share, 0);
  return rest > 0 ? [...head, { key: 'other', share: rest }] : head;
}

/** A dark, README-ready SVG summary card. Every dynamic string is XML-escaped. */
export function renderCard(records: readonly UsageRecord[], options: CardOptions): string {
  const s = summarize(records);
  const byAgent = groupBy(records, 'agent');
  const topAgent = byAgent[0];
  const period = periodLabel(options.sinceRaw);
  const hit = s.cacheHitRatio;

  const stats: readonly { label: string; value: string; accent?: string }[] = [
    { label: 'Total Spend', value: formatUsd(s.costUsd), accent: '#3fb950' },
    { label: 'Total Tokens', value: formatTokens(s.totalTokens) },
    { label: 'Cache Saved', value: `${formatUsd(s.cacheSavedUsd)}`, accent: '#58a6ff' },
    { label: 'Top Agent', value: topAgent ? topAgent.key : '—' },
    { label: 'Top Project', value: s.topProject ? s.topProject.name : '—' },
    { label: 'Cache Hit', value: formatPercent(hit) },
  ];
  const colW = (CARD_WIDTH - 48) / 3;
  const statSvg = stats
    .map((st, i) => {
      const cx = 24 + (i % 3) * colW;
      const cy = 76 + Math.floor(i / 3) * 52;
      return (
        `<text x="${cx}" y="${cy}" class="k">${x(st.label)}</text>` +
        `<text x="${cx}" y="${cy + 22}" class="v"${st.accent ? ` fill="${st.accent}"` : ''}>${x(truncate(st.value, 18))}</text>`
      );
    })
    .join('');

  const barX = 24;
  const barY = 186;
  const barW = CARD_WIDTH - 48;
  let offset = 0;
  const segs = segments(byAgent);
  const bar =
    segs.length === 0
      ? `<rect x="${barX}" y="${barY}" width="${barW}" height="8" rx="4" fill="#21262d"/>`
      : segs
          .map((seg, i) => {
            const w = Math.max(0, seg.share * barW);
            const rect = `<rect x="${(barX + offset).toFixed(2)}" y="${barY}" width="${w.toFixed(2)}" height="8" fill="${COLORS[i] ?? COLORS[4]}"><title>${x(seg.key)} ${x(formatPercent(seg.share))}</title></rect>`;
            offset += w;
            return rect;
          })
          .join('');
  let lx = barX;
  const legend = segs
    .map((seg, i) => {
      const text = `${truncate(seg.key, 14)} ${formatPercent(seg.share)}`;
      const item = `<circle cx="${lx + 4}" cy="${barY + 24}" r="4" fill="${COLORS[i] ?? COLORS[4]}"/><text x="${lx + 12}" y="${barY + 28}" class="l">${x(text)}</text>`;
      lx += 12 + text.length * 6.2 + 14;
      return item;
    })
    .join('');

  const title = `tokentap${options.demo ? ' (demo)' : ''}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" role="img" aria-label="${x(`${title}: ${formatUsd(s.costUsd)} spent, ${period}`)}">
<title>${x(`${title} · ${period}`)}</title>
<style>
text{font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.t{font-size:18px;font-weight:700;fill:#e6edf3}.p{font-size:13px;fill:#8b949e}
.k{font-size:11px;fill:#8b949e;letter-spacing:.06em;text-transform:uppercase}
.v{font-size:19px;font-weight:600;fill:#e6edf3}.l{font-size:11px;fill:#8b949e}
</style>
<defs><clipPath id="tt-bar"><rect x="${barX}" y="${barY}" width="${barW}" height="8" rx="4"/></clipPath></defs>
<rect x="0.5" y="0.5" width="${CARD_WIDTH - 1}" height="${CARD_HEIGHT - 1}" rx="12" fill="#0d1117" stroke="#30363d"/>
<text x="24" y="38" class="t">${x(title)}</text>
<text x="${CARD_WIDTH - 24}" y="38" class="p" text-anchor="end">${x(period)}</text>
${statSvg}
<g clip-path="url(#tt-bar)">${bar}</g>
${legend}
</svg>
`;
}
