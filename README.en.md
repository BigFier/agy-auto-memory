<p align="center">
  <img src="assets/hero-en.svg" alt="AGY Auto Memory — So Antigravity remembers your projects and habits" width="100%" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="docs/INSTALL_FOR_AGENTS.md">Agent Install Guide</a> · <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.0-2563EB?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-111827?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-BSD--3--Clause-10B981?style=flat-square" />
  <img alt="Privacy" src="https://img.shields.io/badge/storage-local_only-334155?style=flat-square" />
</p>

---

Every new chat starts from scratch. Rules you set last week, ports you fixed, and mistakes you already ruled out all have to be explained again.

**AGY Auto Memory** keeps those notes as plain files on your own computer. When you open a chat or ask a question, it pulls back what matters—so you don't repeat yourself.

<p align="center">
  <img src="assets/before-after-en.svg" alt="Before and after installing AGY Auto Memory" width="100%" />
</p>

## How to install (pick one)

### Option 1: Let your AI assistant install it (easiest)

Paste this into Antigravity (or Claude Code, Codex, Cursor):

```text
Install https://github.com/BigFier/agy-auto-memory as my Antigravity memory plugin.
Clone it to a temp directory, run `node scripts/install.mjs`, verify with `node tests/smoke-test.mjs`,
clean up the temp clone, and remind me to restart Antigravity.
```

### Option 2: One-line command

Requires **Node.js 20+** and **Git**.

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.sh | bash
```

**Windows (PowerShell)**

```powershell
iwr -useb https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.ps1 | iex
```

**Restart Antigravity once after installing.** A new **Auto Memory** panel will appear in the side pane.

> Want to preview first? Clone the repo and run `node scripts/install.mjs --dry-run` before installing for real.

## What it looks like

Open the **Auto Memory** side panel anytime to browse, edit, or search your notes, progress board, handoffs, and daily logs:

<p align="center">
  <img src="assets/panel-preview-en.svg" alt="AGY Auto Memory Sidecar Workbench Preview" width="100%" />
</p>

## Everyday usage

Most of the time it runs quietly on its own. When you want to steer it directly, just say it plainly:

| You say | What happens |
| --- | --- |
| "Remember this project always uses port 8080." | Saved to this project's folder only—never leaks into other projects. |
| "Remember to always reply like this everywhere." | Saved as a global rule across all workspaces. |
| "I'm opening a new chat—write a handoff." | Generates a 4-part summary (status, goal, what failed, next steps). |
| "Forget that old note." | Moves it out of active memory into archive. |

## Is my data safe?

- **Local only**: Everything lives in `~/.agy-auto-memory` as plain Markdown and JSON files you can open, back up, or delete anytime.
- **No account, no cloud**: Zero sign-in, zero remote servers, zero telemetry.
- **Automatic redaction**: Common API keys, tokens, bearer headers, and JWTs are replaced with `[REDACTED_SECRET]` before saving.
- **Safe uninstall**: `node scripts/install.mjs --uninstall` removes only the plugin—**your saved memories stay intact**.

---

## FAQ

<details>
<summary><strong>Will memories from different projects get mixed up?</strong></summary>

No. Each workspace gets its own isolated folder. Only notes marked global apply everywhere. Cross-workspace search can be turned off in settings.

</details>

<details>
<summary><strong>Can I store the folder on a different drive?</strong></summary>

Yes. Set `AGY_MEMORY_ROOT` (for example, `D:\my-memory`) and restart Antigravity.

</details>

<details>
<summary><strong>Do I need to download any AI models?</strong></summary>

No. Built-in bilingual BM25 keyword search works immediately with zero downloads and zero external endpoints. Optional local embeddings and gateway summarization are covered below.

</details>

---

## Under the hood (architecture, tools & config)

### How a turn flows

<p align="center">
  <img src="assets/architecture-en.svg" alt="AGY Auto Memory Architecture" width="100%" />
</p>

| Hook | Runs when | What it does |
| --- | --- | --- |
| `SessionStart` | Opening a chat | Injects a compact Tier-0 catalog (global rules, workspace memory index, `PLAN.md`, latest handoff ledger, promoted skills). |
| `PreInvocation` | Before each reply | Searches local memories (BM25 + optional local `e5-small` q8), runs echo suppression, and injects Tier-1 summaries plus targeted Tier-2 excerpts. |
| `Stop` | End of a turn | Runs a detached worker to archive the turn, write daily logs, redact secrets, prune stale records, and optionally consolidate via a local OpenAI-compatible gateway. |

### Progressive disclosure budgets

<p align="center">
  <img src="assets/tiers-en.svg" alt="Tier-0, Tier-1, and Tier-2 recall budgets" width="100%" />
</p>

<details>
<summary><strong>Show all 9 MCP tools &amp; technical details</strong></summary>

| Tool | Purpose |
| --- | --- |
| `memory_search` | Hybrid search across global memory, current and cross-workspace notes, logs, plans, handoffs, skills, and archived transcripts. |
| `memory_read` | Read a memory file by path or shortcut (`global`, `workspace`, `plan`, `handoff`). Strictly confined to the memory root. |
| `memory_note` | Save a `decision`, `rule`, `pitfall`, `preference`, `fact`, or `episode` note with deduplication and optional `pinned: true`. |
| `memory_plan` | Read or update workspace `handoff/PLAN.md` (previous revisions auto-archive to `plan-archive/`). |
| `memory_handoff` | Write a strict 4-section cross-window handoff ledger. |
| `memory_reflect` | Append a structured daily reflection (`achievements`, `lessons`, `nextSteps`). |
| `memory_skill` | Record or auto-promote reusable fix checklists (`evidenceCount >= 2`). |
| `memory_forget` | Archive/remove an outdated record by its `mem_<32hex>` anchor ID. |
| `memory_status` | Inspect storage paths, layer counts, workspace key mapping, and local semantic engine readiness. |

Additional details:
- **Echo veto** (`lib/semantic-decide.mjs`) filters out declarative restatements while keeping explicit questions and error reports active.
- **Write hygiene & Windows-safe IO**: blocks raw JSON dumps, base64 blobs, and GBK/UTF-8 mojibake; atomic writes retry transient `EPERM`/`EBUSY` locks on Windows.
- **Optional local LLM gateway**: off by default (`llmConsolidateEnabled: false`). Works with any OpenAI-compatible `/v1` server (Ollama, vLLM, llama.cpp) for turn summaries, 30-day log distillation, duplicate compaction, and whiteboard refreshes. Falls back to deterministic rules when offline.

</details>

<details>
<summary><strong>Show folder layout, config.json &amp; optional local embeddings</strong></summary>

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

| Key | Default | Description |
| --- | --- | --- |
| `semanticEnabled` | `true` | Enable local `e5-small` q8 fusion when package and ONNX weights exist; falls back to BM25 otherwise. |
| `crossWorkspaceRecall` | `true` | Allow searching memories from other workspaces. |
| `echoSuppressionEnabled` | `true` | Suppress redundant declarative echoes. |
| `handoffWatermarkEnabled` | `false` | Optional reminder to hand off when context usage crosses `handoffWatermark`. |
| `tier0MaxTokens` | `800` | Startup catalog token budget. |
| `maxInjectChars` | `4200` | Maximum injected characters per hook call. |
| `llmConsolidateEnabled` | `false` | Enable optional local OpenAI-compatible gateway summarization. |
| `llmBaseUrl` | `http://127.0.0.1:8080/v1` | OpenAI-compatible endpoint base URL. |
| `llmModel` | `local-model` | Model ID sent to the configured gateway. |
| `forgetAfterDays` | `14` | Archive unpinned, non-rule workspace notes idle longer than this threshold. |
| `archiveRetentionDays` | `90` | Retention window for raw `.jsonl` archives. |

Optional local embeddings (`multilingual-e5-small` q8):
1. Install optional peer package: `node scripts/install.mjs --with-semantic`
2. Place `multilingual-e5-small/onnx/model_quantized.onnx` and tokenizer files under `~/.agy-auto-memory/models/js-semantic/multilingual-e5-small/` (or set `AGY_SEMANTIC_MODEL_DIR`).
3. Remote downloads are disabled in code (`env.allowRemoteModels = false`).

</details>

<details>
<summary><strong>Developer commands</strong></summary>

```bash
git clone --depth 1 https://github.com/BigFier/agy-auto-memory.git
cd agy-auto-memory
npm test                                 # Smoke test suite
npm run check:leaks                      # Personal path & secret scanner
node scripts/install.mjs --dry-run       # Preview install
node scripts/install.mjs --uninstall     # Remove plugin only (keeps data)
```

See [`docs/INSTALL_FOR_AGENTS.md`](docs/INSTALL_FOR_AGENTS.md), [`SECURITY.md`](SECURITY.md), and [`CONTRIBUTING.md`](CONTRIBUTING.md).

</details>

## Credits & license

Released under the [BSD 3-Clause License](LICENSE). See [NOTICE](NOTICE) for attribution.

Architectural ideas, workspace key encoding, the 4-section handoff gate, and activation decision artifacts (`lib/semantic-decide.mjs`, `lib/policies/*.json`) are adapted from [Aik358/dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory) (BSD 3-Clause).
