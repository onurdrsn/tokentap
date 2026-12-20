import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { collect, filterRecords, parseSince } from './adapters/index.js';
import { GROUP_BY_VALUES, groupBy, summarize, topSessions, type GroupBy } from './aggregator.js';
import { DEMO_FOOTER, generateDemoRecords } from './demo.js';
import { FORMAT_VALUES, render, shouldUseColor, type OutputFormat, type Report } from './render.js';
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
}

export const HELP = `tokentap — see what your local AI coding agents are costing you (100% offline)

Usage
  tokentap [options]        Scan detected agents (Claude Code, Cursor, Codex, Copilot, Aider)
  tokentap demo [options]   Render the dashboard from a synthetic 7-day dataset

Options
  --since <window>   Time window: 24h, 7d, 30d, 2w, all            (default: 7d)
  --by <dimension>   Breakdown: agent, project, model, day         (default: agent)
  --agent <names>    Only these agents (comma-separated): ${AGENT_IDS.join(', ')}
  --format <fmt>     Output: table, json, markdown                 (default: table)
  --top <n>          Number of most expensive sessions to list     (default: 5)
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

interface CliOptions {
  demo: boolean;
  sinceRaw: string;
  since: Date | undefined;
  by: GroupBy;
  agents: AgentId[] | undefined;
  format: OutputFormat;
  top: number;
  verbose: boolean;
  help: boolean;
  version: boolean;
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
        by: { type: 'string', default: 'agent' },
        agent: { type: 'string' },
        format: { type: 'string', default: 'table' },
        top: { type: 'string', default: '5' },
        verbose: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1 || (positionals[0] !== undefined && positionals[0] !== 'demo')) {
    throw new UsageError(`Unknown command "${positionals.join(' ')}". The only command is "demo".`);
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
  return {
    demo: positionals[0] === 'demo',
    sinceRaw: values.since.trim().toLowerCase(),
    since,
    by: oneOf(values.by, GROUP_BY_VALUES, '--by'),
    agents: agents && agents.length > 0 ? agents : undefined,
    format: oneOf(values.format, FORMAT_VALUES, '--format'),
    top,
    verbose: values.verbose,
    help: values.help,
    version: values.version,
  };
}

function buildReport(records: readonly UsageRecord[], opts: CliOptions, demo: boolean): Report {
  return {
    window: opts.sinceRaw === 'all' ? 'all time' : `last ${opts.sinceRaw}`,
    by: opts.by,
    summary: summarize(records),
    breakdown: groupBy(records, opts.by),
    sessions: topSessions(records, opts.top),
    demo,
  };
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

  if (opts.demo) {
    const records = filterRecords(generateDemoRecords(now), { since: opts.since, agents: opts.agents });
    io.stdout(render(buildReport(records, opts, true), opts.format, color));
    if (opts.format === 'table') io.stdout(`\n${DEMO_FOOTER}\n`);
    return 0;
  }

  const home = io.home ?? homedir();
  const result = await collect({
    since: opts.since,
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

  if (result.records.length === 0 && opts.format === 'table') {
    if (result.detected.length === 0) {
      const lines = ['No AI coding agent logs found on this machine. Checked:'];
      for (const c of result.checkedPaths) lines.push(`  · ${c.agent.padEnd(12)} ${maskHome(c.path, home)}`);
      lines.push('', 'Try "tokentap demo" to see what the dashboard looks like.');
      io.stdout(lines.join('\n') + '\n');
    } else {
      io.stdout(
        `Found logs for ${result.detected.join(', ')}, but no usage in the ${opts.sinceRaw === 'all' ? 'selected filters' : `last ${opts.sinceRaw}`}.\n` +
          'Try a wider window such as "--since 30d" or "--since all", or run "tokentap demo".\n',
      );
    }
    return 0;
  }

  io.stdout(render(buildReport(result.records, opts, false), opts.format, color));
  return 0;
}
