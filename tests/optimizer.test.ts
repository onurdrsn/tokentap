import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run, type CliIO } from '../src/cli.js';
import { demoOptimizeReport, demoWorkspace, runOptimize } from '../src/optimizer/index.js';
import { buildOptimizeReport, healthScore, matchKeyword, monthlyUsd, type Finding } from '../src/optimizer/rules.js';
import { scanContext } from '../src/optimizer/scanner.js';
import { detectStack, uncoveredEntries } from '../src/optimizer/stack.js';
import { isRecord } from '../src/util/guards.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'dist', 'index.js');
const SECRETS = ['SECRET_RULE_TEXT', 'SECRET_SKILL_TEXT', 'SECRET_ENV_VALUE', 'SECRET_ARG_VALUE', 'SECRET_HEADER_VALUE', 'SECRET_PROMPT_TEXT'];

const TMP = mkdtempSync(join(tmpdir(), 'tokentap-opt-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

function writer(root: string) {
  return (rel: string, content: string | object) => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  };
}

const BLOATED = join(TMP, 'work', 'acme-cli');
const BLOATED_HOME = join(TMP, 'home-bloated');
const CLEAN = join(TMP, 'work', 'clean-cli');
const CLEAN_HOME = join(TMP, 'home-clean');
const EMPTY = join(TMP, 'empty');

const SKILLS = [
  'chrome-devtools', 'pptx', 'docx', 'figma-to-code', 'brainstorming', 'writing-plans', 'executing-plans', 'tdd', 'debugging',
  'code-review', 'git-worktrees', 'release-notes', 'changelog', 'api-docs', 'security-audit', 'refactoring', 'commit-messages',
  'dependency-upgrade', 'profiling', 'ci-fixer', 'readme-writer', 'issue-triage', 'migration-helper', 'bios-tools', 'spec-writer',
];

beforeAll(() => {
  // --- Bloated TypeScript CLI repo ---
  const b = writer(BLOATED);
  b('package.json', { name: 'acme-cli', bin: { acme: 'dist/index.js' }, dependencies: { commander: '^12' }, devDependencies: { typescript: '^5' } });
  b('tsconfig.json', '{}');
  b('CLAUDE.md', Array.from({ length: 280 }, (_, i) => `- SECRET_RULE_TEXT rule number ${i}: always do the thing`).join('\n') + '\n');
  b('.mcp.json', {
    mcpServers: {
      github: { command: 'gh-mcp', env: { GITHUB_TOKEN: 'SECRET_ENV_VALUE' } },
      playwright: { command: 'npx', args: ['@playwright/mcp', '--key=SECRET_ARG_VALUE'] },
      filesystem: { command: 'fs-mcp' },
      context7: { url: 'https://example.invalid', headers: { Authorization: 'SECRET_HEADER_VALUE' } },
      docs: { command: 'docs-mcp' },
      search: { command: 'search-mcp' },
      'ignored-server': { command: 'x' },
    },
  });
  b('.claude/settings.local.json', { disabledMcpjsonServers: ['ignored-server'] });
  for (const s of SKILLS) b(`.claude/skills/${s}/SKILL.md`, `---\nname: ${s}\ndescription: SECRET_SKILL_TEXT\n---\n`);
  b('.claude/skills/chrome-devtools/examples/SKILL.md', 'nested resource, not a separate skill');
  for (let i = 0; i < 35; i++) b(`src/mod${i}.ts`, 'export const x = 1;\n');
  b('node_modules/dep/index.js', 'module.exports = 1;\n');
  b('dist/index.js', '');
  b('pnpm-lock.yaml', 'lockfileVersion: 9\n');

  const bh = writer(BLOATED_HOME);
  bh('.claude/settings.json', { enabledPlugins: { 'commit-commands@market': true, 'turned-off@market': false } });
  bh('.claude.json', {
    mcpServers: { sentry: { command: 'sentry-mcp', env: { SENTRY_TOKEN: 'SECRET_ENV_VALUE' } } },
    projects: { [BLOATED]: { mcpServers: { linear: { command: 'linear' } }, history: [{ display: 'SECRET_PROMPT_TEXT' }] } },
  });
  bh('.cursor/mcp.json', '{ not valid json');

  // --- Clean repo ---
  const c = writer(CLEAN);
  c('package.json', { name: 'clean-cli', bin: { clean: 'dist/index.js' }, devDependencies: { typescript: '^5' } });
  c('CLAUDE.md', Array.from({ length: 20 }, (_, i) => `- rule ${i}`).join('\n') + '\n');
  c('.claudeignore', '# deps\n/node_modules/\n**/dist\npnpm-lock.yaml\n');
  c('.cursorignore', 'node_modules\ndist/\n*.yaml\n');
  c('.cursor/rules/style.mdc', '---\ndescription: style\nalwaysApply: false\n---\n' + 'x'.repeat(20_000));
  c('.claude/skills/release-notes/SKILL.md', '---\nname: release-notes\n---\n');
  for (let i = 0; i < 5; i++) c(`src/m${i}.ts`, 'export {};\n');
  c('node_modules/dep/index.js', '');
  c('dist/index.js', '');
  c('pnpm-lock.yaml', '');
  writer(CLEAN_HOME)('.claude/settings.json', { enabledPlugins: { 'typescript-lsp@market': true } });

  mkdirSync(EMPTY, { recursive: true });

  if (!existsSync(CLI)) {
    const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const res = spawnSync(process.execPath, [tsc, '-p', join(ROOT, 'tsconfig.build.json')], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`build failed: ${res.stdout}${res.stderr}`);
  }
});

const byId = (findings: readonly Finding[], id: string) => findings.find((f) => f.id === id);

describe('stack detection', () => {
  it('detects a TypeScript CLI repo, heavy paths and source files (vendored dirs skipped)', async () => {
    const s = await detectStack({ cwd: BLOATED, home: BLOATED_HOME });
    expect(s).toMatchObject({ project: 'acme-cli', languages: ['typescript'], isCliOnly: true, hasFrontend: false, hasDatabase: false, hasDocker: false });
    expect(s.sourceFiles).toBe(35);
    expect(s.heavyPaths).toEqual(['node_modules/', 'dist/', 'pnpm-lock.yaml']);
    expect(s.ignore.find((i) => i.file === '.claudeignore')).toEqual({ file: '.claudeignore', present: false, missing: s.heavyPaths });
    expect(s.usesCursor).toBe(true); // ~/.cursor exists
  });

  it('understands gitignore-style patterns', () => {
    const heavy = ['node_modules/', 'dist/', 'coverage/', 'pnpm-lock.yaml', 'yarn.lock'];
    expect(uncoveredEntries('/node_modules/\n**/dist\n# coverage/\n*.lock\n!pnpm-lock.yaml', heavy)).toEqual(['coverage/', 'pnpm-lock.yaml']);
    expect(uncoveredEntries('', heavy)).toEqual(heavy);
  });

  it('missing directory yields an empty, non-crashing result', async () => {
    const s = await detectStack({ cwd: join(TMP, 'nope'), home: join(TMP, 'nope-home') });
    expect(s).toMatchObject({ languages: [], sourceFiles: 0, heavyPaths: [] });
  });
});

describe('context scanner', () => {
  it('counts rule files, skills, MCP servers and plugins (metadata only)', async () => {
    const logs: string[] = [];
    const scan = await scanContext({ cwd: BLOATED, home: BLOATED_HOME, log: (m) => logs.push(m) });
    expect(scan.ruleFiles).toHaveLength(1);
    expect(scan.ruleFiles[0]).toMatchObject({ path: 'CLAUDE.md', scope: 'project', lines: 280, alwaysLoaded: true });
    expect(scan.ruleFiles[0]?.tokens).toBe(Math.ceil((scan.ruleFiles[0]?.bytes ?? 0) / 4));
    expect(scan.skills).toHaveLength(25); // nested SKILL.md inside a skill is not a separate skill
    const servers = scan.mcpServers.map((s) => s.name).sort();
    expect(servers).toEqual(['context7', 'docs', 'filesystem', 'github', 'linear', 'playwright', 'search', 'sentry']);
    expect(scan.plugins.map((p) => p.name)).toEqual(['commit-commands@market']);
    expect(scan.overhead[0]).toMatchObject({ agent: 'claude-code', skills: 25, mcpServers: 8, plugins: 1 });
    expect(scan.overhead[0]?.tokensPerTurn).toBe((scan.ruleFiles[0]?.tokens ?? 0) + 25 * 120 + 8 * 600 + 120);
    expect(logs.join('\n')).toContain('malformed JSON'); // ~/.cursor/mcp.json skipped, not thrown
    expect(JSON.stringify(scan)).not.toContain(TMP);
  });

  it('on-demand Cursor rules are listed but not counted as per-turn overhead', async () => {
    const scan = await scanContext({ cwd: CLEAN, home: CLEAN_HOME });
    const mdc = scan.ruleFiles.find((r) => r.path === '.cursor/rules/style.mdc');
    expect(mdc).toMatchObject({ alwaysLoaded: false });
    expect(scan.overhead.find((o) => o.agent === 'cursor')).toBeUndefined();
  });
});

describe('diagnostic rules', () => {
  it('flags waste and missing savings in a bloated CLI repo', async () => {
    const r = await runOptimize({ cwd: BLOATED, home: BLOATED_HOME });
    const ids = r.findings.map((f) => f.id);
    expect(ids).toEqual(
      expect.arrayContaining(['oversized-rule:CLAUDE.md', 'skills-count:claude-code', 'mcp-count:claude-code', 'stack-mismatch', 'ignore:.claudeignore', 'ignore:.cursorignore', 'lsp', 'large-repo']),
    );
    expect(byId(r.findings, 'oversized-rule:CLAUDE.md')?.severity).toBe('high');
    const mismatch = byId(r.findings, 'stack-mismatch');
    expect(mismatch?.items).toEqual(['chrome-devtools', 'docx', 'figma-to-code', 'pptx', 'playwright']); // skills in sorted dir order, then MCP
    expect(mismatch?.items).not.toContain('bios-tools'); // whole-token match only
    expect(byId(r.findings, 'ignore:.claudeignore')?.addLines).toEqual(['node_modules/', 'dist/', 'pnpm-lock.yaml']);
    expect(byId(r.findings, 'lsp')?.items).toEqual(['typescript-lsp']);
    // Skill-count savings exclude the 4 mismatched skills: (25 - 4 - 15) * 120
    expect(byId(r.findings, 'skills-count:claude-code')?.estimatedTokensSavedPerTurn).toBe(720);
    expect(r.findings[0]?.category).toBe('waste');
    expect(r.score).toBeLessThan(50);
    expect(r.savedTokensPerTurn).toBeLessThanOrEqual(r.overheadTokensPerTurn);
    expect(r.monthlyOverheadUsd).toBeCloseTo(monthlyUsd(r.overheadTokensPerTurn, r.pricing.inputPer1M), 10);
  });

  it('gives a clean repo a perfect score', async () => {
    const r = await runOptimize({ cwd: CLEAN, home: CLEAN_HOME });
    expect(r.findings).toEqual([]);
    expect(r.score).toBe(100);
    const bloated = await runOptimize({ cwd: BLOATED, home: BLOATED_HOME });
    expect(r.score).toBeGreaterThan(bloated.score);
  });

  it('does not call frontend skills a mismatch in a frontend repo', () => {
    const { stack, scan } = demoWorkspace();
    const r = buildOptimizeReport({ ...stack, hasFrontend: true, isCliOnly: false, hasDatabase: true }, scan);
    expect(byId(r.findings, 'stack-mismatch')).toBeUndefined();
  });

  it('keyword matching, score and USD math', () => {
    expect(matchKeyword('claude-in-chrome', ['chrome'])).toBe('chrome');
    expect(matchKeyword('Google_Calendar', ['calendar'])).toBe('calendar');
    expect(matchKeyword('bios-tools', ['ios'])).toBeUndefined();
    const f = (severity: Finding['severity']): Finding => ({ id: severity, severity, category: 'waste', title: '', detail: '', estimatedTokensSavedPerTurn: 0 });
    expect(healthScore([])).toBe(100);
    expect(healthScore([f('high'), f('medium'), f('low')])).toBe(74);
    expect(healthScore(Array.from({ length: 10 }, () => f('high')))).toBe(0);
    expect(monthlyUsd(1_000, 2)).toBeCloseTo(3, 10); // 1k tokens x 50 turns x 30 days x $2/1M
  });

  it('the demo workspace shows the headline problems', () => {
    const r = demoOptimizeReport();
    expect(r.demo).toBe(true);
    expect(byId(r.findings, 'stack-mismatch')?.items).toEqual(expect.arrayContaining(['chrome-devtools', 'pptx']));
    expect(byId(r.findings, 'ignore:.claudeignore')).toBeDefined();
    expect(byId(r.findings, 'oversized-rule:CLAUDE.md')?.title).toContain('280 lines');
    expect(r.scan.skills).toHaveLength(25);
  });
});

describe('optimize CLI', () => {
  function io(home: string, cwd: string) {
    const out = { stdout: '', stderr: '' };
    const cli: CliIO = { stdout: (s) => (out.stdout += s), stderr: (s) => (out.stderr += s), env: {}, isTTY: false, home, cwd };
    return { cli, out };
  }

  it('never leaks rule/skill text, secrets or absolute paths in any format', async () => {
    for (const format of ['table', 'json', 'markdown']) {
      for (const command of ['optimize', 'doctor']) {
        const { cli, out } = io(BLOATED_HOME, TMP);
        expect(await run([command, '--cwd', 'work/acme-cli', '--format', format, '--verbose'], cli)).toBe(0);
        const all = out.stdout + out.stderr;
        for (const s of SECRETS) expect(all).not.toContain(s);
        expect(all).not.toContain(TMP);
        expect(out.stdout).toContain('acme-cli');
      }
    }
  });

  it('json output is a structured report; doctor equals optimize', async () => {
    const a = io(BLOATED_HOME, BLOATED);
    const b = io(BLOATED_HOME, BLOATED);
    await run(['optimize', '--format', 'json'], a.cli);
    await run(['doctor', '--format', 'json'], b.cli);
    expect(a.out.stdout).toBe(b.out.stdout);
    const data: unknown = JSON.parse(a.out.stdout);
    expect(isRecord(data) && data['kind'] === 'optimize' && typeof data['score'] === 'number').toBe(true);
  });

  it('rejects bad flag combinations and missing directories with exit 2', async () => {
    for (const args of [['report', '--optimize'], ['report', '--cwd', '.'], ['demo', '--optimize', '--audit'], ['optimize', '--cwd', 'does-not-exist']]) {
      const { cli, out } = io(EMPTY, EMPTY);
      expect(await run(args, cli)).toBe(2);
      expect(out.stderr).toContain('tokentap:');
    }
  });

  it('demo --optimize runs offline from an empty directory (subprocess)', () => {
    for (const format of ['table', 'json', 'markdown']) {
      const res = spawnSync(process.execPath, [CLI, 'demo', '--optimize', '--format', format], {
        cwd: EMPTY,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: EMPTY, USERPROFILE: EMPTY },
        timeout: 15_000,
      });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('acme-cli');
      if (format === 'table') expect(res.stdout).toContain('chrome-devtools');
      if (format === 'json') expect(() => JSON.parse(res.stdout)).not.toThrow();
    }
  });
});
