import { box, boxTable, formatUsd, mdTable, palette, round, truncate, type OutputFormat, type Palette } from '../render.js';
import type { Finding, OptimizeReport, Severity } from './rules.js';

const fmt = (n: number) => n.toLocaleString('en-US');
const SEVERITY_ICON: Readonly<Record<Severity, string>> = { high: '●', medium: '◐', low: '○' };

function severityColor(p: Palette, s: Severity): (x: string) => string {
  return s === 'high' ? p.red : s === 'medium' ? p.yellow : p.dim;
}

function stackLabel(r: OptimizeReport): string {
  const s = r.stack;
  const traits = [
    ...s.languages,
    s.isCliOnly ? 'CLI' : undefined,
    s.hasFrontend ? 'frontend' : undefined,
    s.hasDatabase ? 'database' : undefined,
    s.hasDocker ? 'docker' : undefined,
  ].filter((t): t is string => t !== undefined);
  return traits.length > 0 ? traits.join(', ') : 'unknown';
}

function savedLabel(f: Finding): string {
  return f.estimatedTokensSavedPerTurn > 0 ? `−${fmt(f.estimatedTokensSavedPerTurn)} tok/turn` : '';
}

function overheadLine(r: OptimizeReport): string {
  const h = r.heaviest;
  if (!h) return 'nothing always-loaded found';
  const n = (c: number, w: string) => `${c} ${w}${c === 1 ? '' : 's'}`;
  return `rules ${fmt(h.ruleTokens)} · ${n(h.skills, 'skill')} · ${h.mcpServers} MCP · ${n(h.plugins, 'plugin')}`;
}

export function renderOptimizeTable(r: OptimizeReport, color: boolean): string {
  const p = palette(color);
  const scoreColor = r.score >= 80 ? p.green : r.score >= 50 ? p.yellow : p.red;
  const label = (k: string) => p.dim(k.padEnd(20));
  const out: string[] = [];
  out.push(
    box(
      `tokentap optimize${r.demo ? ' demo' : ''} · ${r.project}`,
      [
        `${label('Context health')}${scoreColor(p.bold(`${r.score}/100`))}`,
        `${label('Stack')}${stackLabel(r)} ${p.dim(`(${r.stack.sourceFiles >= 5_000 ? '5,000+' : fmt(r.stack.sourceFiles)} source files)`)}`,
        `${label('Per-turn overhead')}${p.bold(`~${fmt(r.overheadTokensPerTurn)} tokens`)} ${p.dim(r.heaviest ? `(${r.heaviest.agent})` : '')}`,
        `${label('')}${p.dim(overheadLine(r))}`,
        `${label('Monthly cost')}${p.yellow(formatUsd(r.monthlyOverheadUsd))} ${p.dim(`(${r.pricing.turnsPerDay} turns/day, ${r.pricing.model} input)`)}`,
        `${label('Potential savings')}${p.bold(p.green(`${formatUsd(r.monthlySavingsUsd)}/mo`))} ${p.dim(`(~${fmt(r.savedTokensPerTurn)} tokens/turn)`)}`,
      ],
      p,
    ),
  );

  const section = (title: string, list: Finding[]) => {
    if (list.length === 0) return;
    out.push('', p.bold(title));
    for (const f of list) {
      const saved = savedLabel(f);
      out.push(`  ${severityColor(p, f.severity)(SEVERITY_ICON[f.severity])} ${p.bold(f.title)}${saved ? '  ' + p.green(saved) : ''}`);
      out.push(`    ${p.dim(f.detail)}`);
      for (const line of f.addLines ?? []) out.push(`      ${p.cyan(line)}`);
    }
  };
  section('Remove / disable', r.findings.filter((f) => f.category === 'waste'));
  section('Add / enable', r.findings.filter((f) => f.category === 'save'));

  if (r.scan.ruleFiles.length > 0) {
    out.push('', p.bold('Rule files'));
    out.push(
      boxTable(
        ['File', 'Scope', 'Lines', 'Tokens', 'Loaded'],
        r.scan.ruleFiles.map((f) => [truncate(f.path, 44), f.scope, fmt(f.lines), fmt(f.tokens), f.alwaysLoaded ? 'every turn' : 'on demand']),
        ['left', 'left', 'right', 'right', 'left'],
        p,
      ),
    );
  }
  if (r.findings.length === 0) out.push('', p.green('✓ Lean context: nothing to remove or add.'));
  out.push('', p.dim(`Estimates: bytes/4 per rule file, ~120 tokens per skill/plugin, ~600 per MCP server. Upper bound, no cache discount.`));
  return out.join('\n') + '\n';
}

/** Plain JSON-ready object (metadata only: names, display paths and counts). */
export function optimizeToJson(r: OptimizeReport) {
  return {
    tool: 'tokentap' as const,
    kind: 'optimize' as const,
    demo: r.demo,
    project: r.project,
    score: r.score,
    stack: r.stack,
    overhead: {
      tokensPerTurn: r.overheadTokensPerTurn,
      heaviestAgent: r.heaviest?.agent ?? null,
      byAgent: r.scan.overhead,
    },
    savings: { tokensPerTurn: r.savedTokensPerTurn, monthlyUsd: round(r.monthlySavingsUsd) },
    monthlyOverheadUsd: round(r.monthlyOverheadUsd),
    pricing: r.pricing,
    findings: r.findings,
    inventory: {
      ruleFiles: r.scan.ruleFiles,
      skills: r.scan.skills,
      mcpServers: r.scan.mcpServers,
      plugins: r.scan.plugins,
    },
  };
}

export function renderOptimizeMarkdown(r: OptimizeReport): string {
  const out: string[] = [`### tokentap optimize${r.demo ? ' demo' : ''} — ${r.project}`, ''];
  out.push(
    mdTable(
      ['Metric', 'Value'],
      [
        ['Context health', `${r.score}/100`],
        ['Stack', stackLabel(r)],
        ['Per-turn overhead', `~${fmt(r.overheadTokensPerTurn)} tokens${r.heaviest ? ` (${r.heaviest.agent})` : ''}`],
        ['Monthly cost', `${formatUsd(r.monthlyOverheadUsd)} (${r.pricing.turnsPerDay} turns/day, ${r.pricing.model} input)`],
        ['Potential savings', `${formatUsd(r.monthlySavingsUsd)}/mo (~${fmt(r.savedTokensPerTurn)} tokens/turn)`],
      ],
      ['left', 'right'],
    ),
  );
  if (r.findings.length > 0) {
    out.push('', '#### Findings', '');
    out.push(
      mdTable(
        ['Severity', 'Action', 'Finding', 'Saved / turn'],
        r.findings.map((f) => [
          f.severity,
          f.category === 'waste' ? 'remove' : 'add',
          f.title + (f.addLines && f.addLines.length > 0 ? ` — add: ${f.addLines.map((l) => `\`${l}\``).join(' ')}` : ''),
          f.estimatedTokensSavedPerTurn > 0 ? fmt(f.estimatedTokensSavedPerTurn) : '—',
        ]),
        ['left', 'left', 'left', 'right'],
      ),
    );
  }
  return out.join('\n') + '\n';
}

export function renderOptimize(r: OptimizeReport, format: OutputFormat, color: boolean): string {
  switch (format) {
    case 'json':
      return JSON.stringify(optimizeToJson(r), null, 2) + '\n';
    case 'markdown':
      return renderOptimizeMarkdown(r);
    case 'table':
      return renderOptimizeTable(r, color);
  }
}
