import { basename, join } from 'node:path';
import type { ParseOptions, UsageRecord } from '../types.js';
import { readJsonl, walk } from '../util/fs.js';
import { isRecord, isValidTimestamp, num, rec, str, type JsonRecord } from '../util/guards.js';
import { projectName } from '../util/paths.js';
import { anyExists, inWindow, modifiedSince, uniqueExistingRoots, verboseLog } from './common.js';
import type { AgentAdapter } from './types.js';

function roots(o: ParseOptions): string[] {
  const home = o.env['CODEX_HOME'];
  return [...(home ? [join(home, 'sessions')] : []), join(o.home, '.codex', 'sessions')];
}

interface Tokens {
  input: number;
  cached: number;
  output: number;
  total: number;
}

function readTokens(u: JsonRecord | undefined): Tokens | undefined {
  if (!u) return undefined;
  const input = num(u['input_tokens']);
  const cached = num(u['cached_input_tokens']) || num(u['cache_read_input_tokens']);
  const output = num(u['output_tokens']);
  const total = num(u['total_tokens']) || input + output;
  return { input, cached, output, total };
}

export const codex: AgentAdapter = {
  id: 'codex',
  displayName: 'Codex CLI',
  paths: roots,
  detect: (o) => anyExists(roots(o)),
  async parse(o) {
    const records: UsageRecord[] = [];
    for (const root of await uniqueExistingRoots(roots(o))) {
      for (const file of await walk(root, ['.jsonl'])) {
        if (!(await modifiedSince(file, o.since))) continue;
        let model = 'unknown';
        let project = 'unknown';
        let sessionId = basename(file, '.jsonl');
        let prevTotal: Tokens | undefined;
        let bad = 0;
        for await (const line of readJsonl(file, () => bad++)) {
          if (!isRecord(line)) continue;
          const type = str(line['type']);
          const payload = rec(line['payload']) ?? {};
          if (type === 'session_meta' || type === 'turn_context') {
            model = str(payload['model']) ?? model;
            const cwd = str(payload['cwd']);
            if (cwd) project = projectName(cwd);
            if (type === 'session_meta') sessionId = str(payload['id']) ?? sessionId;
            continue;
          }
          if (type !== 'event_msg' || str(payload['type']) !== 'token_count') continue;
          const info = rec(payload['info']);
          const total = readTokens(rec(info?.['total_token_usage']));
          let delta = readTokens(rec(info?.['last_token_usage']));
          // Codex re-emits identical cumulative totals; count each increment only once.
          if (total && prevTotal && total.total === prevTotal.total) continue;
          if (!delta && total) {
            delta = {
              input: Math.max(0, total.input - (prevTotal?.input ?? 0)),
              cached: Math.max(0, total.cached - (prevTotal?.cached ?? 0)),
              output: Math.max(0, total.output - (prevTotal?.output ?? 0)),
              total: Math.max(0, total.total - (prevTotal?.total ?? 0)),
            };
          }
          if (total) prevTotal = total;
          const timestamp = str(line['timestamp']);
          if (!delta || !isValidTimestamp(timestamp) || !inWindow(timestamp, o.since)) continue;
          if (delta.input + delta.output === 0) continue;
          records.push({
            agent: 'codex',
            model: str(info?.['model']) ?? model,
            project,
            timestamp,
            // OpenAI input counts include cached tokens; output already includes reasoning tokens.
            inputTokens: Math.max(0, delta.input - delta.cached),
            outputTokens: delta.output,
            cacheReadTokens: delta.cached,
            cacheWriteTokens: 0,
            sessionId,
          });
        }
        if (bad > 0) verboseLog(o, 'codex', `skipped ${bad} malformed line(s) in ${file}`);
      }
    }
    return records;
  },
};
