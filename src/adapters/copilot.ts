import { join } from 'node:path';
import type { ParseOptions } from '../types.js';
import { anyExists } from './common.js';
import { scanGenericJson } from './generic-json.js';
import type { AgentAdapter } from './types.js';

function roots(o: ParseOptions): string[] {
  const xdg = o.env['XDG_CONFIG_HOME'];
  return [
    join(xdg ?? join(o.home, '.config'), 'github-copilot'),
    join(o.home, '.copilot'),
  ];
}

/** Skip auth/config files that never carry usage. */
const IGNORED = /(hosts|apps|config|versions|settings)\.json$/i;

export const copilot: AgentAdapter = {
  id: 'copilot',
  displayName: 'GitHub Copilot',
  paths: roots,
  detect: (o) => anyExists(roots(o)),
  parse: (o) => scanGenericJson('copilot', roots(o), o, (f) => !IGNORED.test(f)),
};
