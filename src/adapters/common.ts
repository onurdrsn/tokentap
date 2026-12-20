import { realpath, stat } from 'node:fs/promises';
import type { AgentId, ParseOptions, UsageRecord } from '../types.js';
import { exists } from '../util/fs.js';
import { isRecord, isValidTimestamp, num, rec, str, type JsonRecord } from '../util/guards.js';
import { maskHomeIn } from '../util/paths.js';

export async function anyExists(paths: readonly string[]): Promise<boolean> {
  const results = await Promise.all(paths.map((p) => exists(p)));
  return results.some(Boolean);
}

/** Resolve and de-duplicate root directories (e.g. `$CLAUDE_CONFIG_DIR` pointing at `~/.claude`). */
export async function uniqueExistingRoots(paths: readonly string[]): Promise<string[]> {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    let real: string;
    try {
      real = await realpath(p);
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(real);
  }
  return out;
}

/** Skip files that were last modified before the `since` cutoff — they cannot contain newer records. */
export async function modifiedSince(file: string, since: Date | undefined): Promise<boolean> {
  if (!since) return true;
  try {
    return (await stat(file)).mtimeMs >= since.getTime();
  } catch {
    return false;
  }
}

export function inWindow(timestamp: string, since: Date | undefined): boolean {
  return !since || Date.parse(timestamp) >= since.getTime();
}

export function verboseLog(options: ParseOptions, agent: AgentId, message: string): void {
  if (options.verbose) options.log(`[${agent}] ${maskHomeIn(message, options.home)}`);
}

/** Splits a comma-separated path-list env var. */
export function envPaths(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const INPUT_KEYS = ['input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens'];
const OUTPUT_KEYS = ['output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens'];
const CACHE_READ_KEYS = ['cache_read_input_tokens', 'cacheReadTokens', 'cached_tokens', 'cachedTokens', 'cacheReadInputTokens'];
const CACHE_WRITE_KEYS = ['cache_creation_input_tokens', 'cacheWriteTokens', 'cacheCreationInputTokens'];
const MODEL_KEYS = ['model', 'modelId', 'model_id', 'modelName'];
const TIME_KEYS = ['timestamp', 'createdAt', 'created_at', 'time', 'date'];

function pick(o: JsonRecord, keys: readonly string[]): unknown {
  for (const k of keys) if (k in o) return o[k];
  return undefined;
}

function toIso(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  const s = str(value);
  return isValidTimestamp(s) ? new Date(s).toISOString() : undefined;
}

/**
 * Best-effort extraction for loosely specified JSON logs (Cursor, Copilot).
 * Walks an object tree (bounded depth) looking for usage-shaped objects and
 * reads only numeric token counts, model names and timestamps.
 */
export function extractGenericUsage(
  root: unknown,
  agent: AgentId,
  fallback: { project: string; timestamp?: string },
): UsageRecord[] {
  const out: UsageRecord[] = [];
  function visit(node: unknown, ctx: { model?: string; timestamp?: string; sessionId?: string }, depth: number): void {
    if (depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, ctx, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    const next = {
      model: str(pick(node, MODEL_KEYS)) ?? ctx.model,
      timestamp: toIso(pick(node, TIME_KEYS)) ?? ctx.timestamp,
      sessionId: str(node['sessionId']) ?? str(node['session_id']) ?? str(node['conversationId']) ?? ctx.sessionId,
    };
    const usage = rec(node['usage']) ?? rec(node['tokenUsage']) ?? node;
    const input = num(pick(usage, INPUT_KEYS));
    const output = num(pick(usage, OUTPUT_KEYS));
    const details = rec(usage['prompt_tokens_details']) ?? rec(usage['input_tokens_details']);
    const cacheRead = num(pick(usage, CACHE_READ_KEYS)) || num(details?.['cached_tokens']);
    const cacheWrite = num(pick(usage, CACHE_WRITE_KEYS));
    if (input + output > 0) {
      const timestamp = next.timestamp ?? fallback.timestamp;
      if (timestamp) {
        const record: UsageRecord = {
          agent,
          model: next.model ?? 'unknown',
          project: fallback.project,
          timestamp,
          inputTokens: Math.max(0, input - (details ? cacheRead : 0)),
          outputTokens: output,
          cacheReadTokens: cacheRead,
          cacheWriteTokens: cacheWrite,
        };
        if (next.sessionId) record.sessionId = next.sessionId;
        out.push(record);
      }
      return;
    }
    for (const value of Object.values(node)) {
      if (typeof value === 'object' && value !== null) visit(value, next, depth + 1);
    }
  }
  visit(root, {}, 0);
  return out;
}
