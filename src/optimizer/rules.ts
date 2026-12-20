import { PRICING } from '../pricing.js';
import { TOKENS_PER_MCP_SERVER, TOKENS_PER_PLUGIN, TOKENS_PER_SKILL, type AgentOverhead, type ContextScan, type NamedItem, type RuleFileInfo } from './scanner.js';
import type { Language, StackInfo } from './stack.js';

export type Severity = 'high' | 'medium' | 'low';
export type FindingCategory = 'waste' | 'save';

export interface Finding {
  id: string;
  severity: Severity;
  /** `waste` = remove / disable; `save` = add / enable. */
  category: FindingCategory;
  title: string;
  detail: string;
  estimatedTokensSavedPerTurn: number;
  /** Exact lines to add to a file (ignore recommendations). */
  addLines?: string[];
  /** Names of the skills / MCP servers / plugins involved. */
  items?: string[];
}

export interface OptimizeReport {
  demo: boolean;
  project: string;
  stack: StackInfo;
  scan: ContextScan;
  findings: Finding[];
  /** Context Health Score, 0–100. */
  score: number;
  /** Agent with the heaviest always-loaded context (the headline numbers). */
  heaviest: AgentOverhead | null;
  overheadTokensPerTurn: number;
  savedTokensPerTurn: number;
  pricing: { model: string; inputPer1M: number; turnsPerDay: number; daysPerMonth: number };
  monthlyOverheadUsd: number;
  monthlySavingsUsd: number;
}

// Thresholds
export const RULE_MAX_LINES = 150;
export const RULE_MAX_TOKENS = 1_500;
export const MAX_SKILLS = 15;
export const MAX_MCP_SERVERS = 4;
export const LARGE_REPO_FILES = 30;
export const CONCISE_RULE_LINES = 60;

/** Assumed model for USD impact: Sonnet input price, no cache discount (an upper bound). */
export const ASSUMED_MODEL = 'claude-sonnet-5-5';
export const TURNS_PER_DAY = 50;
export const DAYS_PER_MONTH = 30;

const SEVERITY_PENALTY: Readonly<Record<Severity, number>> = { high: 15, medium: 8, low: 3 };
const SEVERITY_ORDER: Readonly<Record<Severity, number>> = { high: 0, medium: 1, low: 2 };

/** Capabilities that are dead weight in a backend / CLI-only repo. */
export const FRONTEND_ONLY_KEYWORDS = [
  'browser', 'chrome', 'playwright', 'puppeteer', 'figma', 'frontend', 'pdf', 'docx', 'xlsx', 'pptx', 'ios', 'android', 'calendar', 'gmail',
] as const;
/** Capabilities that are dead weight in a repo without a database. */
export const DATABASE_KEYWORDS = ['postgres', 'postgresql', 'supabase', 'prisma', 'mongodb', 'mysql', 'neon'] as const;

const LSP_PLUGIN: Readonly<Record<Exclude<Language, 'javascript'>, string>> = {
  typescript: 'typescript-lsp',
  python: 'pyright-lsp',
  go: 'gopls-lsp',
  rust: 'rust-analyzer-lsp',
};
const LSP_HINT = /(?:^|[^a-z])(lsp|pyright|gopls|rust-analyzer|serena)(?:[^a-z]|$)/i;
const INDEX_HINT = /(?:^|[^a-z])(graphify|code-?graph|serena|codebase-index|repomix)(?:[^a-z]|$)/i;

function tokensOf(name: string): string[] {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 0);
}

/** Keyword from `keywords` that appears as a whole token in `name`, if any. */
export function matchKeyword(name: string, keywords: readonly string[]): string | undefined {
  const toks = tokensOf(name);
  return keywords.find((k) => toks.includes(k));
}

const fmt = (n: number) => n.toLocaleString('en-US');

function oversizedRule(r: RuleFileInfo): Finding | null {
  if (!r.alwaysLoaded || (r.lines <= RULE_MAX_LINES && r.tokens <= RULE_MAX_TOKENS)) return null;
  const target = Math.min(RULE_MAX_TOKENS, r.lines > 0 ? Math.round((r.tokens * RULE_MAX_LINES) / r.lines) : r.tokens);
  const saved = Math.max(0, r.tokens - target);
  const severe = r.lines > RULE_MAX_LINES * 2 || r.tokens > RULE_MAX_TOKENS * 2;
  return {
    id: `oversized-rule:${r.path}`,
    severity: severe ? 'high' : 'medium',
    category: 'waste',
    title: `Trim ${r.path} (${fmt(r.lines)} lines, ~${fmt(r.tokens)} tokens)`,
    detail:
      `Loaded into every turn. Keep it under ${RULE_MAX_LINES} lines / ${fmt(RULE_MAX_TOKENS)} tokens: move reference material into ` +
      'skills or docs the agent opens on demand, and drop rules the linter or tests already enforce.',
    estimatedTokensSavedPerTurn: saved,
  };
}

/** `alreadyFlagged`: how many of `names` the stack-mismatch finding already counts (avoids double-counting savings). */
function countFinding(kind: 'skills' | 'mcp', o: AgentOverhead, names: string[], alreadyFlagged: number): Finding | null {
  const count = kind === 'skills' ? o.skills : o.mcpServers;
  const max = kind === 'skills' ? MAX_SKILLS : MAX_MCP_SERVERS;
  if (count <= max) return null;
  const per = kind === 'skills' ? TOKENS_PER_SKILL : TOKENS_PER_MCP_SERVER;
  const overlap = alreadyFlagged > 0 ? ` Savings exclude the ${alreadyFlagged} already flagged as stack-mismatched.` : '';
  return {
    id: `${kind}-count:${o.agent}`,
    severity: count > max * 2 ? 'high' : 'medium',
    category: 'waste',
    title: kind === 'skills' ? `${count} active skills for ${o.agent} (limit ${max})` : `${count} enabled MCP servers for ${o.agent} (limit ${max})`,
    detail:
      kind === 'skills'
        ? `Every skill's description is sent on every turn (~${per} tokens each). Uninstall or move rarely used skills out of the skills folders.${overlap}`
        : `Every enabled MCP server ships its tool schemas on every turn (~${per} tokens each). Disable servers this project does not use.${overlap}`,
    estimatedTokensSavedPerTurn: Math.max(0, count - alreadyFlagged - max) * per,
    items: names,
  };
}

function mismatchFinding(stack: StackInfo, scan: ContextScan): Finding | null {
  const backendOnly = !stack.hasFrontend && (stack.languages.length > 0 || stack.isCliOnly);
  const matches: { item: NamedItem; per: number; keyword: string }[] = [];
  const check = (items: NamedItem[], per: number) => {
    for (const item of items) {
      const kw =
        (backendOnly ? matchKeyword(item.name, FRONTEND_ONLY_KEYWORDS) : undefined) ??
        (!stack.hasDatabase && stack.languages.length > 0 ? matchKeyword(item.name, DATABASE_KEYWORDS) : undefined);
      if (kw) matches.push({ item, per, keyword: kw });
    }
  };
  check(scan.skills, TOKENS_PER_SKILL);
  check(scan.mcpServers, TOKENS_PER_MCP_SERVER);
  check(scan.plugins, TOKENS_PER_PLUGIN);
  if (matches.length === 0) return null;
  const saved = matches.reduce((s, m) => s + m.per, 0);
  const kind = stack.isCliOnly ? 'CLI-only' : backendOnly ? 'backend' : 'database-free';
  return {
    id: 'stack-mismatch',
    severity: matches.some((m) => m.per === TOKENS_PER_MCP_SERVER) || matches.length >= 5 ? 'high' : 'medium',
    category: 'waste',
    title: `${matches.length === 1 ? "1 skill/MCP doesn't" : `${matches.length} skills/MCPs don't`} match this ${kind} repo`,
    detail: `Disable them for this project (or move them to a project that needs them): ${matches.map((m) => m.item.name).join(', ')}.`,
    estimatedTokensSavedPerTurn: saved,
    items: matches.map((m) => m.item.name),
  };
}

function ignoreFindings(stack: StackInfo): Finding[] {
  if (stack.heavyPaths.length === 0) return [];
  const out: Finding[] = [];
  for (const ig of stack.ignore) {
    if (ig.file === '.cursorignore' && !stack.usesCursor) continue;
    if (ig.missing.length === 0) continue;
    const severe = !ig.present && ig.missing.includes('node_modules/');
    out.push({
      id: `ignore:${ig.file}`,
      severity: severe ? 'high' : 'medium',
      category: 'save',
      title: ig.present ? `Extend ${ig.file} (${ig.missing.length} heavy path${ig.missing.length === 1 ? '' : 's'} not excluded)` : `Add a ${ig.file}`,
      detail: `Keeps dependencies, build output and lockfiles out of searches and file reads. Add these lines to ${ig.file}:`,
      estimatedTokensSavedPerTurn: 0,
      addLines: ig.missing,
    });
  }
  return out;
}

function lspFinding(stack: StackInfo, scan: ContextScan): Finding | null {
  const langs = stack.languages.filter((l): l is Exclude<Language, 'javascript'> => l !== 'javascript');
  if (langs.length === 0) return null;
  const names = [...scan.plugins, ...scan.mcpServers, ...scan.skills].map((i) => i.name);
  if (names.some((n) => LSP_HINT.test(n))) return null;
  const plugins = langs.map((l) => LSP_PLUGIN[l]);
  return {
    id: 'lsp',
    severity: 'low',
    category: 'save',
    title: `Enable a language server plugin (${plugins.join(', ')})`,
    detail:
      'With an LSP the agent can jump to definitions, find references and see type errors directly instead of re-reading whole files. ' +
      `In Claude Code: /plugin install ${plugins[0] ?? 'typescript-lsp'}.`,
    estimatedTokensSavedPerTurn: 0,
    items: plugins,
  };
}

function largeRepoFinding(stack: StackInfo, scan: ContextScan, flagged: ReadonlySet<string>): Finding | null {
  if (stack.sourceFiles <= LARGE_REPO_FILES) return null;
  const indexed = stack.hasCodeIndex || [...scan.skills, ...scan.plugins, ...scan.mcpServers].some((i) => INDEX_HINT.test(i.name));
  const rule = scan.ruleFiles.find((r) => r.scope === 'project' && r.alwaysLoaded && r.lines > CONCISE_RULE_LINES && /CLAUDE\.md$|AGENTS\.md$/.test(r.path));
  if (indexed && !rule) return null;
  // Savings only when the file isn't already counted by the oversized-rule finding.
  const saved = rule && !flagged.has(rule.path) ? Math.round(rule.tokens * (1 - CONCISE_RULE_LINES / rule.lines)) : 0;
  const parts: string[] = [];
  if (!indexed) parts.push('use a code-graph indexer so the agent can look up structure instead of reading files');
  if (rule) parts.push(`keep ${rule.path} under ${CONCISE_RULE_LINES} lines (now ${rule.lines})`);
  return {
    id: 'large-repo',
    severity: 'low',
    category: 'save',
    title: `Large repo (${stack.sourceFiles >= 5_000 ? '5,000+' : fmt(stack.sourceFiles)} source files)`,
    detail: parts.join('; ').replace(/^./, (c) => c.toUpperCase()) + '.',
    estimatedTokensSavedPerTurn: saved,
  };
}

export function healthScore(findings: readonly Finding[]): number {
  const penalty = findings.reduce((s, f) => s + SEVERITY_PENALTY[f.severity], 0);
  return Math.max(0, Math.min(100, 100 - penalty));
}

export function monthlyUsd(tokensPerTurn: number, inputPer1M: number): number {
  return (tokensPerTurn * TURNS_PER_DAY * DAYS_PER_MONTH * inputPer1M) / 1_000_000;
}

export function buildOptimizeReport(stack: StackInfo, scan: ContextScan, opts: { demo?: boolean } = {}): OptimizeReport {
  const findings: Finding[] = [];
  for (const r of scan.ruleFiles) {
    const f = oversizedRule(r);
    if (f) findings.push(f);
  }
  const flaggedRules = new Set(findings.map((f) => f.id.replace(/^oversized-rule:/, '')));
  const mismatch = mismatchFinding(stack, scan);
  if (mismatch) findings.push(mismatch);
  const mismatched = new Set(mismatch?.items ?? []);
  for (const o of scan.overhead) {
    for (const kind of ['skills', 'mcp'] as const) {
      const names = (kind === 'skills' ? scan.skills : scan.mcpServers).filter((i) => i.agent === o.agent).map((i) => i.name);
      const f = countFinding(kind, o, names, names.filter((n) => mismatched.has(n)).length);
      if (f) findings.push(f);
    }
  }
  findings.push(...ignoreFindings(stack));
  const lsp = lspFinding(stack, scan);
  if (lsp) findings.push(lsp);
  const large = largeRepoFinding(stack, scan, flaggedRules);
  if (large) findings.push(large);

  findings.sort(
    (a, b) =>
      (a.category === b.category ? 0 : a.category === 'waste' ? -1 : 1) ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      b.estimatedTokensSavedPerTurn - a.estimatedTokensSavedPerTurn,
  );

  const heaviest = scan.overhead[0] ?? null;
  const overheadTokensPerTurn = heaviest?.tokensPerTurn ?? 0;
  const allOverhead = scan.overhead.reduce((s, o) => s + o.tokensPerTurn, 0);
  // Skill/MCP findings can overlap (e.g. a mismatched skill also counts toward the skill limit): cap at what is loaded.
  const savedTokensPerTurn = Math.min(allOverhead, findings.reduce((s, f) => s + f.estimatedTokensSavedPerTurn, 0));
  const inputPer1M = PRICING[ASSUMED_MODEL]?.inputPer1M ?? 0;

  return {
    demo: opts.demo ?? false,
    project: stack.project,
    stack,
    scan,
    findings,
    score: healthScore(findings),
    heaviest,
    overheadTokensPerTurn,
    savedTokensPerTurn,
    pricing: { model: ASSUMED_MODEL, inputPer1M, turnsPerDay: TURNS_PER_DAY, daysPerMonth: DAYS_PER_MONTH },
    monthlyOverheadUsd: monthlyUsd(overheadTokensPerTurn, inputPer1M),
    monthlySavingsUsd: monthlyUsd(savedTokensPerTurn, inputPer1M),
  };
}
