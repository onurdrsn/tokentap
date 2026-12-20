import { sessionIdOf, sessionKey } from './aggregator.js';
import { estimateCostUsd, resolveRate } from './pricing.js';
import { box, boxTable, round, formatPercent, formatTokens, formatUsd, mdTable, palette, truncate, type OutputFormat } from './render.js';
import type { AgentId, UsageRecord } from './types.js';

// ---------------------------------------------------------------------------
// Tunables (exported so tests and docs can reference them)
// ---------------------------------------------------------------------------

/** Cache hit ratio a well-cached agent session can realistically reach. Missed caching is measured against it. */
export const TARGET_CACHE_HIT_RATIO = 0.8;
/** Sessions scoring below this (0–100) are reported as low cache efficiency. */
export const LOW_CACHE_SCORE = 50;
/** Ignore tiny sessions: they cannot meaningfully use a cache. */
export const MIN_CACHEABLE_PROMPT_TOKENS = 20_000;

/** A loop is at least this many consecutive tiny-output turns... */
export const LOOP_MIN_TURNS = 4;
/** ...each producing fewer output tokens than this... */
export const LOOP_MAX_OUTPUT_TOKENS = 300;
/** ...while the prompt (input + cache) grows by at least this factor across the run. */
export const LOOP_MIN_PROMPT_GROWTH = 1.5;

/** A flagship turn with at most this many output tokens counts as "routine". */
export const ROUTINE_MAX_OUTPUT_TOKENS = 2_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SessionRef {
  sessionId: string;
  agent: AgentId;
  project: string;
  model: string;
}

export interface CacheFinding extends SessionRef {
  /** 0–100: share of prompt tokens served from cache. */
  score: number;
  promptTokens: number;
  costUsd: number;
  /** USD that would have been saved at TARGET_CACHE_HIT_RATIO. */
  lostUsd: number;
}

export interface LoopFinding extends SessionRef {
  turns: number;
  start: string;
  end: string;
  firstPromptTokens: number;
  lastPromptTokens: number;
  outputTokens: number;
  /** Cost of the turns inside the loop. */
  costUsd: number;
}

export interface WhatIfRow {
  from: string;
  to: string;
  turns: number;
  currentUsd: number;
  whatIfUsd: number;
  savingsUsd: number;
}

export interface AuditReport {
  window: string;
  demo: boolean;
  totalCostUsd: number;
  records: number;
  cache: {
    /** 0–100 over all priced records with prompt tokens; null when nothing could be scored. */
    score: number | null;
    hitRatio: number;
    lostUsd: number;
    lowSessions: CacheFinding[];
  };
  loops: { costUsd: number; sessions: LoopFinding[] };
  whatIf: { savingsUsd: number; turns: number; rows: WhatIfRow[] };
  /** Sum of the three independent estimates (they can overlap; treat as an upper bound). */
  potentialSavingsUsd: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function promptTokens(r: UsageRecord): number {
  return r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens;
}

function cost(r: UsageRecord): number {
  return estimateCostUsd(r).totalUsd;
}

function priced(r: UsageRecord): boolean {
  return resolveRate(r.model) !== null;
}

function groupSessions(records: readonly UsageRecord[]): Map<string, UsageRecord[]> {
  const sessions = new Map<string, UsageRecord[]>();
  for (const r of records) {
    const key = sessionKey(r);
    const list = sessions.get(key);
    if (list) list.push(r);
    else sessions.set(key, [r]);
  }
  for (const list of sessions.values()) list.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return sessions;
}

/** Most expensive model within a session (falls back to the first record's model). */
function dominantModel(records: readonly UsageRecord[]): string {
  const byModel = new Map<string, number>();
  for (const r of records) byModel.set(r.model, (byModel.get(r.model) ?? 0) + cost(r) + 1e-12);
  let best = records[0]?.model ?? 'unknown';
  let bestCost = -1;
  for (const [m, c] of byModel) {
    if (c > bestCost) {
      best = m;
      bestCost = c;
    }
  }
  return best;
}

function refOf(records: readonly UsageRecord[]): SessionRef | null {
  const first = records[0];
  if (!first) return null;
  return { sessionId: sessionIdOf(first), agent: first.agent, project: first.project, model: dominantModel(records) };
}

// ---------------------------------------------------------------------------
// 1. Cache efficiency
// ---------------------------------------------------------------------------

/** Cache hit ratio (0..1): cache-read tokens over cacheable prompt tokens (uncached input + cache reads). */
export function cacheHitRatio(records: readonly UsageRecord[]): number {
  let input = 0;
  let read = 0;
  for (const r of records) {
    input += r.inputTokens;
    read += r.cacheReadTokens;
  }
  return input + read > 0 ? read / (input + read) : 0;
}

/** 0–100 cache efficiency score. */
export function cacheScore(records: readonly UsageRecord[]): number {
  return Math.round(cacheHitRatio(records) * 100);
}

/**
 * USD lost on one record versus a TARGET_CACHE_HIT_RATIO hit rate: the cost difference
 * if the missing share of uncached input had been served from cache instead.
 */
export function missedCacheUsd(r: UsageRecord, target = TARGET_CACHE_HIT_RATIO): number {
  if (!priced(r)) return 0;
  const cacheable = r.inputTokens + r.cacheReadTokens;
  const shift = Math.min(r.inputTokens, Math.max(0, target * cacheable - r.cacheReadTokens));
  if (shift <= 0) return 0;
  const ideal: UsageRecord = { ...r, inputTokens: r.inputTokens - shift, cacheReadTokens: r.cacheReadTokens + shift };
  return Math.max(0, cost(r) - cost(ideal));
}

export function findLowCacheSessions(records: readonly UsageRecord[]): CacheFinding[] {
  const out: CacheFinding[] = [];
  for (const list of groupSessions(records.filter(priced)).values()) {
    const ref = refOf(list);
    if (!ref) continue;
    const tokens = list.reduce((n, r) => n + r.inputTokens + r.cacheReadTokens, 0);
    if (tokens < MIN_CACHEABLE_PROMPT_TOKENS) continue;
    const score = cacheScore(list);
    if (score >= LOW_CACHE_SCORE) continue;
    const lostUsd = list.reduce((n, r) => n + missedCacheUsd(r), 0);
    if (lostUsd <= 0) continue;
    out.push({ ...ref, score, promptTokens: tokens, costUsd: list.reduce((n, r) => n + cost(r), 0), lostUsd });
  }
  return out.sort((a, b) => b.lostUsd - a.lostUsd);
}

// ---------------------------------------------------------------------------
// 2. Agent loop detection
// ---------------------------------------------------------------------------

/** True if a run of turns qualifies as a loop (length and prompt growth). */
function isLoopRun(run: readonly UsageRecord[]): boolean {
  const first = run[0];
  const last = run[run.length - 1];
  if (run.length < LOOP_MIN_TURNS || !first || !last) return false;
  const firstPrompt = promptTokens(first);
  return firstPrompt > 0 && promptTokens(last) / firstPrompt >= LOOP_MIN_PROMPT_GROWTH;
}

/** Longest qualifying loop run within one chronologically sorted session. */
export function longestLoopRun(session: readonly UsageRecord[]): UsageRecord[] | null {
  let best: UsageRecord[] | null = null;
  let run: UsageRecord[] = [];
  const close = (): void => {
    if (isLoopRun(run) && (best === null || run.length > best.length)) best = run;
  };
  for (const r of session) {
    const prev = run[run.length - 1];
    const tiny = r.outputTokens < LOOP_MAX_OUTPUT_TOKENS;
    if (tiny && (!prev || promptTokens(r) >= promptTokens(prev))) {
      run.push(r);
      continue;
    }
    close();
    run = tiny ? [r] : [];
  }
  close();
  return best as UsageRecord[] | null;
}

/**
 * Flags runs of consecutive turns where the prompt keeps growing (each turn ≥ the previous)
 * while output stays tiny — the signature of an agent re-reading context without progress.
 * Returns the longest qualifying run per session.
 */
export function detectLoops(records: readonly UsageRecord[]): LoopFinding[] {
  const out: LoopFinding[] = [];
  for (const list of groupSessions(records).values()) {
    const ref = refOf(list);
    const found = longestLoopRun(list);
    if (!ref || !found) continue;
    const first = found[0];
    const last = found[found.length - 1];
    if (!first || !last) continue;
    out.push({
      ...ref,
      model: dominantModel(found),
      turns: found.length,
      start: first.timestamp,
      end: last.timestamp,
      firstPromptTokens: promptTokens(first),
      lastPromptTokens: promptTokens(last),
      outputTokens: found.reduce((n, r) => n + r.outputTokens, 0),
      costUsd: found.reduce((n, r) => n + cost(r), 0),
    });
  }
  return out.sort((a, b) => b.costUsd - a.costUsd);
}

// ---------------------------------------------------------------------------
// 3. What-if: routine flagship turns on a mid-tier model
// ---------------------------------------------------------------------------

/** Mid-tier pricing key for a flagship pricing key, or null if the model is not a flagship. */
export function midTierFor(pricingKey: string): string | null {
  if (/^claude-(?:opus-5|fable|mythos)/.test(pricingKey)) return 'claude-sonnet-5-5';
  if (/^claude-opus-4/.test(pricingKey)) return 'claude-sonnet-4-5';
  if (pricingKey === 'claude-opus-3') return 'claude-sonnet-3-5';
  switch (pricingKey) {
    case 'o3':
    case 'gpt-4-1':
      return 'gpt-4-1-mini';
    case 'gpt-5':
      return 'gpt-5-mini';
    case 'gpt-4o':
      return 'gpt-4o-mini';
    case 'gemini-2-5-pro':
      return 'gemini-2-5-flash';
    default:
      return null;
  }
}

export function whatIfSavings(records: readonly UsageRecord[]): AuditReport['whatIf'] {
  const rows = new Map<string, WhatIfRow>();
  for (const r of records) {
    if (r.outputTokens > ROUTINE_MAX_OUTPUT_TOKENS) continue;
    const resolved = resolveRate(r.model);
    const to = resolved ? midTierFor(resolved.key) : null;
    if (!resolved || !to) continue;
    const currentUsd = cost(r);
    const whatIfUsd = cost({ ...r, model: to, reportedCostUsd: undefined });
    if (whatIfUsd >= currentUsd) continue;
    const id = `${resolved.key}>${to}`;
    let row = rows.get(id);
    if (!row) {
      row = { from: resolved.key, to, turns: 0, currentUsd: 0, whatIfUsd: 0, savingsUsd: 0 };
      rows.set(id, row);
    }
    row.turns += 1;
    row.currentUsd += currentUsd;
    row.whatIfUsd += whatIfUsd;
    row.savingsUsd += currentUsd - whatIfUsd;
  }
  const list = [...rows.values()].sort((a, b) => b.savingsUsd - a.savingsUsd);
  return {
    rows: list,
    turns: list.reduce((n, r) => n + r.turns, 0),
    savingsUsd: list.reduce((n, r) => n + r.savingsUsd, 0),
  };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export function buildAudit(records: readonly UsageRecord[], meta: { window: string; demo?: boolean }): AuditReport {
  const pricedRecords = records.filter(priced);
  const scorable = pricedRecords.filter((r) => r.inputTokens + r.cacheReadTokens > 0);
  const lowSessions = findLowCacheSessions(records);
  const loops = detectLoops(records);
  const whatIf = whatIfSavings(records);
  const lostUsd = pricedRecords.reduce((n, r) => n + missedCacheUsd(r), 0);
  const loopUsd = loops.reduce((n, l) => n + l.costUsd, 0);
  return {
    window: meta.window,
    demo: meta.demo ?? false,
    totalCostUsd: records.reduce((n, r) => n + cost(r), 0),
    records: records.length,
    cache: { score: scorable.length > 0 ? cacheScore(scorable) : null, hitRatio: cacheHitRatio(scorable), lostUsd, lowSessions },
    loops: { costUsd: loopUsd, sessions: loops },
    whatIf,
    potentialSavingsUsd: lostUsd + loopUsd + whatIf.savingsUsd,
  };
}


function scoreLabel(score: number | null): string {
  return score === null ? '—' : `${score}/100`;
}

function shortTime(ts: string): string {
  return ts.slice(0, 16).replace('T', ' ');
}

export function renderAuditTable(a: AuditReport, color: boolean, top = 5): string {
  const p = palette(color);
  const scoreColor = a.cache.score === null ? p.dim : a.cache.score >= 70 ? p.green : a.cache.score >= LOW_CACHE_SCORE ? p.yellow : p.red;
  const label = (k: string) => p.dim(k.padEnd(20));
  const out: string[] = [];
  out.push(
    box(
      `tokentap audit${a.demo ? ' demo' : ''} · ${a.window}`,
      [
        `${label('Total cost')}${p.bold(formatUsd(a.totalCostUsd))}  ${p.dim(`(${a.records.toLocaleString('en-US')} requests)`)}`,
        `${label('Cache efficiency')}${scoreColor(p.bold(scoreLabel(a.cache.score)))}  ${p.dim(`(${formatPercent(a.cache.hitRatio)} hit)`)}`,
        `${label('Missed caching')}${p.yellow(formatUsd(a.cache.lostUsd))}`,
        `${label('Agent loops')}${a.loops.sessions.length} ${p.dim(`(${formatUsd(a.loops.costUsd)} spent in loops)`)}`,
        `${label('Model right-sizing')}${p.yellow(formatUsd(a.whatIf.savingsUsd))} ${p.dim(`(${a.whatIf.turns} routine flagship turns)`)}`,
        `${label('Potential savings')}${p.bold(p.green(formatUsd(a.potentialSavingsUsd)))} ${p.dim('(upper bound)')}`,
      ],
      p,
    ),
  );

  if (a.cache.lowSessions.length > 0) {
    out.push('', p.bold(`Low cache efficiency (score < ${LOW_CACHE_SCORE})`));
    out.push(
      boxTable(
        ['Session', 'Agent', 'Project', 'Model', 'Score', 'Lost'],
        a.cache.lowSessions.slice(0, top).map((f) => [
          f.sessionId.slice(0, 8),
          f.agent,
          truncate(f.project, 20),
          truncate(f.model, 28),
          p.red(String(f.score)),
          formatUsd(f.lostUsd),
        ]),
        ['left', 'left', 'left', 'left', 'right', 'right'],
        p,
      ),
    );
  }
  if (a.loops.sessions.length > 0) {
    out.push('', p.bold('Possible agent loops'));
    out.push(
      boxTable(
        ['Session', 'Agent', 'Project', 'Turns', 'Prompt growth', 'Output', 'Cost', 'Started'],
        a.loops.sessions.slice(0, top).map((l) => [
          l.sessionId.slice(0, 8),
          l.agent,
          truncate(l.project, 20),
          String(l.turns),
          `${formatTokens(l.firstPromptTokens)} → ${formatTokens(l.lastPromptTokens)}`,
          formatTokens(l.outputTokens),
          formatUsd(l.costUsd),
          shortTime(l.start),
        ]),
        ['left', 'left', 'left', 'right', 'left', 'right', 'right', 'left'],
        p,
      ),
    );
  }
  if (a.whatIf.rows.length > 0) {
    out.push('', p.bold(`What if routine turns (≤ ${formatTokens(ROUTINE_MAX_OUTPUT_TOKENS)} output) used a mid-tier model?`));
    out.push(
      boxTable(
        ['From', 'To', 'Turns', 'Actual', 'What-if', 'Saved'],
        a.whatIf.rows.map((r) => [r.from, r.to, String(r.turns), formatUsd(r.currentUsd), formatUsd(r.whatIfUsd), p.green(formatUsd(r.savingsUsd))]),
        ['left', 'left', 'right', 'right', 'right', 'right'],
        p,
      ),
    );
  }
  if (a.cache.lowSessions.length + a.loops.sessions.length + a.whatIf.rows.length === 0) {
    out.push('', p.green('✓ No waste detected in this window.'));
  }
  return out.join('\n') + '\n';
}

/** Plain JSON-ready object for an audit (USD rounded to 6 decimals). */
export function auditToJson(a: AuditReport) {
  return {
    tool: 'tokentap' as const,
    kind: 'audit' as const,
    demo: a.demo,
    window: a.window,
    totalCostUsd: round(a.totalCostUsd),
    records: a.records,
    cache: {
      score: a.cache.score,
      hitRatio: round(a.cache.hitRatio, 4),
      lostUsd: round(a.cache.lostUsd),
      lowSessions: a.cache.lowSessions.map((f) => ({ ...f, costUsd: round(f.costUsd), lostUsd: round(f.lostUsd) })),
    },
    loops: { costUsd: round(a.loops.costUsd), sessions: a.loops.sessions.map((l) => ({ ...l, costUsd: round(l.costUsd) })) },
    whatIf: {
      savingsUsd: round(a.whatIf.savingsUsd),
      turns: a.whatIf.turns,
      rows: a.whatIf.rows.map((r) => ({ ...r, currentUsd: round(r.currentUsd), whatIfUsd: round(r.whatIfUsd), savingsUsd: round(r.savingsUsd) })),
    },
    potentialSavingsUsd: round(a.potentialSavingsUsd),
  };
}

export function renderAuditJson(a: AuditReport): string {
  return JSON.stringify(auditToJson(a), null, 2) + '\n';
}

export function renderAuditMarkdown(a: AuditReport, top = 5): string {
  const out: string[] = [`### tokentap audit${a.demo ? ' demo' : ''} — ${a.window}`, ''];
  out.push(
    mdTable(
      ['Metric', 'Value'],
      [
        ['Total cost', formatUsd(a.totalCostUsd)],
        ['Cache efficiency', `${scoreLabel(a.cache.score)} (${formatPercent(a.cache.hitRatio)} hit)`],
        ['Missed caching', formatUsd(a.cache.lostUsd)],
        ['Agent loops', `${a.loops.sessions.length} (${formatUsd(a.loops.costUsd)})`],
        ['Model right-sizing', `${formatUsd(a.whatIf.savingsUsd)} (${a.whatIf.turns} turns)`],
        ['Potential savings (upper bound)', formatUsd(a.potentialSavingsUsd)],
      ],
      ['left', 'right'],
    ),
  );
  if (a.cache.lowSessions.length > 0) {
    out.push('', '#### Low cache efficiency', '');
    out.push(
      mdTable(
        ['Agent', 'Project', 'Model', 'Score', 'Lost'],
        a.cache.lowSessions.slice(0, top).map((f) => [f.agent, f.project, f.model, String(f.score), formatUsd(f.lostUsd)]),
        ['left', 'left', 'left', 'right', 'right'],
      ),
    );
  }
  if (a.loops.sessions.length > 0) {
    out.push('', '#### Possible agent loops', '');
    out.push(
      mdTable(
        ['Agent', 'Project', 'Turns', 'Prompt growth', 'Cost'],
        a.loops.sessions
          .slice(0, top)
          .map((l) => [l.agent, l.project, String(l.turns), `${formatTokens(l.firstPromptTokens)} → ${formatTokens(l.lastPromptTokens)}`, formatUsd(l.costUsd)]),
        ['left', 'left', 'right', 'left', 'right'],
      ),
    );
  }
  if (a.whatIf.rows.length > 0) {
    out.push('', '#### What-if model savings', '');
    out.push(
      mdTable(
        ['From', 'To', 'Turns', 'Actual', 'What-if', 'Saved'],
        a.whatIf.rows.map((r) => [r.from, r.to, String(r.turns), formatUsd(r.currentUsd), formatUsd(r.whatIfUsd), formatUsd(r.savingsUsd)]),
        ['left', 'left', 'right', 'right', 'right', 'right'],
      ),
    );
  }
  return out.join('\n') + '\n';
}

export function renderAudit(a: AuditReport, format: OutputFormat, color: boolean, top = 5): string {
  switch (format) {
    case 'json':
      return renderAuditJson(a);
    case 'markdown':
      return renderAuditMarkdown(a, top);
    case 'table':
      return renderAuditTable(a, color, top);
  }
}
