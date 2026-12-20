import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkBudget, computeLiveStats, evaluateBudget, renderTicker, runWatch, startOfLocalDay, type BudgetScope } from '../src/watch.js';
import { rec } from './helpers/records.js';

describe('budget threshold logic', () => {
  it('checkBudget flags scopes strictly over the threshold', () => {
    expect(checkBudget({ dailyUsd: 4.99, sessionUsd: 1 }, 5)).toEqual([]);
    expect(checkBudget({ dailyUsd: 5, sessionUsd: 1 }, 5)).toEqual([]);
    expect(checkBudget({ dailyUsd: 5.01, sessionUsd: 1 }, 5)).toEqual(['daily']);
    expect(checkBudget({ dailyUsd: 9, sessionUsd: 6 }, 5)).toEqual(['daily', 'session']);
    expect(checkBudget({ dailyUsd: 100, sessionUsd: 100 }, undefined)).toEqual([]);
    expect(checkBudget({ dailyUsd: 100, sessionUsd: 100 }, 0)).toEqual([]);
  });

  it('rings the bell once per crossing, not on every redraw', () => {
    const prev = new Set<BudgetScope>();
    const first = evaluateBudget(prev, { dailyUsd: 6, sessionUsd: 1 }, 5);
    expect(first).toEqual({ over: ['daily'], newlyOver: ['daily'], bell: true });
    const again = evaluateBudget(new Set(first.over), { dailyUsd: 7, sessionUsd: 1 }, 5);
    expect(again.bell).toBe(false);
    const session = evaluateBudget(new Set(again.over), { dailyUsd: 12, sessionUsd: 6 }, 5);
    expect(session).toEqual({ over: ['daily', 'session'], newlyOver: ['session'], bell: true });
    // A new, cheap session drops back under; crossing again re-alerts.
    const reset = evaluateBudget(new Set(session.over), { dailyUsd: 12, sessionUsd: 0.1 }, 5);
    expect(reset.over).toEqual(['daily']);
    expect(evaluateBudget(new Set(reset.over), { dailyUsd: 13, sessionUsd: 5.5 }, 5).newlyOver).toEqual(['session']);
  });
});

describe('live stats + ticker', () => {
  const now = new Date(2026, 11, 20, 15, 0, 0); // local time
  const iso = (h: number, m = 0) => new Date(2026, 11, 20, h, m).toISOString();
  const records = [
    rec({ timestamp: new Date(2026, 11, 19, 23, 0).toISOString(), sessionId: 'old', inputTokens: 1_000_000 }), // yesterday: ignored
    rec({ timestamp: iso(9), sessionId: 'a', inputTokens: 1_000_000 }), // $3
    rec({ timestamp: iso(14, 30), sessionId: 'b', inputTokens: 500_000, cacheReadTokens: 1_000_000 }), // $1.5 + $0.3, saved $2.7
    rec({ timestamp: iso(14, 45), sessionId: 'b', outputTokens: 100_000 }), // $1.5
  ];

  it('computes today-only totals, latest session and burn rate', () => {
    const s = computeLiveStats(records, now);
    expect(s.dailyUsd).toBeCloseTo(6.3, 10);
    expect(s.dailyCacheSavedUsd).toBeCloseTo(2.7, 10);
    expect(s.requests).toBe(3);
    expect(s.session).toMatchObject({ id: 'b', costUsd: expect.closeTo(3.3, 10) as number });
    expect(s.burnUsdPerHour).toBeCloseTo(3.3, 10); // b's turns fall within the last hour
    expect(startOfLocalDay(now).getHours()).toBe(0);
  });

  it('shows a banner only when over budget', () => {
    const s = computeLiveStats(records, now);
    const calm = renderTicker(s, 10, [], false, now);
    expect(calm).not.toContain('BUDGET EXCEEDED');
    expect(calm).toContain('Today');
    expect(calm).toContain('$6.30');
    expect(calm).toContain('63% used');
    const alarm = renderTicker(s, 5, checkBudget({ dailyUsd: s.dailyUsd, sessionUsd: s.session?.costUsd ?? 0 }, 5), true, now);
    expect(alarm).toContain('BUDGET EXCEEDED: daily spend $6.30 > $5.00');
    expect(alarm).toContain('\x1b[41m');
  });
});

describe('runWatch (real fs.watch on a temp home)', () => {
  const home = mkdtempSync(join(tmpdir(), 'tokentap-watch-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const line = (id: string, output: number) =>
    JSON.stringify({
      timestamp: new Date().toISOString(),
      sessionId: 's1',
      cwd: '/work/demo-app',
      requestId: id,
      message: { id, model: 'claude-sonnet-4-5', usage: { input_tokens: 0, output_tokens: output } },
    }) + '\n';

  it('reports "nothing to watch" and exits when no agent dirs exist', async () => {
    const out: string[] = [];
    const code = await runWatch({ stdout: (s) => out.push(s), stderr: () => {}, home, env: {}, cwd: home, verbose: false, color: false, isTTY: false, handleSignals: false });
    expect(code).toBe(0);
    expect(out.join('')).toContain('No AI coding agent log directories found');
  });

  it('picks up appended log lines, alerts over budget with a bell, and stops on abort', async () => {
    const dir = join(home, '.claude', 'projects', '-work-demo-app');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 's1.jsonl');
    writeFileSync(file, line('m1', 100_000)); // $1.50

    const out: string[] = [];
    const ac = new AbortController();
    const done = runWatch({
      stdout: (s) => out.push(s),
      stderr: () => {},
      home,
      env: {},
      cwd: home,
      budget: 2,
      verbose: false,
      color: false,
      isTTY: false,
      debounceMs: 50,
      signal: ac.signal,
      handleSignals: false,
    });

    const waitFor = async (pred: () => boolean, ms = 8_000) => {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error(`timed out; output:\n${out.join('')}`);
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    await waitFor(() => out.join('').includes('$1.50'));
    expect(out.join('')).not.toContain('\x07');

    appendFileSync(file, line('m2', 100_000)); // total $3.00 > $2 budget
    await waitFor(() => out.join('').includes('BUDGET EXCEEDED'));
    expect(out.join('')).toContain('\x07');
    expect(out.join('')).toContain('demo-app');

    ac.abort();
    expect(await done).toBe(0);
  });
});
