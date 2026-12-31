# Security Policy

## Privacy model

- `agy-auto-memory` stores all memories, logs, archives, and optional vector caches locally under `~/.agy-auto-memory` (or `$AGY_MEMORY_ROOT`).
- No telemetry or remote analytics are collected.
- Optional local semantic inference explicitly sets `env.allowRemoteModels = false`.
- The optional LLM consolidation gateway is **disabled by default** (`llmConsolidateEnabled: false`). When enabled by the user, text is sent only to the configured `llmBaseUrl` (intended for local loopback servers) after secret redaction.

## Built-in safeguards

- `memory_read` confines file reads strictly inside the configured memory root and rejects path traversal.
- `lib/redact.mjs` redacts common API keys, bearer tokens, JWTs, and password-style assignments before writing memory files.
- `scripts/check-leaks.mjs` runs in CI to block accidental personal paths, emails, and key patterns in repository commits.

## Reporting a vulnerability

If you discover a security issue (such as path traversal, unsafe HTML rendering in the sidecar UI, or a secret-redaction bypass), please open a private security advisory on GitHub or report it responsibly without posting real credentials or private data in public issues.
