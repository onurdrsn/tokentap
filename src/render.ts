import type { GroupBy, GroupRow, SessionRow, Summary } from './aggregator.js';

export type OutputFormat = 'table' | 'json' | 'markdown';
export const FORMAT_VALUES: readonly OutputFormat[] = ['table', 'json', 'markdown'];

export interface Report {
  /** Human label of the time window, e.g. "last 7d" or "all time". */
  window: string;
  by: GroupBy;
  summary: Summary;
  breakdown: GroupRow[];
  sessions: SessionRow[];
  demo?: boolean;
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

export interface Palette {
  bold: (s: string) => string;
  dim: (s: string) => string;
  green: (s: string) => string;
  yellow: (s: string) => string;
  red: (s: string) => string;
  cyan: (s: string) => string;
  magenta: (s: string) => string;
}

const wrap = (open: number, close: number) => (s: string) => `\x1b[${open}m${s}\x1b[${close}m`;
const id = (s: string): string => s;

export function palette(enabled: boolean): Palette {
  if (!enabled) return { bold: id, dim: id, green: id, yellow: id, red: id, cyan: id, magenta: id };
  return {
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    red: wrap(31, 39),
    cyan: wrap(36, 39),
    magenta: wrap(35, 39),
  };
}

/** Colors are on for TTYs unless NO_COLOR is set (non-empty); FORCE_COLOR forces them on. */
export function shouldUseColor(env: Readonly<Record<string, string | undefined>>, isTTY: boolean): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '' && env.FORCE_COLOR !== '0') return true;
  return isTTY;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatTokens(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatUsd(n: number): string {
  if (n > 0 && n < 0.01) return '<$0.01';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatPercent(share: number): string {
  return `${(share * 100).toFixed(1)}%`;
}

const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

/** Horizontal bar of `width` cells for a share in 0..1, with 1/8-cell precision. */
export function bar(share: number, width = 20): string {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(share) ? share : 0));
  const eighths = Math.round(clamped * width * 8);
  const full = Math.floor(eighths / 8);
  const part = EIGHTHS[eighths % 8] ?? '';
  const s = '█'.repeat(full) + part;
  return s + ' '.repeat(Math.max(0, width - full - (part ? 1 : 0)));
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*m/g;
export function visibleLength(s: string): number {
  return [...s.replace(ANSI_RE, '')].length;
}

function pad(s: string, width: number, align: 'left' | 'right'): string {
  const fill = ' '.repeat(Math.max(0, width - visibleLength(s)));
  return align === 'right' ? fill + s : s + fill;
}

function truncate(s: string, max: number): string {
  const chars = [...s];
  return chars.length <= max ? s : chars.slice(0, max - 1).join('') + '…';
}

type Align = 'left' | 'right';

/** Unicode box table. */
export function boxTable(headers: readonly string[], rows: readonly (readonly string[])[], align: readonly Align[], p: Palette): string {
  const widths = headers.map((h, i) => Math.max(visibleLength(h), ...rows.map((r) => visibleLength(r[i] ?? ''))));
  const line = (l: string, m: string, r: string) => l + widths.map((w) => '─'.repeat(w + 2)).join(m) + r;
  const row = (cells: readonly string[], header = false) =>
    '│' +
    widths
      .map((w, i) => {
        const cell = cells[i] ?? '';
        return ' ' + pad(header ? p.bold(cell) : cell, w, align[i] ?? 'left') + ' ';
      })
      .join('│') +
    '│';
  return [line('┌', '┬', '┐'), row(headers, true), line('├', '┼', '┤'), ...rows.map((r) => row(r)), line('└', '┴', '┘')].join('\n');
}

function box(title: string, lines: readonly string[], p: Palette): string {
  const inner = Math.max(visibleLength(title) + 2, ...lines.map((l) => visibleLength(l)));
  const top = `┌─ ${p.bold(title)} ${'─'.repeat(Math.max(0, inner - visibleLength(title) - 1))}┐`;
  const body = lines.map((l) => `│ ${pad(l, inner, 'left')} │`);
  return [top, ...body, `└${'─'.repeat(inner + 2)}┘`].join('\n');
}

const BY_LABEL: Record<GroupBy, string> = { agent: 'Agent', project: 'Project', model: 'Model', day: 'Day' };

function costColor(share: number, p: Palette): (s: string) => string {
  if (share >= 0.5) return p.red;
  if (share >= 0.2) return p.yellow;
  return p.green;
}

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

export function renderTable(report: Report, color: boolean): string {
  const p = palette(color);
  const s = report.summary;
  const out: string[] = [];

  const label = (k: string) => p.dim(k.padEnd(14));
  const summaryLines = [
    `${label('Total cost')}${p.bold(p.green(formatUsd(s.costUsd)))}  ${p.dim(`(${s.requests.toLocaleString('en-US')} requests)`)}`,
    `${label('Total tokens')}${p.bold(formatTokens(s.totalTokens))}  ${p.dim(
      `in ${formatTokens(s.inputTokens)} · out ${formatTokens(s.outputTokens)} · cache read ${formatTokens(s.cacheReadTokens)} · cache write ${formatTokens(s.cacheWriteTokens)}`,
    )}`,
    `${label('Cache savings')}${p.cyan(formatUsd(s.cacheSavedUsd))}`,
    `${label('Active agents')}${s.activeAgents.length > 0 ? s.activeAgents.join(', ') : '—'}`,
    `${label('Top project')}${s.topProject ? `${p.magenta(s.topProject.name)} ${p.dim(`(${formatUsd(s.topProject.costUsd)})`)}` : '—'}`,
  ];
  const title = `tokentap${report.demo ? ' demo' : ''} · ${report.window}`;
  out.push(box(title, summaryLines, p));

  if (report.breakdown.length > 0) {
    out.push('', p.bold(`By ${report.by}`));
    out.push(
      boxTable(
        [BY_LABEL[report.by], 'Cost', 'Share', 'Tokens', 'Cache saved', 'Requests'],
        report.breakdown.map((r) => [
          truncate(r.key, 32),
          costColor(r.share, p)(formatUsd(r.costUsd)),
          `${p.cyan(bar(r.share, 16))} ${formatPercent(r.share).padStart(6)}`,
          formatTokens(r.totalTokens),
          formatUsd(r.cacheSavedUsd),
          r.requests.toLocaleString('en-US'),
        ]),
        ['left', 'right', 'left', 'right', 'right', 'right'],
        p,
      ),
    );
  }

  if (report.sessions.length > 0) {
    out.push('', p.bold(`Top ${report.sessions.length} sessions`));
    out.push(
      boxTable(
        ['#', 'Session', 'Agent', 'Project', 'Model', 'Cost', 'Tokens'],
        report.sessions.map((r, i) => [
          String(i + 1),
          r.sessionId.slice(0, 8),
          r.agent,
          truncate(r.project, 20),
          truncate(r.model, 30),
          formatUsd(r.costUsd),
          formatTokens(r.totalTokens),
        ]),
        ['right', 'left', 'left', 'left', 'left', 'right', 'right'],
        p,
      ),
    );
  }

  if (s.unpricedModels.length > 0) {
    out.push('', p.yellow(`⚠ Unpriced models (counted as $0): ${s.unpricedModels.join(', ')}`));
  }
  return out.join('\n') + '\n';
}

const round = (n: number, d = 6): number => Number(n.toFixed(d));

export function renderJson(report: Report): string {
  const totals = <T extends { costUsd: number; cacheSavedUsd: number }>(t: T): T => ({
    ...t,
    costUsd: round(t.costUsd),
    cacheSavedUsd: round(t.cacheSavedUsd),
  });
  return (
    JSON.stringify(
      {
        tool: 'tokentap',
        demo: report.demo ?? false,
        window: report.window,
        by: report.by,
        summary: totals(report.summary),
        breakdown: report.breakdown.map((r) => ({ ...totals(r), share: round(r.share, 4) })),
        topSessions: report.sessions.map(totals),
      },
      null,
      2,
    ) + '\n'
  );
}

function mdEscape(s: string): string {
  return s.replace(/\|/g, '\\|');
}

function mdTable(headers: readonly string[], rows: readonly (readonly string[])[], align: readonly Align[]): string {
  const sep = align.map((a) => (a === 'right' ? '---:' : '---'));
  return [headers, sep, ...rows].map((r) => `| ${r.map(mdEscape).join(' | ')} |`).join('\n');
}

export function renderMarkdown(report: Report): string {
  const s = report.summary;
  const out: string[] = [];
  out.push(`### tokentap${report.demo ? ' demo' : ''} — ${report.window}`, '');
  out.push(
    mdTable(
      ['Metric', 'Value'],
      [
        ['Total cost', formatUsd(s.costUsd)],
        ['Total tokens', formatTokens(s.totalTokens)],
        ['Cache savings', formatUsd(s.cacheSavedUsd)],
        ['Active agents', s.activeAgents.join(', ') || '—'],
        ['Top project', s.topProject ? `${s.topProject.name} (${formatUsd(s.topProject.costUsd)})` : '—'],
      ],
      ['left', 'right'],
    ),
  );
  if (report.breakdown.length > 0) {
    out.push('', `#### By ${report.by}`, '');
    out.push(
      mdTable(
        [BY_LABEL[report.by], 'Cost', 'Share', 'Tokens', 'Cache saved'],
        report.breakdown.map((r) => [r.key, formatUsd(r.costUsd), formatPercent(r.share), formatTokens(r.totalTokens), formatUsd(r.cacheSavedUsd)]),
        ['left', 'right', 'right', 'right', 'right'],
      ),
    );
  }
  if (report.sessions.length > 0) {
    out.push('', `#### Top ${report.sessions.length} sessions`, '');
    out.push(
      mdTable(
        ['#', 'Agent', 'Project', 'Model', 'Cost', 'Tokens'],
        report.sessions.map((r, i) => [String(i + 1), r.agent, r.project, r.model, formatUsd(r.costUsd), formatTokens(r.totalTokens)]),
        ['right', 'left', 'left', 'left', 'right', 'right'],
      ),
    );
  }
  if (s.unpricedModels.length > 0) out.push('', `> ⚠ Unpriced models (counted as $0): ${s.unpricedModels.join(', ')}`);
  out.push('', '_Generated offline by [tokentap](https://www.npmjs.com/package/@onurdrsn/tokentap)._');
  return out.join('\n') + '\n';
}

export function render(report: Report, format: OutputFormat, color: boolean): string {
  switch (format) {
    case 'json':
      return renderJson(report);
    case 'markdown':
      return renderMarkdown(report);
    case 'table':
      return renderTable(report, color);
  }
}
