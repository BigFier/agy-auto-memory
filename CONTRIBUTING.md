# Contributing

Contributions are welcome—bug fixes, documentation improvements, cross-platform fixes, and focused feature PRs.

## Before opening a pull request

1. Keep changes minimal and scoped to a single issue or feature.
2. Run all checks locally:
   ```bash
   npm test
   npm run check:leaks
   ```
3. Do **not** include:
   - `node_modules/`
   - Local memory data or ONNX model files
   - Personal file paths, emails, private hostnames, or API keys
4. Keep documentation neutral and clear (no hype or marketing filler).
5. Preserve upstream BSD 3-Clause attribution in `LICENSE` and `NOTICE`.

## Reporting issues

Use the issue templates under `.github/ISSUE_TEMPLATE/` and include your OS, Node.js version, Antigravity version, and any relevant error output (with personal paths and tokens removed).
