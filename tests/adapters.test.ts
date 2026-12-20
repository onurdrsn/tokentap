import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { aider, parseCount } from '../src/adapters/aider.js';
import { claudeCode } from '../src/adapters/claude-code.js';
import { codex } from '../src/adapters/codex.js';
import { copilot } from '../src/adapters/copilot.js';
import { cursor } from '../src/adapters/cursor.js';
import { ADAPTERS, collect, dedupe, parseSince } from '../src/adapters/index.js';
import type { ParseOptions, UsageRecord } from '../src/types.js';
import { maskHome, maskHomeIn, projectName } from '../src/util/paths.js';

const FIXTURE_HOME = fileURLToPath(new URL('./fixtures/home', import.meta.url));
const NOWHERE = join(tmpdir(), 'tokentap-does-not-exist-' + process.pid);

function opts(over: Partial<ParseOptions> = {}): ParseOptions & { logs: string[] } {
  const logs: string[] = [];
  return { home: FIXTURE_HOME, env: {}, cwd: NOWHERE, verbose: false, log: (m) => logs.push(m), logs, ...over };
}

const tokens = (r: UsageRecord) => [r.inputTokens, r.outputTokens, r.cacheReadTokens, r.cacheWriteTokens];

describe('claude-code adapter', () => {
  it('parses usage, skips malformed/duplicate/synthetic lines', async () => {
    const records = await claudeCode.parse(opts());
    expect(records).toHaveLength(2);
    const [a, b] = records;
    expect(a).toMatchObject({ agent: 'claude-code', model: 'claude-sonnet-4-5-20250929', project: 'acme-web', sessionId: 'sess-1' });
    expect(a && tokens(a)).toEqual([100, 200, 1000, 500]);
    expect(b?.model).toBe('claude-opus-4-1-20250805');
    expect(b && tokens(b)).toEqual([10, 50, 0, 0]);
  });

  it('reports malformed lines only in verbose mode, with masked paths', async () => {
    const quiet = opts();
    await claudeCode.parse(quiet);
    expect(quiet.logs).toEqual([]);
    const loud = opts({ verbose: true });
    await claudeCode.parse(loud);
    expect(loud.logs.join('\n')).toMatch(/skipped 2 malformed line/);
    expect(loud.logs.join('\n')).not.toContain(FIXTURE_HOME);
  });

  it('honours CLAUDE_CONFIG_DIR without double counting', async () => {
    const records = await claudeCode.parse(opts({ env: { CLAUDE_CONFIG_DIR: join(FIXTURE_HOME, '.claude') } }));
    expect(records).toHaveLength(2);
  });

  it('filters by --since', async () => {
    const records = await claudeCode.parse(opts({ since: new Date('2026-12-02T00:00:00Z') }));
    expect(records.map((r) => r.timestamp)).toEqual(['2026-12-02T09:00:00.000Z']);
  });
});

describe('codex adapter', () => {
  it('reads token_count events, skips repeated totals and broken lines', async () => {
    const records = await codex.parse(opts());
    expect(records).toHaveLength(2);
    for (const r of records) expect(r).toMatchObject({ agent: 'codex', model: 'gpt-5-codex', project: 'payments-api', sessionId: 'codex-sess-1' });
    // input excludes cached tokens; cached tokens become cache reads
    expect(records.map(tokens)).toEqual([
      [600, 100, 400, 0],
      [300, 50, 200, 0],
    ]);
  });

  it('honours CODEX_HOME', async () => {
    const records = await codex.parse(opts({ home: NOWHERE, env: { CODEX_HOME: join(FIXTURE_HOME, '.codex') } }));
    expect(records).toHaveLength(2);
  });
});

describe('aider adapter', () => {
  it('parses token summary lines with k/M suffixes and reported cost', async () => {
    const records = await aider.parse(opts());
    expect(records).toHaveLength(2);
    const [a, b] = records;
    expect(a).toMatchObject({ agent: 'aider', model: 'claude-sonnet-4-5-20250929', project: '~', reportedCostUsd: 0.01 });
    expect(a && tokens(a)).toEqual([1100, 345, 1000, 0]);
    expect(b && tokens(b)).toEqual([1_200_000, 3400, 0, 0]);
    expect(b?.reportedCostUsd).toBeUndefined();
    expect(Number.isNaN(Date.parse(a?.timestamp ?? ''))).toBe(false);
  });

  it('parseCount handles suffixes and junk', () => {
    expect(parseCount('2.1k')).toBe(2100);
    expect(parseCount('1.2M')).toBe(1_200_000);
    expect(parseCount('1,234')).toBe(1234);
    expect(parseCount('abc')).toBe(0);
  });
});

describe('cursor & copilot adapters (generic JSON)', () => {
  it('extracts usage-shaped JSONL records from Cursor', async () => {
    const records = await cursor.parse(opts());
    expect(records.map((r) => [r.model, ...tokens(r)])).toEqual([
      ['gpt-4.1', 500, 100, 0, 0],
      ['claude-4-sonnet', 300, 60, 900, 0],
    ]);
  });

  it('extracts nested usage from Copilot logs and ignores config files', async () => {
    const records = await copilot.parse(opts());
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ agent: 'copilot', model: 'gpt-4o', sessionId: 'cop-1', timestamp: '2026-12-05T12:00:00.000Z' });
    expect(records[0] && tokens(records[0])).toEqual([200, 40, 100, 0]);
  });
});

describe('graceful degradation', () => {
  it.each(ADAPTERS.map((a) => [a.id, a] as const))('%s returns [] for a missing home', async (_id, adapter) => {
    const o = opts({ home: NOWHERE, env: {} });
    await expect(adapter.detect(o)).resolves.toBe(false);
    await expect(adapter.parse(o)).resolves.toEqual([]);
  });

  const tmp = mkdtempSync(join(tmpdir(), 'tokentap-garbage-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('never throws on files that are entirely garbage', async () => {
    const proj = join(tmp, '.claude', 'projects', 'x');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, 'bad.jsonl'), '\u0000\u0001garbage\n{"message":{"usage":"nope"}}\n[1,2,3]\nnull\n');
    writeFileSync(join(tmp, '.aider.chat.history.md'), '> Tokens: lots sent.\n# aider chat started at never\n');
    const result = await collect({ home: tmp, env: {}, cwd: NOWHERE, log: () => undefined });
    expect(result.records).toEqual([]);
    expect(result.errors).toEqual([]);
  });
});

describe('registry', () => {
  it('collects all agents concurrently, sorted by time', async () => {
    const result = await collect({ home: FIXTURE_HOME, env: {}, cwd: NOWHERE, log: () => undefined });
    expect(result.detected.sort()).toEqual(['aider', 'claude-code', 'codex', 'copilot', 'cursor']);
    expect(result.records).toHaveLength(9);
    const ts = result.records.map((r) => r.timestamp);
    expect([...ts].sort()).toEqual(ts);
  });

  it('filters by agent and since', async () => {
    const result = await collect({
      home: FIXTURE_HOME,
      env: {},
      cwd: NOWHERE,
      agents: ['codex', 'cursor'],
      since: new Date('2026-12-05T00:00:00Z'),
      log: () => undefined,
    });
    expect(new Set(result.records.map((r) => r.agent))).toEqual(new Set(['cursor']));
    expect(result.checkedPaths.every((c) => c.agent === 'codex' || c.agent === 'cursor')).toBe(true);
  });

  it('parseSince understands h/d/w/all and rejects junk', () => {
    const now = new Date('2026-12-20T00:00:00Z');
    expect(parseSince('24h', now)?.toISOString()).toBe('2026-12-19T00:00:00.000Z');
    expect(parseSince('7d', now)?.toISOString()).toBe('2026-12-13T00:00:00.000Z');
    expect(parseSince('2w', now)?.toISOString()).toBe('2026-12-06T00:00:00.000Z');
    expect(parseSince('all', now)).toBeUndefined();
    expect(() => parseSince('yesterday', now)).toThrow(/Invalid --since/);
  });

  it('dedupe drops exact duplicates only', () => {
    const r: UsageRecord = {
      agent: 'codex',
      model: 'gpt-5',
      project: 'p',
      timestamp: '2026-12-01T00:00:00.000Z',
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      sessionId: 's',
    };
    expect(dedupe([r, { ...r }, { ...r, outputTokens: 3 }])).toHaveLength(2);
  });
});

describe('path privacy helpers', () => {
  it('masks the home directory on path boundaries only', () => {
    expect(maskHome('/home/u/x/y.jsonl', '/home/u')).toBe('~/x/y.jsonl');
    expect(maskHome('/home/u', '/home/u')).toBe('~');
    expect(maskHome('/home/u2/x', '/home/u')).toBe('/home/u2/x');
    expect(maskHomeIn('skipped 2 in /home/u/a.jsonl and /home/u', '/home/u')).toBe('skipped 2 in ~/a.jsonl and ~');
    expect(maskHomeIn('see /home/u2/a', '/home/u')).toBe('see /home/u2/a');
  });

  it('projectName keeps only the basename', () => {
    expect(projectName('/home/u/work/secret-client/app')).toBe('app');
    expect(projectName('C:\\Users\\u\\proj\\')).toBe('proj');
    expect(projectName(undefined)).toBe('unknown');
  });
});
