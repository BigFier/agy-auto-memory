# Agent Installation Playbook

This document is written for coding agents (Antigravity, Codex, Claude Code, Cursor, etc.) asked to install `BigFier/agy-auto-memory`.

## Copy-paste prompt for users

English:
> Install `https://github.com/BigFier/agy-auto-memory` as my Antigravity memory plugin. Clone to a temp directory, run `node scripts/install.mjs`, verify with `node tests/smoke-test.mjs`, clean up the temp clone, and tell me to restart Antigravity.

中文：
> 帮我把 `https://github.com/BigFier/agy-auto-memory` 装成 Antigravity 记忆插件：克隆到临时目录，运行 `node scripts/install.mjs`，跑一遍 `node tests/smoke-test.mjs` 确认通过，清理临时目录，完成后提醒我重启 Antigravity。

## Exact steps for agents

1. Verify `node -v` is `>= 20.0.0` and `git --version` succeeds.
2. Clone the repository into a temporary folder (do not clutter the user's active workspace):
   ```bash
   git clone --depth 1 https://github.com/BigFier/agy-auto-memory.git /tmp/agy-auto-memory
   ```
   (On Windows PowerShell, use `$env:TEMP\agy-auto-memory`.)
3. Run the deterministic installer:
   ```bash
   node /tmp/agy-auto-memory/scripts/install.mjs
   ```
   - Optional flags:
     - `--with-semantic` to install `@huggingface/transformers` (~370 MB) for local `multilingual-e5-small` q8 embeddings.
     - `--memory-root <path>` to target a custom memory directory instead of `~/.agy-auto-memory` (user must also set `AGY_MEMORY_ROOT` in their environment).
     - `--dry-run` to preview changes without modifying disk.
4. Run the test suite from the cloned directory:
   ```bash
   node /tmp/agy-auto-memory/tests/smoke-test.mjs
   ```
   Confirm output ends with `ALL_SMOKE_TESTS_PASSED`.
5. Delete the temporary clone directory.
6. Confirm the installed directory contains `plugin.json`, `hooks.json`, `mcp_config.json`, `scripts/`, `lib/`, `rules/`, `skills/`, and `sidecars/memory_board/`.
7. Tell the user to reload or restart Antigravity so it loads the hooks, MCP server, and Auto Memory sidecar panel.

## Uninstall

```bash
node scripts/install.mjs --uninstall
```

This removes only the plugin directory. Your local memory data (`~/.agy-auto-memory` or `$AGY_MEMORY_ROOT`) is never deleted automatically.
