# tokentap — Project Rules

## Stack & Tooling
- Runtime: Node.js 20+, ESM (`"type": "module"`), TypeScript (`strict: true`).
- Package manager: `pnpm` only. Test runner: `vitest`.
- Zero `any` types anywhere in `src/` or `tests/`.

## Architecture & Constraints
- **Near-zero runtime dependencies:** Prefer Node built-ins (`node:fs`, `node:path`, `node:os`, `node:util` `parseArgs`). No React, Ink, Lodash, or heavy CLI frameworks.
- **100% Offline & Private:** Zero network calls. Never read, store, or print raw user prompts or source code—extract only usage metadata (tokens, model, timestamp, project basename). Mask home paths as `~`.
- **Resilient Parsing:** Missing agent directories or corrupted JSONL lines must never crash the CLI; skip silently unless `--verbose` is set.
- **Zero-Config UX:** `tokentap demo` must run completely offline from any empty directory with exit code `0`.

## Commands
- Typecheck: `pnpm run typecheck`
- Build: `pnpm run build`
- Test: `pnpm run test`

## Verification & Safety
- Run `pnpm run typecheck && pnpm run build && pnpm run test` before finishing any phase.
- Never push to `main` or publish to npm automatically.
