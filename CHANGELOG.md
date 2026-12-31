# Changelog

All notable changes to `agy-auto-memory` are documented here.

## [1.1.0] - 2026-12-31

Initial public open-source release.

### Added
- Cross-platform one-click installer (`scripts/install.mjs`, `install.sh`, `install.ps1`) with `--dry-run`, `--with-semantic`, `--memory-root`, and `--uninstall`.
- Agent installation playbook (`docs/INSTALL_FOR_AGENTS.md`).
- Automated leak-prevention scanner (`scripts/check-leaks.mjs`) and GitHub Actions CI workflow (Node 20/22).
- Bilingual documentation (`README.md` Chinese homepage, `README.en.md` English) and vector architecture diagrams.
- Built-in **Auto Memory** sidecar workbench with overview stats, note editor, `PLAN.md` whiteboard, handoff viewer, logs, skills, archive search, and settings.
- Hybrid retrieval combining bilingual BM25 with optional offline `multilingual-e5-small` q8 embeddings (`0.7 / 0.3` min-max fusion).
- Progressive Tier-0 / Tier-1 / Tier-2 injection budgets and echo suppression gate (`lib/semantic-decide.mjs`).
- Optional local OpenAI-compatible gateway support (disabled by default) for turn summarization, 30-day log distillation, duplicate compaction, and `PLAN.md` refreshes, with deterministic fallback.
- Secret redaction, write-hygiene validation, and Windows `EPERM`/`EBUSY`-resilient atomic writes.

### Changed
- Default memory root changed to cross-platform `~/.agy-auto-memory` (overridable via `AGY_MEMORY_ROOT`).
- Default `llmConsolidateEnabled` set to `false` so installs work cleanly with zero external endpoints.
- Generalized local gateway placeholders to `http://127.0.0.1:8080/v1` and `local-model`.
- Aligned version metadata across `plugin.json`, `package.json`, `scripts/mcp-server.mjs`, and `sidecars/memory_board/package.json`.
