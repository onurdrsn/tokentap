import { basename, dirname, join } from 'node:path';
import type { ParseOptions, UsageRecord } from '../types.js';
import { readJsonl, walk } from '../util/fs.js';
import { isRecord, isValidTimestamp, num, rec, str } from '../util/guards.js';
import { projectName } from '../util/paths.js';
import { anyExists, envPaths, inWindow, modifiedSince, uniqueExistingRoots, verboseLog } from './common.js';
import type { AgentAdapter } from './types.js';

function roots(o: ParseOptions): string[] {
  const fromEnv = envPaths(o.env['CLAUDE_CONFIG_DIR']).map((d) => join(d, 'projects'));
  return [...fromEnv, join(o.home, '.claude', 'projects'), join(o.home, '.config', 'claude', 'projects')];
}

/** Claude Code encodes the project path as a folder name: "/home/u/my-app" -> "-home-u-my-app". */
function projectFromFolder(folder: string, home: string): string {
  const encodedHome = home.replace(/[^a-zA-Z0-9]/g, '-');
  const rest = folder.startsWith(encodedHome + '-') ? folder.slice(encodedHome.length + 1) : folder.replace(/^-+/, '');
  return rest.length > 0 ? rest : 'unknown';
}

export const claudeCode: AgentAdapter = {
  id: 'claude-code',
  displayName: 'Claude Code',
  paths: roots,
  detect: (o) => anyExists(roots(o)),
  async parse(o) {
    const records: UsageRecord[] = [];
    const seen = new Set<string>();
    for (const root of await uniqueExistingRoots(roots(o))) {
      for (const file of await walk(root, ['.jsonl'])) {
        if (!(await modifiedSince(file, o.since))) continue;
        const folderProject = projectFromFolder(basename(dirname(file)), o.home);
        let bad = 0;
        for await (const line of readJsonl(file, () => bad++)) {
          if (!isRecord(line)) continue;
          const message = rec(line['message']);
          const usage = rec(message?.['usage']);
          if (!message || !usage) continue;
          const model = str(message['model']);
          const timestamp = str(line['timestamp']);
          if (!model || model === '<synthetic>' || !isValidTimestamp(timestamp)) continue;
          if (!inWindow(timestamp, o.since)) continue;

          const messageId = str(message['id']);
          const requestId = str(line['requestId']);
          if (messageId || requestId) {
            const key = `${messageId ?? ''}:${requestId ?? ''}`;
            if (seen.has(key)) continue;
            seen.add(key);
          }

          const cwd = str(line['cwd']);
          const record: UsageRecord = {
            agent: 'claude-code',
            model,
            project: cwd ? projectName(cwd) : folderProject,
            timestamp,
            inputTokens: num(usage['input_tokens']),
            outputTokens: num(usage['output_tokens']),
            cacheReadTokens: num(usage['cache_read_input_tokens']),
            cacheWriteTokens: num(usage['cache_creation_input_tokens']),
          };
          const sessionId = str(line['sessionId']) ?? basename(file, '.jsonl');
          record.sessionId = sessionId;
          records.push(record);
        }
        if (bad > 0) verboseLog(o, 'claude-code', `skipped ${bad} malformed line(s) in ${file}`);
      }
    }
    return records;
  },
};
