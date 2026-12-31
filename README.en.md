<p align="center">
  <img src="assets/hero-en.png" alt="AGY Auto Memory — Auto-memory. Never repeat yourself." width="100%" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="docs/INSTALL_FOR_AGENTS.md">Agent Install Guide</a> · <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.0-2563EB?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-0F172A?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-BSD--3--Clause-059669?style=flat-square" />
  <img alt="Local" src="https://img.shields.io/badge/storage-local_only-475569?style=flat-square" />
</p>

---

The most tiring part of working across chats is **re-explaining everything from scratch** every time you open a new window—your writing tone, citation style, travel budget, project ports, or where you left off last night.

**AGY Auto Memory works automatically.** You don't have to maintain manual notes or paste old summaries back in:

- **Saves automatically**: After each turn, a background worker logs key decisions, preferences, and progress as plain local files.
- **Recalls automatically**: When you open a new window or ask a question, relevant excerpts come back before the model replies.
- **Stays organized and safe**: Every folder/project is isolated, global habits live in their own file, and API keys/tokens are redacted before writing to disk.

Whether you're writing reports, doing humanities/social-science research, planning daily life, or building software, you stop repeating yourself.

<p align="center">
  <img src="assets/compare-en.png" alt="Before and after AGY Auto Memory" width="100%" />
</p>

## Install (pick one)

### Option 1: Let your AI install it (easiest)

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

**Restart Antigravity once after installing.** You'll see the **Auto Memory** panel in the side pane.

> Want to preview first? Clone the repo and run `node scripts/install.mjs --dry-run`.

## Real side panel screenshot

Browse, edit, and search your automatically captured notes, progress board, handoffs, and daily logs inside Antigravity (shown with sample demo data; UI is currently in Chinese):

<p align="center">
  <img src="assets/workbench-demo.png" alt="AGY Auto Memory side panel screenshot" width="100%" />
</p>

## Everyday examples

Most of the time it just works in the background. When you want to be explicit, say it plainly:

| Area | What you might say | What happens |
| :--- | :--- | :--- |
| **Daily habit** | “Remember: lead with the answer, skip small talk.” | Saved globally and applied across every workspace. |
| **Research & writing** | “Use APA citations, plain prose, and keep terms consistent.” | Saved inside this folder only—carried into drafts and revisions. |
| **Life & planning** | “5 days in Kyoto next month, \$1,500 budget, relaxed pace.” | Saved automatically so later chats already know your constraints. |
| **Reading notes** | “Summarize every book as: core claim, usable quotes, open questions.” | Promoted to a reusable checklist once used twice. |
| **Coding & projects** | “This app runs on port 8080; never hand-edit `dist/`.” | Isolated to this repo only—never leaks into other projects. |
| **Switching chats** | “I'm opening a new window—write a handoff.” | Generates a 4-part summary (status, goal, what failed, next steps). |

## Privacy & uninstall

- **Local only**: Stored under `~/.agy-auto-memory` as plain Markdown and JSON you can open, back up, or delete anytime.
- **No cloud, no sign-in**: Zero accounts, zero remote servers, zero telemetry.
- **Secret redaction**: Common API keys, tokens, bearer headers, and JWTs are replaced with `[REDACTED_SECRET]` before saving.
- **Safe uninstall**: `node scripts/install.mjs --uninstall` removes only the plugin—**your memory folder is preserved**.

---

## FAQ

<details>
<summary><strong>Will notes from different projects or topics get mixed up?</strong></summary>

No. Each folder gets its own isolated directory. Only notes marked global apply everywhere. Cross-workspace search can be toggled off in settings.

</details>

<details>
<summary><strong>Can I move the memory folder to another drive?</strong></summary>

Yes. Set `AGY_MEMORY_ROOT` (for example, `D:\my-memory`) and restart Antigravity.

</details>

<details>
<summary><strong>Do I need to download any models or configure API keys?</strong></summary>

No. Built-in bilingual BM25 keyword search works immediately with zero downloads and zero external endpoints.

</details>

---

## Under the hood

```mermaid
flowchart LR
    A["New chat<br/>SessionStart"] --> B["Before reply<br/>PreInvocation"]
    B --> C["After turn<br/>Stop"]
    C --> D[("Local store<br/>~/.agy-auto-memory")]
    D --> A
    D --> B
```

- **SessionStart**: Injects a compact Tier-0 catalog (project cap 60%, whiteboard & pinned global rules keep a 10% floor).
- **PreInvocation**: Runs BM25 (plus optional local `multilingual-e5-small` q8 fusion `0.7 / 0.3`) with echo veto, injecting Tier-1 summaries and targeted Tier-2 excerpts.
- **Stop**: Spawns a detached worker to archive the turn, append daily logs, redact secrets, and prune stale records; optional OpenAI-compatible local gateway runs summaries and 30-day distillation when enabled.

<details>
<summary><strong>Show all 9 MCP tools</strong></summary>

| Tool | Purpose |
| --- | --- |
| `memory_search` | Hybrid search across global, current, and cross-workspace notes, logs, plans, handoffs, skills, and archives. |
| `memory_read` | Read a file by path or shortcut (`global`, `workspace`, `plan`, `handoff`), confined to the memory root. |
| `memory_note` | Save a `decision`, `rule`, `pitfall`, `preference`, `fact`, or `episode` note with dedup and optional pinning. |
| `memory_plan` | Read or update `handoff/PLAN.md` (old revisions auto-archive). |
| `memory_handoff` | Write a strict 4-section cross-window handoff ledger. |
| `memory_reflect` | Append a structured daily reflection (`achievements`, `lessons`, `nextSteps`). |
| `memory_skill` | Record or auto-promote reusable checklists (`evidenceCount >= 2`). |
| `memory_forget` | Archive/remove an outdated record by `mem_<32hex>` ID. |
| `memory_status` | Inspect storage paths, counts, workspace key, and semantic readiness. |

</details>

<details>
<summary><strong>Show folder layout, config.json &amp; optional local embeddings</strong></summary>

```text
~/.agy-auto-memory/
├── config.json                  # Runtime toggles & budgets
├── MEMORY.md                    # Global cross-project rules
├── hub/procedures.json          # Global crystallized skills
├── recall-stats.json            # Recall & injection counters
├── semantic-cache/              # Optional e5-small q8 vector cache
├── sessions/                    # Hook state & pending Stop jobs
└── workspaces/
    └── --<normalized-path>--/
        ├── MEMORY.md            # Project-scoped durable notes
        ├── YYYY-MM-DD.md        # Daily work logs
        ├── reflections/         # Structured daily reflections
        ├── handoff/             # PLAN.md, plan-archive/, LATEST.md
        ├── hub/procedures.json  # Project crystallized skills
        └── archive/             # Searchable .jsonl archives
```

| Key | Default | Description |
| --- | --- | --- |
| `semanticEnabled` | `true` | Enable local `e5-small` q8 fusion when package and ONNX weights exist; falls back to BM25. |
| `crossWorkspaceRecall` | `true` | Allow searching across workspaces. |
| `echoSuppressionEnabled` | `true` | Filter out declarative restatements. |
| `handoffWatermarkEnabled` | `false` | Optional reminder to hand off when context crosses threshold. |
| `tier0MaxTokens` | `800` | Startup catalog token budget. |
| `maxInjectChars` | `4200` | Max injected characters per hook call. |
| `llmConsolidateEnabled` | `false` | Optional local OpenAI-compatible gateway summarization. |
| `llmBaseUrl` | `http://127.0.0.1:8080/v1` | OpenAI-compatible base URL. |
| `llmModel` | `local-model` | Model ID sent to the local gateway. |
| `forgetAfterDays` | `14` | Archive idle unpinned non-rule workspace notes after this many days. |
| `archiveRetentionDays` | `90` | Retention window for raw `.jsonl` archives. |

Optional local embeddings (`multilingual-e5-small` q8):
1. `node scripts/install.mjs --with-semantic`
2. Place `multilingual-e5-small/onnx/model_quantized.onnx` and tokenizer files under `~/.agy-auto-memory/models/js-semantic/multilingual-e5-small/` (or set `AGY_SEMANTIC_MODEL_DIR`).
3. Remote downloads are disabled in code (`env.allowRemoteModels = false`).

</details>

<details>
<summary><strong>Developer commands</strong></summary>

```bash
git clone --depth 1 https://github.com/BigFier/agy-auto-memory.git
cd agy-auto-memory
npm test                                 # Smoke tests
npm run check:leaks                      # Personal path & secret scan
node scripts/install.mjs --dry-run       # Preview install
node scripts/install.mjs --uninstall     # Remove plugin only (keeps data)
```

More docs: [`docs/INSTALL_FOR_AGENTS.md`](docs/INSTALL_FOR_AGENTS.md) · [`SECURITY.md`](SECURITY.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md)

</details>

## Credits & license

Released under the [BSD 3-Clause License](LICENSE). See [NOTICE](NOTICE) for attribution.

Architectural ideas, workspace key encoding, the 4-section handoff gate, and activation decision artifacts (`lib/semantic-decide.mjs`, `lib/policies/*.json`) are adapted from [Aik358/dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory) (BSD 3-Clause).
