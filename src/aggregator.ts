import { estimateCostUsd } from './pricing.js';
import type { AgentId, UsageRecord } from './types.js';

export type GroupBy = 'agent' | 'project' | 'model' | 'day';
export const GROUP_BY_VALUES: readonly GroupBy[] = ['agent', 'project', 'model', 'day'];

export interface Totals {
  costUsd: number;
  cacheSavedUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  requests: number;
}

export interface Summary extends Totals {
  /** Cache-read share of cacheable prompt tokens: cacheRead / (input + cacheRead), 0..1. */
  cacheHitRatio: number;
  activeAgents: AgentId[];
  topProject: { name: string; costUsd: number } | null;
  unpricedModels: string[];
  firstTimestamp: string | null;
  lastTimestamp: string | null;
}

export interface GroupRow extends Totals {
  key: string;
  /** Fraction (0..1) of the overall cost. */
  share: number;
}

export interface SessionRow extends Totals {
  sessionId: string;
  agent: AgentId;
  project: string;
  model: string;
  start: string;
  end: string;
}

function emptyTotals(): Totals {
  return {
    costUsd: 0,
    cacheSavedUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    requests: 0,
  };
}

function add(t: Totals, r: UsageRecord): void {
  const cost = estimateCostUsd(r);
  t.costUsd += cost.totalUsd;
  t.cacheSavedUsd += cost.cacheSavedUsd;
  t.inputTokens += r.inputTokens;
  t.outputTokens += r.outputTokens;
  t.cacheReadTokens += r.cacheReadTokens;
  t.cacheWriteTokens += r.cacheWriteTokens;
  t.totalTokens += r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
  t.requests += 1;
}

export function cacheHitRatioOf(t: Pick<Totals, 'inputTokens' | 'cacheReadTokens'>): number {
  const denom = t.inputTokens + t.cacheReadTokens;
  return denom > 0 ? t.cacheReadTokens / denom : 0;
}

/** Cost per UTC day for the `days` days ending on `end`'s day (oldest first; missing days are 0). */
export function dailyCosts(records: readonly UsageRecord[], end: Date, days = 7): number[] {
  const byDay = new Map(groupBy(records, 'day').map((r) => [r.key, r.costUsd]));
  const endDay = Math.floor(end.getTime() / 86_400_000);
  const out: number[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(byDay.get(new Date((endDay - i) * 86_400_000).toISOString().slice(0, 10)) ?? 0);
  return out;
}

/** UTC calendar day (YYYY-MM-DD) of an ISO timestamp. */
export function dayKey(timestamp: string): string {
  const t = Date.parse(timestamp);
  return Number.isNaN(t) ? 'unknown' : new Date(t).toISOString().slice(0, 10);
}

function keyOf(r: UsageRecord, by: GroupBy): string {
  switch (by) {
    case 'agent':
      return r.agent;
    case 'project':
      return r.project;
    case 'model':
      return r.model;
    case 'day':
      return dayKey(r.timestamp);
  }
}

export function summarize(records: readonly UsageRecord[]): Summary {
  const totals = emptyTotals();
  const agents = new Set<AgentId>();
  const unpriced = new Set<string>();
  let first: string | null = null;
  let last: string | null = null;
  for (const r of records) {
    add(totals, r);
    agents.add(r.agent);
    if (estimateCostUsd(r).unpriced) unpriced.add(r.model);
    if (first === null || r.timestamp < first) first = r.timestamp;
    if (last === null || r.timestamp > last) last = r.timestamp;
  }
  const top = groupBy(records, 'project')[0];
  return {
    ...totals,
    cacheHitRatio: cacheHitRatioOf(totals),
    activeAgents: [...agents].sort(),
    topProject: top ? { name: top.key, costUsd: top.costUsd } : null,
    unpricedModels: [...unpriced].sort(),
    firstTimestamp: first,
    lastTimestamp: last,
  };
}

/** Group records; rows are sorted by cost (desc), except `day` which is chronological. */
export function groupBy(records: readonly UsageRecord[], by: GroupBy): GroupRow[] {
  const groups = new Map<string, Totals>();
  let overall = 0;
  for (const r of records) {
    const k = keyOf(r, by);
    let t = groups.get(k);
    if (!t) {
      t = emptyTotals();
      groups.set(k, t);
    }
    const before = t.costUsd;
    add(t, r);
    overall += t.costUsd - before;
  }
  const rows: GroupRow[] = [...groups.entries()].map(([key, t]) => ({
    key,
    ...t,
    share: overall > 0 ? t.costUsd / overall : 0,
  }));
  if (by === 'day') rows.sort((a, b) => a.key.localeCompare(b.key));
  else rows.sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || a.key.localeCompare(b.key));
  return rows;
}

/** Stable session identity: the agent's session id, or an agent/project/day bucket when absent. */
export function sessionIdOf(r: UsageRecord): string {
  return r.sessionId ?? `${r.agent}:${r.project}:${dayKey(r.timestamp)}`;
}

/** Map key that keeps equal session ids from different agents apart. */
export function sessionKey(r: UsageRecord): string {
  return `${r.agent}|${sessionIdOf(r)}`;
}

/** The `n` most expensive sessions. Records without a session id are bucketed per agent/project/day. */
export function topSessions(records: readonly UsageRecord[], n: number): SessionRow[] {
  const sessions = new Map<string, SessionRow>();
  const modelCost = new Map<string, Map<string, number>>();
  for (const r of records) {
    const id = sessionIdOf(r);
    const key = sessionKey(r);
    let s = sessions.get(key);
    if (!s) {
      s = { ...emptyTotals(), sessionId: id, agent: r.agent, project: r.project, model: r.model, start: r.timestamp, end: r.timestamp };
      sessions.set(key, s);
    }
    add(s, r);
    if (r.timestamp < s.start) s.start = r.timestamp;
    if (r.timestamp > s.end) s.end = r.timestamp;
    let mc = modelCost.get(key);
    if (!mc) {
      mc = new Map();
      modelCost.set(key, mc);
    }
    mc.set(r.model, (mc.get(r.model) ?? 0) + estimateCostUsd(r).totalUsd + 1e-12);
  }
  // Label each session with its dominant (most expensive) model.
  for (const [key, s] of sessions) {
    const mc = modelCost.get(key);
    if (!mc) continue;
    let best = s.model;
    let bestCost = -1;
    for (const [m, c] of mc) {
      if (c > bestCost) {
        best = m;
        bestCost = c;
      }
    }
    s.model = best;
  }
  return [...sessions.values()]
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens)
    .slice(0, Math.max(0, n));
}
