import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run, type CliIO } from '../src/cli.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'dist', 'index.js');
const FIXTURE_HOME = join(ROOT, 'tests', 'fixtures', 'home');
const FOOTER = 'Run "npx @onurdrsn/tokentap" to scan your own machine.';

// Every subprocess runs from an empty temp dir with an empty HOME: fully offline, zero agents installed.
const EMPTY = mkdtempSync(join(tmpdir(), 'tokentap-cli-'));
afterAll(() => rmSync(EMPTY, { recursive: true, force: true }));

function cli(args: string[], env: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd: EMPTY,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: EMPTY, USERPROFILE: EMPTY, ...env },
    timeout: 15_000,
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

beforeAll(() => {
  if (!existsSync(CLI)) {
    const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const res = spawnSync(process.execPath, [tsc, '-p', join(ROOT, 'tsconfig.build.json')], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`build failed: ${res.stdout}${res.stderr}`);
  }
});

describe('built CLI (subprocess from an empty temp dir)', () => {
  it('demo exits 0 and shows the dashboard + footer', () => {
    const { code, stdout } = cli(['demo']);
    expect(code).toBe(0);
    expect(stdout).toContain('Total cost');
    expect(stdout).toContain('Cache savings');
    expect(stdout).toContain('Top project');
    for (const agent of ['claude-code', 'cursor', 'codex']) expect(stdout).toContain(agent);
    expect(stdout).toMatch(/\$\d[\d,]*\.\d{2}/);
    expect(stdout).toContain('Top 5 sessions');
    expect(stdout.trimEnd().endsWith(FOOTER)).toBe(true);
    expect(stdout).not.toMatch(/\x1b\[/); // not a TTY -> no color
  });

  it('demo --format json is valid JSON', () => {
    const { code, stdout } = cli(['demo', '--format', 'json', '--by', 'project', '--top', '3']);
    expect(code).toBe(0);
    const data = JSON.parse(stdout) as { demo: boolean; by: string; summary: { costUsd: number }; breakdown: { key: string }[]; topSessions: unknown[] };
    expect(data.demo).toBe(true);
    expect(data.by).toBe('project');
    expect(data.summary.costUsd).toBeGreaterThan(0);
    expect(data.breakdown).toHaveLength(3);
    expect(data.topSessions).toHaveLength(3);
  });

  it('demo --format markdown is a valid Markdown table', () => {
    const { code, stdout } = cli(['demo', '--format', 'markdown', '--by', 'day']);
    expect(code).toBe(0);
    const lines = stdout.split('\n');
    const header = lines.findIndex((l) => l.startsWith('| Day |'));
    expect(header).toBeGreaterThan(-1);
    expect(lines[header + 1]).toMatch(/^\|( -{3,}:? \|)+$/);
    const cols = (lines[header] ?? '').split('|').length;
    expect((lines[header + 2] ?? '').split('|').length).toBe(cols);
    expect(stdout).not.toContain(FOOTER);
  });

  it('demo honours --agent and FORCE_COLOR / NO_COLOR', () => {
    const only = cli(['demo', '--agent', 'cursor', '--format', 'json']);
    const data = JSON.parse(only.stdout) as { summary: { activeAgents: string[] } };
    expect(data.summary.activeAgents).toEqual(['cursor']);
    expect(cli(['demo'], { FORCE_COLOR: '1' }).stdout).toMatch(/\x1b\[/);
    expect(cli(['demo'], { FORCE_COLOR: '1', NO_COLOR: '1' }).stdout).not.toMatch(/\x1b\[/);
  });

  it('--help and --version exit 0', () => {
    const help = cli(['--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage');
    expect(help.stdout).toContain('--since');
    const version = cli(['--version']);
    expect(version.code).toBe(0);
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
    expect(version.stdout.trim()).toBe(pkg.version);
  });

  it('invalid flags exit 2 with a message', () => {
    for (const args of [
      ['--by', 'week'],
      ['--since', 'forever'],
      ['--format', 'xml'],
      ['--top', '-1'],
      ['--agent', 'vim'],
      ['--nope'],
      ['scan'],
      ['report', 'extra'],
      ['audit', '--html'],
      ['--card'],
      ['--audit'],
      ['demo', '--html', '--card'],
      ['--output', 'x.html'],
      ['demo', '--html', '--output', ''],
      ['--budget', '5'],
      ['watch', '--budget', 'lots'],
      ['watch', '--budget', '0'],
    ]) {
      const res = cli(args);
      expect(res.code, args.join(' ')).toBe(2);
      expect(res.stderr).toMatch(/tokentap: /);
    }
  });

  it('demo --audit shows waste diagnostics', () => {
    const { code, stdout } = cli(['demo', '--audit']);
    expect(code).toBe(0);
    expect(stdout).toContain('tokentap audit demo');
    expect(stdout).toContain('Cache efficiency');
    expect(stdout).toContain('Possible agent loops');
    expect(stdout.trimEnd().endsWith(FOOTER)).toBe(true);
    const json = JSON.parse(cli(['demo', '--audit', '--format', 'json']).stdout) as { kind: string };
    expect(json.kind).toBe('audit');
  });

  it('demo --html and demo --card write self-contained files (default and custom paths)', () => {
    const html = cli(['demo', '--html']);
    expect(html.code).toBe(0);
    expect(html.stdout).toContain('tokentap-report.html');
    const htmlText = readFileSync(join(EMPTY, 'tokentap-report.html'), 'utf8');
    expect(htmlText.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(htmlText).not.toMatch(/https?:\/\//);

    const out = join(EMPTY, 'nested-card.svg');
    const card = cli(['demo', '--card', '--output', out]);
    expect(card.code).toBe(0);
    expect(readFileSync(out, 'utf8')).toContain('<svg');
    expect(card.stdout).toContain('~/nested-card.svg'); // HOME is EMPTY -> masked
  });

  it('demo uses smart grouping: by agent for 3 agents, by project for one', () => {
    expect(cli(['demo']).stdout).toContain('By agent');
    expect(cli(['demo', '--agent', 'cursor']).stdout).toContain('By project');
    expect(cli(['demo', '--agent', 'cursor', '--by', 'agent']).stdout).toContain('By agent');
  });

  it('audit, card, report --html and watch handle a machine with no agents', () => {
    for (const args of [['audit'], ['card'], ['report', '--html'], ['watch', '--budget', '5']]) {
      const res = cli(args);
      expect(res.code, args.join(' ')).toBe(0);
      expect(res.stdout, args.join(' ')).toMatch(/No AI coding agent log/);
    }
    expect(existsSync(join(EMPTY, 'tokentap-card.svg'))).toBe(false);
  });

  it('with no agents installed, lists checked paths and suggests demo', () => {
    const { code, stdout } = cli([]);
    expect(code).toBe(0);
    expect(stdout).toContain('No AI coding agent logs found');
    expect(stdout).toContain('~/.claude/projects');
    expect(stdout).toContain('~/.codex/sessions');
    expect(stdout).toContain('tokentap demo');
    expect(stdout).not.toContain(EMPTY); // home is masked
  });
});

describe('run() against fixture logs', () => {
  function io(): CliIO & { out: string[]; err: string[] } {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      env: {},
      isTTY: false,
      home: FIXTURE_HOME,
      cwd: join(tmpdir(), 'tokentap-nowhere'),
      now: new Date('2026-12-10T00:00:00.000Z'),
    };
  }

  it('renders real fixture usage and never prints prompt/code content', async () => {
    for (const format of ['table', 'json', 'markdown']) {
      const o = io();
      const code = await run(['--since', '30d', '--format', format, '--verbose'], o);
      expect(code).toBe(0);
      const all = o.out.join('') + o.err.join('');
      expect(o.out.join('')).toContain('claude-code');
      expect(all).not.toContain('SECRET_PROMPT_DO_NOT_PRINT');
      expect(all).not.toContain('SECRET_CODE_DO_NOT_PRINT');
      expect(all).not.toContain(FIXTURE_HOME);
    }
  });

  it('audit, card and report --html run on real fixture logs without leaking content', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tokentap-out-'));
    try {
      for (const args of [['audit', '--since', '30d'], ['card', '--since', '30d'], ['report', '--html', '--since', '30d']]) {
        const o = { ...io(), cwd: dir };
        expect(await run(args, o), args.join(' ')).toBe(0);
        expect(o.out.join('') + o.err.join('')).not.toContain('SECRET_');
      }
      for (const f of ['tokentap-card.svg', 'tokentap-report.html']) {
        const text = readFileSync(join(dir, f), 'utf8');
        expect(text).not.toContain('SECRET_');
        expect(text).not.toContain(FIXTURE_HOME);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('explains when logs exist but nothing is in the window', async () => {
    const o = io();
    const code = await run(['--since', '24h'], o);
    expect(code).toBe(0);
    expect(o.out.join('')).toMatch(/no usage in the last 24h/);
  });
});
