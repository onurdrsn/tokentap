import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { exists, isDirectory } from '../util/fs.js';
import { isRecord } from '../util/guards.js';

/**
 * Lightweight project signals for the context optimizer. Only marker files and
 * dependency *names* are inspected — never source code.
 */

export type Language = 'typescript' | 'javascript' | 'python' | 'go' | 'rust';
export type IgnoreFileName = '.claudeignore' | '.cursorignore';

export interface IgnoreStatus {
  file: IgnoreFileName;
  present: boolean;
  /** Heavy paths that exist in the repo but are not excluded by this file (as recommended ignore lines). */
  missing: string[];
}

export interface StackInfo {
  /** Basename of the scanned directory — never the full path. */
  project: string;
  languages: Language[];
  hasFrontend: boolean;
  hasDatabase: boolean;
  hasDocker: boolean;
  /** package.json has a `bin` field and no frontend dependencies. */
  isCliOnly: boolean;
  /** Source files found (skipping vendored/build dirs), capped at `SOURCE_FILE_CAP`. */
  sourceFiles: number;
  /** Heavy, token-wasting paths present in the repo, as ignore lines (e.g. `node_modules/`). */
  heavyPaths: string[];
  ignore: IgnoreStatus[];
  /** Cursor is in use here or on this machine (decides whether .cursorignore matters). */
  usesCursor: boolean;
  /** A code-graph index exists (graphify-out/, .serena/, …). */
  hasCodeIndex: boolean;
}

export const SOURCE_FILE_CAP = 5_000;
const SOURCE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.vue', '.svelte'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor', '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.turbo', '.cache']);

const FRONTEND_DEPS = [
  'react', 'react-dom', 'next', 'vue', 'nuxt', 'svelte', '@sveltejs/kit', '@angular/core', 'solid-js', 'preact', 'astro',
  '@remix-run/react', 'tailwindcss', 'sass', 'postcss', 'styled-components', '@emotion/react',
];
const DATABASE_DEPS = [
  'pg', 'postgres', 'prisma', '@prisma/client', 'drizzle-orm', 'sqlite3', 'better-sqlite3', 'mysql2', 'mongoose', 'mongodb',
  'typeorm', 'sequelize', 'knex', 'kysely', '@supabase/supabase-js',
];
const PY_DATABASE_HINTS = /\b(psycopg2?|psycopg-binary|sqlalchemy|django|asyncpg|pymongo|peewee|sqlmodel)\b/i;
const PY_FRONTEND_HINTS = /\b(streamlit|gradio|reflex)\b/i;

/** Heavy paths worth excluding from agent context, as ignore lines. */
const HEAVY_CANDIDATES: readonly { entry: string; dir: boolean }[] = [
  { entry: 'node_modules', dir: true },
  { entry: 'dist', dir: true },
  { entry: 'build', dir: true },
  { entry: 'coverage', dir: true },
  { entry: 'pnpm-lock.yaml', dir: false },
  { entry: 'package-lock.json', dir: false },
  { entry: 'yarn.lock', dir: false },
];

async function readText(file: string, maxBytes = 1_000_000): Promise<string | undefined> {
  try {
    const buf = await readFile(file);
    return buf.length > maxBytes ? undefined : buf.toString('utf8');
  } catch {
    return undefined;
  }
}

function depNames(pkg: unknown): Set<string> {
  const names = new Set<string>();
  if (!isRecord(pkg)) return names;
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const deps = pkg[key];
    if (isRecord(deps)) for (const n of Object.keys(deps)) names.add(n);
  }
  return names;
}

async function countSourceFiles(root: string): Promise<number> {
  let count = 0;
  async function visit(dir: string, depth: number): Promise<void> {
    if (depth > 8 || count >= SOURCE_FILE_CAP) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (count >= SOURCE_FILE_CAP) return;
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) await visit(join(dir, e.name), depth + 1);
      } else if (e.isFile() && SOURCE_EXTS.some((x) => e.name.endsWith(x)) && !e.name.endsWith('.d.ts')) {
        count++;
      }
    }
  }
  await visit(root, 0);
  return count;
}

/** Convert one gitignore-style pattern into a matcher for a top-level entry name. */
function patternMatcher(raw: string): ((name: string) => boolean) | null {
  let p = raw.trim();
  if (p.length === 0 || p.startsWith('#') || p.startsWith('!')) return null;
  p = p.replace(/^\/+/, '').replace(/^\*\*\//, '').replace(/\/\*\*$/, '').replace(/\/+$/, '');
  if (p.length === 0 || p.includes('/')) return null;
  const re = new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
  return (name) => re.test(name);
}

/** Which of `heavy` (ignore lines) are not excluded by the given ignore-file text. */
export function uncoveredEntries(ignoreText: string, heavy: readonly string[]): string[] {
  const matchers = ignoreText.split(/\r?\n/).map(patternMatcher).filter((m): m is (name: string) => boolean => m !== null);
  return heavy.filter((line) => {
    const name = line.replace(/\/$/, '');
    return !matchers.some((m) => m(name));
  });
}

export interface DetectStackOptions {
  cwd: string;
  home: string;
}

export async function detectStack({ cwd, home }: DetectStackOptions): Promise<StackInfo> {
  const at = (...p: string[]) => join(cwd, ...p);
  const languages: Language[] = [];
  let hasFrontend = false;
  let hasDatabase = false;
  let isCliOnly = false;

  const pkgText = await readText(at('package.json'));
  let pkg: unknown;
  if (pkgText !== undefined) {
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      pkg = undefined;
    }
  }
  if (pkgText !== undefined) {
    const deps = depNames(pkg);
    const ts = deps.has('typescript') || (await exists(at('tsconfig.json')));
    languages.push(ts ? 'typescript' : 'javascript');
    hasFrontend = FRONTEND_DEPS.some((d) => deps.has(d));
    hasDatabase = DATABASE_DEPS.some((d) => deps.has(d));
    isCliOnly = isRecord(pkg) && pkg['bin'] !== undefined && !hasFrontend;
  } else if (await exists(at('tsconfig.json'))) {
    languages.push('typescript');
  }

  const pyManifests = ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'];
  const pyTexts = (await Promise.all(pyManifests.map((f) => readText(at(f))))).filter((t): t is string => t !== undefined);
  if (pyTexts.length > 0) {
    languages.push('python');
    const all = pyTexts.join('\n');
    if (PY_DATABASE_HINTS.test(all)) hasDatabase = true;
    if (PY_FRONTEND_HINTS.test(all)) hasFrontend = true;
  }
  if (await exists(at('go.mod'))) languages.push('go');
  if (await exists(at('Cargo.toml'))) languages.push('rust');
  if (await exists(at('prisma', 'schema.prisma'))) hasDatabase = true;

  const dockerFiles = ['Dockerfile', 'compose.yml', 'compose.yaml', 'docker-compose.yml', 'docker-compose.yaml'];
  const hasDocker = (await Promise.all(dockerFiles.map((f) => exists(at(f))))).some(Boolean);

  const heavyPaths: string[] = [];
  for (const c of HEAVY_CANDIDATES) {
    const present = c.dir ? await isDirectory(at(c.entry)) : await exists(at(c.entry));
    if (present) heavyPaths.push(c.dir ? `${c.entry}/` : c.entry);
  }

  const ignore: IgnoreStatus[] = [];
  for (const file of ['.claudeignore', '.cursorignore'] as const) {
    const text = await readText(at(file));
    ignore.push({ file, present: text !== undefined, missing: uncoveredEntries(text ?? '', heavyPaths) });
  }

  const cursorSignals = [at('.cursor'), at('.cursorrules'), at('.cursorignore'), join(home, '.cursor')];
  const usesCursor = (await Promise.all(cursorSignals.map((p) => exists(p)))).some(Boolean);
  const indexSignals = [at('graphify-out'), at('.serena'), at('.code-index'), at('.codegraph')];
  const hasCodeIndex = (await Promise.all(indexSignals.map((p) => exists(p)))).some(Boolean);

  const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  return {
    project: base && base.length > 0 ? base : 'unknown',
    languages,
    hasFrontend,
    hasDatabase,
    hasDocker,
    isCliOnly,
    sourceFiles: await countSourceFiles(cwd),
    heavyPaths,
    ignore,
    usesCursor,
    hasCodeIndex,
  };
}
