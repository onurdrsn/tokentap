import { readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { AgentId, ParseOptions, UsageRecord } from '../types.js';
import { readJsonl, walk } from '../util/fs.js';
import { extractGenericUsage, inWindow, modifiedSince, uniqueExistingRoots, verboseLog } from './common.js';

const MAX_JSON_BYTES = 20 * 1024 * 1024;

/**
 * Shared scanner for agents without a documented log format: reads readable
 * JSON/JSONL files under `roots` and keeps any usage-shaped metadata found.
 */
export async function scanGenericJson(
  agent: AgentId,
  roots: readonly string[],
  o: ParseOptions,
  fileFilter: (file: string) => boolean = () => true,
): Promise<UsageRecord[]> {
  const records: UsageRecord[] = [];
  let sawSqlite = false;
  for (const root of await uniqueExistingRoots(roots)) {
    const files = await walk(root, ['.jsonl', '.json', '.vscdb'], 5);
    for (const file of files) {
      if (file.endsWith('.vscdb')) {
        sawSqlite = true;
        continue;
      }
      if (!fileFilter(file) || !(await modifiedSince(file, o.since))) continue;
      const fallback = { project: basename(dirname(file)) };
      try {
        if (file.endsWith('.jsonl')) {
          let bad = 0;
          for await (const line of readJsonl(file, () => bad++)) {
            records.push(...extractGenericUsage(line, agent, fallback));
          }
          if (bad > 0) verboseLog(o, agent, `skipped ${bad} malformed line(s) in ${file}`);
        } else {
          if ((await stat(file)).size > MAX_JSON_BYTES) continue;
          const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
          records.push(...extractGenericUsage(parsed, agent, fallback));
        }
      } catch {
        verboseLog(o, agent, `could not parse ${file}`);
      }
    }
  }
  if (sawSqlite && records.length === 0) {
    verboseLog(o, agent, 'only SQLite storage found (not readable without dependencies); skipping');
  }
  return records.filter((r) => inWindow(r.timestamp, o.since));
}
