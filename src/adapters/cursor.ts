import { join } from 'node:path';
import type { ParseOptions } from '../types.js';
import { anyExists } from './common.js';
import { scanGenericJson } from './generic-json.js';
import type { AgentAdapter } from './types.js';

function roots(o: ParseOptions): string[] {
  const appData = o.env['APPDATA'];
  return [
    join(o.home, '.config', 'Cursor', 'User'),
    join(o.home, 'Library', 'Application Support', 'Cursor', 'User'),
    ...(appData ? [join(appData, 'Cursor', 'User')] : []),
    join(o.home, '.cursor', 'usage'),
  ];
}

/** Only usage/token-ish files — never settings, keybindings or chat transcripts. */
const USAGE_FILE = /(usage|token|cost)[^\\/]*\.jsonl?$/i;

export const cursor: AgentAdapter = {
  id: 'cursor',
  displayName: 'Cursor',
  paths: roots,
  detect: (o) => anyExists(roots(o)),
  parse: (o) => scanGenericJson('cursor', roots(o), o, (f) => USAGE_FILE.test(f)),
};
