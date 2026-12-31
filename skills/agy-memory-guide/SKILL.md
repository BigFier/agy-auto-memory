---
name: agy-memory-guide
description: Operate and maintain Antigravity's local-first workspace and global memory system (memory_search, memory_read, memory_note, memory_plan, memory_handoff, memory_reflect, memory_skill, memory_forget, memory_status).
---

# AGY Auto Memory Skill

Use this skill when the user asks to remember something permanently, forget an outdated memory, inspect memory status, update the `PLAN.md` whiteboard, or prepare a cross-window handoff.

## Core Tools (via `agy-auto-memory` MCP server)
- `memory_status`: Show the active memory root (`~/.agy-auto-memory` or `$AGY_MEMORY_ROOT`), workspace key mapping, note counts, and local semantic engine readiness.
- `memory_search`: Hybrid search (bilingual BM25 + optional local `multilingual-e5-small` q8 via `@huggingface/transformers`) across global memory, current and cross-workspace notes, daily logs, reflections, skills, and archived transcripts.
- `memory_read`: Read `global`, `workspace`, `plan`, `handoff`, or any path inside the configured memory root.
- `memory_note`: Persist durable rules, decisions, or pitfalls (`scope: "global" | "workspace"`). Use `pinned: true` for rules that should always surface on startup.
- `memory_plan`: Read or update workspace `handoff/PLAN.md` (previous revisions auto-archive).
- `memory_handoff`: Write a strict 4-section cross-window handoff (`status`, `goal`, `failedAttempts`, `nextSteps`).
- `memory_reflect`: Append structured daily reflection (`achievements`, `lessons`, `nextSteps`).
- `memory_skill`: Record or promote reusable operational checklists (`hub/procedures.json`).
- `memory_forget`: Remove an anchored record by `mem_<32hex>` ID and mark its hub item archived.

Always pass the current project root as `workspacePath` when operating on workspace-scoped memory.
