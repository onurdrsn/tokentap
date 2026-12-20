# tokentap

**One offline CLI to see how much Claude Code, Cursor, Codex, Copilot & Aider are actually costing you.**

[![npm](https://img.shields.io/npm/v/@onurdrsn/tokentap.svg)](https://www.npmjs.com/package/@onurdrsn/tokentap)
[![CI](https://github.com/onurdrsn/tokentap/actions/workflows/ci.yml/badge.svg)](https://github.com/onurdrsn/tokentap/actions/workflows/ci.yml)
![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![deps](https://img.shields.io/badge/runtime%20deps-0-blue)
![license](https://img.shields.io/badge/license-MIT-lightgrey)

![tokentap demo, demo --audit and demo --optimize running in a terminal](docs/demo.svg)

<sub>Real CLI output on synthetic demo data, rendered offline. Try it yourself with `npx @onurdrsn/tokentap demo`. To regenerate the animation, run `pnpm run build && node scripts/gen-demo-svg.mjs`, or `vhs docs/demo.tape` for a GIF.</sub>

```text
┌─ tokentap demo · last 7d ─────────────────────────────────────────────────────┐
│ Total cost    $54.39  (803 requests)                                          │
│ Total tokens  35.2M  in 3.4M · out 1.0M · cache read 28.9M · cache write 1.9M │
│ Daily trend   ▂▃█▃▃▆▄  last 7 days                                            │
│ Cache savings $120.69 (89.5% hit)                                             │
│ Active agents claude-code, codex, cursor                                      │
│ Top project   acme-web ($31.39)                                               │
└───────────────────────────────────────────────────────────────────────────────┘

By agent
┌─────────────┬────────┬─────────────────────────┬────────┬─────────────┬──────────┐
│ Agent       │   Cost │ Share                   │ Tokens │ Cache saved │ Requests │
├─────────────┼────────┼─────────────────────────┼────────┼─────────────┼──────────┤
│ claude-code │ $44.47 │ █████████████▏    81.8% │  27.6M │     $114.52 │      466 │
│ cursor      │  $5.87 │ █▊                10.8% │   2.8M │       $2.19 │      173 │
│ codex       │  $4.04 │ █▎                 7.4% │   4.8M │       $3.98 │      164 │
└─────────────┴────────┴─────────────────────────┴────────┴─────────────┴──────────┘
```

## Why `tokentap`?

|                          | Multi-agent | 100% offline / private | Zero config |
| ------------------------ | :---------: | :--------------------: | :---------: |
| Single-agent usage tools |      ❌      |           ✅            |      ✅      |
| Cloud cost dashboards    |      ✅      |           ❌            |      ❌      |
| **`tokentap`**           |    **✅**    |         **✅**          |    **✅**    |

You probably use more than one AI coding agent. Each keeps its own logs in its own format, and none of them shows the total. `tokentap` reads them all locally and gives you **one** number, along with what prompt caching saved you.

## Quick Start (5 seconds)

```sh
npx @onurdrsn/tokentap        # scan every agent detected on this machine (last 7 days)
npx @onurdrsn/tokentap demo   # try it with a synthetic dataset; works anywhere, offline
npx @onurdrsn/tokentap audit  # find wasted spend: missed caching, agent loops, oversized models
```

Or install it globally with `npm i -g @onurdrsn/tokentap` (or `pnpm add -g @onurdrsn/tokentap`), then run `tokentap`.

## Supported Agents & Log Locations

| Agent           | What is read                                           | Locations scanned                                                                                                                         |
| --------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude Code** | `message.usage` on each assistant turn (JSONL)         | `$CLAUDE_CONFIG_DIR/projects` (comma-separated list), `~/.claude/projects`, `~/.config/claude/projects`                                    |
| **Codex CLI**   | `token_count` events plus model from `turn_context` (JSONL) | `$CODEX_HOME/sessions`, `~/.codex/sessions`                                                                                           |
| **Cursor**      | Usage-shaped JSON/JSONL exports, if present            | `~/.config/Cursor/User` (Linux), `~/Library/Application Support/Cursor/User` (macOS), `%APPDATA%/Cursor/User` (Windows), `~/.cursor/usage` |
| **Copilot**     | Usage-shaped JSON/JSONL session logs, if present       | `$XDG_CONFIG_HOME/github-copilot` (default `~/.config/github-copilot`), `~/.copilot`                                                     |
| **Aider**       | `> Tokens: … sent, … received. Cost: …` summary lines  | `$AIDER_CHAT_HISTORY_FILE`, `./.aider.chat.history.md`, `~/.aider.chat.history.md`                                                       |

Missing agents are skipped silently. Corrupted or partial lines are ignored and never crash the CLI; pass `--verbose` to see what was skipped and which paths were checked.

> Cursor and Copilot keep most of their state in SQLite databases, which `tokentap` does not open. If no readable JSON usage data exists, they simply report nothing.

## CLI Options

```text
tokentap [report] [options]   Scan detected agents
tokentap report --html        Write a self-contained HTML dashboard
tokentap audit [options]      Waste diagnostics and what-if savings
tokentap card [options]       Write a shareable SVG summary card
tokentap watch [--budget N]   Live ticker of today's spend with budget alerts
tokentap optimize [--cwd p]   Context audit of a repo + agent config (alias: doctor)
tokentap mcp                  Read-only MCP server on stdio
tokentap demo [options]       Synthetic data: demo, demo --audit, demo --html, demo --card, demo --optimize

--since <window>   24h, 7d, 30d, 2w, all                 (default: 7d)
--by <dimension>   agent, project, model, day            (default: agent; project if only one agent)
--agent <names>    claude-code,cursor,codex,copilot,aider (comma-separated)
--format <fmt>     table, json, markdown                 (default: table)
--top <n>          most expensive sessions to list       (default: 5)
--html | --card | --audit | --optimize   alternative views (see below)
--cwd <path>       repository to audit with optimize / doctor (default: .)
-o, --output <f>   output file for --html / card
--budget <usd>     alert threshold for watch
--verbose          show skipped files, malformed lines and checked paths
-h, --help         show help
-v, --version      show version
```

Examples:

```sh
tokentap --since 30d --by model           # what each model cost this month
tokentap --by day --agent claude-code     # daily Claude Code spend
tokentap --format markdown | pbcopy       # paste into Slack, a PR or an issue
tokentap --since all --format json > usage.json
```

Colors follow [`NO_COLOR`](https://no-color.org/) and are turned off automatically when output is piped. Set `FORCE_COLOR=1` to force them on.

## Waste audit (`tokentap audit`)

```sh
tokentap audit --since 30d                # table
tokentap audit --format markdown          # paste into an issue
tokentap demo --audit                     # see it on synthetic data
```

- **Cache efficiency (0–100):** the share of prompt tokens served from cache. Sessions scoring below 50 are listed, along with the USD lost compared with an 80% hit rate.
- **Agent loops:** 4 or more consecutive turns in which the prompt keeps growing (at least 1.5× overall) while each turn produces under 300 output tokens. This usually means an agent re-reading its context without making progress.
- **What-if model savings:** routine turns (≤ 2K output tokens) on a flagship model such as Opus, o3, GPT-4.1, GPT-5 or Gemini 2.5 Pro, re-priced on the matching mid-tier model (Sonnet, GPT-4.1-mini, GPT-5-mini, Gemini 2.5 Flash).

The three estimates can overlap, so treat their total as an upper bound.

## Context audit (`tokentap optimize`)

Skills, MCP servers and rule files are loaded on **every turn**, before you type anything. `tokentap optimize` (alias `doctor`) scans the repo and your local agent config, then tells you what to remove and what to add.

```sh
tokentap optimize                         # audit the current repo
tokentap doctor --cwd ../api --format markdown
tokentap demo --optimize                  # see it on a synthetic bloated repo
```

```text
┌─ tokentap optimize demo · acme-cli ────────────────────────────────┐
│ Context health      40/100                                         │
│ Stack               typescript, CLI (64 source files)              │
│ Per-turn overhead   ~9,960 tokens (claude-code)                    │
│                     rules 3,240 · 25 skills · 6 MCP · 1 plugin     │
│ Monthly cost        $29.88 (50 turns/day, claude-sonnet-5-5 input) │
│ Potential savings   $11.13/mo (~3,710 tokens/turn)                 │
└────────────────────────────────────────────────────────────────────┘

Remove / disable
  ● 8 skills/MCPs don't match this CLI-only repo  −1,920 tok/turn
    Disable them for this project (or move them to a project that needs them): chrome-devtools, pptx, docx, pdf, figma-to-code, frontend-design, playwright, postgres.
  ◐ Trim CLAUDE.md (280 lines, ~2,810 tokens)  −1,310 tok/turn
    Loaded into every turn. Keep it under 150 lines / 1,500 tokens: move reference material into skills or docs the agent opens on demand, and drop rules the linter or tests already enforce.
  ◐ 25 active skills for claude-code (limit 15)  −480 tok/turn
    Every skill's description is sent on every turn (~120 tokens each). Uninstall or move rarely used skills out of the skills folders. Savings exclude the 6 already flagged as stack-mismatched.
  ◐ 6 enabled MCP servers for claude-code (limit 4)
    Every enabled MCP server ships its tool schemas on every turn (~600 tokens each). Disable servers this project does not use. Savings exclude the 2 already flagged as stack-mismatched.

Add / enable
  ● Add a .claudeignore
    Keeps dependencies, build output and lockfiles out of searches and file reads. Add these lines to .claudeignore:
      node_modules/
      dist/
      coverage/
      pnpm-lock.yaml
  ○ Enable a language server plugin (typescript-lsp)
    With an LSP the agent can jump to definitions, find references and see type errors directly instead of re-reading whole files. In Claude Code: /plugin install typescript-lsp.
  ○ Large repo (64 source files)
    Use a code-graph indexer so the agent can look up structure instead of reading files; keep CLAUDE.md under 60 lines (now 280).
```

- **Scanned:** `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `.cursor/rules/*`, `.github/copilot-instructions.md`; skills in `.claude/skills`, `.agents`, `.agent/skills`, `~/.claude/skills`; MCP servers and plugins in `.mcp.json`, `.claude/settings*.json`, `~/.claude/settings.json`, `~/.claude.json` and `.cursor/mcp.json`.
- **Remove / disable:** rule files over 150 lines or 1,500 tokens, more than 15 skills or 4 MCP servers per agent, and skills/MCP servers that don't fit the stack (e.g. `chrome-devtools` or `pptx` in a backend or CLI-only repo).
- **Add / enable:** `.claudeignore` / `.cursorignore` lines for `node_modules/`, `dist/` and lockfiles; a language server plugin (e.g. `typescript-lsp`); a code-graph indexer or a CLAUDE.md under 60 lines for repos with more than 30 source files.
- **Estimates:** bytes ÷ 4 per rule file, ~120 tokens per skill or plugin, ~600 per MCP server. The headline is the agent with the heaviest context. The USD figure assumes 50 turns/day at the Claude Sonnet input price with no cache discount, so it is an upper bound.
- **Health score:** 100 minus 15 / 8 / 3 per high / medium / low finding.

Only names, paths and counts are reported. Rule and skill contents are never printed, and MCP `env`, `args` and `headers` are never read.

## HTML dashboard (`tokentap report --html`)

```sh
tokentap report --html --since 30d                    # -> ./tokentap-report.html
tokentap demo --html --output /tmp/tokentap-demo.html
```

![tokentap HTML dashboard: summary stats, daily spend heatmap, cost by agent, project and model, sortable sessions table](docs/dashboard.png)

This writes a single dark-mode HTML file. It contains a GitHub-style daily spend heatmap (hover a day for its exact spend), cost charts by agent, project and model, the top 25 sessions and the audit findings. A sticky filter bar narrows sessions and findings live by project, agent or model. The sessions table sorts by cost, tokens or start date, and the findings are split into Missed Caching, Agent Loops and Model Right-Sizing tabs. UUID project names are shortened (`c6300417…3915a`) and the full name shows on hover.

The file is fully self-contained: charts are inline SVG and the interactivity is one small inline script. It loads no CDN links, web fonts or other external resources, and a strict Content-Security-Policy (`default-src 'none'; connect-src 'none'`) blocks any network request. Without JavaScript the page still shows everything, just without filtering. You can email it, attach it or open it offline.

## Live watch and budget alerts (`tokentap watch`)

```sh
tokentap watch --budget 5     # alert when today's or the current session's spend passes $5
```

This shows a live ticker with the current session's cost and tokens, today's total, the burn rate over the last 60 minutes, and today's cache savings. It updates within moments of each new agent turn. When the budget is exceeded it shows a red banner and rings the terminal bell once per crossing. Press Ctrl+C to exit cleanly.

## Shareable SVG card (`tokentap card`)

```sh
tokentap card --since 7d                       # -> ./tokentap-card.svg
tokentap demo --card --output docs/card.svg
```

This writes a dark, README-ready card showing the period, total spend, total tokens, cache savings, top agent, top project and a cost breakdown by agent. Every string is XML-escaped and the card references no external resources. Embed it with `![tokentap](docs/card.svg)`.

## MCP server (`tokentap mcp`)

tokentap can run as a local, read-only [MCP](https://modelcontextprotocol.io) server over stdio, so your agent can answer questions like "what did I spend this week?". It has no dependencies and makes no network calls. It returns usage metadata only, never prompts or code. Logs go to stderr only.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `get_usage_summary` | `since` (default `7d`), `by` (`agent`/`project`/`model`/`day`) | totals, breakdown, top sessions |
| `get_audit_report` | `since` | cache score, loops, what-if savings |
| `get_top_projects` | `since`, `limit` (1–50, default 5) | most expensive projects |
| `get_context_audit` | `cwd` (default: server working directory) | context health score, findings, tokens/USD saved |

Claude Code:

```sh
claude mcp add tokentap -- npx -y @onurdrsn/tokentap mcp
```

Cursor (`~/.cursor/mcp.json`) and other clients that use the `mcpServers` format:

```json
{
  "mcpServers": {
    "tokentap": { "command": "npx", "args": ["-y", "@onurdrsn/tokentap", "mcp"] }
  }
}
```

Codex CLI (`~/.codex/config.toml`):

```toml
[mcp_servers.tokentap]
command = "npx"
args = ["-y", "@onurdrsn/tokentap", "mcp"]
```

## How costs are calculated

Costs are **estimates** from a local list-price table (`src/pricing.ts`), in USD per 1M tokens, covering input, output, cache reads and cache writes. It includes Claude (3.5 → 5.x), GPT-4o/4.1/5, o3/o4-mini, Codex, Gemini 2.5 and DeepSeek R1/V3.

- Model IDs are normalized, so versioned and provider-prefixed IDs still match: for example `us.anthropic.claude-3-7-sonnet-20250219-v1:0` and `gpt-5-codex`.
- **Cache savings** are what cache reads would have cost at the normal input price, minus what they actually cost.
- Unknown models count as **$0** and are listed as *unpriced*. When an agent reports its own cost (Aider does), that cost is used instead.
- Subscription plans (Claude Max, Cursor Pro, …) are billed differently from these list prices. Treat the numbers as "what this would cost on the API".

To add or update a price, add one line to `PRICING` in `src/pricing.ts`.

## Privacy Guarantee

- **Zero network calls.** No telemetry, no update checks, no price fetching. It works with the network unplugged.
- **Metadata only.** `tokentap` keeps only token counts, model names, timestamps, session IDs and the project's folder **basename**. It never stores or prints prompts, responses or source code.
- **Home paths are masked** as `~` everywhere they are printed.
- **Config is read for names only.** `tokentap optimize` counts lines and bytes of rule files and lists skill, MCP server and plugin names. It never prints file contents or MCP secrets (`env`, `args`, `headers`).
- **Zero runtime dependencies.** Only Node.js built-ins, so there is very little code to audit.

## Development

```sh
pnpm install
pnpm run typecheck && pnpm run build && pnpm run test
node dist/index.js demo
```

Requires Node.js 20+. TypeScript strict, ESM, zero `any`.

## License

[MIT](LICENSE) © onurdrsn
