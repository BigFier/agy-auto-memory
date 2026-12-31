import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  appendAnchoredRecord,
  createMemoryId,
  parseAnchoredMarkdown,
  removeAnchoredRecord,
  updateAnchoredRecord,
} from './anchor.mjs';
import { writeFileAtomicWithRetry, writeJsonAtomicWithRetry } from './fs-atomic.mjs';
import {
  CONFIG_FILE,
  DEFAULT_CONFIG,
  GLOBAL_BRIEF_DIR,
  GLOBAL_HUB_DIR,
  GLOBAL_MEMORY_FILE,
  MEMORY_ROOT,
  RECALL_STATS_FILE,
  SESSIONS_DIR,
  WORKSPACES_DIR,
  WORKSPACES_SUMMARY_FILE,
  formatLocalDate,
  formatLocalTime,
  getWorkspacePaths,
} from './paths.mjs';
import { checkWriteHygiene, isTailDuplicate, redactSecrets } from './redact.mjs';

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, value) {
  const res = writeJsonAtomicWithRetry(filePath, value);
  if (!res.ok) {
    throw new Error(res.error || `Failed to write ${filePath}`);
  }
  return res;
}

function ensureHubFiles(hubDir) {
  fs.mkdirSync(hubDir, { recursive: true });
  for (const name of ['facts.json', 'episodes.json', 'procedures.json']) {
    const file = path.join(hubDir, name);
    if (!fs.existsSync(file)) {
      writeJsonAtomic(file, { version: 1, items: [] });
    }
  }
}

export function ensureMemoryRoot() {
  fs.mkdirSync(MEMORY_ROOT, { recursive: true });
  fs.mkdirSync(GLOBAL_BRIEF_DIR, { recursive: true });
  fs.mkdirSync(WORKSPACES_DIR, { recursive: true });
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  ensureHubFiles(GLOBAL_HUB_DIR);

  if (!fs.existsSync(CONFIG_FILE)) {
    writeJsonAtomic(CONFIG_FILE, DEFAULT_CONFIG);
  }
  if (!fs.existsSync(GLOBAL_MEMORY_FILE)) {
    fs.writeFileSync(
      GLOBAL_MEMORY_FILE,
      '# Global User Memory (用户级全局记忆)\n\n> 存放跨所有工作区通用的规则、个人偏好、长期规范与工作习惯。\n',
      'utf8',
    );
  }
  if (!fs.existsSync(WORKSPACES_SUMMARY_FILE)) {
    writeJsonAtomic(WORKSPACES_SUMMARY_FILE, { updatedAt: new Date().toISOString(), workspaces: {} });
  }
  if (!fs.existsSync(RECALL_STATS_FILE)) {
    writeJsonAtomic(RECALL_STATS_FILE, { totalRecalls: 0, totalInjections: 0, byWorkspace: {} });
  }
}

export function loadConfig() {
  ensureMemoryRoot();
  const raw = readJsonSafe(CONFIG_FILE, {});
  return { ...DEFAULT_CONFIG, ...(raw && typeof raw === 'object' ? raw : {}) };
}

export function ensureWorkspaceLayout(workspacePath) {
  ensureMemoryRoot();
  if (!workspacePath) return null;
  const ws = getWorkspacePaths(workspacePath);
  fs.mkdirSync(ws.root, { recursive: true });
  fs.mkdirSync(ws.reflectionsDir, { recursive: true });
  fs.mkdirSync(ws.handoffDir, { recursive: true });
  fs.mkdirSync(ws.planArchiveDir, { recursive: true });
  fs.mkdirSync(ws.archiveDir, { recursive: true });
  ensureHubFiles(ws.hubDir);

  if (!fs.existsSync(ws.memoryFile)) {
    fs.writeFileSync(
      ws.memoryFile,
      `# Workspace Memory (${ws.workspacePath})\n\n> 存放当前工作区专属的架构决策、规范约定、核心踩坑与长期事实。\n`,
      'utf8',
    );
  }

  const meta = readJsonSafe(ws.metaFile, null);
  const nowIso = new Date().toISOString();
  if (!meta) {
    writeJsonAtomic(ws.metaFile, {
      key: ws.key,
      workspacePath: ws.workspacePath,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      noteCount: 0,
    });
  }
  return ws;
}

export function touchWorkspaceSeen(workspacePath, { summaryLine = null } = {}) {
  const ws = ensureWorkspaceLayout(workspacePath);
  if (!ws) return { previousSeenAt: null, ws: null };
  const meta = readJsonSafe(ws.metaFile, {});
  const previousSeenAt = meta.lastSeenAt || null;
  const nowIso = new Date().toISOString();
  writeJsonAtomic(ws.metaFile, {
    ...meta,
    key: ws.key,
    workspacePath: ws.workspacePath,
    lastSeenAt: nowIso,
  });

  const summary = readJsonSafe(WORKSPACES_SUMMARY_FILE, { updatedAt: nowIso, workspaces: {} });
  const prevEntry = summary.workspaces[ws.key] || {};
  summary.updatedAt = nowIso;
  summary.workspaces[ws.key] = {
    workspacePath: ws.workspacePath,
    lastActiveAt: nowIso,
    lastSummary: summaryLine || prevEntry.lastSummary || '',
  };
  writeJsonAtomic(WORKSPACES_SUMMARY_FILE, summary);
  return { previousSeenAt, ws };
}

function markHubItemArchived(hubDir, id, reason = 'forgotten', nowIso = new Date().toISOString()) {
  if (!fs.existsSync(hubDir)) return 0;
  let updated = 0;
  for (const hubName of ['facts.json', 'episodes.json', 'procedures.json']) {
    const hp = path.join(hubDir, hubName);
    const data = readJsonSafe(hp, null);
    if (!data || !Array.isArray(data.items)) continue;
    let changed = false;
    for (const item of data.items) {
      if (item.id === id && !item.archived) {
        item.archived = true;
        item.archivedAt = nowIso;
        item.archivedReason = reason;
        changed = true;
        updated += 1;
      }
    }
    if (changed) writeJsonAtomic(hp, data);
  }
  return updated;
}

function normalizeTitleKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\[pinned\]/g, '')
    .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, '')
    .trim();
}

function extractVariantMarker(title) {
  const matches =
    String(title || '')
      .toLowerCase()
      .match(/\d+|(?:figure|fig|table|phase|step|option|scheme|part|图|表|方案|阶段)\s*[a-z0-9]+/gi) || [];
  return matches.map((m) => m.toLowerCase().replace(/\s+/g, '')).join('|');
}

function toBigramSet(text) {
  const norm = String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, '');
  const set = new Set();
  for (let i = 0; i < norm.length - 1; i++) {
    set.add(norm.slice(i, i + 2));
  }
  if (set.size === 0 && norm) set.add(norm);
  return set;
}

function textBigramSimilarity(a, b) {
  const sa = toBigramSet(a);
  const sb = toBigramSet(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const g of sa) {
    if (sb.has(g)) inter += 1;
  }
  return (2 * inter) / (sa.size + sb.size);
}

function parseRecordedAtMs(recordedAtStr, fallbackMs = Date.now()) {
  const raw = String(recordedAtStr || '').trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2})(?::(\d{2}))?)?/.exec(raw);
  if (m) {
    const timePart = m[2] ? `${m[2]}:${m[3] || '00'}` : '00:00:00';
    const ts = Date.parse(`${m[1]}T${timePart}`);
    if (Number.isFinite(ts)) return ts;
  }
  return Number.isFinite(fallbackMs) ? fallbackMs : Date.now();
}

function upsertHubItem(hubDir, fileName, item) {
  ensureHubFiles(hubDir);
  const filePath = path.join(hubDir, fileName);
  const data = readJsonSafe(filePath, { version: 1, items: [] });
  const items = Array.isArray(data.items) ? data.items : [];
  const idx = items.findIndex((x) => x.id === item.id);
  if (idx >= 0) {
    items[idx] = { ...items[idx], ...item };
  } else {
    items.push(item);
  }
  writeJsonAtomic(filePath, { version: 1, items });
}

export function addMemoryNote({
  workspacePath = null,
  scope = 'workspace',
  category = 'decision',
  title = '',
  content = '',
  pinned = false,
  source = 'agent',
}) {
  const cleanTitle = redactSecrets(String(title || '')).trim();
  const cleanContent = redactSecrets(String(content || '')).trim();
  const hygiene = checkWriteHygiene(`${cleanTitle}\n${cleanContent}`);
  if (!hygiene.ok) return { ok: false, error: hygiene.reason };

  const targetScope = scope === 'global' || !workspacePath ? 'global' : 'workspace';
  let targetFile = GLOBAL_MEMORY_FILE;
  let targetHub = GLOBAL_HUB_DIR;
  let defaultHeader = '# Global User Memory (用户级全局记忆)';

  if (targetScope === 'workspace') {
    const ws = ensureWorkspaceLayout(workspacePath);
    targetFile = ws.memoryFile;
    targetHub = ws.hubDir;
    defaultHeader = `# Workspace Memory (${ws.workspacePath})`;
  } else {
    ensureMemoryRoot();
  }

  const now = new Date();
  const dateStr = formatLocalDate(now);
  const heading = cleanTitle ? `## ${cleanTitle}` : `## [${category}] ${dateStr}`;
  const pinTag = pinned ? ' [PINNED]' : '';

  // Deduplicate exact identical title + content in target hub
  const hubFile = category === 'episode' ? 'episodes.json' : 'facts.json';
  const existingHub = readJsonSafe(path.join(targetHub, hubFile), { items: [] });
  const dup = (existingHub.items || []).find(
    (x) =>
      !x.archived &&
      x.title === (cleanTitle || heading.replace(/^##\s*/, '')) &&
      x.content === cleanContent,
  );
  if (dup) {
    return { ok: true, id: dup.id, scope: targetScope, filePath: targetFile, deduplicated: true };
  }

  // Near-duplicate in-place merge & pinned shadow guard for both workspace and global non-pinned writes
  if (!pinned && fs.existsSync(targetFile)) {
    const resolvedTitle = cleanTitle || heading.replace(/^##\s*/, '');
    const titleKey = normalizeTitleKey(resolvedTitle);
    const compatibleCats = new Set(['fact', 'decision', 'pitfall', 'preference', 'rule']);
    const existingRecords = getAnchoredRecords(targetFile);
    for (let idx = existingRecords.length - 1; idx >= 0; idx--) {
      const parsed = parseMarkdownNoteMeta(existingRecords[idx].body, existingRecords[idx].id);
      if (extractVariantMarker(parsed.title) !== extractVariantMarker(resolvedTitle)) continue;

      const sameTitle = titleKey.length >= 3 && normalizeTitleKey(parsed.title) === titleKey;
      const titleSim = textBigramSimilarity(parsed.title, resolvedTitle);
      const bodySim = textBigramSimilarity(parsed.content, cleanContent);
      const similar = (titleSim >= 0.72 && bodySim >= 0.58) || bodySim >= 0.65;

      // Never create an unpinned paraphrase shadowing an existing [PINNED] rule/preference
      if (parsed.pinned) {
        const shadowsPinned =
          sameTitle ||
          similar ||
          (titleSim >= 0.5 && bodySim >= 0.5) ||
          bodySim >= 0.62;
        if (shadowsPinned) {
          return {
            ok: true,
            id: existingRecords[idx].id,
            scope: targetScope,
            filePath: targetFile,
            deduplicated: true,
            matchedPinned: true,
          };
        }
        continue;
      }

      const sameCategory =
        parsed.category === category ||
        (compatibleCats.has(parsed.category) && compatibleCats.has(category));
      if (!sameCategory) continue;

      if (sameTitle || (titleSim >= 0.72 && bodySim >= 0.58)) {
        const merged = updateMemoryNote({
          workspacePath: targetScope === 'workspace' ? workspacePath : null,
          id: existingRecords[idx].id,
          title: resolvedTitle || parsed.title,
          content: cleanContent,
          category,
          pinned: parsed.pinned,
        });
        if (merged.ok) {
          return {
            ok: true,
            id: existingRecords[idx].id,
            scope: targetScope,
            filePath: targetFile,
            deduplicated: true,
            mergedInPlace: true,
          };
        }
      }
    }
  }

  const body = `${heading}${pinTag}\n- 类型: ${category} | 记录时间: ${dateStr} ${formatLocalTime(now)}\n${cleanContent}`;

  const id = createMemoryId();
  const appended = appendAnchoredRecord(targetFile, { defaultHeader, body, id });
  if (!appended.ok) return appended;

  upsertHubItem(targetHub, hubFile, {
    id,
    scope: targetScope,
    category,
    title: cleanTitle || heading.replace(/^##\s*/, ''),
    content: cleanContent,
    pinned: Boolean(pinned),
    source,
    filePath: targetFile,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    hitCount: 0,
    archived: false,
  });

  if (targetScope === 'workspace') {
    const ws = getWorkspacePaths(workspacePath);
    const meta = readJsonSafe(ws.metaFile, {});
    writeJsonAtomic(ws.metaFile, { ...meta, noteCount: (meta.noteCount || 0) + 1, lastSeenAt: now.toISOString() });
  }

  return { ok: true, id, scope: targetScope, filePath: targetFile };
}

export function appendDailyLog({
  workspacePath,
  date = formatLocalDate(),
  time = formatLocalTime(),
  topic = '工作记录',
  bullets = [],
  files = [],
  errors = [],
  conversationId = null,
  stepIndex = null,
}) {
  if (!workspacePath) return { ok: false, error: 'workspacePath is required for daily log.' };
  const ws = ensureWorkspaceLayout(workspacePath);
  const logFile = path.join(ws.root, `${date}.md`);

  const cleanTopic = redactSecrets(String(topic || '工作记录')).trim().slice(0, 80);
  const cleanBullets = (bullets || [])
    .map((b) => redactSecrets(String(b || '')).trim())
    .filter(Boolean)
    .slice(0, 8);
  const cleanFiles = (files || [])
    .map((f) => redactSecrets(String(f || '')).trim())
    .filter(Boolean)
    .slice(0, 12);
  const cleanErrors = (errors || [])
    .map((e) => redactSecrets(String(e || '')).trim())
    .filter(Boolean)
    .slice(0, 4);

  if (cleanBullets.length === 0 && cleanFiles.length === 0 && cleanErrors.length === 0) {
    return { ok: false, error: 'Nothing substantive to log.' };
  }

  const lines = [`## ${cleanTopic}（${time}）`];
  for (const b of cleanBullets) lines.push(`- ${b}`);
  if (cleanFiles.length) lines.push(`- 涉及文件: ${cleanFiles.join(', ')}`);
  if (cleanErrors.length) lines.push(`- 异常/避坑: ${cleanErrors.join('；')}`);
  if (conversationId) {
    const stepSuffix = typeof stepIndex === 'number' && stepIndex >= 0 ? ` | 步序: ${stepIndex}` : '';
    lines.push(`- 会话ID: ${conversationId}${stepSuffix}`);
  }

  const body = lines.join('\n');
  const hygiene = checkWriteHygiene(body);
  if (!hygiene.ok) return { ok: false, error: hygiene.reason };

  if (fs.existsSync(logFile)) {
    const existingText = fs.readFileSync(logFile, 'utf8');
    if (isTailDuplicate(existingText, body, 60)) {
      return { ok: true, filePath: logFile, deduplicated: true };
    }
  }

  const res = appendAnchoredRecord(logFile, {
    defaultHeader: `# Daily Log ${date} (${ws.workspacePath})`,
    body,
  });

  if (res.ok) {
    touchWorkspaceSeen(workspacePath, { summaryLine: `${date} ${time} ${cleanTopic}` });
  }
  return res;
}

export function writeReflection({
  workspacePath,
  date = formatLocalDate(),
  achievements = '',
  lessons = '',
  nextSteps = '',
}) {
  if (!workspacePath) return { ok: false, error: 'workspacePath is required.' };
  const ws = ensureWorkspaceLayout(workspacePath);
  const file = path.join(ws.reflectionsDir, `${date}.md`);

  const parts = [
    `## 每日复盘（${date} ${formatLocalTime()}）`,
    `### 成果\n${redactSecrets(achievements || '无新增记录').trim()}`,
    `### 教训\n${redactSecrets(lessons || '暂无').trim()}`,
    `### 下一步\n${redactSecrets(nextSteps || '待定').trim()}`,
  ];
  const body = parts.join('\n\n');
  const hygiene = checkWriteHygiene(body);
  if (!hygiene.ok) return { ok: false, error: hygiene.reason };

  return appendAnchoredRecord(file, {
    defaultHeader: `# Daily Reflections ${date} (${ws.workspacePath})`,
    body,
  });
}

export function readPlan({ workspacePath }) {
  if (!workspacePath) return { ok: false, error: 'workspacePath is required.' };
  const ws = ensureWorkspaceLayout(workspacePath);
  if (!fs.existsSync(ws.planFile)) {
    return { ok: true, exists: false, filePath: ws.planFile, content: '' };
  }
  return {
    ok: true,
    exists: true,
    filePath: ws.planFile,
    content: fs.readFileSync(ws.planFile, 'utf8'),
  };
}

export function writePlan({ workspacePath, content }) {
  if (!workspacePath) return { ok: false, error: 'workspacePath is required.' };
  const clean = redactSecrets(String(content || '')).trim();
  const hygiene = checkWriteHygiene(clean);
  if (!hygiene.ok) return { ok: false, error: hygiene.reason };

  const ws = ensureWorkspaceLayout(workspacePath);
  try {
    if (fs.existsSync(ws.planFile)) {
      const prev = fs.readFileSync(ws.planFile, 'utf8');
      if (prev.trim() && prev.trim() !== clean) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        writeFileAtomicWithRetry(path.join(ws.planArchiveDir, `PLAN-${stamp}.md`), prev);
      }
    }
    writeFileAtomicWithRetry(ws.planFile, clean + '\n');
    return { ok: true, filePath: ws.planFile };
  } catch (err) {
    return { ok: false, error: err.message, recoveryPath: err.recoveryPath };
  }
}

/**
 * Write a strict 4-section cross-window handoff ledger matching dsh-auto-memory's hard gate:
 * ## 任务状态 / ## 目标 / ## 已试方案与失败原因 / ## 进度与下一步
 */
export function writeHandoff({
  workspacePath,
  status = '',
  goal = '',
  failedAttempts = '',
  nextSteps = '',
}) {
  if (!workspacePath) return { ok: false, error: 'workspacePath is required.' };
  const fields = [
    ['## 任务状态', status],
    ['## 目标', goal],
    ['## 已试方案与失败原因', failedAttempts],
    ['## 进度与下一步', nextSteps],
  ];

  const rendered = [];
  for (const [heading, raw] of fields) {
    const cleaned = redactSecrets(String(raw || '')).trim();
    if (cleaned.length < 10) {
      return {
        ok: false,
        error: `Handoff hard-gate rejected: section "${heading}" must be at least 10 characters with concrete details.`,
      };
    }
    const hygiene = checkWriteHygiene(cleaned);
    if (!hygiene.ok) return { ok: false, error: `${heading}: ${hygiene.reason}` };
    rendered.push(`${heading}\n${cleaned}`);
  }

  const ws = ensureWorkspaceLayout(workspacePath);
  const now = new Date();
  const stamp = `${formatLocalDate(now)}-${formatLocalTime(now).replace(':', '')}${String(now.getSeconds()).padStart(2, '0')}`;
  const handoffFile = path.join(ws.handoffDir, `handoff-${stamp}.md`);
  const latestFile = path.join(ws.handoffDir, 'LATEST.md');

  const fullText = `# Cross-Window Handoff (${ws.workspacePath})\n\n生成时间: ${now.toISOString()}\n\n${rendered.join('\n\n')}\n`;
  try {
    writeFileAtomicWithRetry(handoffFile, fullText);
    writeFileAtomicWithRetry(latestFile, fullText);
  } catch (err) {
    return { ok: false, error: err.message, recoveryPath: err.recoveryPath };
  }
  touchWorkspaceSeen(workspacePath, { summaryLine: `已生成交接账本 ${path.basename(handoffFile)}` });

  return { ok: true, filePath: handoffFile, latestFile };
}

export function getLatestHandoff(workspacePath) {
  if (!workspacePath) return null;
  const ws = getWorkspacePaths(workspacePath);
  const latest = path.join(ws.handoffDir, 'LATEST.md');
  if (fs.existsSync(latest)) {
    return { filePath: latest, content: fs.readFileSync(latest, 'utf8') };
  }
  return null;
}

export function recordSkill({
  workspacePath = null,
  scope = 'workspace',
  name = '',
  trigger = '',
  checklist = '',
  riskLevel = 'normal',
}) {
  const cleanName = redactSecrets(String(name || '')).trim();
  const cleanTrigger = redactSecrets(String(trigger || '')).trim();
  const cleanChecklist = redactSecrets(String(checklist || '')).trim();
  const hygiene = checkWriteHygiene(`${cleanName}\n${cleanChecklist}`);
  if (!hygiene.ok) return { ok: false, error: hygiene.reason };

  const targetScope = scope === 'global' || !workspacePath ? 'global' : 'workspace';
  const targetHub =
    targetScope === 'workspace' ? ensureWorkspaceLayout(workspacePath).hubDir : GLOBAL_HUB_DIR;
  ensureMemoryRoot();

  const filePath = path.join(targetHub, 'procedures.json');
  const data = readJsonSafe(filePath, { version: 1, items: [] });
  const items = Array.isArray(data.items) ? data.items : [];
  const nowIso = new Date().toISOString();

  const existing = items.find((i) => !i.archived && i.name.toLowerCase() === cleanName.toLowerCase());
  if (existing) {
    existing.trigger = cleanTrigger || existing.trigger;
    existing.checklist = cleanChecklist;
    existing.riskLevel = riskLevel;
    existing.evidenceCount = (existing.evidenceCount || 1) + 1;
    existing.updatedAt = nowIso;
    writeJsonAtomic(filePath, { version: 1, items });
    return { ok: true, id: existing.id, promoted: existing.evidenceCount >= 2, evidenceCount: existing.evidenceCount };
  }

  const id = createMemoryId();
  items.push({
    id,
    scope: targetScope,
    name: cleanName,
    trigger: cleanTrigger,
    checklist: cleanChecklist,
    riskLevel,
    evidenceCount: 1,
    pinned: false,
    archived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  writeJsonAtomic(filePath, { version: 1, items });
  return { ok: true, id, promoted: false, evidenceCount: 1 };
}

export function forgetMemory({ workspacePath = null, id }) {
  if (!id || typeof id !== 'string') return { ok: false, error: 'id is required.' };
  const dirsToCheck = [
    { hubDir: GLOBAL_HUB_DIR, mdFiles: [GLOBAL_MEMORY_FILE] },
  ];
  if (workspacePath) {
    const ws = getWorkspacePaths(workspacePath);
    const mdFiles = [ws.memoryFile];
    if (fs.existsSync(ws.root)) {
      for (const entry of fs.readdirSync(ws.root)) {
        if (/^\d{4}-\d{2}-\d{2}\.md$/.test(entry)) mdFiles.push(path.join(ws.root, entry));
      }
    }
    if (fs.existsSync(ws.reflectionsDir)) {
      for (const entry of fs.readdirSync(ws.reflectionsDir)) {
        if (entry.endsWith('.md')) mdFiles.push(path.join(ws.reflectionsDir, entry));
      }
    }
    dirsToCheck.push({ hubDir: ws.hubDir, mdFiles });
  }

  let removedCount = 0;
  for (const target of dirsToCheck) {
    for (const mdFile of target.mdFiles) {
      if (fs.existsSync(mdFile)) {
        const res = removeAnchoredRecord(mdFile, id);
        if (res.ok && res.removed) removedCount++;
      }
    }
    if (fs.existsSync(target.hubDir)) {
      removedCount += markHubItemArchived(target.hubDir, id, 'forgotten');
    }
  }

  return { ok: true, removedCount };
}

export function listRecentReflections(workspacePath, limit = 2) {
  if (!workspacePath) return [];
  const ws = getWorkspacePaths(workspacePath);
  if (!fs.existsSync(ws.reflectionsDir)) return [];
  return fs
    .readdirSync(ws.reflectionsDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .reverse()
    .slice(0, limit)
    .map((f) => {
      const fullPath = path.join(ws.reflectionsDir, f);
      return { filePath: fullPath, date: f.replace('.md', ''), content: fs.readFileSync(fullPath, 'utf8') };
    });
}

export function listRecentDailyLogs(workspacePath, limit = 2) {
  if (!workspacePath) return [];
  const ws = getWorkspacePaths(workspacePath);
  if (!fs.existsSync(ws.root)) return [];
  return fs
    .readdirSync(ws.root)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .reverse()
    .slice(0, limit)
    .map((f) => {
      const fullPath = path.join(ws.root, f);
      return { filePath: fullPath, date: f.replace('.md', ''), content: fs.readFileSync(fullPath, 'utf8') };
    });
}

export function getAnchoredRecords(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const parsed = parseAnchoredMarkdown(fs.readFileSync(filePath, 'utf8'));
  if (!parsed.ok) return [];
  return parsed.records;
}

export function readSessionState(conversationId) {
  if (!conversationId) return {};
  const safe = String(conversationId).replace(/[^A-Za-z0-9_.-]/g, '_');
  return readJsonSafe(path.join(SESSIONS_DIR, `${safe}.json`), {});
}

export function writeSessionState(conversationId, patch) {
  if (!conversationId) return;
  ensureMemoryRoot();
  const safe = String(conversationId).replace(/[^A-Za-z0-9_.-]/g, '_');
  const file = path.join(SESSIONS_DIR, `${safe}.json`);
  const prev = readJsonSafe(file, {});
  writeJsonAtomic(file, { ...prev, ...patch, updatedAt: new Date().toISOString() });
}

export function readStopState(conversationId) {
  if (!conversationId) return {};
  const safe = String(conversationId).replace(/[^A-Za-z0-9_.-]/g, '_');
  return readJsonSafe(path.join(SESSIONS_DIR, `${safe}.stop.json`), {});
}

export function writeStopState(conversationId, patch) {
  if (!conversationId) return;
  ensureMemoryRoot();
  const safe = String(conversationId).replace(/[^A-Za-z0-9_.-]/g, '_');
  const file = path.join(SESSIONS_DIR, `${safe}.stop.json`);
  const prev = readJsonSafe(file, {});
  writeJsonAtomic(file, { ...prev, ...patch, updatedAt: new Date().toISOString() });
}

export function bumpRecallStats(workspacePath, injectedCount, injectedIds = []) {
  ensureMemoryRoot();
  const stats = readJsonSafe(RECALL_STATS_FILE, { totalRecalls: 0, totalInjections: 0, byWorkspace: {}, items: {} });
  stats.totalRecalls = (stats.totalRecalls || 0) + 1;
  stats.totalInjections = (stats.totalInjections || 0) + injectedCount;
  if (workspacePath) {
    const ws = getWorkspacePaths(workspacePath);
    stats.byWorkspace[ws.key] = (stats.byWorkspace[ws.key] || 0) + injectedCount;
  }
  if (Array.isArray(injectedIds) && injectedIds.length > 0) {
    const nowIso = new Date().toISOString();
    const items = stats.items && typeof stats.items === 'object' ? { ...stats.items } : {};
    for (const rawId of injectedIds) {
      if (typeof rawId !== 'string' || !rawId.startsWith('mem_')) continue;
      const prev = items[rawId] || { count: 0 };
      items[rawId] = {
        count: (Number(prev.count) || 0) + 1,
        lastRecalledAt: nowIso,
      };
    }
    const entries = Object.entries(items);
    if (entries.length > 1200) {
      entries.sort((a, b) => String(b[1]?.lastRecalledAt || '').localeCompare(String(a[1]?.lastRecalledAt || '')));
      stats.items = Object.fromEntries(entries.slice(0, 1000));
    } else {
      stats.items = items;
    }
  }
  writeJsonAtomic(RECALL_STATS_FILE, stats);
}

export function getWorkspaceStatus(workspacePath) {
  ensureMemoryRoot();
  const config = loadConfig();
  const globalRecords = getAnchoredRecords(GLOBAL_MEMORY_FILE).length;
  const globalProcs = readJsonSafe(path.join(GLOBAL_HUB_DIR, 'procedures.json'), { items: [] }).items.filter(
    (x) => !x.archived,
  ).length;
  const summary = readJsonSafe(WORKSPACES_SUMMARY_FILE, { workspaces: {} });

  if (!workspacePath) {
    return {
      memoryRoot: MEMORY_ROOT,
      config,
      globalRecords,
      globalSkills: globalProcs,
      knownWorkspaces: Object.keys(summary.workspaces || {}).length,
    };
  }

  const ws = ensureWorkspaceLayout(workspacePath);
  const wsRecords = getAnchoredRecords(ws.memoryFile).length;
  const wsProcs = readJsonSafe(path.join(ws.hubDir, 'procedures.json'), { items: [] }).items.filter(
    (x) => !x.archived,
  ).length;
  const dailyLogCount = fs.readdirSync(ws.root).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).length;
  const reflectionCount = fs.readdirSync(ws.reflectionsDir).filter((f) => f.endsWith('.md')).length;
  const handoffCount = fs
    .readdirSync(ws.handoffDir)
    .filter((f) => f.startsWith('handoff-') && f.endsWith('.md')).length;
  const archiveCount = fs.readdirSync(ws.archiveDir).filter((f) => f.endsWith('.jsonl')).length;

  return {
    memoryRoot: MEMORY_ROOT,
    config,
    globalRecords,
    globalSkills: globalProcs,
    workspace: {
      key: ws.key,
      path: ws.workspacePath,
      dir: ws.root,
      memoryNotes: wsRecords,
      skills: wsProcs,
      dailyLogs: dailyLogCount,
      reflections: reflectionCount,
      handoffs: handoffCount,
      hasPlan: fs.existsSync(ws.planFile),
      archivedSessions: archiveCount,
    },
    knownWorkspaces: Object.keys(summary.workspaces || {}).length,
  };
}

/**
 * Sanitize and atomically persist config.json updates.
 */
export function saveConfig(patch = {}) {
  ensureMemoryRoot();
  const current = loadConfig();
  const next = { ...current };

  if (typeof patch.defaultModel === 'string' && patch.defaultModel.trim()) {
    next.defaultModel = patch.defaultModel.trim().slice(0, 80);
  }
  if (patch.handoffWatermarkEnabled !== undefined) {
    next.handoffWatermarkEnabled = Boolean(patch.handoffWatermarkEnabled);
  }
  if (patch.semanticEnabled !== undefined) {
    next.semanticEnabled = Boolean(patch.semanticEnabled);
  }
  if (patch.crossWorkspaceRecall !== undefined) {
    next.crossWorkspaceRecall = Boolean(patch.crossWorkspaceRecall);
  }
  if (patch.echoSuppressionEnabled !== undefined) {
    next.echoSuppressionEnabled = Boolean(patch.echoSuppressionEnabled);
  }
  if (patch.llmConsolidateEnabled !== undefined) {
    next.llmConsolidateEnabled = Boolean(patch.llmConsolidateEnabled);
  }
  if (patch.autoRefreshPlanEnabled !== undefined) {
    next.autoRefreshPlanEnabled = Boolean(patch.autoRefreshPlanEnabled);
  }
  if (patch.autoPromoteGlobalEnabled !== undefined) {
    next.autoPromoteGlobalEnabled = Boolean(patch.autoPromoteGlobalEnabled);
  }
  if (patch.llmBaseUrl !== undefined && typeof patch.llmBaseUrl === 'string' && patch.llmBaseUrl.trim()) {
    next.llmBaseUrl = patch.llmBaseUrl.trim().replace(/\/+$/, '');
  }
  if (patch.llmModel !== undefined && typeof patch.llmModel === 'string' && patch.llmModel.trim()) {
    next.llmModel = patch.llmModel.trim();
  }
  const numRanges = [
    ['contextWindow', 8000, 2000000, true],
    ['handoffWatermark', 0.3, 0.95, false],
    ['welcomeBackGapMs', 60000, 7 * 24 * 3600 * 1000, true],
    ['minPromptLength', 1, 100, true],
    ['maxQueryChars', 50, 4000, true],
    ['maxInjectChars', 500, 20000, true],
    ['maxRecallResults', 1, 20, true],
    ['archiveRetentionDays', 1, 3650, true],
    ['tier0MaxTokens', 200, 4000, true],
    ['tier1Limit', 1, 20, true],
    ['tier1SnippetChars', 60, 400, true],
    ['tier2MaxChars', 400, 8000, true],
    ['llmTimeoutMs', 2000, 60000, true],
    ['distillAfterDays', 7, 365, true],
    ['forgetAfterDays', 3, 365, true],
    ['compactNoteThreshold', 10, 500, true],
    ['planRefreshIntervalHours', 1, 168, true],
  ];
  for (const [key, min, max, isInt] of numRanges) {
    if (patch[key] !== undefined && Number.isFinite(Number(patch[key]))) {
      const val = Number(patch[key]);
      const clamped = Math.min(max, Math.max(min, val));
      next[key] = isInt ? Math.round(clamped) : Number(clamped.toFixed(2));
    }
  }

  writeJsonAtomic(CONFIG_FILE, next);
  return { ok: true, config: next, filePath: CONFIG_FILE };
}

export function resetConfig() {
  ensureMemoryRoot();
  writeJsonAtomic(CONFIG_FILE, { ...DEFAULT_CONFIG });
  return { ok: true, config: { ...DEFAULT_CONFIG }, filePath: CONFIG_FILE };
}

export function listWorkspaces() {
  ensureMemoryRoot();
  const summary = readJsonSafe(WORKSPACES_SUMMARY_FILE, { workspaces: {} });
  const result = new Map();

  for (const [key, entry] of Object.entries(summary.workspaces || {})) {
    result.set(key, {
      key,
      workspacePath: entry.workspacePath || key,
      lastActiveAt: entry.lastActiveAt || null,
      lastSummary: entry.lastSummary || '',
    });
  }

  if (fs.existsSync(WORKSPACES_DIR)) {
    for (const dirName of fs.readdirSync(WORKSPACES_DIR)) {
      const dirPath = path.join(WORKSPACES_DIR, dirName);
      try {
        if (!fs.statSync(dirPath).isDirectory()) continue;
      } catch {
        continue;
      }
      const meta = readJsonSafe(path.join(dirPath, 'meta.json'), {});
      const prev = result.get(dirName) || { key: dirName, workspacePath: meta.workspacePath || dirName };
      result.set(dirName, {
        ...prev,
        workspacePath: meta.workspacePath || prev.workspacePath,
        lastActiveAt: meta.lastSeenAt || prev.lastActiveAt || null,
        noteCount: Number(meta.noteCount) || 0,
      });
    }
  }

  return Array.from(result.values()).sort((a, b) =>
    String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')),
  );
}

function parseMarkdownNoteMeta(body, fallbackId) {
  const clean = String(body || '').replace(/\r\n/g, '\n').trim();
  const lines = clean.split('\n');
  const firstLine = lines[0] || '';
  const pinned = /\[PINNED\]/.test(firstLine);
  const title = firstLine
    .replace(/^##\s*/, '')
    .replace(/\s*\[PINNED\]\s*/g, '')
    .trim();

  let category = 'note';
  let recordedAt = '';
  let contentStart = 1;
  const metaMatch = /^-\s*类型:\s*([^|]+?)\s*\|\s*记录时间:\s*(.+)$/.exec(lines[1] || '');
  if (metaMatch) {
    category = metaMatch[1].trim();
    recordedAt = metaMatch[2].trim();
    contentStart = 2;
  }
  const content = lines.slice(contentStart).join('\n').trim() || clean;
  return {
    id: fallbackId,
    title: title || fallbackId,
    category,
    recordedAt,
    pinned,
    content,
    rawBody: clean,
  };
}

function collectLayerNotes(mdFile, hubDir, scope) {
  if (!fs.existsSync(mdFile)) return [];
  const records = getAnchoredRecords(mdFile);
  const hubItems = new Map();
  for (const fname of ['facts.json', 'episodes.json']) {
    const data = readJsonSafe(path.join(hubDir, fname), { items: [] });
    for (const item of data.items || []) {
      if (item && item.id) hubItems.set(item.id, item);
    }
  }

  return records.map((rec) => {
    const parsed = parseMarkdownNoteMeta(rec.body, rec.id);
    const hub = hubItems.get(rec.id) || {};
    return {
      id: rec.id,
      scope,
      filePath: mdFile,
      title: hub.title || parsed.title,
      category: hub.category || parsed.category,
      content: hub.content || parsed.content,
      pinned: hub.pinned !== undefined ? Boolean(hub.pinned) : parsed.pinned,
      recordedAt: parsed.recordedAt || '',
      createdAt: hub.createdAt || null,
      updatedAt: hub.updatedAt || null,
      source: hub.source || 'markdown',
      rawBody: parsed.rawBody,
    };
  });
}

export function listMemoryNotes({ workspacePath = null, scope = 'all' } = {}) {
  ensureMemoryRoot();
  const items = [];
  if (scope === 'all' || scope === 'global') {
    items.push(...collectLayerNotes(GLOBAL_MEMORY_FILE, GLOBAL_HUB_DIR, 'global'));
  }
  if (workspacePath && (scope === 'all' || scope === 'workspace')) {
    const ws = getWorkspacePaths(workspacePath);
    items.push(...collectLayerNotes(ws.memoryFile, ws.hubDir, 'workspace'));
  }
  items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return String(b.updatedAt || b.recordedAt || '').localeCompare(String(a.updatedAt || a.recordedAt || ''));
  });
  return items;
}

export function updateMemoryNote({
  workspacePath = null,
  id,
  title,
  content,
  category,
  pinned,
}) {
  if (!id || typeof id !== 'string') return { ok: false, error: 'id is required.' };
  const targets = [{ mdFile: GLOBAL_MEMORY_FILE, hubDir: GLOBAL_HUB_DIR, scope: 'global' }];
  if (workspacePath) {
    const ws = getWorkspacePaths(workspacePath);
    targets.unshift({ mdFile: ws.memoryFile, hubDir: ws.hubDir, scope: 'workspace' });
  }

  for (const target of targets) {
    const records = getAnchoredRecords(target.mdFile);
    const rec = records.find((r) => r.id === id);
    if (!rec) continue;

    const existingMeta = parseMarkdownNoteMeta(rec.body, id);
    const nextTitle = redactSecrets(String(title ?? existingMeta.title)).trim();
    const nextContent = redactSecrets(String(content ?? existingMeta.content)).trim();
    const nextCategory = String(category ?? existingMeta.category ?? 'decision').trim() || 'decision';
    const nextPinned = pinned !== undefined ? Boolean(pinned) : existingMeta.pinned;

    const hygiene = checkWriteHygiene(`${nextTitle}\n${nextContent}`);
    if (!hygiene.ok) return { ok: false, error: hygiene.reason };

    const now = new Date();
    const stamp = existingMeta.recordedAt || `${formatLocalDate(now)} ${formatLocalTime(now)}`;
    const heading = nextTitle ? `## ${nextTitle}` : `## [${nextCategory}] ${formatLocalDate(now)}`;
    const pinTag = nextPinned ? ' [PINNED]' : '';
    const nextBody = `${heading}${pinTag}\n- 类型: ${nextCategory} | 记录时间: ${stamp}\n${nextContent}`;

    const mdRes = updateAnchoredRecord(target.mdFile, id, nextBody);
    if (!mdRes.ok) return mdRes;

    const hubFile = nextCategory === 'episode' ? 'episodes.json' : 'facts.json';
    // Remove from opposite hub file if category toggled between episode <-> other
    const otherHubFile = hubFile === 'episodes.json' ? 'facts.json' : 'episodes.json';
    const otherPath = path.join(target.hubDir, otherHubFile);
    const otherData = readJsonSafe(otherPath, { version: 1, items: [] });
    if (Array.isArray(otherData.items) && otherData.items.some((x) => x.id === id)) {
      otherData.items = otherData.items.filter((x) => x.id !== id);
      writeJsonAtomic(otherPath, otherData);
    }

    const existingHubData = readJsonSafe(path.join(target.hubDir, hubFile), { version: 1, items: [] });
    const prevHub = (existingHubData.items || []).find((x) => x.id === id) || {};
    upsertHubItem(target.hubDir, hubFile, {
      ...prevHub,
      id,
      scope: target.scope,
      category: nextCategory,
      title: nextTitle || heading.replace(/^##\s*/, ''),
      content: nextContent,
      pinned: nextPinned,
      source: prevHub.source || 'ui',
      filePath: target.mdFile,
      createdAt: prevHub.createdAt || now.toISOString(),
      updatedAt: now.toISOString(),
      archived: false,
    });

    return { ok: true, id, scope: target.scope, filePath: target.mdFile };
  }

  return { ok: false, error: `Memory ${id} not found.` };
}

export function listSkills({ workspacePath = null, scope = 'all' } = {}) {
  ensureMemoryRoot();
  const out = [];
  const collect = (hubDir, layerScope) => {
    const file = path.join(hubDir, 'procedures.json');
    const data = readJsonSafe(file, { items: [] });
    for (const item of data.items || []) {
      if (item && !item.archived) {
        out.push({
          ...item,
          scope: layerScope,
          promoted: Boolean(item.pinned || (item.evidenceCount || 0) >= 2),
        });
      }
    }
  };
  if (scope === 'all' || scope === 'global') collect(GLOBAL_HUB_DIR, 'global');
  if (workspacePath && (scope === 'all' || scope === 'workspace')) {
    collect(getWorkspacePaths(workspacePath).hubDir, 'workspace');
  }
  out.sort((a, b) => Number(b.promoted) - Number(a.promoted) || (b.evidenceCount || 0) - (a.evidenceCount || 0));
  return out;
}

export function toggleSkillPin({ workspacePath = null, id, pinned }) {
  if (!id) return { ok: false, error: 'id is required.' };
  const dirs = [GLOBAL_HUB_DIR];
  if (workspacePath) dirs.unshift(getWorkspacePaths(workspacePath).hubDir);

  for (const hubDir of dirs) {
    const filePath = path.join(hubDir, 'procedures.json');
    const data = readJsonSafe(filePath, { version: 1, items: [] });
    const item = (data.items || []).find((x) => x.id === id && !x.archived);
    if (!item) continue;
    item.pinned = pinned !== undefined ? Boolean(pinned) : !item.pinned;
    item.updatedAt = new Date().toISOString();
    writeJsonAtomic(filePath, data);
    return { ok: true, item };
  }
  return { ok: false, error: `Skill ${id} not found.` };
}

export function listHandoffs(workspacePath, limit = 15) {
  if (!workspacePath) return [];
  const ws = getWorkspacePaths(workspacePath);
  if (!fs.existsSync(ws.handoffDir)) return [];
  const files = fs
    .readdirSync(ws.handoffDir)
    .filter((f) => f.startsWith('handoff-') && f.endsWith('.md'))
    .sort()
    .reverse()
    .slice(0, limit);
  return files.map((name) => {
    const filePath = path.join(ws.handoffDir, name);
    return {
      name,
      filePath,
      content: fs.readFileSync(filePath, 'utf8'),
    };
  });
}

export function listPlanArchive(workspacePath, limit = 12) {
  if (!workspacePath) return [];
  const ws = getWorkspacePaths(workspacePath);
  if (!fs.existsSync(ws.planArchiveDir)) return [];
  return fs
    .readdirSync(ws.planArchiveDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .reverse()
    .slice(0, limit)
    .map((name) => {
      const fp = path.join(ws.planArchiveDir, name);
      return { name, filePath: fp, content: fs.readFileSync(fp, 'utf8') };
    });
}

export function getDashboardSnapshot({ workspacePath = null } = {}) {
  const status = getWorkspaceStatus(workspacePath);
  const recallStats = readJsonSafe(RECALL_STATS_FILE, { totalRecalls: 0, totalInjections: 0, byWorkspace: {} });
  const recentLogs = workspacePath ? listRecentDailyLogs(workspacePath, 2) : [];
  const recentReflections = workspacePath ? listRecentReflections(workspacePath, 1) : [];
  const latestHandoff = workspacePath ? getLatestHandoff(workspacePath) : null;
  const plan = workspacePath ? readPlan({ workspacePath }) : { ok: true, exists: false, content: '' };

  return {
    ...status,
    recallStats,
    recentLogs,
    recentReflections,
    latestHandoff,
    plan,
  };
}

export async function distillOldDailyLogs({
  workspacePath,
  maxAgeDays = 30,
  distillFn = null,
  force = false,
} = {}) {
  if (!workspacePath || typeof distillFn !== 'function') {
    return { ok: true, distilledCount: 0, skipped: true };
  }
  const ws = ensureWorkspaceLayout(workspacePath);
  const todayStr = formatLocalDate();
  const meta = readJsonSafe(ws.metaFile, {});
  if (!force && meta.lastDistillDate === todayStr) {
    return { ok: true, distilledCount: 0, throttled: true };
  }

  const cutoffMs = Date.now() - Math.max(1, Number(maxAgeDays || 30)) * 24 * 60 * 60 * 1000;
  const dailyFiles = fs
    .readdirSync(ws.root)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort();

  const existingNotesTail = fs.existsSync(ws.memoryFile)
    ? fs.readFileSync(ws.memoryFile, 'utf8').slice(-2000)
    : '';
  const backupDir = path.join(ws.archiveDir, 'distilled-logs');

  let distilledCount = 0;
  let promotedNotes = 0;

  for (const fileName of dailyFiles) {
    const dateStr = fileName.slice(0, 10);
    const fileTs = Date.parse(`${dateStr}T00:00:00Z`);
    if (!Number.isFinite(fileTs) || fileTs >= cutoffMs) continue;

    const fullPath = path.join(ws.root, fileName);
    const logContent = fs.readFileSync(fullPath, 'utf8');
    if (!logContent.trim()) continue;

    const distillRes = await distillFn({
      date: dateStr,
      logContent,
      existingNotesTail,
    });
    if (!distillRes || !distillRes.ok) {
      continue;
    }

    fs.mkdirSync(backupDir, { recursive: true });
    const backupRes = writeFileAtomicWithRetry(path.join(backupDir, fileName), logContent);
    if (!backupRes.ok) continue;

    for (const rawItem of distillRes.items || []) {
      const text = String(rawItem || '').trim();
      if (!text) continue;
      const pipeIdx = text.search(/[|｜]/);
      const title = (pipeIdx > 0 ? text.slice(0, pipeIdx) : text.slice(0, 24)).trim();
      const content = (pipeIdx > 0 ? text.slice(pipeIdx + 1) : text).trim();
      if (!content) continue;
      const added = addMemoryNote({
        workspacePath,
        scope: 'workspace',
        category: 'fact',
        title,
        content: `[30天归档提炼 ${dateStr}] ${content}`,
        pinned: false,
        source: 'llm-distill',
      });
      if (added.ok && !added.deduplicated) promotedNotes += 1;
    }

    try {
      fs.unlinkSync(fullPath);
      distilledCount += 1;
    } catch {
      // Ignore unlink lock on Windows
    }
  }

  writeJsonAtomic(ws.metaFile, {
    ...readJsonSafe(ws.metaFile, {}),
    lastDistillDate: todayStr,
  });

  return { ok: true, distilledCount, promotedNotes };
}

/**
 * Enforce archiveRetentionDays across workspace archive files and stale session/pending files.
 */
export function pruneOldArchives({
  workspacePath,
  retentionDays = 90,
  force = false,
} = {}) {
  if (!workspacePath) return { ok: true, prunedFiles: 0, skipped: true };
  const ws = ensureWorkspaceLayout(workspacePath);
  const todayStr = formatLocalDate();
  const meta = readJsonSafe(ws.metaFile, {});
  if (!force && meta.lastPruneDate === todayStr) {
    return { ok: true, prunedFiles: 0, throttled: true };
  }

  const keepMs = Math.max(1, Number(retentionDays || 90)) * 24 * 60 * 60 * 1000;
  const cutoffMs = Date.now() - keepMs;
  const stalePendingCutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  let prunedFiles = 0;

  const pruneDirByMtime = (dirPath, cutoff, extFilter) => {
    if (!fs.existsSync(dirPath)) return;
    for (const name of fs.readdirSync(dirPath)) {
      if (!extFilter(name)) continue;
      const fp = path.join(dirPath, name);
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.mtimeMs < cutoff) {
          fs.unlinkSync(fp);
          prunedFiles += 1;
        }
      } catch {
        // Ignore locked/transient file
      }
    }
  };

  pruneDirByMtime(ws.archiveDir, cutoffMs, (n) => n.endsWith('.jsonl'));
  pruneDirByMtime(path.join(ws.archiveDir, 'distilled-logs'), cutoffMs, (n) => n.endsWith('.md'));
  pruneDirByMtime(SESSIONS_DIR, cutoffMs, (n) => n.endsWith('.json'));
  pruneDirByMtime(path.join(SESSIONS_DIR, 'pending'), stalePendingCutoffMs, (n) => n.endsWith('.json'));

  writeJsonAtomic(ws.metaFile, {
    ...readJsonSafe(ws.metaFile, {}),
    lastPruneDate: todayStr,
  });

  return { ok: true, prunedFiles };
}

function buildHubIndex(hubDir) {
  const map = new Map();
  for (const fname of ['facts.json', 'episodes.json']) {
    const data = readJsonSafe(path.join(hubDir, fname), { items: [] });
    for (const item of data.items || []) {
      if (item && item.id) map.set(item.id, item);
    }
  }
  return map;
}

function retireAnchoredRecord(mdFile, hubDir, archiveFile, archiveHeader, record, reason, nowIso) {
  const archRes = appendAnchoredRecord(archiveFile, {
    defaultHeader: archiveHeader,
    body: record.body,
    id: record.id,
  });
  if (!archRes.ok && !String(archRes.error || '').includes('already exists')) {
    return { ok: false, error: archRes.error || 'Archive append failed' };
  }
  const rmRes = removeAnchoredRecord(mdFile, record.id);
  if (rmRes.ok) {
    markHubItemArchived(hubDir, record.id, reason, nowIso);
  }
  return rmRes;
}

/**
 * Move non-pinned workspace memories that have neither been recalled nor updated within
 * `maxIdleDays` (+ recall-count grace bonus) out of active MEMORY.md into archive/forgotten-memories.md.
 */
export function retireIdleMemories({
  workspacePath,
  maxIdleDays = 14,
  nowMs = Date.now(),
  force = false,
} = {}) {
  if (!workspacePath) return { ok: true, retiredCount: 0, retiredIds: [], skipped: true };
  const ws = ensureWorkspaceLayout(workspacePath);
  const todayStr = formatLocalDate(new Date(nowMs));
  const meta = readJsonSafe(ws.metaFile, {});
  if (!force && meta.lastForgetDate === todayStr) {
    return { ok: true, retiredCount: 0, retiredIds: [], throttled: true };
  }

  const records = getAnchoredRecords(ws.memoryFile);
  const recallStats = readJsonSafe(RECALL_STATS_FILE, { items: {} });
  const hubMap = buildHubIndex(ws.hubDir);
  const protectedCats = new Set(['preference', 'rule']);
  const forgottenFile = path.join(ws.archiveDir, 'forgotten-memories.md');
  const forgottenHeader = `# Forgotten Workspace Memories (${ws.workspacePath})\n\n> 因长期未在会话中被联想或更新而从活跃目录移出的记录，保留于此供按需恢复。`;
  const nowIso = new Date(nowMs).toISOString();
  const baseIdleDays = Math.max(3, Number(maxIdleDays || 14));

  const retiredIds = [];
  for (const rec of records) {
    const parsed = parseMarkdownNoteMeta(rec.body, rec.id);
    const hub = hubMap.get(rec.id) || {};
    if (parsed.pinned || hub.pinned || protectedCats.has(parsed.category)) continue;

    const hubFallbackMs = Date.parse(hub.updatedAt || hub.createdAt || '') || nowMs;
    const baseMs = parseRecordedAtMs(parsed.recordedAt, hubFallbackMs);
    const hubUpdatedMs =
      hub.updatedAt && hub.createdAt && hub.updatedAt !== hub.createdAt
        ? Date.parse(hub.updatedAt) || 0
        : 0;
    const recallInfo = recallStats.items?.[rec.id];
    const lastRecalledMs = Date.parse(recallInfo?.lastRecalledAt || '') || 0;
    const lastActiveMs = Math.max(baseMs, hubUpdatedMs, lastRecalledMs);
    const bonusDays = Math.min(45, (Number(recallInfo?.count) || 0) * 10);
    const effectiveIdleMs = (baseIdleDays + bonusDays) * 24 * 60 * 60 * 1000;

    if (nowMs - lastActiveMs > effectiveIdleMs) {
      const res = retireAnchoredRecord(
        ws.memoryFile,
        ws.hubDir,
        forgottenFile,
        forgottenHeader,
        rec,
        'idle-decay',
        nowIso,
      );
      if (res.ok) retiredIds.push(rec.id);
    }
  }

  const remainingCount = getAnchoredRecords(ws.memoryFile).length;
  writeJsonAtomic(ws.metaFile, {
    ...readJsonSafe(ws.metaFile, {}),
    lastForgetDate: todayStr,
    noteCount: remainingCount,
  });

  return {
    ok: true,
    retiredCount: retiredIds.length,
    retiredIds,
    archiveFile: forgottenFile,
    remainingCount,
  };
}

async function compactMemoryStore({
  memoryFile,
  hubDir,
  archiveDir,
  compactedFileName,
  compactedHeader,
  metaFile,
  workspacePath = null,
  protectCategories = new Set(),
  prunePinnedShadows = false,
  threshold = 35,
  compactFn = null,
  force = false,
}) {
  const todayStr = formatLocalDate();
  const meta = readJsonSafe(metaFile, {});
  const records = getAnchoredRecords(memoryFile);

  const toCandidate = (rec) => {
    const parsed = parseMarkdownNoteMeta(rec.body, rec.id);
    return {
      ...rec,
      title: parsed.title,
      category: parsed.category,
      content: parsed.content,
      recordedAt: parsed.recordedAt,
      pinned: parsed.pinned,
    };
  };

  const isProtected = (c) => Boolean(c.pinned) || protectCategories.has(c.category);
  const allNotes = records.map(toCandidate);
  const pinnedReps = prunePinnedShadows ? allNotes.filter((c) => c.pinned) : [];
  const candidates = allNotes.filter((c) => !isProtected(c));

  if (!force && (candidates.length < threshold || meta.lastCompactDate === todayStr)) {
    return {
      ok: true,
      mergedCount: 0,
      beforeCount: records.length,
      afterCount: records.length,
      throttled: true,
    };
  }

  if (fs.existsSync(memoryFile)) {
    const backupDir = path.join(archiveDir, 'memory-backups');
    fs.mkdirSync(backupDir, { recursive: true });
    writeFileAtomicWithRetry(
      path.join(backupDir, `MEMORY-${todayStr}.md`),
      fs.readFileSync(memoryFile, 'utf8'),
    );
  }

  const compactedFile = path.join(archiveDir, compactedFileName);
  const nowIso = new Date().toISOString();
  const isSimilarCluster = (rep, cand) => {
    if (extractVariantMarker(rep.title) !== extractVariantMarker(cand.title)) return false;
    const candTitleKey = normalizeTitleKey(cand.title);
    const repTitleKey = normalizeTitleKey(rep.title);
    if (candTitleKey.length >= 3 && repTitleKey === candTitleKey) return true;
    const titleSim = textBigramSimilarity(rep.title, cand.title);
    const bodySim = textBigramSimilarity(rep.content, cand.content);
    return (titleSim >= 0.65 && bodySim >= 0.45) || bodySim >= 0.7;
  };

  // Stage 1: prune shadows of [PINNED] entries + cluster near-duplicates (keep newest, archive older)
  let deterministicMerged = 0;
  const kept = [];
  for (const cand of candidates) {
    if (prunePinnedShadows && pinnedReps.some((p) => isSimilarCluster(p, cand))) {
      const rmPinnedDup = retireAnchoredRecord(
        memoryFile,
        hubDir,
        compactedFile,
        compactedHeader,
        cand,
        'compacted-pinned-shadow',
        nowIso,
      );
      if (rmPinnedDup.ok) {
        deterministicMerged += 1;
        continue;
      }
    }

    const matchIdx = kept.findIndex((rep) => isSimilarCluster(rep, cand));
    if (matchIdx >= 0) {
      const older = kept[matchIdx];
      const rmRes = retireAnchoredRecord(
        memoryFile,
        hubDir,
        compactedFile,
        compactedHeader,
        older,
        'compacted',
        nowIso,
      );
      if (rmRes.ok) {
        kept[matchIdx] = cand;
        deterministicMerged += 1;
      } else {
        kept.push(cand);
      }
    } else {
      kept.push(cand);
    }
  }

  // Stage 2: optional LLM semantic merge in bounded chunks
  let llmMerged = 0;
  if (typeof compactFn === 'function') {
    const remaining = getAnchoredRecords(memoryFile)
      .map(toCandidate)
      .filter((c) => !isProtected(c));

    if (remaining.length >= Math.min(threshold, 15) || (force && remaining.length >= 4)) {
      for (let start = 0; start < remaining.length; start += 20) {
        const chunk = remaining.slice(start, start + 20);
        if (chunk.length < 2) continue;

        let llmOut = null;
        try {
          llmOut = await compactFn({ notes: chunk });
        } catch {
          llmOut = null;
        }
        if (!llmOut || !llmOut.ok || !Array.isArray(llmOut.merges) || llmOut.merges.length === 0) {
          continue;
        }

        const chunkById = new Map(chunk.map((n) => [n.id, n]));
        const touchedIds = new Set();
        const validMerges = [];
        let plannedDropCount = 0;

        for (const m of llmOut.merges) {
          if (!m || !m.keepId || !Array.isArray(m.dropIds) || m.dropIds.length === 0) continue;
          if (!chunkById.has(m.keepId) || touchedIds.has(m.keepId)) continue;
          const cleanDropIds = m.dropIds.filter(
            (dId) => dId !== m.keepId && chunkById.has(dId) && !touchedIds.has(dId),
          );
          if (cleanDropIds.length === 0) continue;

          const keepOrig = chunkById.get(m.keepId);
          const nextTitle = redactSecrets(String(m.title || keepOrig.title || '')).trim();
          const nextContent = redactSecrets(String(m.content || keepOrig.content || '')).trim();
          if (!checkWriteHygiene(`${nextTitle}\n${nextContent}`).ok) continue;

          validMerges.push({ keepOrig, nextTitle, nextContent, dropIds: cleanDropIds });
          touchedIds.add(m.keepId);
          cleanDropIds.forEach((dId) => touchedIds.add(dId));
          plannedDropCount += cleanDropIds.length;
        }

        if (plannedDropCount > Math.floor(chunk.length * 0.65)) {
          continue;
        }

        for (const vm of validMerges) {
          const upd = updateMemoryNote({
            workspacePath,
            id: vm.keepOrig.id,
            title: vm.nextTitle,
            content: vm.nextContent,
            category: vm.keepOrig.category,
            pinned: vm.keepOrig.pinned,
          });
          if (!upd.ok) continue;
          for (const dId of vm.dropIds) {
            const dropRec = chunkById.get(dId);
            if (!dropRec) continue;
            const rm = retireAnchoredRecord(
              memoryFile,
              hubDir,
              compactedFile,
              compactedHeader,
              dropRec,
              'compacted',
              nowIso,
            );
            if (rm.ok) llmMerged += 1;
          }
        }
      }
    }
  }

  const afterCount = getAnchoredRecords(memoryFile).length;
  writeJsonAtomic(metaFile, {
    ...readJsonSafe(metaFile, {}),
    lastCompactDate: todayStr,
    noteCount: afterCount,
  });

  return {
    ok: true,
    beforeCount: records.length,
    afterCount,
    mergedCount: deterministicMerged + llmMerged,
    deterministicMerged,
    llmMerged,
  };
}

/**
 * Compact workspace MEMORY.md in two non-destructive stages:
 *   Stage 1: deterministic clustering by normalized title & character-bigram similarity.
 *   Stage 2: optional LLM semantic merge via `compactFn({ notes })` for remaining non-pinned candidates.
 * Full pre-compaction backup + superseded records are preserved under archive/.
 */
export async function compactWorkspaceMemory({
  workspacePath,
  threshold = 35,
  compactFn = null,
  force = false,
} = {}) {
  if (!workspacePath) return { ok: true, mergedCount: 0, skipped: true };
  const ws = ensureWorkspaceLayout(workspacePath);
  return compactMemoryStore({
    memoryFile: ws.memoryFile,
    hubDir: ws.hubDir,
    archiveDir: ws.archiveDir,
    compactedFileName: 'compacted-memories.md',
    compactedHeader: `# Compacted Workspace Memories (${ws.workspacePath})\n\n> 定期整理中被合并或替代的原始条目存档。`,
    metaFile: ws.metaFile,
    workspacePath: ws.workspacePath,
    protectCategories: new Set(['preference', 'rule']),
    prunePinnedShadows: false,
    threshold,
    compactFn,
    force,
  });
}

/**
 * Compact global MEMORY.md while strictly preserving all [PINNED] rules.
 * Archives unpinned duplicates and [PINNED] shadows to <MEMORY_ROOT>/archive/.
 */
export async function compactGlobalMemory({
  threshold = 20,
  compactFn = null,
  force = false,
} = {}) {
  ensureMemoryRoot();
  const archiveDir = path.join(MEMORY_ROOT, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  return compactMemoryStore({
    memoryFile: GLOBAL_MEMORY_FILE,
    hubDir: GLOBAL_HUB_DIR,
    archiveDir,
    compactedFileName: 'compacted-global-memories.md',
    compactedHeader: '# Compacted Global Memories\n\n> 全局整理中被合并、去重或迁至工作区的原始条目存档。',
    metaFile: path.join(MEMORY_ROOT, 'global-meta.json'),
    workspacePath: null,
    protectCategories: new Set(),
    prunePinnedShadows: true,
    threshold,
    compactFn,
    force,
  });
}

/**
 * Safely migrate a misplaced global memory note into a specific workspace MEMORY.md
 * and archive the original record out of global MEMORY.md.
 */
export function moveGlobalNoteToWorkspace({ id, targetWorkspacePath }) {
  if (!id || !targetWorkspacePath) {
    return { ok: false, error: 'id and targetWorkspacePath are required.' };
  }
  ensureMemoryRoot();
  const records = getAnchoredRecords(GLOBAL_MEMORY_FILE);
  const rec = records.find((r) => r.id === id);
  if (!rec) {
    return { ok: false, error: `Global note not found: ${id}` };
  }

  const parsed = parseMarkdownNoteMeta(rec.body, rec.id);
  const addRes = addMemoryNote({
    workspacePath: targetWorkspacePath,
    scope: 'workspace',
    category: parsed.category || 'preference',
    title: parsed.title,
    content: parsed.content,
    pinned: parsed.pinned,
    source: 'migrated-from-global',
  });
  if (!addRes.ok) {
    return { ok: false, error: addRes.error || 'Failed adding note to workspace' };
  }

  const archiveDir = path.join(MEMORY_ROOT, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  const compactedFile = path.join(archiveDir, 'compacted-global-memories.md');
  const compactedHeader = '# Compacted Global Memories\n\n> 全局整理中被合并、去重或迁至工作区的原始条目存档。';
  const rmRes = retireAnchoredRecord(
    GLOBAL_MEMORY_FILE,
    GLOBAL_HUB_DIR,
    compactedFile,
    compactedHeader,
    rec,
    'migrated-to-workspace',
    new Date().toISOString(),
  );
  if (!rmRes.ok) {
    return { ok: false, error: rmRes.error || 'Failed removing original global note' };
  }

  return {
    ok: true,
    id,
    targetWorkspacePath,
    migratedId: addRes.id || addRes.mergedInto || null,
    deduplicated: Boolean(addRes.deduplicated),
    matchedPinned: Boolean(addRes.matchedPinned),
  };
}

/**
 * Automatically refresh workspace PLAN.md from recent daily logs when logs are newer than PLAN.md
 * and at least `intervalHours` have elapsed (or when forced from UI/tests). Fail-closed against truncation.
 */
export async function refreshWorkspacePlan({
  workspacePath,
  intervalHours = 4,
  refreshFn = null,
  force = false,
} = {}) {
  if (!workspacePath || typeof refreshFn !== 'function') {
    return { ok: true, updated: false, skipped: true };
  }
  const ws = ensureWorkspaceLayout(workspacePath);
  const recentLogs = listRecentDailyLogs(workspacePath, 3);
  if (recentLogs.length === 0) {
    return { ok: true, updated: false, reason: 'no_logs' };
  }

  const planExists = fs.existsSync(ws.planFile);
  const planMtimeMs = planExists ? fs.statSync(ws.planFile).mtimeMs : 0;
  const latestLogMtimeMs = fs.statSync(recentLogs[0].filePath).mtimeMs;
  const meta = readJsonSafe(ws.metaFile, {});
  const lastAutoMs = Date.parse(meta.lastPlanAutoRefreshAt || '') || 0;
  const intervalMs = Math.max(1, Number(intervalHours || 4)) * 60 * 60 * 1000;

  if (!force) {
    if (planExists && planMtimeMs >= latestLogMtimeMs) {
      return { ok: true, updated: false, throttled: true, reason: 'plan_newer_than_logs' };
    }
    if (Date.now() - Math.max(planMtimeMs, lastAutoMs) < intervalMs) {
      return { ok: true, updated: false, throttled: true, reason: 'within_interval' };
    }
  }

  const currentPlan = readPlan({ workspacePath }).content || '';
  const pinnedNotes = listMemoryNotes({ workspacePath, scope: 'workspace' })
    .filter((n) => n.pinned)
    .slice(0, 8);

  const res = await refreshFn({
    currentPlan,
    recentLogs,
    pinnedNotes,
    workspacePath: ws.workspacePath,
    today: formatLocalDate(),
  });
  if (!res || !res.ok) {
    return { ok: false, updated: false, error: res?.error || 'Plan refresh failed.' };
  }

  const nowIso = new Date().toISOString();
  if (res.unchanged) {
    writeJsonAtomic(ws.metaFile, {
      ...readJsonSafe(ws.metaFile, {}),
      lastPlanAutoRefreshAt: nowIso,
    });
    return { ok: true, updated: false, unchanged: true };
  }

  const trimmedCurrent = currentPlan.trim();
  const nextContent = String(res.content || '').trim();
  if (trimmedCurrent.length >= 300 && nextContent.length < Math.min(120, Math.floor(trimmedCurrent.length * 0.2))) {
    return { ok: false, updated: false, error: 'Refused truncated plan output.' };
  }

  const written = writePlan({ workspacePath, content: nextContent });
  if (!written.ok) {
    return { ok: false, updated: false, error: written.error || 'Failed to write refreshed PLAN.md.' };
  }

  writeJsonAtomic(ws.metaFile, {
    ...readJsonSafe(ws.metaFile, {}),
    lastPlanAutoRefreshAt: nowIso,
  });
  return { ok: true, updated: true, filePath: written.filePath };
}
