import type { AgentId, UsageRecord } from './types.js';

export const DEMO_FOOTER = 'Run "npx @onurdrsn/tokentap" to scan your own machine.';

/** Small deterministic PRNG (mulberry32) so the demo looks identical on every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface AgentProfile {
  agent: AgentId;
  models: readonly { model: string; weight: number }[];
  sessionsPerDay: readonly [number, number];
  requestsPerSession: readonly [number, number];
  inputRange: readonly [number, number];
  outputRange: readonly [number, number];
  cacheReadRange: readonly [number, number];
  cacheWriteRange: readonly [number, number];
}

const PROFILES: readonly AgentProfile[] = [
  {
    agent: 'claude-code',
    models: [
      { model: 'claude-sonnet-4-5-20250929', weight: 0.7 },
      { model: 'claude-opus-4-1-20250805', weight: 0.15 },
      { model: 'claude-haiku-4-5-20251001', weight: 0.15 },
    ],
    sessionsPerDay: [2, 4],
    requestsPerSession: [12, 40],
    inputRange: [20, 2_000],
    outputRange: [150, 2_500],
    cacheReadRange: [15_000, 90_000],
    cacheWriteRange: [500, 8_000],
  },
  {
    agent: 'cursor',
    models: [
      { model: 'claude-4-sonnet', weight: 0.5 },
      { model: 'gpt-4.1', weight: 0.35 },
      { model: 'gemini-2.5-pro', weight: 0.15 },
    ],
    sessionsPerDay: [1, 3],
    requestsPerSession: [6, 25],
    inputRange: [2_000, 18_000],
    outputRange: [100, 1_500],
    cacheReadRange: [0, 12_000],
    cacheWriteRange: [0, 0],
  },
  {
    agent: 'codex',
    models: [
      { model: 'gpt-5-codex', weight: 0.75 },
      { model: 'o4-mini', weight: 0.25 },
    ],
    sessionsPerDay: [0, 2],
    requestsPerSession: [8, 30],
    inputRange: [1_000, 9_000],
    outputRange: [200, 3_000],
    cacheReadRange: [5_000, 40_000],
    cacheWriteRange: [0, 0],
  },
];

const PROJECTS: readonly { name: string; weight: number }[] = [
  { name: 'acme-web', weight: 0.5 },
  { name: 'payments-api', weight: 0.3 },
  { name: 'ml-pipeline', weight: 0.2 },
];

function pick<T extends { weight: number }>(items: readonly T[], r: number): T {
  let acc = 0;
  for (const item of items) {
    acc += item.weight;
    if (r < acc) return item;
  }
  const last = items[items.length - 1];
  if (!last) throw new Error('pick() on empty list');
  return last;
}

/**
 * Realistic synthetic 7-day dataset (Claude Code + Cursor + Codex across 3 projects).
 * Deterministic for a given seed; timestamps end shortly before `now`.
 */
export function generateDemoRecords(now: Date = new Date(), seed = 42): UsageRecord[] {
  const rand = mulberry32(seed);
  const int = (range: readonly [number, number]) => Math.floor(range[0] + rand() * (range[1] - range[0] + 1));
  const records: UsageRecord[] = [];
  const nowMs = now.getTime();
  let sessionCounter = 0;

  for (let day = 6; day >= 0; day--) {
    for (const profile of PROFILES) {
      const sessions = int(profile.sessionsPerDay);
      for (let s = 0; s < sessions; s++) {
        sessionCounter++;
        const project = pick(PROJECTS, rand()).name;
        const sessionModel = pick(profile.models, rand()).model;
        const sessionId = `${Math.floor(rand() * 0xffffffff).toString(16).padStart(8, '0')}-demo-${sessionCounter}`;
        // Session starts 1..20h into the day window, counted back from `now`.
        let t = nowMs - day * 86_400_000 - (1 + rand() * 19) * 3_600_000;
        const requests = int(profile.requestsPerSession);
        for (let i = 0; i < requests; i++) {
          if (t >= nowMs) break;
          // Occasionally a different model within the same session (e.g. a cheap helper call).
          const model = rand() < 0.1 ? pick(profile.models, rand()).model : sessionModel;
          records.push({
            agent: profile.agent,
            model,
            project,
            timestamp: new Date(t).toISOString(),
            inputTokens: int(profile.inputRange),
            outputTokens: int(profile.outputRange),
            cacheReadTokens: int(profile.cacheReadRange),
            cacheWriteTokens: int(profile.cacheWriteRange),
            sessionId,
          });
          t += (20 + rand() * 160) * 1_000;
        }
      }
    }
  }
  records.push(...wasteSessions(now, seed));
  records.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return records;
}

/**
 * Two deliberately wasteful sessions so `tokentap demo --audit` has something to find:
 * a stuck Opus loop (growing prompt, tiny output) and a Sonnet session whose cache never hits.
 * Uses its own PRNG stream so the rest of the demo stays identical across versions.
 */
function wasteSessions(now: Date, seed: number): UsageRecord[] {
  const rand = mulberry32(seed + 1);
  const nowMs = now.getTime();
  const out: UsageRecord[] = [];

  let t = nowMs - 30 * 3_600_000;
  let prompt = 28_000;
  for (let i = 0; i < 9; i++) {
    out.push({
      agent: 'claude-code',
      model: 'claude-opus-4-1-20250805',
      project: 'payments-api',
      timestamp: new Date(t).toISOString(),
      inputTokens: 40 + Math.floor(rand() * 60),
      outputTokens: 30 + Math.floor(rand() * 120),
      cacheReadTokens: prompt,
      cacheWriteTokens: 2_000 + Math.floor(rand() * 4_000),
      sessionId: 'f00d1e55-demo-loop',
    });
    prompt = Math.round(prompt * (1.15 + rand() * 0.1));
    t += (15 + rand() * 30) * 1_000;
  }

  t = nowMs - 54 * 3_600_000;
  for (let i = 0; i < 14; i++) {
    out.push({
      agent: 'claude-code',
      model: 'claude-sonnet-4-5-20250929',
      project: 'ml-pipeline',
      timestamp: new Date(t).toISOString(),
      inputTokens: 25_000 + Math.floor(rand() * 20_000),
      outputTokens: 400 + Math.floor(rand() * 1_500),
      cacheReadTokens: Math.floor(rand() * 3_000),
      cacheWriteTokens: 0,
      sessionId: 'c0ld0ca7-demo-nocache',
    });
    t += (40 + rand() * 120) * 1_000;
  }
  return out;
}
