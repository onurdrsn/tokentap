# tokentap

**One offline CLI to see how much Claude Code, Cursor, Codex, Copilot & Aider are actually costing you.**

[![npm](https://img.shields.io/npm/v/@onurdrsn/tokentap.svg)](https://www.npmjs.com/package/@onurdrsn/tokentap)
[![CI](https://github.com/onurdrsn/tokentap/actions/workflows/ci.yml/badge.svg)](https://github.com/onurdrsn/tokentap/actions/workflows/ci.yml)
![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![deps](https://img.shields.io/badge/runtime%20deps-0-blue)
![license](https://img.shields.io/badge/license-MIT-lightgrey)

<!-- 10-second terminal recording goes here, e.g. docs/demo.gif (record with `vhs` or `asciinema` running `npx @onurdrsn/tokentap demo`) -->
<!-- ![tokentap demo](docs/demo.gif) -->

```text
┌─ tokentap demo · last 7d ───────────────────────────────────────────────────────┐
│ Total cost    $50.93  (780 requests)                                            │
│ Total tokens  34.1M  in 2.9M · out 995.3K · cache read 28.3M · cache write 1.9M │
│ Cache savings $113.06                                                           │
│ Active agents claude-code, codex, cursor                                        │
│ Top project   acme-web ($31.39)                                                 │
└─────────────────────────────────────────────────────────────────────────────────┘

By agent
┌─────────────┬────────┬─────────────────────────┬────────┬─────────────┬──────────┐
│ Agent       │   Cost │ Share                   │ Tokens │ Cache saved │ Requests │
├─────────────┼────────┼─────────────────────────┼────────┼─────────────┼──────────┤
│ claude-code │ $41.01 │ ████████████▉     80.5% │  26.4M │     $106.89 │      443 │
│ cursor      │  $5.87 │ █▉                11.5% │   2.8M │       $2.19 │      173 │
│ codex       │  $4.04 │ █▎                 7.9% │   4.8M │       $3.98 │      164 │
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
tokentap [options]        Scan detected agents
tokentap demo [options]   Render the dashboard from a synthetic 7-day dataset

--since <window>   24h, 7d, 30d, 2w, all                 (default: 7d)
--by <dimension>   agent, project, model, day            (default: agent)
--agent <names>    claude-code,cursor,codex,copilot,aider (comma-separated)
--format <fmt>     table, json, markdown                 (default: table)
--top <n>          most expensive sessions to list       (default: 5)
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
