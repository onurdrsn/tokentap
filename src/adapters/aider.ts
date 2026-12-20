import { dirname, join } from 'node:path';
import type { ParseOptions, UsageRecord } from '../types.js';
import { readLines } from '../util/fs.js';
import { projectName } from '../util/paths.js';
import { anyExists, inWindow, modifiedSince, uniqueExistingRoots } from './common.js';
import type { AgentAdapter } from './types.js';

const HISTORY = '.aider.chat.history.md';

function files(o: ParseOptions): string[] {
  const custom = o.env['AIDER_CHAT_HISTORY_FILE'];
  return [...(custom ? [custom] : []), join(o.cwd, HISTORY), join(o.home, HISTORY)];
}

const SESSION_RE = /^#\s*aider chat started at\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/;
const MODEL_RE = /^>\s*(?:Main model|Model):\s*(\S+)/;
const TOKENS_RE = /^>\s*Tokens:\s*(.+?)\.(?:\s*Cost:\s*\$([\d.]+)\s*message.*)?\s*$/;

/** "2.1k" -> 2100, "1.2M" -> 1200000 */
export function parseCount(raw: string): number {
  const m = /^([\d.,]+)\s*([kKmM]?)$/.exec(raw.trim());
  if (!m?.[1]) return 0;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return 0;
  const unit = m[2]?.toLowerCase();
  return Math.round(unit === 'k' ? n * 1e3 : unit === 'm' ? n * 1e6 : n);
}

export async function parseAiderHistory(file: string, o: ParseOptions): Promise<UsageRecord[]> {
  const records: UsageRecord[] = [];
  const project = dirname(file) === o.home ? '~' : projectName(dirname(file));
  let timestamp: string | undefined;
  let model = 'unknown';
  for await (const line of readLines(file)) {
    const session = SESSION_RE.exec(line);
    if (session?.[1]) {
      const d = new Date(session[1].replace(' ', 'T'));
      timestamp = Number.isNaN(d.getTime()) ? undefined : d.toISOString();
      model = 'unknown';
      continue;
    }
    const m = MODEL_RE.exec(line);
    if (m?.[1]) {
      model = m[1];
      continue;
    }
    const t = TOKENS_RE.exec(line);
    if (!t?.[1] || !timestamp) continue;
    let sent = 0;
    let received = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    for (const part of t[1].split(',')) {
      const pm = /^\s*([\d.,]+\s*[kKmM]?)\s+(sent|received|cache write|cache hit)/.exec(part);
      if (!pm?.[1]) continue;
      const n = parseCount(pm[1]);
      if (pm[2] === 'sent') sent = n;
      else if (pm[2] === 'received') received = n;
      else if (pm[2] === 'cache hit') cacheRead = n;
      else cacheWrite = n;
    }
    if (sent + received === 0 || !inWindow(timestamp, o.since)) continue;
    const record: UsageRecord = {
      agent: 'aider',
      model,
      project,
      timestamp,
      inputTokens: Math.max(0, sent - cacheRead - cacheWrite),
      outputTokens: received,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      sessionId: `aider-${timestamp}`,
    };
    const cost = t[2] ? Number(t[2]) : NaN;
    if (Number.isFinite(cost)) record.reportedCostUsd = cost;
    records.push(record);
  }
  return records;
}

export const aider: AgentAdapter = {
  id: 'aider',
  displayName: 'Aider',
  paths: files,
  detect: (o) => anyExists(files(o)),
  async parse(o) {
    const out: UsageRecord[] = [];
    for (const file of await uniqueExistingRoots(files(o))) {
      if (!(await modifiedSince(file, o.since))) continue;
      out.push(...(await parseAiderHistory(file, o)));
    }
    return out;
  },
};
