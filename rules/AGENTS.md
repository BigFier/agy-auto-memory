# AGY Auto Memory Discipline

Persistent, local-first memory is active for this environment. By default, data is stored under `~/.agy-auto-memory` (override with the `AGY_MEMORY_ROOT` environment variable).

## 1. Automatic Recall
- `SessionStart` injects a compact Tier-0 catalog covering global memory (`MEMORY.md`), current workspace memory (`workspaces/<key>/MEMORY.md`), `PLAN.md`, the latest handoff ledger, and promoted skills.
- `PreInvocation` runs hybrid recall (bilingual BM25 + optional local `multilingual-e5-small` q8 embeddings with echo suppression) and injects relevant Tier-1 summaries plus top Tier-2 excerpts before the model responds.
- Treat injected memories as factual priors to verify against current workspace files, not blind overrides.

## 2. Writing Durable Memory via MCP
- **Cross-project user preferences or rules** that apply across unrelated workspaces -> `memory_note` with `scope: "global"`.
- **Project decisions, conventions, or verified bug root causes** -> `memory_note` with `scope: "workspace"`.
- **Multi-step project roadmap** -> maintain `memory_plan` (`PLAN.md`).
- **Repeated workflows or verified fix checklists** -> `memory_skill` (`evidenceCount >= 2` auto-promotes).
- **Historical lookups** -> `memory_search` (`includeArchive: true`) and `memory_read`.
- Never store API keys, tokens, or passwords in memory notes. (Automatic secret redaction acts as a safety net, not a substitute.)

## 3. Handoff Hygiene
- Context watermark alerts are disabled by default. Enable `handoffWatermarkEnabled` in `config.json` or the sidecar workbench if you want proactive rotation reminders.
- Call `memory_handoff` with all four required sections (`status`, `goal`, `failedAttempts`, `nextSteps`) when wrapping up or rotating a long session.
- For broad codebase scans or log inspection, consider delegating to subagents and keeping concise conclusions in `PLAN.md`.
