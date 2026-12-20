import { buildAudit, type AuditReport } from './audit.js';
import { groupBy, summarize, topSessions, type GroupRow, type SessionRow, type Summary } from './aggregator.js';
import { formatPercent, formatTokens, formatUsd, truncate } from './render.js';
import type { UsageRecord } from './types.js';
import { escapeHtml as e } from './util/escape.js';

export interface HtmlReportOptions {
  /** Human label of the time window, e.g. "last 7d". */
  window: string;
  demo?: boolean;
  now?: Date;
  /** Number of top sessions / findings to list. */
  top?: number;
}

const DAY_MS = 86_400_000;
const CELL = 12;
const GAP = 3;
const HEAT_COLORS = ['#161b22', '#0e4429', '#006d32', '#26a641', '#39d353'] as const;
const SERIES = ['#58a6ff', '#bc8cff', '#3fb950', '#d29922', '#f778ba', '#79c0ff', '#ffa657', '#a5d6ff'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const n2 = (v: number): string => (Math.round(v * 100) / 100).toString();

function utcDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** Intensity level 0–4 relative to the busiest day. */
export function heatLevel(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4)));
}

/** GitHub-style calendar heatmap of daily spend (UTC days, weeks start on Sunday). */
export function heatmapSvg(daily: readonly GroupRow[], now: Date): string {
  const costByDay = new Map(daily.map((d) => [d.key, d.costUsd]));
  const today = utcDay(now.getTime());
  const firstDay = daily.reduce((min, d) => {
    const t = Date.parse(`${d.key}T00:00:00Z`);
    return Number.isNaN(t) ? min : Math.min(min, t);
  }, today);
  const spanWeeks = Math.ceil((today - firstDay) / DAY_MS / 7) + 1;
  const weeks = Math.min(53, Math.max(12, spanWeeks));
  const lastSunday = today - new Date(today).getUTCDay() * DAY_MS;
  const start = lastSunday - (weeks - 1) * 7 * DAY_MS;
  const max = Math.max(0, ...daily.map((d) => d.costUsd));
  const left = 28;
  const top = 16;
  const width = left + weeks * (CELL + GAP);
  const height = top + 7 * (CELL + GAP) + 22;

  const cells: string[] = [];
  const labels: string[] = [];
  let lastMonth = -1;
  for (let w = 0; w < weeks; w++) {
    const weekStart = start + w * 7 * DAY_MS;
    const month = new Date(weekStart).getUTCMonth();
    if (month !== lastMonth) {
      if (w < weeks - 1) labels.push(`<text x="${left + w * (CELL + GAP)}" y="10" class="ax">${MONTHS[month] ?? ''}</text>`);
      lastMonth = month;
    }
    for (let d = 0; d < 7; d++) {
      const t = weekStart + d * DAY_MS;
      if (t > today) continue;
      const key = new Date(t).toISOString().slice(0, 10);
      const cost = costByDay.get(key) ?? 0;
      const fill = HEAT_COLORS[heatLevel(cost, max)] ?? HEAT_COLORS[0];
      cells.push(
        `<rect x="${left + w * (CELL + GAP)}" y="${top + d * (CELL + GAP)}" width="${CELL}" height="${CELL}" rx="2" fill="${fill}"><title>${e(key)}: ${e(formatUsd(cost))}</title></rect>`,
      );
    }
  }
  for (const [d, name] of [[1, 'Mon'], [3, 'Wed'], [5, 'Fri']] as const) {
    labels.push(`<text x="0" y="${top + d * (CELL + GAP) + CELL - 2}" class="ax">${name}</text>`);
  }
  const legendY = top + 7 * (CELL + GAP) + 6;
  const legendX = width - 5 * (CELL + GAP) - 70;
  const legend = [
    `<text x="${legendX}" y="${legendY + CELL - 2}" class="ax">Less</text>`,
    ...HEAT_COLORS.map((c, i) => `<rect x="${legendX + 30 + i * (CELL + GAP)}" y="${legendY}" width="${CELL}" height="${CELL}" rx="2" fill="${c}"/>`),
    `<text x="${legendX + 32 + 5 * (CELL + GAP)}" y="${legendY + CELL - 2}" class="ax">More</text>`,
  ];
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Daily spend heatmap">${labels.join('')}${cells.join('')}${legend.join('')}</svg>`;
}

/** Horizontal bar chart of cost per group (top `limit` rows). */
export function barChartSvg(rows: readonly GroupRow[], label: string, limit = 8): string {
  const shown = rows.slice(0, limit);
  if (shown.length === 0) return '<p class="muted">No data.</p>';
  const rowH = 26;
  const labelW = 150;
  const barW = 220;
  const width = labelW + barW + 130;
  const height = shown.length * rowH + 4;
  const max = Math.max(...shown.map((r) => r.costUsd), 0);
  const bars = shown.map((r, i) => {
    const y = i * rowH + 2;
    const w = max > 0 ? Math.max(2, (r.costUsd / max) * barW) : 2;
    const color = SERIES[i % SERIES.length] ?? SERIES[0];
    return (
      `<g><title>${e(r.key)}: ${e(formatUsd(r.costUsd))} (${e(formatPercent(r.share))})</title>` +
      `<text x="0" y="${y + 16}" class="lbl">${e(truncate(r.key, 22))}</text>` +
      `<rect x="${labelW}" y="${y + 4}" width="${n2(w)}" height="16" rx="3" fill="${color}"/>` +
      `<text x="${n2(labelW + w + 8)}" y="${y + 16}" class="val">${e(formatUsd(r.costUsd))} · ${e(formatPercent(r.share))}</text></g>`
    );
  });
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Cost by ${e(label)}">${bars.join('')}</svg>`;
}

function stat(label: string, value: string, hint = ''): string {
  return `<div class="stat"><div class="k">${e(label)}</div><div class="v">${e(value)}</div>${hint ? `<div class="h">${e(hint)}</div>` : ''}</div>`;
}

function table(headers: readonly string[], rows: readonly (readonly string[])[], numeric: readonly boolean[]): string {
  const th = headers.map((h, i) => `<th${numeric[i] ? ' class="num"' : ''}>${e(h)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((c, i) => `<td${numeric[i] ? ' class="num"' : ''}>${e(c)}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

function sessionsTable(sessions: readonly SessionRow[]): string {
  if (sessions.length === 0) return '<p class="muted">No sessions.</p>';
  return table(
    ['#', 'Agent', 'Project', 'Model', 'Cost', 'Tokens', 'Started'],
    sessions.map((s, i) => [String(i + 1), s.agent, s.project, s.model, formatUsd(s.costUsd), formatTokens(s.totalTokens), s.start.slice(0, 16).replace('T', ' ')]),
    [true, false, false, false, true, true, false],
  );
}

function auditSection(a: AuditReport, top: number): string {
  const findings: string[] = [];
  for (const f of a.cache.lowSessions.slice(0, top)) {
    findings.push(`<li><span class="tag warn">cache ${f.score}/100</span> ${e(f.agent)} · ${e(f.project)} · ${e(f.model)} — ${e(formatUsd(f.lostUsd))} lost to missed caching</li>`);
  }
  for (const l of a.loops.sessions.slice(0, top)) {
    findings.push(
      `<li><span class="tag bad">loop</span> ${e(l.agent)} · ${e(l.project)} — ${l.turns} turns, prompt ${e(formatTokens(l.firstPromptTokens))} → ${e(formatTokens(l.lastPromptTokens))}, ${e(formatUsd(l.costUsd))}</li>`,
    );
  }
  for (const r of a.whatIf.rows.slice(0, top)) {
    findings.push(`<li><span class="tag info">what-if</span> ${r.turns} routine ${e(r.from)} turns on ${e(r.to)} would save ${e(formatUsd(r.savingsUsd))}</li>`);
  }
  const stats = [
    stat('Cache efficiency', a.cache.score === null ? '—' : `${a.cache.score}/100`, `${formatPercent(a.cache.hitRatio)} hit`),
    stat('Missed caching', formatUsd(a.cache.lostUsd)),
    stat('Agent loops', String(a.loops.sessions.length), formatUsd(a.loops.costUsd)),
    stat('Right-sizing', formatUsd(a.whatIf.savingsUsd), `${a.whatIf.turns} turns`),
  ].join('');
  return `<div class="stats">${stats}</div>${findings.length > 0 ? `<ul class="findings">${findings.join('')}</ul>` : '<p class="muted">No waste detected.</p>'}`;
}

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#0d1117;color:#e6edf3;font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:32px 20px 48px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:0 0 12px;color:#c9d1d9}
.sub,.muted{color:#8b949e}.muted{margin:0}
.badge{display:inline-block;background:#1f6feb33;color:#58a6ff;border:1px solid #1f6feb66;border-radius:999px;padding:0 8px;font-size:12px;margin-left:8px;vertical-align:middle}
.card{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:18px;margin-top:16px;overflow-x:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}.grid .card{margin-top:0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.stat{background:#0d1117;border:1px solid #30363d;border-radius:8px;padding:12px}
.stat .k{color:#8b949e;font-size:12px;text-transform:uppercase;letter-spacing:.04em}.stat .v{font-size:22px;font-weight:600}.stat .h{color:#8b949e;font-size:12px}
svg text{fill:#8b949e;font:11px ui-sans-serif,system-ui,sans-serif}svg text.lbl{fill:#c9d1d9;font-size:12px}svg text.val{fill:#e6edf3;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:6px 8px;border-bottom:1px solid #21262d;text-align:left;white-space:nowrap}th{color:#8b949e;font-weight:500}.num{text-align:right;font-variant-numeric:tabular-nums}
.findings{margin:12px 0 0;padding:0;list-style:none}.findings li{padding:6px 0;border-bottom:1px solid #21262d}
.tag{display:inline-block;border-radius:4px;padding:0 6px;font-size:11px;margin-right:6px}.tag.warn{background:#9e6a0333;color:#d29922}.tag.bad{background:#da363333;color:#f85149}.tag.info{background:#1f6feb33;color:#58a6ff}
footer{margin-top:24px;color:#6e7681;font-size:12px}
`;

function summaryStats(s: Summary): string {
  const hit = s.cacheHitRatio;
  return [
    stat('Total spend', formatUsd(s.costUsd), `${s.requests.toLocaleString('en-US')} requests`),
    stat('Total tokens', formatTokens(s.totalTokens), `in ${formatTokens(s.inputTokens)} · out ${formatTokens(s.outputTokens)}`),
    stat('Cache saved', formatUsd(s.cacheSavedUsd), `${formatPercent(hit)} hit`),
    stat('Top project', s.topProject?.name ?? '—', s.topProject ? formatUsd(s.topProject.costUsd) : ''),
  ].join('');
}

/** A single self-contained dark-mode HTML dashboard: inline CSS + inline SVG, no scripts, no external resources. */
export function renderHtmlReport(records: readonly UsageRecord[], options: HtmlReportOptions): string {
  const now = options.now ?? new Date();
  const top = options.top ?? 5;
  const summary = summarize(records);
  const audit = buildAudit(records, { window: options.window, demo: options.demo });
  const title = `tokentap${options.demo ? ' demo' : ''} · ${options.window}`;
  const agents = summary.activeAgents.length > 0 ? summary.activeAgents.join(', ') : 'none';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="referrer" content="no-referrer">
<title>${e(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>tokentap${options.demo ? '<span class="badge">demo data</span>' : ''}</h1>
<div class="sub">${e(options.window)} · agents: ${e(agents)} · generated ${e(now.toISOString().slice(0, 16).replace('T', ' '))} UTC</div>
<section class="card"><div class="stats">${summaryStats(summary)}</div></section>
<section class="card"><h2>Daily spend</h2>${heatmapSvg(groupBy(records, 'day'), now)}</section>
<div class="grid" style="margin-top:16px">
<section class="card"><h2>By agent</h2>${barChartSvg(groupBy(records, 'agent'), 'agent')}</section>
<section class="card"><h2>By project</h2>${barChartSvg(groupBy(records, 'project'), 'project')}</section>
<section class="card"><h2>By model</h2>${barChartSvg(groupBy(records, 'model'), 'model')}</section>
</div>
<section class="card"><h2>Top ${top} most expensive sessions</h2>${sessionsTable(topSessions(records, top))}</section>
<section class="card"><h2>Audit findings</h2>${auditSection(audit, top)}</section>
<footer>Generated offline by tokentap. Contains usage metadata only: no prompts or code.${
    summary.unpricedModels.length > 0 ? ` Unpriced models (counted as $0): ${e(summary.unpricedModels.join(', '))}.` : ''
  }</footer>
</main>
</body>
</html>
`;
}
