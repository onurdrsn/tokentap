import type { PricingRate, UsageRecord } from './types.js';

/**
 * Public list prices in USD per 1M tokens. Keys are *normalized* model ids
 * (see `normalizeModel`). To add a model, add one line here.
 * cacheRead/cacheWrite default to the input rate when omitted.
 */
export const PRICING: Readonly<Record<string, PricingRate>> = {
  // Anthropic (source: platform.claude.com/docs/en/about-claude/pricing; cacheWrite = 5-minute write rate)
  'claude-fable-5-2': { inputPer1M: 8, outputPer1M: 40, cacheReadPer1M: 0.2, cacheWritePer1M: 10 },
  'claude-mythos-5-2': { inputPer1M: 8, outputPer1M: 40, cacheReadPer1M: 0.2, cacheWritePer1M: 10 },
  'claude-fable-5-1': { inputPer1M: 10, outputPer1M: 50, cacheReadPer1M: 0.25, cacheWritePer1M: 12.5 },
  'claude-mythos-5-1': { inputPer1M: 10, outputPer1M: 50, cacheReadPer1M: 0.25, cacheWritePer1M: 12.5 },
  'claude-fable-5': { inputPer1M: 10, outputPer1M: 50, cacheReadPer1M: 1, cacheWritePer1M: 12.5 },
  'claude-mythos-5': { inputPer1M: 10, outputPer1M: 50, cacheReadPer1M: 1, cacheWritePer1M: 12.5 },
  'claude-opus-5-5': { inputPer1M: 4, outputPer1M: 20, cacheReadPer1M: 0.2, cacheWritePer1M: 5 },
  'claude-opus-5': { inputPer1M: 5, outputPer1M: 25, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 },
  'claude-opus-4-8': { inputPer1M: 5, outputPer1M: 25, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 },
  'claude-opus-4-7': { inputPer1M: 5, outputPer1M: 25, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 },
  'claude-opus-4-6': { inputPer1M: 5, outputPer1M: 25, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 },
  'claude-opus-4-5': { inputPer1M: 5, outputPer1M: 25, cacheReadPer1M: 0.5, cacheWritePer1M: 6.25 },
  'claude-opus-4-1': { inputPer1M: 15, outputPer1M: 75, cacheReadPer1M: 1.5, cacheWritePer1M: 18.75 },
  'claude-opus-4': { inputPer1M: 15, outputPer1M: 75, cacheReadPer1M: 1.5, cacheWritePer1M: 18.75 },
  'claude-opus-3': { inputPer1M: 15, outputPer1M: 75, cacheReadPer1M: 1.5, cacheWritePer1M: 18.75 },
  'claude-sonnet-5-5': { inputPer1M: 2, outputPer1M: 10, cacheReadPer1M: 0.1, cacheWritePer1M: 2.5 },
  'claude-sonnet-5': { inputPer1M: 2, outputPer1M: 10, cacheReadPer1M: 0.2, cacheWritePer1M: 2.5 },
  'claude-sonnet-4-6': { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 },
  'claude-sonnet-4-5': { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 },
  'claude-sonnet-4': { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 },
  'claude-sonnet-3-7': { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 },
  'claude-sonnet-3-5': { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.3, cacheWritePer1M: 3.75 },
  // Haiku 5.5: rate for prompts <=100k tokens; see LONG_PROMPT_RATES for larger prompts.
  'claude-haiku-5-5': { inputPer1M: 0.1, outputPer1M: 0.5, cacheReadPer1M: 0.01, cacheWritePer1M: 0.125 },
  'claude-haiku-4-5': { inputPer1M: 1, outputPer1M: 5, cacheReadPer1M: 0.1, cacheWritePer1M: 1.25 },
  'claude-haiku-3-5': { inputPer1M: 0.8, outputPer1M: 4, cacheReadPer1M: 0.08, cacheWritePer1M: 1 },
  'claude-haiku-3': { inputPer1M: 0.25, outputPer1M: 1.25, cacheReadPer1M: 0.03, cacheWritePer1M: 0.3 },
  // OpenAI
  'gpt-5': { inputPer1M: 1.25, outputPer1M: 10, cacheReadPer1M: 0.125 },
  'gpt-5-mini': { inputPer1M: 0.25, outputPer1M: 2, cacheReadPer1M: 0.025 },
  'gpt-5-nano': { inputPer1M: 0.05, outputPer1M: 0.4, cacheReadPer1M: 0.005 },
  'gpt-4-1': { inputPer1M: 2, outputPer1M: 8, cacheReadPer1M: 0.5 },
  'gpt-4-1-mini': { inputPer1M: 0.4, outputPer1M: 1.6, cacheReadPer1M: 0.1 },
  'gpt-4-1-nano': { inputPer1M: 0.1, outputPer1M: 0.4, cacheReadPer1M: 0.025 },
  'gpt-4o': { inputPer1M: 2.5, outputPer1M: 10, cacheReadPer1M: 1.25 },
  'gpt-4o-mini': { inputPer1M: 0.15, outputPer1M: 0.6, cacheReadPer1M: 0.075 },
  o3: { inputPer1M: 2, outputPer1M: 8, cacheReadPer1M: 0.5 },
  'o3-mini': { inputPer1M: 1.1, outputPer1M: 4.4, cacheReadPer1M: 0.55 },
  'o4-mini': { inputPer1M: 1.1, outputPer1M: 4.4, cacheReadPer1M: 0.275 },
  'codex-mini': { inputPer1M: 1.5, outputPer1M: 6, cacheReadPer1M: 0.375 },
  // Google
  'gemini-2-5-pro': { inputPer1M: 1.25, outputPer1M: 10, cacheReadPer1M: 0.31 },
  'gemini-2-5-flash': { inputPer1M: 0.3, outputPer1M: 2.5, cacheReadPer1M: 0.075 },
  'gemini-2-0-flash': { inputPer1M: 0.1, outputPer1M: 0.4, cacheReadPer1M: 0.025 },
  // DeepSeek
  'deepseek-v3': { inputPer1M: 0.27, outputPer1M: 1.1, cacheReadPer1M: 0.07 },
  'deepseek-r1': { inputPer1M: 0.55, outputPer1M: 2.19, cacheReadPer1M: 0.14 },
};

/**
 * Models whose price depends on the prompt length of each request
 * (input + cache read + cache write tokens). Above `thresholdTokens`, `rate` applies.
 */
export const LONG_PROMPT_RATES: Readonly<Record<string, { thresholdTokens: number; rate: PricingRate }>> = {
  'claude-haiku-5-5': {
    thresholdTokens: 100_000,
    rate: { inputPer1M: 0.5, outputPer1M: 2.5, cacheReadPer1M: 0.05, cacheWritePer1M: 0.625 },
  },
};

/** Alternative public names that map onto a pricing key. */
const ALIASES: Readonly<Record<string, string>> = {
  'deepseek-chat': 'deepseek-v3',
  'deepseek-reasoner': 'deepseek-r1',
};

const PROVIDER_PREFIX = /^(?:[a-z0-9-]+\/)+|^(?:us|eu|apac|global)\.(?:anthropic\.)?|^anthropic\./;

/** Lowercase, drop provider prefixes, date/version suffixes, and unify separators. */
export function normalizeModel(model: string): string {
  let m = model.trim().toLowerCase();
  m = m.replace(/\[[^\]]*\]/g, ''); // e.g. "[1m]"
  m = m.replace(PROVIDER_PREFIX, '');
  m = m.replace(/[:@]/g, '-');
  m = m.replace(/-v\d+(-\d+)?$/, ''); // bedrock "-v1:0"
  m = m.replace(/-(?:latest|preview|exp)$/, '');
  m = m.replace(/-\d{8}$/, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
  m = m.replace(/(\d)\.(\d)/g, '$1-$2').replace(/[._\s]+/g, '-');
  m = m.replace(/-(?:thinking|high|medium|low|max|fast)$/, '');
  m = m.replace(/-+/g, '-').replace(/^-|-$/g, '');

  // Canonicalize Claude naming: "claude-3-5-sonnet" / "claude-4.5-sonnet" -> "claude-sonnet-3-5" / "claude-sonnet-4-5"
  const family = /\b(opus|sonnet|haiku|fable|mythos)\b/.exec(m.replace(/-/g, ' '));
  if (m.startsWith('claude') && family?.[1]) {
    const versions = m
      .replace('claude', '')
      .replace(family[1], '')
      .split('-')
      .filter((t) => /^\d{1,2}$/.test(t));
    m = ['claude', family[1], ...versions].join('-');
  }
  return ALIASES[m] ?? m;
}

const KEYS_LONGEST_FIRST = Object.keys(PRICING).sort((a, b) => b.length - a.length);

/** Resolve a pricing rate for a (possibly versioned/decorated) model id. Returns `null` if unknown. */
export function resolveRate(model: string): { key: string; rate: PricingRate } | null {
  const n = normalizeModel(model);
  const exact = PRICING[n];
  if (exact) return { key: n, rate: exact };
  // Longest prefix on a token boundary: "gpt-5-codex" -> "gpt-5", "gemini-2-5-pro-preview-05-06" -> "gemini-2-5-pro"
  for (const key of KEYS_LONGEST_FIRST) {
    const rate = PRICING[key];
    if (rate && n.startsWith(key + '-')) return { key, rate };
  }
  // Fuzzy: key appears as a token-bounded substring ("my-proxy-gpt-4o-mini")
  for (const key of KEYS_LONGEST_FIRST) {
    const rate = PRICING[key];
    if (rate && `-${n}-`.includes(`-${key}-`)) return { key, rate };
  }
  return null;
}

export interface CostEstimate {
  totalUsd: number;
  cacheSavedUsd: number;
  /** True when no pricing rate (nor an agent-reported cost) was available. */
  unpriced: boolean;
}

const PER = 1_000_000;

export function estimateCostUsd(record: UsageRecord): CostEstimate {
  const resolved = resolveRate(record.model);
  if (!resolved) {
    if (record.reportedCostUsd !== undefined) {
      return { totalUsd: record.reportedCostUsd, cacheSavedUsd: 0, unpriced: false };
    }
    return { totalUsd: 0, cacheSavedUsd: 0, unpriced: true };
  }
  const promptTokens = record.inputTokens + record.cacheReadTokens + record.cacheWriteTokens;
  const long = LONG_PROMPT_RATES[resolved.key];
  const rate = long && promptTokens > long.thresholdTokens ? long.rate : resolved.rate;
  const cacheRead = rate.cacheReadPer1M ?? rate.inputPer1M;
  const cacheWrite = rate.cacheWritePer1M ?? rate.inputPer1M;
  const totalUsd =
    (record.inputTokens * rate.inputPer1M +
      record.outputTokens * rate.outputPer1M +
      record.cacheReadTokens * cacheRead +
      record.cacheWriteTokens * cacheWrite) /
    PER;
  const cacheSavedUsd = (record.cacheReadTokens * Math.max(0, rate.inputPer1M - cacheRead)) / PER;
  return { totalUsd, cacheSavedUsd, unpriced: false };
}
