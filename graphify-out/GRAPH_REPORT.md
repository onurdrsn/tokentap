# Graph Report - tokentap  (2026-12-20)

## Corpus Check
- Corpus is ~5,399 words - fits in a single context window. You may not need a graph.

## Summary
- 182 nodes · 375 edges · 9 communities (8 shown, 1 thin omitted)
- Extraction: 94% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 24 edges (avg confidence: 0.88)
- Token cost: 45,179 input · 0 output

## Community Hubs (Navigation)
- Project Rules & Spec Concepts
- Adapter Registry & Detection
- Package Manifest
- Log File Parsing (Claude/Aider)
- Codex & Generic Usage Extraction
- TypeScript Config
- Build Config
- Pricing Engine

## God Nodes (most connected - your core abstractions)
1. `compilerOptions` - 15 edges
2. `ParseOptions` - 13 edges
3. `AgentAdapter` - 12 edges
4. `UsageRecord` - 11 edges
5. `scanGenericJson()` - 10 edges
6. `AgentAdapter interface (id, displayName, detect, parse)` - 10 edges
7. `anyExists()` - 9 edges
8. `tokentap Project Rules` - 9 edges
9. `extractGenericUsage()` - 8 edges
10. `visit()` - 8 edges

## Surprising Connections (you probably didn't know these)
- `tokentap Project Rules` --semantically_similar_to--> `Strict Engineering Rules`  [INFERRED] [semantically similar]
  CLAUDE.md → prompt.md
- `tokentap Project Rules` --conceptually_related_to--> `tokentap CLI (@onurdrsn/tokentap)`  [INFERRED]
  CLAUDE.md → prompt.md
- `100% Offline & Private` --semantically_similar_to--> `Privacy & Offline-First`  [INFERRED] [semantically similar]
  CLAUDE.md → prompt.md
- `Resilient Parsing` --semantically_similar_to--> `Graceful Degradation`  [INFERRED] [semantically similar]
  CLAUDE.md → prompt.md
- `Zero-Config UX (offline demo, exit 0)` --references--> `demo Mode (synthetic 7-day multi-agent dataset)`  [INFERRED]
  CLAUDE.md → prompt.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **AgentAdapter implementations** — prompt_agentadapter, prompt_claude_code_adapter, prompt_codex_adapter, prompt_cursor_adapter, prompt_copilot_adapter, prompt_aider_adapter [EXTRACTED 1.00]
- **CLI scan pipeline: adapters -> registry -> aggregator -> renderer** — prompt_cli_entry, prompt_adapter_registry, prompt_aggregator, prompt_estimatecostusd, prompt_renderer [INFERRED 0.85]
- **Core tokentap constraints (deps, offline/privacy, resilience, zero-config)** — claude_near_zero_runtime_dependencies, claude_offline_private, claude_resilient_parsing, claude_zero_config_ux [EXTRACTED 1.00]

## Communities (9 total, 1 thin omitted)

### Community 0 - "Project Rules & Spec Concepts"
Cohesion: 0.08
Nodes (31): Stack & Tooling (Node 20+, ESM, strict TS, pnpm, vitest), tokentap Project Rules, pnpm allowBuilds: esbuild, Adapter Registry (concurrent run, dedupe, --since/--agent filter), AgentAdapter interface (id, displayName, detect, parse), AgentId type, Aggregator (summary, --by grouping, top N sessions), aider adapter (.aider.chat.history.md) (+23 more)

### Community 1 - "Adapter Registry & Detection"
Cohesion: 0.13
Nodes (19): aider, claudeCode, codex, anyExists(), copilot, cursor, ADAPTERS, collect() (+11 more)

### Community 2 - "Package Manifest"
Cohesion: 0.08
Nodes (24): author, bin, tokentap, description, devDependencies, @types/node, typescript, vitest (+16 more)

### Community 3 - "Log File Parsing (Claude/Aider)"
Cohesion: 0.18
Nodes (16): parseAiderHistory(), parseCount(), roots(), envPaths(), inWindow(), modifiedSince(), uniqueExistingRoots(), verboseLog() (+8 more)

### Community 4 - "Codex & Generic Usage Extraction"
Cohesion: 0.20
Nodes (18): readTokens(), Tokens, CACHE_READ_KEYS, CACHE_WRITE_KEYS, extractGenericUsage(), visit(), INPUT_KEYS, MODEL_KEYS (+10 more)

### Community 5 - "TypeScript Config"
Cohesion: 0.12
Nodes (16): compilerOptions, esModuleInterop, forceConsistentCasingInFileNames, lib, module, moduleResolution, noEmit, noFallthroughCasesInSwitch (+8 more)

### Community 6 - "Build Config"
Cohesion: 0.20
Nodes (9): ./tsconfig.json, compilerOptions, declaration, noEmit, outDir, rootDir, sourceMap, extends (+1 more)

### Community 7 - "Pricing Engine"
Cohesion: 0.32
Nodes (7): ALIASES, CostEstimate, estimateCostUsd(), KEYS_LONGEST_FIRST, normalizeModel(), PRICING, resolveRate()

## Knowledge Gaps
- **9 isolated node(s):** `@types/node`, `typescript`, `./tsconfig.json`, `claude-code adapter (~/.claude/projects JSONL)`, `codex adapter (~/.codex/sessions JSONL)` (+4 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 73 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **1 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `UsageRecord` connect `Adapter Registry & Detection` to `Log File Parsing (Claude/Aider)`, `Codex & Generic Usage Extraction`, `Pricing Engine`?**
  _High betweenness centrality (0.020) - this node is a cross-community bridge._
- **What connects `@types/node`, `typescript`, `./tsconfig.json` to the rest of the system?**
  _9 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Project Rules & Spec Concepts` be split into smaller, more focused modules?**
  _Cohesion score 0.08170731707317073 - nodes in this community are weakly interconnected._
- **Should `Adapter Registry & Detection` be split into smaller, more focused modules?**
  _Cohesion score 0.13333333333333333 - nodes in this community are weakly interconnected._
- **Should `Package Manifest` be split into smaller, more focused modules?**
  _Cohesion score 0.07692307692307693 - nodes in this community are weakly interconnected._
- **Should `TypeScript Config` be split into smaller, more focused modules?**
  _Cohesion score 0.11764705882352941 - nodes in this community are weakly interconnected._