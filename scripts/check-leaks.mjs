#!/usr/bin/env node
/**
 * Guard script for local pre-commit checks and GitHub Actions CI.
 * Fails if any tracked/source file contains personal paths, private emails,
 * vendor-specific personal gateway names, or unmasked token patterns.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'models', 'semantic-cache']);
const IGNORE_FILES = new Set(['package-lock.json', 'check-leaks.mjs']);
const TEXT_EXTS = new Set([
  '.mjs',
  '.js',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.svg',
  '.html',
  '.css',
  '.sh',
  '.ps1',
  '.txt',
]);

const FORBIDDEN_PATTERNS = [
  { label: 'Hardcoded Windows user path', re: /C:[\\/]Users[\\/](?!<user>|you|example)[^\\/\s"'`]+/i },
  { label: 'Personal memory root path', re: /E:[\\/]+antigravity-memory/i },
  { label: 'Personal gateway name', re: /workbuddy/i },
  { label: 'Personal local port 18999', re: /\b18999\b/ },
  { label: 'Personal local port 8788', re: /\b8788\b/ },
  { label: 'Personal model default', re: /deepseek-v4\.1-flash/i },
  { label: 'Personal workspace fixture', re: /奇思妙想/ },
  { label: 'Personal email address', re: /[A-Za-z0-9._%+-]+@(?:gmail|qq|163|outlook|hotmail)\.com\b/i },
  { label: 'OpenAI/Anthropic key pattern', re: /\bsk-(?:proj-|ant-|live-)[A-Za-z0-9_-]{16,}\b/ },
  { label: 'GitHub token pattern', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: 'Google API key pattern', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
];

const hits = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name));
      continue;
    }
    if (IGNORE_FILES.has(entry.name)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!TEXT_EXTS.has(ext) && entry.name !== 'LICENSE' && entry.name !== 'NOTICE') continue;

    const fullPath = path.join(dir, entry.name);
    const rel = path.relative(ROOT, fullPath).replace(/\\/g, '/');
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.re.test(line)) {
          hits.push(`${rel}:${i + 1} [${rule.label}] ${line.trim().slice(0, 120)}`);
        }
      }
    }
  }
}

walk(ROOT);

if (hits.length > 0) {
  console.error('Leak check FAILED:');
  for (const h of hits) console.error(`  - ${h}`);
  process.exit(1);
}

console.log('LEAK_CHECK_PASSED: no personal paths, emails, gateway names, or secret patterns found.');
