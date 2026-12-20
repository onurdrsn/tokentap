import { buildOptimizeReport, type OptimizeReport } from './rules.js';
import { computeOverhead, estimateTokens, scanContext, type ContextScan, type NamedItem, type RuleFileInfo } from './scanner.js';
import { detectStack, type StackInfo } from './stack.js';

export { buildOptimizeReport, type Finding, type OptimizeReport } from './rules.js';
export { renderOptimize, optimizeToJson } from './render.js';

export interface RunOptimizeOptions {
  cwd: string;
  home: string;
  log?: (message: string) => void;
}

/** Scan a real workspace + the user's agent config and build the report. Never throws on missing/malformed config. */
export async function runOptimize(opts: RunOptimizeOptions): Promise<OptimizeReport> {
  const [stack, scan] = await Promise.all([detectStack({ cwd: opts.cwd, home: opts.home }), scanContext(opts)]);
  return buildOptimizeReport(stack, scan);
}

export const DEMO_OPTIMIZE_FOOTER = 'Run "npx @onurdrsn/tokentap optimize" inside your own repo to audit your setup.';

const DEMO_SKILLS = [
  'chrome-devtools', 'pptx', 'docx', 'pdf', 'figma-to-code', 'frontend-design', 'brainstorming', 'writing-plans', 'executing-plans',
  'test-driven-development', 'systematic-debugging', 'code-review', 'git-worktrees', 'release-notes', 'changelog', 'api-docs',
  'security-audit', 'refactoring', 'commit-messages', 'dependency-upgrade', 'performance-profiling', 'ci-fixer', 'readme-writer',
  'issue-triage', 'migration-helper',
];
const DEMO_MCP = ['github', 'filesystem', 'playwright', 'postgres', 'context7', 'sentry'];

/** A realistic, bloated synthetic workspace: a TypeScript CLI repo with frontend tooling it doesn't need. */
export function demoWorkspace(): { stack: StackInfo; scan: ContextScan } {
  const rule = (path: string, scope: RuleFileInfo['scope'], lines: number, bytes: number, agents: RuleFileInfo['agents']): RuleFileInfo => ({
    path,
    scope,
    agents,
    bytes,
    lines,
    tokens: estimateTokens(bytes),
    alwaysLoaded: true,
  });
  const ruleFiles = [
    rule('CLAUDE.md', 'project', 280, 11_240, ['claude-code']),
    rule('~/.claude/CLAUDE.md', 'user', 42, 1_720, ['claude-code']),
  ];
  const skills: NamedItem[] = DEMO_SKILLS.map((name, i) => ({
    name,
    scope: i < 6 ? 'project' : 'user',
    agent: 'claude-code',
    source: i < 6 ? `.claude/skills/${name}` : `~/.claude/skills/${name}`,
  }));
  const mcpServers: NamedItem[] = DEMO_MCP.map((name, i) => ({
    name,
    scope: i < 3 ? 'project' : 'user',
    agent: 'claude-code',
    source: i < 3 ? '.mcp.json' : '~/.claude.json',
  }));
  const plugins: NamedItem[] = [{ name: 'commit-commands@claude-plugins-official', scope: 'user', agent: 'claude-code', source: '~/.claude/settings.json' }];
  const heavyPaths = ['node_modules/', 'dist/', 'coverage/', 'pnpm-lock.yaml'];
  const stack: StackInfo = {
    project: 'acme-cli',
    languages: ['typescript'],
    hasFrontend: false,
    hasDatabase: false,
    hasDocker: false,
    isCliOnly: true,
    sourceFiles: 64,
    heavyPaths,
    ignore: [
      { file: '.claudeignore', present: false, missing: heavyPaths },
      { file: '.cursorignore', present: false, missing: heavyPaths },
    ],
    usesCursor: false,
    hasCodeIndex: false,
  };
  const partial = { ruleFiles, skills, mcpServers, plugins };
  return { stack, scan: { ...partial, overhead: computeOverhead(partial), checked: [] } };
}

export function demoOptimizeReport(): OptimizeReport {
  const { stack, scan } = demoWorkspace();
  return buildOptimizeReport(stack, scan, { demo: true });
}
