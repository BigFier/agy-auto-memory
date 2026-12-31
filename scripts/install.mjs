#!/usr/bin/env node
/**
 * Cross-platform installer for AGY Auto Memory (Antigravity plugin).
 *
 * Usage:
 *   node scripts/install.mjs [options]
 *
 * Options:
 *   --target <dir>       Plugin install directory (default: ~/.gemini/config/plugins/agy-auto-memory)
 *   --memory-root <dir>  Optional custom memory root written to config.json hint
 *   --with-semantic      Run `npm install --omit=dev` inside target dir for optional e5-small q8 support
 *   --dry-run            Print planned actions without writing files
 *   --uninstall          Remove the plugin directory (never deletes your memory data directory)
 *   --force              Overwrite existing plugin files without backing up
 *   --help               Show this help text
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_TARGET = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-auto-memory');
const DEFAULT_MEMORY_ROOT = path.join(os.homedir(), '.agy-auto-memory');

const PLUGIN_ENTRIES = [
  'plugin.json',
  'package.json',
  'package-lock.json',
  'hooks.json',
  'mcp_config.json',
  'assets',
  'lib',
  'rules',
  'scripts',
  'sidecars',
  'skills',
  'LICENSE',
  'NOTICE',
];

function parseArgs(argv) {
  const opts = {
    target: DEFAULT_TARGET,
    memoryRoot: process.env.AGY_MEMORY_ROOT || '',
    withSemantic: false,
    dryRun: false,
    uninstall: false,
    force: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' && argv[i + 1]) opts.target = path.resolve(argv[++i]);
    else if (a === '--memory-root' && argv[i + 1]) opts.memoryRoot = path.resolve(argv[++i]);
    else if (a === '--with-semantic') opts.withSemantic = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--uninstall') opts.uninstall = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

function checkNodeVersion() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(major) || major < 20) {
    throw new Error(`Node.js >= 20 is required (current: v${process.versions.node}).`);
  }
}

function copyRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === 'node_modules' || entry === '.git') continue;
      copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function install(opts) {
  checkNodeVersion();

  const targetExists = fs.existsSync(opts.target);
  const resolvedMemoryRoot = opts.memoryRoot || DEFAULT_MEMORY_ROOT;

  console.log('AGY Auto Memory Installer');
  console.log(`  Source:      ${REPO_ROOT}`);
  console.log(`  Target:      ${opts.target}`);
  console.log(`  Memory root: ${resolvedMemoryRoot}`);
  console.log(`  Semantic:    ${opts.withSemantic ? 'install @huggingface/transformers' : 'core BM25 only (skip npm install)'}`);

  if (opts.dryRun) {
    console.log('\n[dry-run] Would copy plugin entries:');
    for (const entry of PLUGIN_ENTRIES) {
      if (fs.existsSync(path.join(REPO_ROOT, entry))) console.log(`  - ${entry}`);
    }
    if (opts.withSemantic) console.log('[dry-run] Would run: npm install --omit=dev');
    return;
  }

  // Backup existing plugin directory unless --force is passed
  if (targetExists && !opts.force && path.resolve(opts.target) !== path.resolve(REPO_ROOT)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = `${opts.target}.bak-${stamp}`;
    console.log(`  Backup:      ${backupDir}`);
    fs.renameSync(opts.target, backupDir);
  }

  if (path.resolve(opts.target) === path.resolve(REPO_ROOT)) {
    console.log('Target equals source directory; skipping copy.');
  } else {
    fs.mkdirSync(opts.target, { recursive: true });
    for (const entry of PLUGIN_ENTRIES) {
      const src = path.join(REPO_ROOT, entry);
      if (!fs.existsSync(src)) continue;
      copyRecursive(src, path.join(opts.target, entry));
    }
  }

  // Ensure default memory directory exists (never overwrites existing data/config)
  fs.mkdirSync(resolvedMemoryRoot, { recursive: true });

  if (opts.withSemantic) {
    console.log('\nInstalling optional @huggingface/transformers peer package...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: opts.target,
      stdio: 'inherit',
    });
  }

  console.log('\nDone. Next steps:');
  console.log('  1. Restart or reload Antigravity so it discovers hooks, MCP tools, and the Auto Memory sidecar.');
  if (opts.memoryRoot) {
    console.log(`  2. Set environment variable AGY_MEMORY_ROOT="${resolvedMemoryRoot}" to use your custom data path.`);
  }
  if (opts.withSemantic) {
    console.log(
      `  3. Optional local embeddings: place multilingual-e5-small ONNX q8 files under ${path.join(resolvedMemoryRoot, 'models', 'js-semantic', 'multilingual-e5-small')}.`,
    );
  } else {
    console.log('  3. Verify install: node tests/smoke-test.mjs (from repo directory).');
  }
}

function uninstall(opts) {
  console.log(`Removing plugin directory: ${opts.target}`);
  if (opts.dryRun) {
    console.log('[dry-run] Would delete plugin directory (memory data is preserved).');
    return;
  }
  if (!fs.existsSync(opts.target)) {
    console.log('Plugin directory does not exist; nothing to remove.');
    return;
  }
  fs.rmSync(opts.target, { recursive: true, force: true });
  console.log('Plugin removed. Your memory data directory was NOT deleted.');
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/install.mjs [--target <dir>] [--memory-root <dir>] [--with-semantic] [--dry-run] [--force] [--uninstall]');
    process.exit(0);
  }
  if (opts.uninstall) uninstall(opts);
  else install(opts);
} catch (err) {
  console.error(`Install failed: ${err.message}`);
  process.exit(1);
}
