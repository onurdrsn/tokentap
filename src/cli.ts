import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { collect, filterRecords, parseSince } from './adapters/index.js';
import { GROUP_BY_VALUES, dailyCosts, groupBy, summarize, topSessions, type GroupBy } from './aggregator.js';
import { buildAudit, renderAudit } from './audit.js';
import { renderCard } from './card.js';
import { DEMO_FOOTER, generateDemoRecords } from './demo.js';
import { renderHtmlReport } from './html-report.js';
import { cachedLoader, serveStdio } from './mcp.js';
import { DEMO_OPTIMIZE_FOOTER, demoOptimizeReport, renderOptimize, runOptimize } from './optimizer/index.js';
import { FORMAT_VALUES, render, shouldUseColor, type OutputFormat, type Report } from './render.js';
import { runWatch } from './watch.js';
import { AGENT_IDS, type AgentId, type UsageRecord } from './types.js';
import { maskHome } from './util/paths.js';

export interface CliIO {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  isTTY: boolean;
  now?: Date;
  home?: string;
  cwd?: string;
  /** Input stream for the \`mcp\` command (defaults to process.stdin). */
  stdin?: NodeJS.ReadableStream;
}

export const HELP = `tokentap — see what your local AI coding agents are costing you (100% offline)

Usage
  tokentap [report] [options]   Scan detected agents (Claude Code, Cursor, Codex, Copilot, Aider)
  tokentap report --html        Write a self-contained HTML dashboard (tokentap-report.html)
  tokentap audit [options]      Waste diagnostics: cache efficiency, agent loops, what-if model savings
  tokentap card [options]       Write a shareable SVG summary card (tokentap-card.svg)
  tokentap watch [--budget N]   Live ticker of today's spend; alerts when over budget (USD)
  tokentap optimize [--cwd p]   Context audit: bloated rule files, unused skills/MCP servers,
                                missing .claudeignore / LSP (alias: doctor)
  tokentap mcp                  Run a read-only MCP server on stdio (for Claude Code, Cursor, Codex)
  tokentap demo [options]       Any of the above views from a synthetic dataset:
                                demo, demo --audit, demo --html, demo --card, demo --optimize

Options
  --since <window>   Time window: 24h, 7d, 30d, 2w, all            (default: 7d)
  --by <dimension>   Breakdown: agent, project, model, day         (default: agent, or project
                     when only one agent is present)
  --agent <names>    Only these agents (comma-separated): ${AGENT_IDS.join(', ')}
  --format <fmt>     Output: table, json, markdown                 (default: table)
  --top <n>          Number of most expensive sessions to list     (default: 5)
  --html             Write the HTML dashboard instead of printing (report, demo)
  --card             Write the SVG card (demo)
  --audit            Show the waste audit (demo)
  --optimize         Show the context audit for a synthetic bloated repo (demo)
  --cwd <path>       Repository to audit with optimize / doctor        (default: .)
  -o, --output <f>   Output file for --html / card
  --budget <usd>     Spend threshold for watch (daily or session)
  --verbose          Show skipped files, malformed lines and checked paths
  -h, --help         Show this help
  -v, --version      Show version

Privacy: tokentap makes zero network calls and reads only usage metadata
(tokens, model, timestamp, project folder name). Prompts and code are never read or printed.
`;

class UsageError extends Error {}

export function readVersion(): string {
  try {
    const raw: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    if (typeof raw === 'object' && raw !== null && 'version' in raw && typeof raw.version === 'string') return raw.version;
  } catch {
    // fall through
  }
  return '0.0.0';
}

function oneOf<T extends string>(value: string, allowed: readonly T[], flag: string): T {
  const found = allowed.find((a) => a === value.trim().toLowerCase());
  if (!found) throw new UsageError(`Invalid ${flag} value "${value}". Expected one of: ${allowed.join(', ')}.`);
  return found;
}

export type Command = 'report' | 'demo' | 'audit' | 'card' | 'watch' | 'mcp' | 'optimize' | 'doctor';
export const COMMANDS: readonly Command[] = ['report', 'demo', 'audit', 'card', 'watch', 'mcp', 'optimize', 'doctor'];

export interface CliOptions {
  command: Command;
  demo: boolean;
  sinceRaw: string;
  since: Date | undefined;
  /** \`undefined\` when --by was not given (smart default applies). */
  by: GroupBy | undefined;
  agents: AgentId[] | undefined;
  format: OutputFormat;
  top: number;
  verbose: boolean;
  help: boolean;
  version: boolean;
  html: boolean;
  card: boolean;
  audit: boolean;
  optimize: boolean;
  /** Repository to audit with optimize / doctor (unresolved, as given). */
  cwd: string | undefined;
  output: string | undefined;
  budget: number | undefined;
}

export function parseCli(argv: readonly string[], now: Date): CliOptions {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        since: { type: 'string', default: '7d' },
        by: { type: 'string' },
        agent: { type: 'string' },
        format: { type: 'string', default: 'table' },
        top: { type: 'string', default: '5' },
        verbose: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        html: { type: 'boolean', default: false },
        card: { type: 'boolean', default: false },
        audit: { type: 'boolean', default: false },
        optimize: { type: 'boolean', default: false },
        cwd: { type: 'string' },
        output: { type: 'string', short: 'o' },
        budget: { type: 'string' },
      },
    });
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
  const { values, positionals } = parsed;
  const command = positionals[0] === undefined ? 'report' : COMMANDS.find((c) => c === positionals[0]);
  if (positionals.length > 1 || command === undefined) {
    throw new UsageError(`Unknown command "${positionals.join(' ')}". Commands: ${COMMANDS.join(', ')}.`);
  }
  let since: Date | undefined;
  try {
    since = parseSince(values.since, now);
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
  const top = Number(values.top);
  if (!/^\d+$/.test(values.top.trim()) || !Number.isSafeInteger(top)) {
    throw new UsageError(`Invalid --top value "${values.top}". Expected a non-negative integer.`);
  }
  const agents = values.agent
    ?.split(',')
    .map((a) => a.trim())
    .filter((a) => a.length > 0)
    .map((a) => oneOf(a, AGENT_IDS, '--agent'));

  if (values.html && command !== 'report' && command !== 'demo') throw new UsageError('--html is only valid with "report" or "demo".');
  if (values.card && command !== 'demo') throw new UsageError('--card is only valid with "demo" (use "tokentap card" for your own data).');
  if (values.audit && command !== 'demo') throw new UsageError('--audit is only valid with "demo" (use "tokentap audit" for your own data).');
  if (values.optimize && command !== 'demo') throw new UsageError('--optimize is only valid with "demo" (use "tokentap optimize" for your own repo).');
  if ([values.html, values.card, values.audit, values.optimize].filter(Boolean).length > 1) {
    throw new UsageError('Use only one of --html, --card, --audit, --optimize.');
  }
  const cwd = values.cwd?.trim();
  if (cwd !== undefined && command !== 'optimize' && command !== 'doctor') throw new UsageError('--cwd is only valid with "optimize" or "doctor".');
  if (cwd !== undefined && cwd.length === 0) throw new UsageError('--cwd needs a directory path.');
  const output = values.output?.trim();
  if (output !== undefined && output.length === 0) throw new UsageError('--output needs a file path.');
  if (output !== undefined && !values.html && !values.card && command !== 'card') {
    throw new UsageError('--output is only valid with --html, --card or "card".');
  }
  let budget: number | undefined;
  if (values.budget !== undefined) {
    if (command !== 'watch') throw new UsageError('--budget is only valid with "watch".');
    budget = Number(values.budget.trim().replace(/^\$/, ''));
    if (!/^\$?\d+(\.\d+)?$/.test(values.budget.trim()) || !(budget > 0)) {
      throw new UsageError(`Invalid --budget value "${values.budget}". Expected a positive USD amount, e.g. 5 or 12.50.`);
    }
  }

  return {
    command,
    demo: command === 'demo',
    sinceRaw: values.since.trim().toLowerCase(),
    since,
    by: values.by === undefined ? undefined : oneOf(values.by, GROUP_BY_VALUES, '--by'),
    agents: agents && agents.length > 0 ? agents : undefined,
    format: oneOf(values.format, FORMAT_VALUES, '--format'),
    top,
    verbose: values.verbose,
    help: values.help,
    version: values.version,
    html: values.html,
    card: values.card,
    audit: values.audit,
    optimize: values.optimize,
    cwd,
    output,
    budget,
  };
}

export function windowLabel(sinceRaw: string): string {
  return sinceRaw === 'all' ? 'all time' : `last ${sinceRaw}`;
}

/** \`--by\` if given; otherwise \`agent\` when 2+ agents are present, else \`project\`. */
export function resolveGroupBy(explicit: GroupBy | undefined, records: readonly UsageRecord[]): GroupBy {
  if (explicit) return explicit;
  return new Set(records.map((r) => r.agent)).size >= 2 ? 'agent' : 'project';
}

function buildReport(records: readonly UsageRecord[], opts: CliOptions, now: Date): Report {
  const by = resolveGroupBy(opts.by, records);
  return {
    trend: dailyCosts(records, now, 7),
    window: windowLabel(opts.sinceRaw),
    by,
    summary: summarize(records),
    breakdown: groupBy(records, by),
    sessions: topSessions(records, opts.top),
    demo: opts.demo,
  };
}

interface Loaded {
  records: UsageRecord[];
  /** Human explanation when there is nothing to show (no agents / empty window). */
  emptyMessage?: string;
}

/** Demo data or real local logs, already filtered by --since / --agent. */
async function loadRecords(opts: CliOptions, io: CliIO, now: Date): Promise<Loaded> {
  if (opts.demo) return { records: filterRecords(generateDemoRecords(now), { since: opts.since, agents: opts.agents }) };
  return loadLocal(opts, io, opts.since);
}

async function loadLocal(opts: Pick<CliOptions, 'agents' | 'verbose' | 'sinceRaw'>, io: CliIO, since: Date | undefined): Promise<Loaded> {
  const home = io.home ?? homedir();
  const result = await collect({
    since,
    agents: opts.agents,
    verbose: opts.verbose,
    home,
    env: io.env,
    cwd: io.cwd ?? process.cwd(),
    log: (m) => io.stderr(m + '\n'),
  });
  if (opts.verbose) {
    for (const c of result.checkedPaths) {
      io.stderr(`[${c.agent}] ${c.found ? 'found  ' : 'missing'} ${maskHome(c.path, home)}\n`);
    }
  }
  if (result.records.length > 0) return { records: result.records };
  if (result.detected.length === 0) {
    const lines = ['No AI coding agent logs found on this machine. Checked:'];
    for (const c of result.checkedPaths) lines.push(`  · ${c.agent.padEnd(12)} ${maskHome(c.path, home)}`);
    lines.push('', 'Try "tokentap demo" to see what the dashboard looks like.');
    return { records: [], emptyMessage: lines.join('\n') + '\n' };
  }
  return {
    records: [],
    emptyMessage:
      `Found logs for ${result.detected.join(', ')}, but no usage in the ${opts.sinceRaw === 'all' ? 'selected filters' : `last ${opts.sinceRaw}`}.\n` +
      'Try a wider window such as "--since 30d" or "--since all", or run "tokentap demo".\n',
  };
}

/** Write a generated file relative to the working directory and report where it went (home masked). */
function writeOutput(io: CliIO, file: string, content: string): void {
  const target = resolve(io.cwd ?? process.cwd(), file);
  writeFileSync(target, content, 'utf8');
  io.stdout(`Wrote ${maskHome(target, io.home ?? homedir())}\n`);
}

/** Runs the CLI and returns the process exit code. */
export async function run(argv: readonly string[], io: CliIO): Promise<number> {
  const now = io.now ?? new Date();
  let opts: CliOptions;
  try {
    opts = parseCli(argv, now);
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(`tokentap: ${err.message}\nRun "tokentap --help" for usage.\n`);
      return 2;
    }
    throw err;
  }
  if (opts.help) {
    io.stdout(HELP);
    return 0;
  }
  if (opts.version) {
    io.stdout(readVersion() + '\n');
    return 0;
  }

  const color = opts.format === 'table' && shouldUseColor(io.env, io.isTTY);
  const home = io.home ?? homedir();
  const cwd = io.cwd ?? process.cwd();

  if (opts.command === 'mcp') {
    const load = cachedLoader(async (since) => (await loadLocal({ ...opts, verbose: false }, io, since)).records);
    await serveStdio(io.stdin ?? process.stdin, io.stdout, {
      load,
      now: () => io.now ?? new Date(),
      version: readVersion(),
      log: (m) => io.stderr(m + '\n'),
      home,
      cwd,
    });
    return 0;
  }

  if (opts.optimize) {
    io.stdout(renderOptimize(demoOptimizeReport(), opts.format, color));
    if (opts.format === 'table') io.stdout(`\n${DEMO_OPTIMIZE_FOOTER}\n`);
    return 0;
  }
  if (opts.command === 'optimize' || opts.command === 'doctor') {
    const target = resolve(cwd, opts.cwd ?? '.');
    let isDir = false;
    try {
      isDir = statSync(target).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      io.stderr(`tokentap: --cwd "${maskHome(target, home)}" is not a directory.\n`);
      return 2;
    }
    const report = await runOptimize({ cwd: target, home, log: opts.verbose ? (m) => io.stderr(m + '\n') : undefined });
    if (opts.verbose) for (const c of report.scan.checked) io.stderr(`[optimize] ${c.found ? 'found  ' : 'missing'} ${c.path}\n`);
    io.stdout(renderOptimize(report, opts.format, color));
    return 0;
  }

  if (opts.command === 'watch') {
    return runWatch({
      stdout: io.stdout,
      stderr: io.stderr,
      home,
      env: io.env,
      cwd,
      agents: opts.agents,
      budget: opts.budget,
      verbose: opts.verbose,
      color: shouldUseColor(io.env, io.isTTY),
      isTTY: io.isTTY,
    });
  }

  const loaded = await loadRecords(opts, io, now);
  const { records } = loaded;
  const window = windowLabel(opts.sinceRaw);
  const writesFile = opts.html || opts.card || opts.command === 'card';
  if (loaded.emptyMessage !== undefined && (opts.format === 'table' || writesFile)) {
    io.stdout(loaded.emptyMessage);
    return 0;
  }

  if (opts.html) {
    writeOutput(io, opts.output ?? 'tokentap-report.html', renderHtmlReport(records, { window, demo: opts.demo, now, top: opts.top }));
    return 0;
  }
  if (opts.card || opts.command === 'card') {
    writeOutput(io, opts.output ?? 'tokentap-card.svg', renderCard(records, { sinceRaw: opts.sinceRaw, demo: opts.demo }));
    return 0;
  }
  if (opts.audit || opts.command === 'audit') {
    io.stdout(renderAudit(buildAudit(records, { window, demo: opts.demo }), opts.format, color, opts.top));
    if (opts.demo && opts.format === 'table') io.stdout(`\n${DEMO_FOOTER}\n`);
    return 0;
  }
  io.stdout(render(buildReport(records, opts, now), opts.format, color));
  if (opts.demo && opts.format === 'table') io.stdout(`\n${DEMO_FOOTER}\n`);
  return 0;
}
