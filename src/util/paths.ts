import { homedir } from 'node:os';
import { basename, sep } from 'node:path';

/** Replace the user's home directory prefix with `~`. */
export function maskHome(p: string, home: string = homedir()): string {
  if (!home) return p;
  if (p === home) return '~';
  if (p.startsWith(home + sep) || p.startsWith(home + '/')) return '~' + p.slice(home.length);
  return p;
}

/** Return only the basename of a project path — never the full path. */
export function projectName(p: string | undefined): string {
  if (!p) return 'unknown';
  const trimmed = p.replace(/[\\/]+$/, '');
  const base = basename(trimmed.replace(/\\/g, '/'));
  return base.length > 0 ? base : 'unknown';
}

/** Mask every occurrence of the home directory inside free text (e.g. log messages). */
export function maskHomeIn(text: string, home: string = homedir()): string {
  if (!home || home === '/' || home === sep) return text;
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${escaped}(?=[\\\\/\\s"'\`]|$)`, 'g'), '~');
}
