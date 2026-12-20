import { homedir } from 'node:os';
import type { AgentId, ParseOptions, UsageRecord } from '../types.js';
import { aider } from './aider.js';
import { claudeCode } from './claude-code.js';
import { codex } from './codex.js';
import { copilot } from './copilot.js';
import { cursor } from './cursor.js';
import { anyExists } from './common.js';
import { maskHomeIn } from '../util/paths.js';
import type { AgentAdapter } from './types.js';

export type { AgentAdapter } from './types.js';

export const ADAPTERS: readonly AgentAdapter[] = [claudeCode, cursor, codex, copilot, aider];

const SINCE_RE = /^(\d+)\s*(h|d|w)$/i;

/** Parse `24h`, `7d`, `2w`, `all` into a cutoff date (`undefined` = no cutoff). Throws on invalid input. */
export function parseSince(value: string, now: Date = new Date()): Date | undefined {
  const v = value.trim().toLowerCase();
  if (v === 'all') return undefined;
  const m = SINCE_RE.exec(v);
  if (!m?.[1] || !m[2]) throw new Error(`Invalid --since value "${value}". Use e.g. 24h, 7d, 30d or all.`);
  const hours = Number(m[1]) * (m[2] === 'h' ? 1 : m[2] === 'd' ? 24 : 24 * 7);
  return new Date(now.getTime() - hours * 3_600_000);
}

export function filterRecords(
  records: readonly UsageRecord[],
  filter: { since?: Date | undefined; agents?: readonly AgentId[] | undefined },
): UsageRecord[] {
  const cutoff = filter.since?.getTime();
  return records.filter(
    (r) =>
      (cutoff === undefined || Date.parse(r.timestamp) >= cutoff) &&
      (!filter.agents || filter.agents.length === 0 || filter.agents.includes(r.agent)),
  );
}

/** Drop exact duplicates (same agent, session, timestamp, model and token counts). Aider records are kept as-is. */
export function dedupe(records: readonly UsageRecord[]): UsageRecord[] {
  const seen = new Set<string>();
  return records.filter((r) => {
    if (r.agent === 'aider' || !r.sessionId) return true;
    const key = [r.agent, r.sessionId, r.timestamp, r.model, r.inputTokens, r.outputTokens, r.cacheReadTokens, r.cacheWriteTokens].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface CollectOptions {
  since?: Date | undefined;
  agents?: readonly AgentId[] | undefined;
  verbose?: boolean;
  home?: string;
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  log?: (message: string) => void;
  adapters?: readonly AgentAdapter[];
}

export interface CollectResult {
  records: UsageRecord[];
  checkedPaths: { agent: AgentId; path: string; found: boolean }[];
  detected: AgentId[];
  errors: { agent: AgentId; message: string }[];
}

export async function collect(options: CollectOptions = {}): Promise<CollectResult> {
  const parseOptions: ParseOptions = {
    home: options.home ?? homedir(),
    env: options.env ?? process.env,
    cwd: options.cwd ?? process.cwd(),
    since: options.since,
    verbose: options.verbose ?? false,
    log: options.log ?? ((m) => process.stderr.write(m + '\n')),
  };
  const selected = (options.adapters ?? ADAPTERS).filter(
    (a) => !options.agents || options.agents.length === 0 || options.agents.includes(a.id),
  );

  const settled = await Promise.allSettled(
    selected.map(async (adapter) => {
      const paths = adapter.paths(parseOptions);
      const found = await Promise.all(paths.map(async (p) => ({ path: p, found: await anyExists([p]) })));
      const detected = found.some((f) => f.found);
      const records = detected ? await adapter.parse(parseOptions) : [];
      return { adapter, found, detected, records };
    }),
  );

  const result: CollectResult = { records: [], checkedPaths: [], detected: [], errors: [] };
  settled.forEach((s, i) => {
    const adapter = selected[i];
    if (!adapter) return;
    if (s.status === 'fulfilled') {
      result.records.push(...s.value.records);
      for (const f of s.value.found) result.checkedPaths.push({ agent: adapter.id, ...f });
      if (s.value.detected) result.detected.push(adapter.id);
    } else {
      const message = maskHomeIn(s.reason instanceof Error ? s.reason.message : String(s.reason), parseOptions.home);
      result.errors.push({ agent: adapter.id, message });
      if (parseOptions.verbose) parseOptions.log(`[${adapter.id}] failed: ${message}`);
    }
  });
  result.records = filterRecords(dedupe(result.records), { since: options.since, agents: options.agents });
  result.records.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return result;
}
