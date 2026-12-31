<p align="center">
  <img src="assets/hero-en.svg" alt="AGY Auto Memory — Local-first persistent memory for Antigravity" width="100%" />
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="docs/INSTALL_FOR_AGENTS.md">Agent Install Guide</a> · <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.0-2563EB?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-111827?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-BSD--3--Clause-10B981?style=flat-square" />
  <img alt="Storage" src="https://img.shields.io/badge/storage-local_Markdown_%2B_JSON-334155?style=flat-square" />
</p>

---

Every new chat starts blank. You repeat the same project constraints, port rules, naming conventions, and dead ends you already resolved last week.

**AGY Auto Memory** stores those decisions as plain Markdown and JSON files on your own disk, isolated per workspace with a separate global layer for cross-project rules. When you open a session or ask a question, hooks bring back only the relevant excerpts—before the model answers.

No cloud account. No vector database server. No background telemetry.

## Quick install

### Let your coding agent install it

Paste this prompt into Antigravity, Claude Code, Codex, or Cursor:

```text
Install https://github.com/BigFier/agy-auto-memory as my Antigravity memory plugin.
Clone it to a temp directory, run `node scripts/install.mjs`, verify with `node tests/smoke-test.mjs`,
clean up the temp clone, and remind me to restart Antigravity.
```

Full machine-friendly instructions live in [`docs/INSTALL_FOR_AGENTS.md`](docs/INSTALL_FOR_AGENTS.md).

### One-line CLI

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.sh | bash
```

**Windows (PowerShell)**

```powershell
iwr -useb https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.ps1 | iex
```

**Manual (from source)**

```bash
git clone --depth 1 https://github.com/BigFier/agy-auto-memory.git
cd agy-auto-memory
node scripts/install.mjs
node tests/smoke-test.mjs
```

Pass `--with-semantic` to install `@huggingface/transformers` (~370 MB) if you want optional local `multilingual-e5-small` q8 embeddings in addition to the built-in BM25 engine.

Restart or reload Antigravity after installing so it picks up the hooks, MCP server, and **Auto Memory** sidecar panel.

## How it works

<p align="center">
  <img src="assets/architecture-en.svg" alt="AGY Auto Memory Architecture" width="100%" />
</p>

Three Antigravity hooks run the loop automatically:

| Hook | Runs when | What it does |
| --- | --- | --- |
| `SessionStart` | Opening a conversation | Injects a compact Tier-0 catalog covering global rules, workspace memory, `PLAN.md`, the latest handoff ledger, and promoted skills. |
| `PreInvocation` | Before each model call | Searches local memories (BM25 + optional local `e5-small` q8), runs echo suppression to avoid repeating what you just stated, and injects ranked Tier-1 summaries plus targeted Tier-2 excerpts. |
| `Stop` | End of a turn | Spawns a detached background worker to archive the turn, append daily Markdown logs, redact secrets, prune expired records, and optionally run consolidation via a local OpenAI-compatible gateway. |

### Progressive disclosure budgets

Instead of dumping entire files into context, recall is split into three fixed-budget tiers:

<p align="center">
  <img src="assets/tiers.svg" alt="Tier-0, Tier-1, and Tier-2 recall budgets" width="100%" />
</p>

- **Tier-0** caps the project catalog at 60% so the whiteboard and pinned global rules always keep at least a 10% floor.
- **Tier-1** lists concise candidates with scope, match mode, score, and stable anchor ID (`mem_<32hex>`).
- **Tier-2** expands only the top matches; everything else stays on disk for explicit `memory_read` calls.

## What's included

| Area | Details |
| --- | --- |
| **Workspace isolation** | Each project maps to its own folder under `~/.agy-auto-memory/workspaces/<key>/`. Global rules stay in `~/.agy-auto-memory/MEMORY.md`. |
| **Hybrid search** | Bilingual Chinese/English BM25 works out of the box with zero downloads. Add `@huggingface/transformers` + a local `multilingual-e5-small` q8 ONNX model for dense/lexical fusion (`0.7 / 0.3`). |
| **Echo veto** | An intent/activation gate (`lib/semantic-decide.mjs`) distinguishes real recall requests from declarative restatements and filler chatter. |
| **4-section handoffs** | `memory_handoff` enforces non-empty `status`, `goal`, `failedAttempts`, and `nextSteps` sections so long-running sessions carry concrete state across windows. |
| **Skill crystallization** | Repeated operational checklists saved via `memory_skill` auto-promote into startup context once `evidenceCount >= 2`. |
| **Secret redaction & hygiene** | Strips common API key, token, and bearer patterns before writing to disk; blocks raw JSON dumps, base64 blobs, and GBK/UTF-8 mojibake. |
| **Windows-safe writes** | Atomic temp-file write with retry backoff handles transient `EPERM`/`EBUSY` file locks on Windows. |
| **Sidecar workbench** | Built-in **Auto Memory** panel in Antigravity: overview stats, note editor, `PLAN.md` whiteboard, handoff ledger viewer, daily logs, skills, archive search, and live settings. |
| **Optional local LLM gateway** | Disabled by default (`llmConsolidateEnabled: false`). Point `llmBaseUrl` at any local OpenAI-compatible `/v1` server (e.g. Ollama, vLLM, llama.cpp) for turn summarization, 30-day log distillation, duplicate compaction, and whiteboard refreshes. Falls back cleanly to deterministic rules if offline. |

## MCP tools (9)

| Tool | Purpose |
| --- | --- |
| `memory_search` | Hybrid search across global memory, current and cross-workspace notes, logs, plans, handoffs, skills, and archived transcripts. |
| `memory_read` | Read a memory file by path or shortcut (`global`, `workspace`, `plan`, `handoff`). Strictly confined to the configured memory root. |
| `memory_note` | Save a durable `decision`, `rule`, `pitfall`, `preference`, `fact`, or `episode` note with deduplication and optional `pinned: true`. |
| `memory_plan` | Read or update workspace `handoff/PLAN.md` (previous revisions auto-archive to `plan-archive/`). |
| `memory_handoff` | Write a strict 4-section cross-window handoff ledger. |
| `memory_reflect` | Append a structured daily reflection (`achievements`, `lessons`, `nextSteps`). |
| `memory_skill` | Record or auto-promote reusable fix checklists (`hub/procedures.json`). |
| `memory_forget` | Archive/remove an outdated record by its `mem_<32hex>` anchor ID. |
| `memory_status` | Inspect storage paths, layer counts, workspace key mapping, and semantic engine readiness. |

## Data layout & configuration

Default root: `~/.agy-auto-memory` (override anywhere via `AGY_MEMORY_ROOT`).

```text
~/.agy-auto-memory/
├── config.json                  # Runtime toggles & budgets
├── MEMORY.md                    # Global cross-project rules & preferences
├── hub/procedures.json          # Global crystallized skills
├── recall-stats.json            # Recall & injection counters
├── semantic-cache/              # Optional incremental e5-small q8 vector cache
├── sessions/                    # Hook state & pending async Stop jobs
└── workspaces/
    └── --<normalized-path>--/
        ├── MEMORY.md            # Project-scoped durable notes
        ├── YYYY-MM-DD.md        # Daily work logs
        ├── reflections/         # Structured daily reflections
        ├── handoff/             # PLAN.md, plan-archive/, LATEST.md
        ├── hub/procedures.json  # Project crystallized skills
        └── archive/             # Searchable .jsonl turn archive & compacted notes
```

### Key `config.json` options

| Key | Default | Description |
| --- | --- | --- |
| `semanticEnabled` | `true` | Enable local `e5-small` q8 fusion when both package and ONNX weights are present. Automatically degrades to BM25 otherwise. |
| `crossWorkspaceRecall` | `true` | Allow `PreInvocation` and `memory_search` to surface relevant memories from other workspaces. |
| `echoSuppressionEnabled` | `true` | Suppress redundant declarative echoes while keeping explicit questions and error reports active. |
| `handoffWatermarkEnabled` | `false` | Optional reminder to write a handoff ledger when context usage crosses `handoffWatermark`. |
| `tier0MaxTokens` | `800` | Startup catalog token budget. |
| `maxInjectChars` | `4200` | Maximum injected characters per hook call. |
| `llmConsolidateEnabled` | `false` | Enable optional local OpenAI-compatible gateway summarization and maintenance. |
| `llmBaseUrl` | `http://127.0.0.1:8080/v1` | OpenAI-compatible endpoint base URL. |
| `llmModel` | `local-model` | Model ID sent to the configured local gateway. |
| `forgetAfterDays` | `14` | Archive unpinned, non-rule workspace notes idle longer than this threshold. |
| `archiveRetentionDays` | `90` | Retention window for raw `.jsonl` session archives. |

### Optional local embeddings (`multilingual-e5-small` q8)

1. Install the optional peer dependency: `node scripts/install.mjs --with-semantic`
2. Place `multilingual-e5-small/onnx/model_quantized.onnx` (and tokenizer files) under:
   `~/.agy-auto-memory/models/js-semantic/multilingual-e5-small/`
   (or set `AGY_SEMANTIC_MODEL_DIR` to point at an existing directory).
3. Remote model downloads are explicitly disabled in code (`env.allowRemoteModels = false`). Everything runs offline on CPU.

## Privacy & security

- All notes, logs, indexes, and vector caches stay on your local disk.
- `memory_read` rejects any path resolving outside the configured memory root.
- Common secret patterns (`sk-...`, `AIza...`, `ghp_...`, `Bearer ...`, JWTs, `api_key=...`) are automatically replaced with `[REDACTED_SECRET]` before persistence.
- Run `npm run check:leaks` before committing changes if you fork or contribute. See [`SECURITY.md`](SECURITY.md) for details.

## Verification & uninstall

```bash
npm test                                 # Run full smoke test suite
npm run check:leaks                      # Scan repo for personal paths or secrets
node scripts/install.mjs --dry-run       # Preview installation without writing files
node scripts/install.mjs --uninstall     # Remove plugin only (preserves your memory data)
```

## Credits & license

Released under the [BSD 3-Clause License](LICENSE). See [NOTICE](NOTICE) for full attribution.

Architectural ideas, workspace key encoding, the 4-section handoff gate, and the activation decision artifacts (`lib/semantic-decide.mjs`, `lib/policies/*.json`) are adapted from [Aik358/dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory) (BSD 3-Clause).
