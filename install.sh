#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${AGY_MEMORY_REPO_URL:-https://github.com/BigFier/agy-auto-memory.git}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 20 is required." >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required." >&2
  exit 1
fi

echo "Cloning ${REPO_URL}..."
git clone --depth 1 "$REPO_URL" "$TMP_DIR/agy-auto-memory" >/dev/null
node "$TMP_DIR/agy-auto-memory/scripts/install.mjs" "$@"
