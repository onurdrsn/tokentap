# Master Prompt: `tokentap` — Universal Local AI Coding Agent Cost & Token Tracker

Build a zero-config, 100% offline, open-source CLI tool called `tokentap` (`@onurdrsn/tokentap`) that scans local session/log files of multiple AI coding agents on the developer's machine and displays a unified token usage, cache savings, and USD cost breakdown in the terminal.

## Strict Engineering Rules
- **Runtime:** Node.js 20+, TypeScript (`strict: true`, **zero `any` types**), ESM (`"type": "module"`).
- **Package Manager:** `pnpm`.
- **Dependencies:** Keep runtime dependencies near-zero (prefer Node built-ins: `node:fs`, `node:path`, `node:os`, `node:util` `parseArgs`). Do NOT pull in heavy frameworks like Ink/React/Lodash.
- **Privacy & Offline-First:** ZERO network requests. Never read or print raw user code/prompts—extract only metadata (timestamps, model names, input/output/cache tokens, project path hash/basename, agent name). Mask home directory paths (`~`).
- **Graceful Degradation:** If an agent is not installed or its log directory/format is missing or malformed, skip it silently (unless `--verbose` is passed). Never crash on partial/corrupted JSONL lines.

---

## Phase 1: Project Scaffold & Pricing Engine

1. Initialize a clean TypeScript project (`package.json`, `tsconfig.json`, `vitest.config.ts`, `tsup` or `tsc` build to `dist/index.js` with `#!/usr/bin/env node` shebang).
2. Create `src/types.ts`:
   - `AgentId`: `'claude-code' | 'cursor' | 'codex' | 'copilot' | 'aider'`
   - `UsageRecord`: `{ agent: AgentId; model: string; project: string; timestamp: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; sessionId?: string }`
   - `PricingRate`: `{ inputPer1M: number; outputPer1M: number; cacheReadPer1M?: number; cacheWritePer1M?: number }`
3. Create `src/pricing.ts`:
   - Maintain a clean, easily updatable local pricing table for major coding models (Claude 3.5/3.7/4 Sonnet/Opus/Haiku, GPT-4o/4.1/o3/o4-mini/Codex, Gemini 2.5 Pro/Flash, DeepSeek R1/V3).
   - Implement `estimateCostUsd(record: UsageRecord): { totalUsd: number; cacheSavedUsd: number }`.
   - Handle unknown/versioned model IDs via prefix/fuzzy matching with safe fallback (`0` cost + flagged as unpriced).

---

## Phase 2: Multi-Agent Local Log Adapters (`src/adapters/`)

Implement a clean `AgentAdapter` interface (`id`, `displayName`, `detect()`, `parse(options)`):

1. **`claude-code.ts`**: Scans `~/.claude/projects/**/*.jsonl` (and `$CLAUDE_CONFIG_DIR` if set). Extracts `usage` objects (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`), `model`, `timestamp`, and project folder name.
2. **`codex.ts`**: Scans `~/.codex/sessions/**/*.jsonl` (and `$CODEX_HOME`). Extracts token usage events and model metadata.
3. **`cursor.ts`**: Scans standard Cursor local storage/usage paths across Linux (`~/.config/Cursor/...`), macOS (`~/Library/Application Support/Cursor/...`), and Windows (`%APPDATA%/Cursor/...`) for readable JSON/JSONL usage metadata if present, failing gracefully if SQLite-only or absent.
4. **`copilot.ts`**: Scans `~/.config/github-copilot/` or `~/.copilot/` local session/log files if present.
5. **`aider.ts`**: Scans `.aider.chat.history.md` or `~/.aider*` token/cost summary lines if present.
6. **`index.ts`**: Registry that runs all adapters concurrently, deduplicates records where needed, and filters by `--since` (e.g., `24h`, `7d`, `30d`, `all`) and `--agent`.

---

## Phase 3: Aggregator, Renderer & Zero-Config `demo` Mode

1. **`src/aggregator.ts`**: Pure functions to aggregate `UsageRecord[]` by:
   - Overall summary (total cost, total tokens, cache savings, active agents, top burning project).
   - Breakdown by `agent`, `project`, `model`, or `day` (`--by agent|project|model|day`).
   - Top N most expensive sessions (`--top 5`).
2. **`src/render.ts`**:
   - Clean, zero-dependency ANSI terminal UI: crisp ASCII/Unicode box tables, inline horizontal bar charts for cost share, color-coded numbers (respecting `NO_COLOR` env var).
   - Output formats: `--format table` (default), `--format json`, `--format markdown` (ready to paste into Slack/PRs/issues).
3. **`src/demo.ts`**:
   - `tokentap demo` must work 100% offline on any machine with zero installed agents.
   - Uses a realistic synthetic 7-day multi-agent dataset (Claude Code + Cursor + Codex across 3 projects) and renders the full dashboard + a 1-line footer: `Run "npx @onurdrsn/tokentap" to scan your own machine.`
4. **`src/index.ts` (CLI entry)**:
   - `tokentap` (default: scan all detected agents for last 7 days).
   - `tokentap demo`
   - Flags: `--since <7d|30d|24h|all>`, `--by <agent|project|model|day>`, `--agent <name>`, `--format <table|json|markdown>`, `--top <n>`, `--verbose`, `--help`, `--version`.
   - If zero logs are found on the user's machine, print a friendly message listing checked paths and suggest running `tokentap demo`.

---

## Phase 4: Comprehensive Test Suite (`tests/`)

Write thorough `vitest` tests with realistic fixture files in `tests/fixtures/`:
1. **Pricing tests:** Exact cost calculation, cache savings calculation, fuzzy model matching, unknown model fallback.
2. **Adapter tests:** Parse fixture JSONL/log files for Claude Code, Codex, Aider, etc.; verify malformed lines do not crash; verify missing directories return empty arrays gracefully.
3. **Aggregator tests:** Grouping by `agent`, `project`, `model`, `day`, and `--since` date window filtering.
4. **CLI subprocess tests:** Run the built CLI (`dist/index.js`) from `/tmp` with:
   - `demo` (exit `0`, contains expected metrics)
   - `demo --format json` (valid JSON output)
   - `demo --format markdown` (valid Markdown table)
   - `--help` and `--version` (exit `0`)

---

## Phase 5: High-Conversion GitHub Packaging & CI

1. **`.github/workflows/ci.yml`**: Run `pnpm install`, `pnpm run typecheck`, `pnpm run build`, `pnpm run test`, and an offline smoke test (`cd /tmp && node .../dist/index.js demo`) on Node 20 and 22.
2. **`.github/workflows/publish.yml`**: Tag-triggered (`v*`) npm publish workflow that runs typecheck + test + build before publishing.
3. **`README.md`**: Write a crisp, scannable, high-star-conversion README:
   - Title + 1-sentence value prop: *"One offline CLI to see how much Claude Code, Cursor, Codex, Copilot & Aider are actually costing you."*
   - Placeholder section for a 10-second terminal GIF/screenshot right at the top.
   - **Why `tokentap`?** (3-row comparison table: Single-Agent Tools vs. Cloud Dashboards vs. `tokentap` — Multi-Agent, 100% Offline/Private, Zero Config).
   - **Quick Start (5 Seconds):** `npx @onurdrsn/tokentap` and `npx @onurdrsn/tokentap demo`.
   - **Supported Agents & Log Locations** table.
   - **CLI Options** & **Privacy Guarantee** (zero network calls, metadata-only parsing).
4. **`LICENSE`**: MIT License.

---

## Final Verification
Run and verify all commands pass with exit code `0`:
```sh
pnpm run typecheck
pnpm run build
pnpm run test
(cd /tmp && node <repo_abs_path>/dist/index.js demo)
Do NOT push to Git or publish to npm. Summarize created files, test counts, and exact commands to publish.
