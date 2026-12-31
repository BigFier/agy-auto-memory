import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const GEMINI_ROOT = path.join(os.homedir(), '.gemini');
export const DEFAULT_MEMORY_ROOT = path.join(os.homedir(), '.agy-auto-memory');
export const MEMORY_ROOT = process.env.AGY_MEMORY_ROOT
  ? path.resolve(process.env.AGY_MEMORY_ROOT)
  : DEFAULT_MEMORY_ROOT;
export const GLOBAL_MEMORY_FILE = path.join(MEMORY_ROOT, 'MEMORY.md');
export const GLOBAL_HUB_DIR = path.join(MEMORY_ROOT, 'hub');
export const GLOBAL_BRIEF_DIR = path.join(MEMORY_ROOT, 'global-brief');
export const WORKSPACES_DIR = path.join(MEMORY_ROOT, 'workspaces');
export const WORKSPACES_SUMMARY_FILE = path.join(MEMORY_ROOT, 'workspaces-summary.json');
export const SESSIONS_DIR = path.join(MEMORY_ROOT, 'sessions');
export const RECALL_STATS_FILE = path.join(MEMORY_ROOT, 'recall-stats.json');
export const CONFIG_FILE = path.join(MEMORY_ROOT, 'config.json');
export const SEMANTIC_CACHE_DIR = path.join(MEMORY_ROOT, 'semantic-cache');
export const SEMANTIC_CACHE_FILE = path.join(SEMANTIC_CACHE_DIR, 'e5-small-q8.json');
export const MODELS_DIR = path.join(MEMORY_ROOT, 'models', 'js-semantic');

export const DEFAULT_CONFIG = {
  version: '1.1.0',
  defaultModel: 'auto',
  contextWindow: 256000,
  handoffWatermarkEnabled: false,
  handoffWatermark: 0.75,
  welcomeBackGapMs: 60 * 60 * 1000,
  minPromptLength: 4,
  maxQueryChars: 500,
  maxInjectChars: 4200,
  maxRecallResults: 8,
  archiveRetentionDays: 90,
  semanticEnabled: true,
  crossWorkspaceRecall: true,
  echoSuppressionEnabled: true,
  tier0MaxTokens: 800,
  tier1Limit: 8,
  tier1SnippetChars: 140,
  tier2MaxChars: 2400,
  llmConsolidateEnabled: false,
  autoPromoteGlobalEnabled: false,
  llmBaseUrl: 'http://127.0.0.1:8080/v1',
  llmModel: 'local-model',
  llmTimeoutMs: 20000,
  distillAfterDays: 30,
  forgetAfterDays: 14,
  compactNoteThreshold: 35,
  autoRefreshPlanEnabled: true,
  planRefreshIntervalHours: 4,
};

/**
 * Normalize a workspace path from URI or Windows/POSIX path into a canonical path.
 */
export function normalizeWorkspacePath(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let candidate = raw.trim();
  if (candidate.startsWith('file://')) {
    try {
      const parsed = new URL(candidate);
      candidate = decodeURIComponent(parsed.pathname);
      if (/^\/[A-Za-z]:/.test(candidate)) {
        candidate = candidate.slice(1);
      }
    } catch {
      return null;
    }
  }
  const resolved = path.resolve(candidate);
  return resolved.replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`);
}

/**
 * Extract the primary existing workspace directory from hook payload.
 */
export function resolveWorkspaceFromPayload(payload) {
  const candidates = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : [];
  for (const item of candidates) {
    const resolved = normalizeWorkspacePath(item);
    if (!resolved) continue;
    try {
      if (fs.statSync(resolved).isDirectory()) return resolved;
    } catch {
      // Ignore unreachable candidate paths
    }
  }
  return null;
}

/**
 * Encode an absolute workspace path into a readable, collision-safe directory name
 * mirroring dsh-auto-memory style (e.g. D:\projects\my-app -> --D--projects-my-app--).
 */
export function encodeWorkspaceKey(workspacePath) {
  const resolved = normalizeWorkspacePath(workspacePath);
  if (!resolved) return '--global--';
  const normalized = resolved.replace(/[\\/]+$/, '');
  const driveMatch = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(normalized);
  if (driveMatch) {
    const drive = driveMatch[1].toUpperCase();
    const rest = (driveMatch[2] || '')
      .replace(/[\\/]+/g, '-')
      .replace(/[<>:"|?*]/g, '_');
    return rest ? `--${drive}--${rest}--` : `--${drive}--`;
  }
  const clean = normalized
    .replace(/^[\\/]+/, '')
    .replace(/[\\/]+/g, '-')
    .replace(/[<>:"|?*]/g, '_');
  return `--${clean || 'root'}--`;
}

export function getWorkspacePaths(workspacePath) {
  const key = encodeWorkspaceKey(workspacePath);
  const root = path.join(WORKSPACES_DIR, key);
  return {
    key,
    workspacePath: normalizeWorkspacePath(workspacePath) || workspacePath,
    root,
    memoryFile: path.join(root, 'MEMORY.md'),
    hubDir: path.join(root, 'hub'),
    reflectionsDir: path.join(root, 'reflections'),
    handoffDir: path.join(root, 'handoff'),
    planFile: path.join(root, 'handoff', 'PLAN.md'),
    planArchiveDir: path.join(root, 'handoff', 'plan-archive'),
    archiveDir: path.join(root, 'archive'),
    metaFile: path.join(root, 'meta.json'),
  };
}

export function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatLocalTime(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
