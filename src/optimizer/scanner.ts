import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { maskHome } from '../util/paths.js';
import { isRecord, type JsonRecord } from '../util/guards.js';

/**
 * Scans project- and user-level agent configuration for always-loaded context:
 * rule files, skills, MCP servers and plugins. Only metadata is kept — paths
 * (home masked / project-relative), byte, line and token counts, and the *names*
 * of skills, servers and plugins. File contents, env values, args and headers
 * are never stored or returned.
 */

export type AgentKey = 'claude-code' | 'cursor' | 'codex' | 'copilot' | 'other';
export const AGENT_KEYS: readonly AgentKey[] = ['claude-code', 'cursor', 'codex', 'copilot', 'other'];
export type Scope = 'project' | 'user';

/** Estimated tokens for each skill's always-loaded name + description. */
export const TOKENS_PER_SKILL = 120;
/** Estimated tokens for each enabled MCP server's tool schemas. */
export const TOKENS_PER_MCP_SERVER = 600;
/** An enabled plugin advertises at least its skill/command metadata. */
export const TOKENS_PER_PLUGIN = 120;

export interface RuleFileInfo {
  /** Display path: project-relative or `~`-masked. */
  path: string;
  scope: Scope;
  agents: AgentKey[];
  bytes: number;
  lines: number;
  tokens: number;
  /** False for Cursor rules with `alwaysApply: false` (loaded on demand). */
  alwaysLoaded: boolean;
}

export interface NamedItem {
  name: string;
  scope: Scope;
  agent: AgentKey;
  /** Display path of the directory or config file it came from. */
  source: string;
}

export interface AgentOverhead {
  agent: AgentKey;
  ruleTokens: number;
  skills: number;
  mcpServers: number;
  plugins: number;
  tokensPerTurn: number;
}

export interface ContextScan {
  ruleFiles: RuleFileInfo[];
  skills: NamedItem[];
  mcpServers: NamedItem[];
  plugins: NamedItem[];
  /** Per-agent estimated per-turn overhead, heaviest first; agents with nothing loaded are omitted. */
  overhead: AgentOverhead[];
  /** Config locations checked (display paths), for --verbose. */
  checked: { path: string; found: boolean }[];
}

export interface ScanOptions {
  cwd: string;
  home: string;
  /** Diagnostics for malformed/unreadable files (only used with --verbose). */
  log?: (message: string) => void;
}

const MAX_RULE_BYTES = 5_000_000;
const MAX_JSON_BYTES = 50_000_000;

export function estimateTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

interface Ctx {
  cwd: string;
  home: string;
  log: (m: string) => void;
  checked: ContextScan['checked'];
}

function display(ctx: Ctx, abs: string): string {
  const rel = relative(ctx.cwd, abs);
  if (rel.length > 0 && !rel.startsWith('..') && !rel.startsWith(sep)) return rel.split(sep).join('/');
  return maskHome(abs, ctx.home);
}

async function fileSize(p: string): Promise<number | undefined> {
  try {
    const s = await stat(p);
    return s.isFile() ? s.size : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a rule file and returns only its metrics. The text never leaves this function. */
async function ruleMetrics(abs: string): Promise<{ bytes: number; lines: number; alwaysLoaded: boolean } | undefined> {
  const size = await fileSize(abs);
  if (size === undefined || size > MAX_RULE_BYTES) return undefined;
  let text: string;
  try {
    text = await readFile(abs, 'utf8');
  } catch {
    return undefined;
  }
  const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0);
  let alwaysLoaded = true;
  if (abs.endsWith('.mdc')) {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (fm?.[1] !== undefined && /^alwaysApply:\s*false\s*$/m.test(fm[1])) alwaysLoaded = false;
  }
  return { bytes: Buffer.byteLength(text, 'utf8'), lines, alwaysLoaded };
}

async function listDir(dir: string): Promise<{ name: string; isDir: boolean; isFile: boolean }[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.map((e) => ({ name: e.name, isDir: e.isDirectory(), isFile: e.isFile() }));
  } catch {
    return [];
  }
}

async function readJson(ctx: Ctx, abs: string): Promise<JsonRecord | undefined> {
  const size = await fileSize(abs);
  ctx.checked.push({ path: display(ctx, abs), found: size !== undefined });
  if (size === undefined) return undefined;
  if (size > MAX_JSON_BYTES) {
    ctx.log(`[optimize] skipped ${display(ctx, abs)} (too large)`);
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(abs, 'utf8'));
    if (isRecord(parsed)) return parsed;
  } catch {
    // fall through
  }
  ctx.log(`[optimize] skipped ${display(ctx, abs)} (malformed JSON)`);
  return undefined;
}

// ---------------------------------------------------------------------------
// Rule files
// ---------------------------------------------------------------------------

interface RuleCandidate {
  abs: string;
  scope: Scope;
  agents: AgentKey[];
}

async function ruleCandidates(ctx: Ctx): Promise<RuleCandidate[]> {
  const p = (...s: string[]) => join(ctx.cwd, ...s);
  const h = (...s: string[]) => join(ctx.home, ...s);
  const list: RuleCandidate[] = [
    { abs: p('CLAUDE.md'), scope: 'project', agents: ['claude-code'] },
    { abs: p('CLAUDE.local.md'), scope: 'project', agents: ['claude-code'] },
    { abs: p('.claude', 'CLAUDE.md'), scope: 'project', agents: ['claude-code'] },
    { abs: p('AGENTS.md'), scope: 'project', agents: ['codex', 'cursor'] },
    { abs: p('.cursorrules'), scope: 'project', agents: ['cursor'] },
    { abs: p('.github', 'copilot-instructions.md'), scope: 'project', agents: ['copilot'] },
    { abs: h('.claude', 'CLAUDE.md'), scope: 'user', agents: ['claude-code'] },
    { abs: h('.codex', 'AGENTS.md'), scope: 'user', agents: ['codex'] },
  ];
  for (const e of await listDir(p('.cursor', 'rules'))) {
    if (e.isFile && (e.name.endsWith('.md') || e.name.endsWith('.mdc'))) {
      list.push({ abs: p('.cursor', 'rules', e.name), scope: 'project', agents: ['cursor'] });
    }
  }
  return list;
}

async function scanRules(ctx: Ctx): Promise<RuleFileInfo[]> {
  const out: RuleFileInfo[] = [];
  const seen = new Set<string>();
  for (const c of await ruleCandidates(ctx)) {
    if (seen.has(c.abs)) continue; // cwd === home
    seen.add(c.abs);
    const m = await ruleMetrics(c.abs);
    ctx.checked.push({ path: display(ctx, c.abs), found: m !== undefined });
    if (!m) continue;
    out.push({ path: display(ctx, c.abs), scope: c.scope, agents: c.agents, bytes: m.bytes, lines: m.lines, tokens: estimateTokens(m.bytes), alwaysLoaded: m.alwaysLoaded });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Skills: one skill per directory containing a SKILL.md
// ---------------------------------------------------------------------------

async function findSkillDirs(root: string, maxDepth: number): Promise<string[]> {
  const found: string[] = [];
  async function visit(dir: string, depth: number): Promise<void> {
    const entries = await listDir(dir);
    if (entries.some((e) => e.isFile && e.name.toLowerCase() === 'skill.md')) {
      found.push(dir);
      return; // a skill's own subfolders are its resources, not more skills
    }
    if (depth >= maxDepth) return;
    for (const e of entries) {
      if (e.isDir && e.name !== 'node_modules' && e.name !== '.git') await visit(join(dir, e.name), depth + 1);
    }
  }
  await visit(root, 0);
  return found.sort();
}

async function scanSkills(ctx: Ctx): Promise<NamedItem[]> {
  const roots: { abs: string; scope: Scope; agent: AgentKey }[] = [
    { abs: join(ctx.cwd, '.claude', 'skills'), scope: 'project', agent: 'claude-code' },
    { abs: join(ctx.cwd, '.agents'), scope: 'project', agent: 'codex' },
    { abs: join(ctx.cwd, '.agent', 'skills'), scope: 'project', agent: 'other' },
    { abs: join(ctx.home, '.claude', 'skills'), scope: 'user', agent: 'claude-code' },
  ];
  const out: NamedItem[] = [];
  const seen = new Set<string>();
  for (const r of roots) {
    const dirs = await findSkillDirs(r.abs, 4);
    ctx.checked.push({ path: display(ctx, r.abs), found: dirs.length > 0 });
    for (const dir of dirs) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      const name = dir.split(sep).pop() ?? 'skill';
      out.push({ name, scope: r.scope, agent: r.agent, source: display(ctx, dir) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// MCP servers & plugins (names only — never env/args/headers)
// ---------------------------------------------------------------------------

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Names of enabled servers in an `mcpServers` object. Only the `disabled` flag is inspected. */
function serverNames(v: unknown): string[] {
  if (!isRecord(v)) return [];
  return Object.keys(v).filter((name) => {
    const entry = v[name];
    return !(isRecord(entry) && entry['disabled'] === true);
  });
}

function enabledPluginNames(v: unknown): string[] {
  if (!isRecord(v)) return [];
  return Object.keys(v).filter((name) => v[name] === true);
}

async function scanMcpAndPlugins(ctx: Ctx): Promise<{ mcpServers: NamedItem[]; plugins: NamedItem[] }> {
  const p = (...s: string[]) => join(ctx.cwd, ...s);
  const h = (...s: string[]) => join(ctx.home, ...s);
  const servers = new Map<string, NamedItem>(); // key: agent + name (same name in 2 configs = 1 server)
  const plugins = new Map<string, NamedItem>();
  const addServers = (names: string[], scope: Scope, agent: AgentKey, abs: string) => {
    for (const name of names) {
      const key = `${agent}\0${name}`;
      if (!servers.has(key)) servers.set(key, { name, scope, agent, source: display(ctx, abs) });
    }
  };

  // Claude Code: settings decide which .mcp.json servers are disabled, so read them first.
  const disabledMcpJson = new Set<string>();
  const settingsFiles: { abs: string; scope: Scope }[] = [
    { abs: p('.claude', 'settings.local.json'), scope: 'project' },
    { abs: p('.claude', 'settings.json'), scope: 'project' },
    { abs: h('.claude', 'settings.json'), scope: 'user' },
  ];
  const seenFiles = new Set<string>();
  for (const s of settingsFiles) {
    if (seenFiles.has(s.abs)) continue;
    seenFiles.add(s.abs);
    const json = await readJson(ctx, s.abs);
    if (!json) continue;
    for (const n of stringList(json['disabledMcpjsonServers'])) disabledMcpJson.add(n);
    addServers(serverNames(json['mcpServers']), s.scope, 'claude-code', s.abs);
    for (const name of enabledPluginNames(json['enabledPlugins'])) {
      if (!plugins.has(name)) plugins.set(name, { name, scope: s.scope, agent: 'claude-code', source: display(ctx, s.abs) });
    }
  }

  // ~/.claude.json: user-scoped servers + this project's local-scoped servers.
  const claudeJsonPath = h('.claude.json');
  const claudeJson = await readJson(ctx, claudeJsonPath);
  if (claudeJson) {
    const projects = claudeJson['projects'];
    const project = isRecord(projects) ? projects[ctx.cwd] : undefined;
    if (isRecord(project)) {
      for (const n of stringList(project['disabledMcpjsonServers'])) disabledMcpJson.add(n);
      const disabled = new Set(stringList(project['disabledMcpServers']));
      addServers(serverNames(project['mcpServers']).filter((n) => !disabled.has(n)), 'project', 'claude-code', claudeJsonPath);
    }
    addServers(serverNames(claudeJson['mcpServers']), 'user', 'claude-code', claudeJsonPath);
  }

  const mcpJsonPath = p('.mcp.json');
  const mcpJson = await readJson(ctx, mcpJsonPath);
  if (mcpJson) addServers(serverNames(mcpJson['mcpServers']).filter((n) => !disabledMcpJson.has(n)), 'project', 'claude-code', mcpJsonPath);

  // Cursor
  for (const c of [{ abs: p('.cursor', 'mcp.json'), scope: 'project' as const }, { abs: h('.cursor', 'mcp.json'), scope: 'user' as const }]) {
    if (seenFiles.has(c.abs)) continue;
    seenFiles.add(c.abs);
    const json = await readJson(ctx, c.abs);
    if (json) addServers(serverNames(json['mcpServers']), c.scope, 'cursor', c.abs);
  }

  return { mcpServers: [...servers.values()], plugins: [...plugins.values()] };
}

// ---------------------------------------------------------------------------
// Overhead
// ---------------------------------------------------------------------------

export function computeOverhead(scan: Pick<ContextScan, 'ruleFiles' | 'skills' | 'mcpServers' | 'plugins'>): AgentOverhead[] {
  const rows: AgentOverhead[] = AGENT_KEYS.map((agent) => {
    const ruleTokens = scan.ruleFiles.filter((r) => r.alwaysLoaded && r.agents.includes(agent)).reduce((s, r) => s + r.tokens, 0);
    const skills = scan.skills.filter((s) => s.agent === agent).length;
    const mcpServers = scan.mcpServers.filter((s) => s.agent === agent).length;
    const plugins = scan.plugins.filter((s) => s.agent === agent).length;
    const tokensPerTurn = ruleTokens + skills * TOKENS_PER_SKILL + mcpServers * TOKENS_PER_MCP_SERVER + plugins * TOKENS_PER_PLUGIN;
    return { agent, ruleTokens, skills, mcpServers, plugins, tokensPerTurn };
  });
  return rows.filter((r) => r.tokensPerTurn > 0).sort((a, b) => b.tokensPerTurn - a.tokensPerTurn);
}

export async function scanContext(opts: ScanOptions): Promise<ContextScan> {
  const ctx: Ctx = { cwd: opts.cwd, home: opts.home, log: opts.log ?? (() => undefined), checked: [] };
  const ruleFiles = await scanRules(ctx);
  const skills = await scanSkills(ctx);
  const { mcpServers, plugins } = await scanMcpAndPlugins(ctx);
  return { ruleFiles, skills, mcpServers, plugins, overhead: computeOverhead({ ruleFiles, skills, mcpServers, plugins }), checked: ctx.checked };
}
