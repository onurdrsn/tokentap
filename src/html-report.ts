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
  /** Minimum number of top sessions / findings to list (the dashboard always lists at least 25). */
  top?: number;
}

/** Rows the dashboard lists; the sessions table shows the first VISIBLE_SESSIONS until "Show all". */
const LIST_LIMIT = 25;
const VISIBLE_SESSIONS = 10;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Shorten UUIDs (`c6300417…3915a`) and over-long labels so charts and tables stay aligned. */
export function compactLabel(value: string, max = 28): string {
  return truncate(value.replace(UUID_RE, (u) => `${u.slice(0, 8)}…${u.slice(-5)}`), max);
}

/** Escaped compact label; the full value goes in a hover tooltip when it was shortened. */
function labelHtml(value: string, max = 28): string {
  const short = compactLabel(value, max);
  return short === value ? e(value) : `<span title="${e(value)}">${e(short)}</span>`;
}

/** Lower-cased search haystack for the live filter. */
function haystack(...parts: readonly string[]): string {
  return e(parts.join(' ').toLowerCase());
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
        `<rect x="${left + w * (CELL + GAP)}" y="${top + d * (CELL + GAP)}" width="${CELL}" height="${CELL}" rx="2" fill="${fill}"><title>${e(key)}: ${e(formatUsd(cost))} spent</title></rect>`,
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
      `<text x="0" y="${y + 16}" class="lbl">${e(compactLabel(r.key, 22))}</text>` +
      `<rect x="${labelW}" y="${y + 4}" width="${n2(w)}" height="16" rx="3" fill="${color}"/>` +
      `<text x="${n2(labelW + w + 8)}" y="${y + 16}" class="val">${e(formatUsd(r.costUsd))} · ${e(formatPercent(r.share))}</text></g>`
    );
  });
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Cost by ${e(label)}">${bars.join('')}</svg>`;
}

function stat(label: string, value: string, hint = ''): string {
  return `<div class="stat"><div class="k">${e(label)}</div><div class="v">${e(value)}</div>${hint ? `<div class="h">${e(hint)}</div>` : ''}</div>`;
}

function sessionsTable(sessions: readonly SessionRow[]): string {
  if (sessions.length === 0) return '<p class="muted">No sessions.</p>';
  const sortable = (label: string, key: string, sort = ''): string =>
    `<th class="num"${sort ? ` aria-sort="${sort}"` : ''}><button type="button" class="sort" data-sort="${key}">${e(label)}</button></th>`;
  const head =
    '<tr><th class="num">#</th><th>Agent</th><th>Project</th><th>Model</th>' +
    `${sortable('Cost', 'cost', 'descending')}${sortable('Tokens', 'tokens')}` +
    '<th><button type="button" class="sort" data-sort="start">Started</button></th></tr>';
  const body = sessions
    .map((s, i) => {
      const hidden = i >= VISIBLE_SESSIONS ? ' hidden' : '';
      return (
        `<tr data-agent="${e(s.agent)}" data-q="${haystack(s.agent, s.project, s.model)}" data-cost="${s.costUsd}" data-tokens="${s.totalTokens}" data-start="${e(s.start)}"${hidden}>` +
        `<td class="num">${i + 1}</td><td>${e(s.agent)}</td><td>${labelHtml(s.project)}</td><td>${labelHtml(s.model)}</td>` +
        `<td class="num">${e(formatUsd(s.costUsd))}</td><td class="num">${e(formatTokens(s.totalTokens))}</td>` +
        `<td>${e(s.start.slice(0, 16).replace('T', ' '))}</td></tr>`
      );
    })
    .join('');
  const more =
    sessions.length > VISIBLE_SESSIONS ? `<button type="button" class="more" id="more">Show all ${sessions.length}</button>` : '';
  return `<table id="sessions"><thead>${head}</thead><tbody>${body}</tbody></table><p class="muted empty" id="sessions-empty" hidden>No sessions match the filter.</p>${more}`;
}

type FindingKind = 'cache' | 'loop' | 'whatif';

interface FindingRow {
  kind: FindingKind;
  agent: string;
  usd: number;
  html: string;
}

const KIND_TABS: readonly (readonly [FindingKind | 'all', string])[] = [
  ['all', 'All'],
  ['cache', 'Missed Caching'],
  ['loop', 'Agent Loops'],
  ['whatif', 'Model Right-Sizing'],
];

function finding(kind: FindingKind, badge: string, cls: string, agent: string, q: string, mid: string, sub: string, usd: number, verb: string): FindingRow {
  return {
    kind,
    agent,
    usd,
    html:
      `<div class="finding" data-kind="${kind}" data-agent="${e(agent)}" data-q="${q}">` +
      `<span class="tag ${cls}">${badge}</span>` +
      `<div class="who"><div>${mid}</div><div class="h">${sub}</div></div>` +
      `<div class="usd">${e(formatUsd(usd))} <span>${e(verb)}</span></div></div>`,
  };
}

function auditSection(a: AuditReport, limit: number): string {
  const rows: FindingRow[] = [];
  const who = (agent: string, project: string, model: string): string =>
    `<span class="agent">${e(agent)}</span> ${labelHtml(project)} <span class="muted">·</span> ${labelHtml(model)}`;
  for (const f of a.cache.lowSessions.slice(0, limit)) {
    rows.push(
      finding('cache', `cache ${f.score}/100`, 'warn', f.agent, haystack(f.agent, f.project, f.model), who(f.agent, f.project, f.model),
        `${e(formatTokens(f.promptTokens))} prompt tokens · session cost ${e(formatUsd(f.costUsd))}`, f.lostUsd, 'lost'),
    );
  }
  for (const l of a.loops.sessions.slice(0, limit)) {
    rows.push(
      finding('loop', `loop · ${l.turns} turns`, 'bad', l.agent, haystack(l.agent, l.project, l.model), who(l.agent, l.project, l.model),
        `prompt ${e(formatTokens(l.firstPromptTokens))} → ${e(formatTokens(l.lastPromptTokens))} · ${e(l.start.slice(0, 16).replace('T', ' '))}`, l.costUsd, 'in loop'),
    );
  }
  for (const r of a.whatIf.rows.slice(0, limit)) {
    rows.push(
      finding('whatif', 'right-size', 'info', '', haystack(r.from, r.to), `${labelHtml(r.from)} <span class="muted">→</span> ${labelHtml(r.to)}`,
        `${r.turns} routine turns · ${e(formatUsd(r.currentUsd))} → ${e(formatUsd(r.whatIfUsd))}`, r.savingsUsd, 'saved'),
    );
  }
  rows.sort((x, y) => y.usd - x.usd);
  const stats = [
    stat('Cache efficiency', a.cache.score === null ? '—' : `${a.cache.score}/100`, `${formatPercent(a.cache.hitRatio)} hit`),
    stat('Missed caching', formatUsd(a.cache.lostUsd)),
    stat('Agent loops', String(a.loops.sessions.length), formatUsd(a.loops.costUsd)),
    stat('Right-sizing', formatUsd(a.whatIf.savingsUsd), `${a.whatIf.turns} turns`),
  ].join('');
  if (rows.length === 0) return `<div class="stats">${stats}</div><p class="muted" style="margin-top:12px">No waste detected.</p>`;
  const tabs = KIND_TABS.map(([kind, label], i) => {
    const count = kind === 'all' ? rows.length : rows.filter((r) => r.kind === kind).length;
    return `<button type="button" class="tab" data-tab="${kind}" aria-pressed="${i === 0}">${e(label)} <span>${count}</span></button>`;
  }).join('');
  return (
    `<div class="stats">${stats}</div><div class="tabs" role="group" aria-label="Finding type">${tabs}</div>` +
    `<div class="findings">${rows.map((r) => r.html).join('')}</div><p class="muted empty" id="findings-empty" hidden>No findings match the filter.</p>`
  );
}

function filterBar(agents: readonly string[]): string {
  const pills = ['all', ...agents]
    .map((a, i) => `<button type="button" class="pill" data-agent="${e(a)}" aria-pressed="${i === 0}">${a === 'all' ? 'All' : e(a)}</button>`)
    .join('');
  return (
    '<nav class="filters" aria-label="Filters"><div class="bar">' +
    '<input type="search" id="q" placeholder="Filter by project, agent or model…" aria-label="Filter sessions and findings" autocomplete="off" spellcheck="false">' +
    `<div class="pills" role="group" aria-label="Agent">${pills}</div></div></nav>`
  );
}

/**
 * Tiny progressive-enhancement script: live filter, agent pills, finding tabs, sortable
 * sessions and "Show all". Reads data-* attributes and toggles `hidden` only — it never
 * builds markup from data, so escaped labels stay escaped. The page is fully readable without it.
 */
const SCRIPT = `(function(){
var d=document,q='',ag='all',tab='all',open=false,LIMIT=${VISIBLE_SESSIONS};
function all(s){return Array.prototype.slice.call(d.querySelectorAll(s))}
function hit(el){return (ag==='all'||el.getAttribute('data-agent')===ag)&&(q===''||(el.getAttribute('data-q')||'').indexOf(q)!==-1)}
function apply(){
var n=0;all('#sessions tbody tr').forEach(function(r){var m=hit(r);if(m)n++;r.hidden=!m||(!open&&n>LIMIT)});
var more=d.getElementById('more');if(more){more.hidden=LIMIT>=n;more.textContent=open?'Show less':'Show all '+n}
var se=d.getElementById('sessions-empty');if(se)se.hidden=n!==0;
var f=0;all('.finding').forEach(function(x){var m=hit(x)&&(tab==='all'||x.getAttribute('data-kind')===tab);x.hidden=!m;if(m)f++});
var fe=d.getElementById('findings-empty');if(fe)fe.hidden=f!==0}
function press(sel,el){all(sel).forEach(function(b){b.setAttribute('aria-pressed',String(b===el))})}
var qi=d.getElementById('q');if(qi)qi.addEventListener('input',function(){q=qi.value.trim().toLowerCase();apply()});
all('.pill').forEach(function(b){b.addEventListener('click',function(){ag=b.getAttribute('data-agent')||'all';press('.pill',b);apply()})});
all('.tab').forEach(function(b){b.addEventListener('click',function(){tab=b.getAttribute('data-tab')||'all';press('.tab',b);apply()})});
var mb=d.getElementById('more');if(mb)mb.addEventListener('click',function(){open=!open;apply()});
all('#sessions .sort').forEach(function(b){b.addEventListener('click',function(){
var th=b.parentNode,k=b.getAttribute('data-sort'),dir=th.getAttribute('aria-sort')==='descending'?1:-1;
all('#sessions th').forEach(function(o){o.removeAttribute('aria-sort')});
th.setAttribute('aria-sort',dir===1?'ascending':'descending');
var tb=d.querySelector('#sessions tbody'),rows=all('#sessions tbody tr');
rows.sort(function(a,c){var x=a.getAttribute('data-'+k)||'',y=c.getAttribute('data-'+k)||'';return dir*(k==='start'?(x===y?0:(x>y?1:-1)):Number(x)-Number(y))});
rows.forEach(function(r){tb.appendChild(r)});apply()})});
})();`;

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:#0d1117;color:#e6edf3;font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 20px 48px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:0 0 12px;color:#c9d1d9}
.sub,.muted{color:#8b949e}.muted{margin:0}
.badge{display:inline-block;background:#1f6feb33;color:#58a6ff;border:1px solid #1f6feb66;border-radius:999px;padding:0 8px;font-size:12px;margin-left:8px;vertical-align:middle}
.filters{position:sticky;top:0;z-index:10;background:#0d1117ee;border-bottom:1px solid #21262d;backdrop-filter:blur(6px)}
.filters .bar{max-width:1100px;margin:0 auto;padding:10px 20px;display:flex;flex-wrap:wrap;gap:10px;align-items:center}
#q{flex:1 1 260px;min-width:200px;background:#161b22;color:#e6edf3;border:1px solid #30363d;border-radius:6px;padding:6px 10px;font:inherit}
#q:focus{outline:2px solid #1f6feb;border-color:#1f6feb}
.pills,.tabs{display:flex;flex-wrap:wrap;gap:6px}.tabs{margin:16px 0 4px}
button{font:inherit;color:inherit;cursor:pointer}
.pill,.tab,.more{background:#161b22;border:1px solid #30363d;border-radius:999px;padding:2px 12px;font-size:12px;color:#c9d1d9}
.tab span{color:#8b949e;margin-left:2px}
.pill:hover,.tab:hover,.more:hover{border-color:#8b949e}
.pill[aria-pressed="true"],.tab[aria-pressed="true"]{background:#1f6feb33;border-color:#1f6feb;color:#58a6ff}
.more{margin-top:10px}
.card{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:18px;margin-top:16px;overflow-x:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}.grid .card{margin-top:0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.stat{background:#0d1117;border:1px solid #30363d;border-radius:8px;padding:12px}
.stat .k{color:#8b949e;font-size:12px;text-transform:uppercase;letter-spacing:.04em}.stat .v{font-size:22px;font-weight:600}.stat .h{color:#8b949e;font-size:12px}
svg text{fill:#8b949e;font:11px ui-sans-serif,system-ui,sans-serif}svg text.lbl{fill:#c9d1d9;font-size:12px}svg text.val{fill:#e6edf3;font-size:12px}
svg rect:hover{stroke:#e6edf3;stroke-width:1}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:6px 8px;border-bottom:1px solid #21262d;text-align:left;white-space:nowrap}th{color:#8b949e;font-weight:500}.num{text-align:right;font-variant-numeric:tabular-nums}
tbody tr:hover{background:#1c2128}
.sort{background:none;border:0;padding:0;color:#8b949e;font-weight:500}.sort:hover{color:#e6edf3}
th[aria-sort] .sort{color:#58a6ff}th[aria-sort="descending"] .sort::after{content:" ▾"}th[aria-sort="ascending"] .sort::after{content:" ▴"}
[title]{text-decoration:underline dotted #6e7681;text-underline-offset:3px;cursor:help}
.empty{margin-top:10px}
.findings{margin-top:8px}
.finding{display:grid;grid-template-columns:150px minmax(0,1fr) auto;gap:14px;align-items:center;padding:10px 4px;border-bottom:1px solid #21262d}
.finding .who{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.finding .h{color:#8b949e;font-size:12px}
.finding .agent{color:#c9d1d9;background:#21262d;border-radius:4px;padding:0 6px;font-size:12px;margin-right:4px}
.usd{font-weight:700;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.usd span{font-weight:400;color:#8b949e;font-size:12px}
.tag{display:inline-block;justify-self:start;border-radius:4px;padding:1px 8px;font-size:11px;font-weight:600;white-space:nowrap}.tag.warn{background:#9e6a0333;color:#d29922}.tag.bad{background:#da363333;color:#f85149}.tag.info{background:#1f6feb33;color:#58a6ff}
footer{margin-top:24px;color:#6e7681;font-size:12px}
@media (max-width:640px){.finding{grid-template-columns:1fr auto}.finding .tag{grid-column:1/-1}}
`;

function summaryStats(s: Summary): string {
  const hit = s.cacheHitRatio;
  return [
    stat('Total spend', formatUsd(s.costUsd), `${s.requests.toLocaleString('en-US')} requests`),
    stat('Total tokens', formatTokens(s.totalTokens), `in ${formatTokens(s.inputTokens)} · out ${formatTokens(s.outputTokens)}`),
    stat('Cache saved', formatUsd(s.cacheSavedUsd), `${formatPercent(hit)} hit`),
    stat('Top project', s.topProject ? compactLabel(s.topProject.name, 24) : '—', s.topProject ? formatUsd(s.topProject.costUsd) : ''),
  ].join('');
}

/**
 * A single self-contained dark-mode HTML dashboard: inline CSS, inline SVG and one tiny inline
 * script. The CSP forbids every network fetch, so the file works fully offline.
 */
export function renderHtmlReport(records: readonly UsageRecord[], options: HtmlReportOptions): string {
  const now = options.now ?? new Date();
  const limit = Math.max(LIST_LIMIT, options.top ?? 0);
  const summary = summarize(records);
  const audit = buildAudit(records, { window: options.window, demo: options.demo });
  const sessions = topSessions(records, limit);
  const title = `tokentap${options.demo ? ' demo' : ''} · ${options.window}`;
  const agents = summary.activeAgents.length > 0 ? summary.activeAgents.join(', ') : 'none';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="referrer" content="no-referrer">
<title>${e(title)}</title>
<style>${CSS}</style>
</head>
<body>
${filterBar(summary.activeAgents)}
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
<section class="card"><h2>Top ${sessions.length > 0 ? sessions.length : limit} most expensive sessions</h2>${sessionsTable(sessions)}</section>
<section class="card"><h2>Audit findings</h2>${auditSection(audit, limit)}</section>
<footer>Generated offline by tokentap. Contains usage metadata only: no prompts or code.${
    summary.unpricedModels.length > 0 ? ` Unpriced models (counted as $0): ${e(summary.unpricedModels.join(', '))}.` : ''
  }</footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
