import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseSince } from './adapters/index.js';
import { GROUP_BY_VALUES, groupBy, summarize, topSessions, type GroupBy } from './aggregator.js';
import { auditToJson, buildAudit } from './audit.js';
import { demoOptimizeReport, optimizeToJson, runOptimize } from './optimizer/index.js';
import { reportToJson, round, roundTotals } from './render.js';
import type { UsageRecord } from './types.js';
import { isDirectory } from './util/fs.js';
import { isRecord, type JsonRecord } from './util/guards.js';

/**
 * Minimal, dependency-free MCP server over stdio (newline-delimited JSON-RPC 2.0).
 * stdout carries protocol messages only; diagnostics go to the `log` sink (stderr).
 * All tools are read-only and return usage metadata only — never prompts or code.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

type JsonRpcId = string | number | null;

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: JsonRecord;
}

export interface JsonRpcError {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: { code: number; message: string };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcError;

export interface McpDeps {
  /** Load usage records at or after `since` (`undefined` = all time). */
  load: (since: Date | undefined) => Promise<UsageRecord[]>;
  now: () => Date;
  version: string;
  /** Diagnostics sink — must not be stdout. */
  log: (message: string) => void;
  /** Marks results as synthetic demo data. */
  demo?: boolean;
  /** Home directory for user-level agent config (default: os.homedir()). */
  home?: string;
  /** Directory that relative `cwd` tool arguments resolve against (default: process.cwd()). */
  cwd?: string;
}

const SINCE_SCHEMA = {
  type: 'string',
  description: 'Time window: e.g. 24h, 7d, 30d, 2w, or "all".',
  default: '7d',
} as const;

export const TOOLS = [
  {
    name: 'get_usage_summary',
    title: 'Usage summary',
    description:
      'Total AI coding agent spend, tokens and cache savings on this machine for a time window, with a breakdown by agent, project, model or day, and the most expensive sessions. Metadata only.',
    inputSchema: {
      type: 'object',
      properties: {
        since: SINCE_SCHEMA,
        by: { type: 'string', enum: [...GROUP_BY_VALUES], description: 'Breakdown dimension.', default: 'agent' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_audit_report',
    title: 'Waste audit',
    description:
      'Waste diagnostics: cache efficiency score and USD lost to missed caching, suspected agent loops, and what-if savings from running routine flagship-model turns on a mid-tier model.',
    inputSchema: { type: 'object', properties: { since: SINCE_SCHEMA }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_top_projects',
    title: 'Top projects',
    description: 'The most expensive projects (folder basenames) by estimated USD spend in a time window.',
    inputSchema: {
      type: 'object',
      properties: {
        since: SINCE_SCHEMA,
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 5, description: 'Number of projects to return.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_context_audit',
    title: 'Context audit',
    description:
      'Audits a repository and the local agent config for per-turn context waste: oversized CLAUDE.md/AGENTS.md/rule files, too many or stack-mismatched skills and MCP servers, missing .claudeignore entries and LSP hints. Returns a 0-100 health score, findings and estimated tokens/USD saved. Metadata only (names, paths, counts) — never file contents or secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Repository directory to audit (absolute, or relative to the server working directory). Defaults to the server working directory.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
] as const;

type ToolName = (typeof TOOLS)[number]['name'];

class ToolInputError extends Error {}

function argString(args: JsonRecord, key: string, fallback: string): string {
  const v = args[key];
  if (v === undefined) return fallback;
  if (typeof v !== 'string') throw new ToolInputError(`"${key}" must be a string.`);
  return v;
}

function parseWindow(args: JsonRecord, now: Date): { sinceRaw: string; since: Date | undefined; window: string } {
  const sinceRaw = argString(args, 'since', '7d').trim().toLowerCase();
  let since: Date | undefined;
  try {
    since = parseSince(sinceRaw, now);
  } catch (err) {
    throw new ToolInputError(err instanceof Error ? err.message.replace('--since', 'since') : String(err));
  }
  return { sinceRaw, since, window: sinceRaw === 'all' ? 'all time' : `last ${sinceRaw}` };
}

async function contextAudit(args: JsonRecord, deps: McpDeps): Promise<JsonRecord> {
  if (deps.demo) return optimizeToJson(demoOptimizeReport());
  const base = deps.cwd ?? process.cwd();
  const cwd = resolve(base, argString(args, 'cwd', base));
  if (!(await isDirectory(cwd))) throw new ToolInputError('"cwd" must be an existing directory.');
  return optimizeToJson(await runOptimize({ cwd, home: deps.home ?? homedir() }));
}

async function callTool(name: ToolName, args: JsonRecord, deps: McpDeps): Promise<JsonRecord> {
  if (name === 'get_context_audit') return contextAudit(args, deps);
  const now = deps.now();
  const { since, window } = parseWindow(args, now);
  const records = await deps.load(since);
  const demo = deps.demo ?? false;
  switch (name) {
    case 'get_usage_summary': {
      const byRaw = argString(args, 'by', 'agent').trim().toLowerCase();
      const by: GroupBy | undefined = GROUP_BY_VALUES.find((g) => g === byRaw);
      if (!by) throw new ToolInputError(`"by" must be one of: ${GROUP_BY_VALUES.join(', ')}.`);
      return reportToJson({ window, by, summary: summarize(records), breakdown: groupBy(records, by), sessions: topSessions(records, 5), demo });
    }
    case 'get_audit_report':
      return auditToJson(buildAudit(records, { window, demo }));
    case 'get_top_projects': {
      const rawLimit = args['limit'] ?? 5;
      if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 50) {
        throw new ToolInputError('"limit" must be an integer between 1 and 50.');
      }
      const projects = groupBy(records, 'project')
        .slice(0, rawLimit)
        .map((r) => ({ ...roundTotals(r), share: round(r.share, 4) }));
      return { tool: 'tokentap', demo, window, projects };
    }
  }
}

function ok(id: JsonRpcId, result: JsonRecord): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

function fail(id: JsonRpcId, code: number, message: string): JsonRpcError {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function isId(v: unknown): v is string | number {
  return typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
}

/** Handle one decoded JSON-RPC message. Returns `null` for notifications (no response). */
export async function handleMessage(msg: unknown, deps: McpDeps): Promise<JsonRpcResponse | null> {
  if (!isRecord(msg) || msg['jsonrpc'] !== '2.0' || typeof msg['method'] !== 'string') {
    const id = isRecord(msg) && isId(msg['id']) ? msg['id'] : null;
    return fail(id, ErrorCode.InvalidRequest, 'Invalid JSON-RPC 2.0 request.');
  }
  const method = msg['method'];
  const hasId = 'id' in msg;
  if (hasId && !isId(msg['id'])) return fail(null, ErrorCode.InvalidRequest, 'Invalid request id.');
  const id: JsonRpcId = isId(msg['id']) ? msg['id'] : null;
  const params = isRecord(msg['params']) ? msg['params'] : {};

  // Notifications never get a response.
  if (!hasId) {
    if (method !== 'notifications/initialized' && method !== 'notifications/cancelled') deps.log(`[mcp] ignored notification ${method}`);
    return null;
  }

  try {
    switch (method) {
      case 'initialize': {
        const requested = params['protocolVersion'];
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.find((v) => v === requested) ?? LATEST_PROTOCOL_VERSION;
        return ok(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'tokentap', title: 'tokentap', version: deps.version },
          instructions:
            'Read-only, offline view of local AI coding agent token usage and estimated USD cost. Returns usage metadata only (no prompts or code).',
        });
      }
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        return ok(id, { tools: TOOLS.map((t) => ({ ...t })) });
      case 'tools/call': {
        const name = params['name'];
        const tool = TOOLS.find((t) => t.name === name);
        if (!tool) return fail(id, ErrorCode.InvalidParams, `Unknown tool: ${typeof name === 'string' ? name : String(name)}`);
        const args = params['arguments'] === undefined ? {} : params['arguments'];
        if (!isRecord(args)) return fail(id, ErrorCode.InvalidParams, 'Tool arguments must be an object.');
        try {
          const data = await callTool(tool.name, args, deps);
          return ok(id, { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data, isError: false });
        } catch (err) {
          if (!(err instanceof ToolInputError)) throw err;
          return ok(id, { content: [{ type: 'text', text: err.message }], isError: true });
        }
      }
      default:
        return fail(id, ErrorCode.MethodNotFound, `Method not found: ${method}`);
    }
  } catch (err) {
    deps.log(`[mcp] ${method} failed: ${err instanceof Error ? err.message : String(err)}`);
    return fail(id, ErrorCode.InternalError, 'Internal error.');
  }
}

/** Process one raw line; returns the serialized response line or `null`. */
export async function handleLine(line: string, deps: McpDeps): Promise<string | null> {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  let msg: unknown;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return JSON.stringify(fail(null, ErrorCode.ParseError, 'Parse error.'));
  }
  if (Array.isArray(msg)) return JSON.stringify(fail(null, ErrorCode.InvalidRequest, 'Batch requests are not supported.'));
  const res = await handleMessage(msg, deps);
  return res ? JSON.stringify(res) : null;
}

/** Wrap a loader so repeated calls for the same window within `ttlMs` reuse the last scan. */
export function cachedLoader(load: McpDeps['load'], ttlMs = 15_000, clock: () => number = Date.now): McpDeps['load'] {
  const cache = new Map<string, { at: number; records: Promise<UsageRecord[]> }>();
  return (since) => {
    // Round the cutoff to the minute so "7d" requests a few seconds apart share one scan.
    const key = since ? String(Math.floor(since.getTime() / 60_000)) : 'all';
    const hit = cache.get(key);
    if (hit && clock() - hit.at < ttlMs) return hit.records;
    const records = load(since);
    cache.set(key, { at: clock(), records });
    records.catch(() => cache.delete(key));
    return records;
  };
}

/** Serve MCP over a line-delimited input stream until it ends. Requests are answered in order. */
export async function serveStdio(input: NodeJS.ReadableStream, write: (line: string) => void, deps: McpDeps): Promise<void> {
  const rl = createInterface({ input, crlfDelay: Infinity });
  deps.log(`[mcp] tokentap ${deps.version} ready on stdio`);
  for await (const line of rl) {
    const out = await handleLine(line, deps);
    if (out !== null) write(out + '\n');
  }
}
