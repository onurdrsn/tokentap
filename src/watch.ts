import { watch as fsWatch, type FSWatcher } from 'node:fs';
import { collect } from './adapters/index.js';
import { sessionKey } from './aggregator.js';
import { estimateCostUsd } from './pricing.js';
import { formatTokens, formatUsd, palette } from './render.js';
import type { AgentId, UsageRecord } from './types.js';
import { maskHome } from './util/paths.js';

export type BudgetScope = 'daily' | 'session';

export interface LiveStats {
  dailyUsd: number;
  dailyTokens: number;
  dailyCacheSavedUsd: number;
  /** Most recently active session today. */
  session: { id: string; agent: AgentId; project: string; costUsd: number; tokens: number } | null;
  /** USD per hour over the trailing BURN_WINDOW_MS. */
  burnUsdPerHour: number;
  requests: number;
  lastActivity: string | null;
}

export const BURN_WINDOW_MS = 60 * 60 * 1000;

/** Local midnight of `now`'s day. */
export function startOfLocalDay(now: Date): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function computeLiveStats(records: readonly UsageRecord[], now: Date): LiveStats {
  const dayStart = startOfLocalDay(now).getTime();
  const burnStart = now.getTime() - BURN_WINDOW_MS;
  const sessions = new Map<string, { id: string; agent: AgentId; project: string; costUsd: number; tokens: number; last: string }>();
  const stats: LiveStats = { dailyUsd: 0, dailyTokens: 0, dailyCacheSavedUsd: 0, session: null, burnUsdPerHour: 0, requests: 0, lastActivity: null };
  let burnUsd = 0;
  for (const r of records) {
    const t = Date.parse(r.timestamp);
    if (Number.isNaN(t) || t < dayStart) continue;
    const cost = estimateCostUsd(r);
    const tokens = r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
    stats.dailyUsd += cost.totalUsd;
    stats.dailyCacheSavedUsd += cost.cacheSavedUsd;
    stats.dailyTokens += tokens;
    stats.requests += 1;
    if (t >= burnStart) burnUsd += cost.totalUsd;
    if (stats.lastActivity === null || r.timestamp > stats.lastActivity) stats.lastActivity = r.timestamp;
    const key = sessionKey(r);
    let s = sessions.get(key);
    if (!s) {
      s = { id: r.sessionId ?? key, agent: r.agent, project: r.project, costUsd: 0, tokens: 0, last: r.timestamp };
      sessions.set(key, s);
    }
    s.costUsd += cost.totalUsd;
    s.tokens += tokens;
    if (r.timestamp > s.last) s.last = r.timestamp;
  }
  let latest: { id: string; agent: AgentId; project: string; costUsd: number; tokens: number; last: string } | null = null;
  for (const s of sessions.values()) if (!latest || s.last > latest.last) latest = s;
  if (latest) stats.session = { id: latest.id, agent: latest.agent, project: latest.project, costUsd: latest.costUsd, tokens: latest.tokens };
  stats.burnUsdPerHour = burnUsd * (3_600_000 / BURN_WINDOW_MS);
  return stats;
}

/** Scopes whose spend strictly exceeds the budget. No budget -> never over. */
export function checkBudget(spend: { dailyUsd: number; sessionUsd: number }, budget: number | undefined): BudgetScope[] {
  if (budget === undefined || !(budget > 0)) return [];
  const over: BudgetScope[] = [];
  if (spend.dailyUsd > budget) over.push('daily');
  if (spend.sessionUsd > budget) over.push('session');
  return over;
}

export interface BudgetEvaluation {
  over: BudgetScope[];
  /** Scopes that crossed the threshold since the previous evaluation. */
  newlyOver: BudgetScope[];
  /** Ring the terminal bell (only on a fresh crossing, never on every redraw). */
  bell: boolean;
}

export function evaluateBudget(previouslyOver: ReadonlySet<BudgetScope>, spend: { dailyUsd: number; sessionUsd: number }, budget: number | undefined): BudgetEvaluation {
  const over = checkBudget(spend, budget);
  const newlyOver = over.filter((s) => !previouslyOver.has(s));
  return { over, newlyOver, bell: newlyOver.length > 0 };
}

export function renderTicker(stats: LiveStats, budget: number | undefined, over: readonly BudgetScope[], color: boolean, now: Date): string {
  const p = palette(color);
  const lines: string[] = [];
  if (over.length > 0 && budget !== undefined) {
    const parts = over.map((s) => `${s} spend ${formatUsd(s === 'daily' ? stats.dailyUsd : (stats.session?.costUsd ?? 0))}`);
    const msg = ` ⚠  BUDGET EXCEEDED: ${parts.join(' · ')} > ${formatUsd(budget)} `;
    lines.push(color ? `\x1b[41m\x1b[97m\x1b[1m${msg}\x1b[0m` : `!!${msg}!!`, '');
  }
  const label = (k: string) => p.dim(k.padEnd(14));
  lines.push(p.bold(`tokentap watch · ${now.toTimeString().slice(0, 8)}`) + p.dim('  (Ctrl+C to exit)'));
  const s = stats.session;
  lines.push(
    `${label('Session')}${s ? `${p.magenta(s.project)} ${p.dim(`${s.agent} · ${s.id.slice(0, 8)}`)}  ${p.bold(formatUsd(s.costUsd))}  ${formatTokens(s.tokens)} tokens` : p.dim('waiting for activity…')}`,
  );
  lines.push(`${label('Today')}${p.bold(p.green(formatUsd(stats.dailyUsd)))}  ${formatTokens(stats.dailyTokens)} tokens  ${p.dim(`${stats.requests} requests`)}`);
  lines.push(`${label('Live burn')}${p.yellow(`${formatUsd(stats.burnUsdPerHour)}/h`)} ${p.dim('(last 60 min)')}`);
  lines.push(`${label('Cache saved')}${p.cyan(formatUsd(stats.dailyCacheSavedUsd))}`);
  if (budget !== undefined) {
    const used = Math.max(stats.dailyUsd, s?.costUsd ?? 0);
    lines.push(`${label('Budget')}${formatUsd(budget)} ${p.dim(`(${Math.round((used / budget) * 100)}% used)`)}`);
  }
  return lines.join('\n') + '\n';
}

export interface WatchOptions {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  agents?: readonly AgentId[] | undefined;
  budget?: number | undefined;
  verbose: boolean;
  color: boolean;
  /** Redraw in place (TTY) instead of appending a frame per update. */
  isTTY: boolean;
  debounceMs?: number;
  /** Stops the watcher (tests). SIGINT/SIGTERM also stop it unless `handleSignals` is false. */
  signal?: AbortSignal;
  handleSignals?: boolean;
  now?: () => Date;
}

/**
 * Watch local agent log directories and render a live ticker. Re-reads only today's
 * modified files of the agent whose directory changed (debounced). Resolves with exit code 0.
 */
export async function runWatch(o: WatchOptions): Promise<number> {
  const now = o.now ?? (() => new Date());
  const debounceMs = o.debounceMs ?? 300;
  const byAgent = new Map<AgentId, UsageRecord[]>();
  const overSet = new Set<BudgetScope>();

  const scan = async (agents: readonly AgentId[] | undefined) => {
    const result = await collect({
      since: startOfLocalDay(now()),
      agents,
      verbose: o.verbose,
      home: o.home,
      env: o.env,
      cwd: o.cwd,
      log: (m) => o.stderr(m + '\n'),
    });
    for (const id of agents ?? result.detected) byAgent.set(id, []);
    for (const r of result.records) {
      const list = byAgent.get(r.agent);
      if (list) list.push(r);
      else byAgent.set(r.agent, [r]);
    }
    return result;
  };

  const draw = () => {
    const stats = computeLiveStats([...byAgent.values()].flat(), now());
    const ev = evaluateBudget(overSet, { dailyUsd: stats.dailyUsd, sessionUsd: stats.session?.costUsd ?? 0 }, o.budget);
    overSet.clear();
    for (const s of ev.over) overSet.add(s);
    const frame = renderTicker(stats, o.budget, ev.over, o.color, now());
    o.stdout((o.isTTY ? '\x1b[H\x1b[2J' : '') + frame + (ev.bell ? '\x07' : '') + (o.isTTY ? '' : '\n'));
  };

  const initial = await scan(o.agents);
  const targets = initial.checkedPaths.filter((c) => c.found);
  if (targets.length === 0) {
    const lines = ['No AI coding agent log directories found to watch. Checked:'];
    for (const c of initial.checkedPaths) lines.push(`  · ${c.agent.padEnd(12)} ${maskHome(c.path, o.home)}`);
    o.stdout(lines.join('\n') + '\n');
    return 0;
  }

  if (o.isTTY) o.stdout('\x1b[?25l'); // hide cursor
  draw();

  const watchers: FSWatcher[] = [];
  const dirty = new Set<AgentId>();
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let stopped = false;

  const flush = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      while (dirty.size > 0 && !stopped) {
        const agents = [...dirty];
        dirty.clear();
        await scan(agents);
        if (!stopped) draw();
      }
    } catch (err) {
      if (o.verbose) o.stderr(`[watch] refresh failed: ${err instanceof Error ? err.message : String(err)}\n`);
    } finally {
      running = false;
    }
  };

  for (const t of targets) {
    try {
      const w = fsWatch(t.path, { recursive: true, persistent: true }, () => {
        dirty.add(t.agent);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void flush(), debounceMs);
      });
      w.on('error', (err) => {
        if (o.verbose) o.stderr(`[watch] ${t.agent}: ${err.message}\n`);
      });
      watchers.push(w);
      if (o.verbose) o.stderr(`[watch] watching ${maskHome(t.path, o.home)}\n`);
    } catch (err) {
      if (o.verbose) o.stderr(`[watch] cannot watch ${maskHome(t.path, o.home)}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  // Redraw every 30 s so the burn rate decays while idle; rescan only when the local day rolls over.
  let day = startOfLocalDay(now()).getTime();
  const tick = setInterval(() => {
    if (running || stopped) return;
    const today = startOfLocalDay(now()).getTime();
    if (today !== day) {
      day = today;
      for (const id of byAgent.keys()) dirty.add(id);
      void flush();
    } else {
      draw();
    }
  }, 30_000);

  await new Promise<void>((resolve) => {
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      clearInterval(tick);
      for (const w of watchers) w.close();
      if (o.handleSignals !== false) {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
      }
      o.signal?.removeEventListener('abort', stop);
      if (o.isTTY) o.stdout('\x1b[?25h\n'); // restore cursor
      resolve();
    };
    if (o.handleSignals !== false) {
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    }
    if (o.signal?.aborted) stop();
    else o.signal?.addEventListener('abort', stop, { once: true });
  });
  return 0;
}
