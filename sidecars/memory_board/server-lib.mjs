import fs from 'node:fs';
import path from 'node:path';
import { compactMemoryNotesWithLlm, refreshPlanWithLlm } from '../../lib/llm-worker.mjs';
import {
  DEFAULT_CONFIG,
  MEMORY_ROOT,
  getWorkspacePaths,
  normalizeWorkspacePath,
} from '../../lib/paths.mjs';
import { searchMemoriesHybrid } from '../../lib/search.mjs';
import { probeSemanticAssets } from '../../lib/semantic-js.mjs';
import {
  addMemoryNote,
  compactGlobalMemory,
  compactWorkspaceMemory,
  forgetMemory,
  getAnchoredRecords,
  getDashboardSnapshot,
  listHandoffs,
  listMemoryNotes,
  listPlanArchive,
  listRecentDailyLogs,
  listRecentReflections,
  listSkills,
  listWorkspaces,
  loadConfig,
  readPlan,
  recordSkill,
  refreshWorkspacePlan,
  resetConfig,
  retireIdleMemories,
  saveConfig,
  toggleSkillPin,
  updateMemoryNote,
  writeHandoff,
  writePlan,
  writeReflection,
} from '../../lib/store.mjs';

export function resolveWorkspaceArg(raw) {
  if (raw === '__global__' || raw === 'global') return null;
  if (typeof raw === 'string' && raw.trim()) {
    return normalizeWorkspacePath(raw);
  }
  const known = listWorkspaces();
  return known.length ? known[0].workspacePath : null;
}

function parseLogEntry(rec) {
  const clean = String(rec.body || '').trim();
  const lines = clean.split('\n');
  const title = (lines[0] || '').replace(/^##\s*/, '').trim();
  const body = lines.slice(1).join('\n').trim();
  return { id: rec.id, title: title || rec.id, body, raw: clean };
}

async function probeGatewayHealth(cfg) {
  const enabled = cfg.llmConsolidateEnabled !== false;
  const baseUrl = String(cfg.llmBaseUrl || 'http://127.0.0.1:8080/v1').replace(/\/+$/, '');
  const model = cfg.llmModel || 'local-model';
  if (!enabled) {
    return { enabled: false, online: false, baseUrl, model };
  }
  const modelsUrl = baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
  try {
    const resp = await fetch(modelsUrl, { signal: AbortSignal.timeout(800) });
    return { enabled: true, online: resp.ok, status: resp.status, baseUrl, model };
  } catch {
    return { enabled: true, online: false, baseUrl, model };
  }
}

function readLatestHandoffStamp(workspacePath) {
  if (!workspacePath) return { latestMtimeMs: 0, latestName: '' };
  const ws = getWorkspacePaths(workspacePath);
  const latestPath = path.join(ws.handoffDir, 'LATEST.md');
  let latestMtimeMs = 0;
  try {
    if (fs.existsSync(latestPath)) latestMtimeMs = fs.statSync(latestPath).mtimeMs;
  } catch {
    latestMtimeMs = 0;
  }
  const latestItem = listHandoffs(workspacePath, 1)[0];
  return { latestMtimeMs, latestName: latestItem?.name || '' };
}

export function createWorkbenchApi({ hostBridge = null } = {}) {
  const convWorkspaceCache = new Map();

  async function resolveConversationWorkspace(convId, fallbackProjectId = '') {
    if (!hostBridge || !convId) return { workspacePath: null, projectId: fallbackProjectId || '' };
    if (convWorkspaceCache.has(convId)) return convWorkspaceCache.get(convId);
    try {
      const metaRes = await hostBridge.getConversationMetadata(convId);
      const meta = metaRes?.response?.conversationMetadata?.metadata || {};
      const uris = Array.isArray(meta.workspaceUris) ? meta.workspaceUris : [];
      const firstWs = uris.length ? normalizeWorkspacePath(uris[0]) : null;
      const info = { workspacePath: firstWs, projectId: meta.projectId || fallbackProjectId || '' };
      convWorkspaceCache.set(convId, info);
      return info;
    } catch {
      return { workspacePath: null, projectId: fallbackProjectId || '' };
    }
  }

  return {
    async getOverview(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      const workspaces = listWorkspaces();
      const snap = getDashboardSnapshot({ workspacePath });
      const cfg = loadConfig();
      const [semantic, gateway] = await Promise.all([
        Promise.resolve(probeSemanticAssets()),
        probeGatewayHealth(cfg),
      ]);
      return {
        ok: true,
        memoryRoot: MEMORY_ROOT,
        selectedWorkspace: workspacePath,
        workspaces,
        snapshot: snap,
        engines: {
          semantic: { enabled: cfg.semanticEnabled !== false, ready: Boolean(semantic.ready) },
          gateway,
          crossWorkspaceRecall: cfg.crossWorkspaceRecall !== false,
          echoSuppressionEnabled: cfg.echoSuppressionEnabled !== false,
          handoffWatermarkEnabled: cfg.handoffWatermarkEnabled === true,
        },
      };
    },

    getWorkspaces() {
      return {
        ok: true,
        memoryRoot: MEMORY_ROOT,
        workspaces: listWorkspaces(),
      };
    },

    async getMemories(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      const scope = ['all', 'workspace', 'global'].includes(data.scope) ? data.scope : 'all';
      const query = String(data.query || '').trim();
      const category = String(data.category || '').trim();

      let notes = listMemoryNotes({ workspacePath, scope });
      if (category) {
        notes = notes.filter((n) => n.category === category);
      }

      if (query) {
        const cfg = loadConfig();
        const hybrid = await searchMemoriesHybrid({
          query,
          workspacePath,
          scope,
          includeArchive: false,
          crossWorkspace: false,
          semanticEnabled: cfg.semanticEnabled !== false,
          limit: 50,
          minScore: 0.1,
          maxUncachedEmbeds: 32,
        });
        const memoryHits = hybrid.hits.filter(
          (h) => h.layer === 'workspace_memory' || h.layer === 'global_memory',
        );
        const scoreById = new Map(memoryHits.map((h) => [h.id, h.score]));
        const qLower = query.toLowerCase();
        notes = notes
          .map((n) => {
            const textMatch = `${n.title}\n${n.content}\n${n.category}`.toLowerCase().includes(qLower);
            const score = scoreById.get(n.id) || (textMatch ? 0.5 : 0);
            return { ...n, score };
          })
          .filter((n) => n.score > 0)
          .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.score - a.score);
      }

      return { ok: true, workspacePath, notes };
    },

    createMemory(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      return addMemoryNote({
        workspacePath,
        scope: data.scope === 'global' ? 'global' : 'workspace',
        category: data.category || 'decision',
        title: data.title || '',
        content: data.content || '',
        pinned: Boolean(data.pinned),
        source: 'ui',
      });
    },

    updateMemory(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      return updateMemoryNote({
        workspacePath,
        id: data.id,
        title: data.title,
        content: data.content,
        category: data.category,
        pinned: data.pinned,
      });
    },

    forgetMemory(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      return forgetMemory({ workspacePath, id: data.id });
    },

    async maintainMemories(data = {}) {
      const cfg = loadConfig();
      const compactFn =
        cfg.llmConsolidateEnabled !== false
          ? (args) => compactMemoryNotesWithLlm({ ...args, config: cfg })
          : null;
      const workspacePath = data.workspacePath === '__global__' ? null : resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) {
        const globalCompacted = await compactGlobalMemory({
          threshold: 15,
          compactFn,
          force: true,
        });
        return {
          ok: true,
          scope: 'global',
          forgotten: { retiredCount: 0, retiredIds: [] },
          compacted: globalCompacted,
          globalCompacted,
        };
      }
      const forgotten = retireIdleMemories({
        workspacePath,
        maxIdleDays: cfg.forgetAfterDays || 14,
        force: true,
      });
      const compacted = await compactWorkspaceMemory({
        workspacePath,
        threshold: cfg.compactNoteThreshold || 35,
        compactFn,
        force: true,
      });
      const globalCompacted = await compactGlobalMemory({
        threshold: 20,
        compactFn,
        force: false,
      });
      return { ok: true, workspacePath, forgotten, compacted, globalCompacted };
    },

    getPlan(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) {
        return { ok: true, workspacePath: null, plan: { ok: true, exists: false, content: '' }, history: [] };
      }
      const plan = readPlan({ workspacePath });
      const history = listPlanArchive(workspacePath, 15);
      return { ok: true, workspacePath, plan, history };
    },

    savePlan(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) return { ok: false, error: '请先选择工作区后再保存 PLAN.md。' };
      return writePlan({ workspacePath, content: data.content || '' });
    },

    async refreshPlan(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) return { ok: false, error: '请先选择具体工作区后再刷新白板。' };
      const cfg = loadConfig();
      if (cfg.llmConsolidateEnabled === false) {
        return { ok: false, error: '当前已关闭本地网关智能沉淀，无法自动刷新白板。' };
      }
      const res = await refreshWorkspacePlan({
        workspacePath,
        refreshFn: (args) => refreshPlanWithLlm({ ...args, config: cfg }),
        force: true,
      });
      return {
        ...res,
        workspacePath,
        plan: readPlan({ workspacePath }),
        history: listPlanArchive(workspacePath, 15),
      };
    },

    getHandoffs(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) return { ok: true, workspacePath: null, latest: null, items: [] };
      const items = listHandoffs(workspacePath, 20);
      const snap = getDashboardSnapshot({ workspacePath });
      return { ok: true, workspacePath, latest: snap.latestHandoff, items };
    },

    createHandoff(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) return { ok: false, error: '请先选择工作区后再创建交接账本。' };
      return writeHandoff({
        workspacePath,
        status: data.status || '',
        goal: data.goal || '',
        failedAttempts: data.failedAttempts || '',
        nextSteps: data.nextSteps || '',
      });
    },

    async listHandoffConversations(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      const activeId = String(data.activeConversationId || '').trim();
      if (!hostBridge || !workspacePath) {
        return { ok: true, available: Boolean(hostBridge), workspacePath, conversations: [], defaultConversationId: '' };
      }
      const listed = await hostBridge.listConversations();
      const rawConvs = Array.isArray(listed?.conversations) ? listed.conversations : [];
      const targetLower = workspacePath.toLowerCase();

      const resolved = await Promise.all(
        rawConvs.slice(0, 20).map(async (c) => {
          const info = await resolveConversationWorkspace(c.id, c.metadata?.projectId || '');
          return {
            id: c.id,
            title: c.annotations?.title || c.state?.summary || c.id.slice(0, 8),
            runState: c.state?.runState || 'RUN_STATE_IDLE',
            projectId: info.projectId || c.metadata?.projectId || '',
            workspacePath: info.workspacePath,
            updateTime: c.state?.updateTime || c.metadata?.createTime || '',
            isCurrent: Boolean(activeId && c.id === activeId),
          };
        }),
      );

      const matched = resolved.filter((c) => c.workspacePath && c.workspacePath.toLowerCase() === targetLower);
      matched.sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        return String(b.updateTime).localeCompare(String(a.updateTime));
      });
      const defaultConv = matched.find((c) => c.isCurrent) || matched.find((c) => c.runState === 'RUN_STATE_IDLE') || matched[0];
      return {
        ok: true,
        available: true,
        workspacePath,
        conversations: matched,
        defaultConversationId: defaultConv?.id || '',
      };
    },

    async triggerOldHandoff(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      const conversationId = String(data.conversationId || '').trim();
      if (!workspacePath) return { ok: false, error: '请先选择工作区后再发起交接。' };
      if (!conversationId) return { ok: false, error: '请先选择负责写交接的旧对话。' };
      if (!hostBridge) return { ok: false, error: '当前运行环境不支持直接向旧对话派发消息，请在左侧对话框发送写交接指令。' };

      const conv = await hostBridge.getConversation(conversationId);
      const runState = conv?.state?.runState || '';
      if (runState === 'RUN_STATE_RUNNING') {
        return { ok: false, error: '该对话当前正在运行中，请等待本轮结束后再点击交接。' };
      }

      const info = await resolveConversationWorkspace(conversationId, conv?.metadata?.projectId || '');
      const projectId = info.projectId || conv?.metadata?.projectId || '';
      const beforeStamp = readLatestHandoffStamp(workspacePath);

      const handoffPrompt = [
        '用户从 Auto Memory 侧边栏发起了“跨窗口交接”。',
        `请立即基于当前对话的完整上下文、进度、已试方案与未落盘细节，调用 \`memory_handoff\` 工具写入最新四段式交接账本（workspacePath="${workspacePath}"）。`,
        '硬性要求：status、goal、failedAttempts、nextSteps 四段必须如实详尽填写，禁止占位词或省略细节；写完后简要回复确认即可，不要修改代码或开展新任务。',
      ].join('\n');

      await hostBridge.sendMessage(conversationId, handoffPrompt, {
        title: '跨窗口交接请求',
        projectId: projectId || undefined,
      });

      return {
        ok: true,
        conversationId,
        projectId,
        beforeLatestMtimeMs: beforeStamp.latestMtimeMs,
        beforeLatestFile: beforeStamp.latestName,
      };
    },

    async checkHandoffProgress(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      const conversationId = String(data.conversationId || '').trim();
      if (!workspacePath) return { ok: false, status: 'error', error: 'missing workspacePath' };

      const curStamp = readLatestHandoffStamp(workspacePath);
      const beforeMtime = Number(data.beforeLatestMtimeMs || 0);
      const beforeFile = String(data.beforeLatestFile || '');
      const fileUpdated = Boolean(
        curStamp.latestMtimeMs > beforeMtime || (curStamp.latestName && curStamp.latestName !== beforeFile),
      );

      let runState = '';
      if (hostBridge && conversationId) {
        try {
          const conv = await hostBridge.getConversation(conversationId);
          runState = conv?.state?.runState || '';
        } catch {
          runState = '';
        }
      }
      const sawRunning = Boolean(
        data.sawRunning === true || data.sawRunning === 'true' || runState === 'RUN_STATE_RUNNING',
      );

      if (fileUpdated && (!runState || runState === 'RUN_STATE_IDLE')) {
        const snap = getDashboardSnapshot({ workspacePath });
        return { ok: true, status: 'ready', fileUpdated: true, sawRunning, runState, latest: snap.latestHandoff };
      }
      if (fileUpdated) {
        return { ok: true, status: 'settling', fileUpdated: true, sawRunning, runState };
      }
      if (sawRunning && runState === 'RUN_STATE_IDLE') {
        return { ok: true, status: 'finished_without_write', fileUpdated: false, sawRunning, runState };
      }
      return { ok: true, status: 'waiting', fileUpdated: false, sawRunning, runState };
    },

    async launchHandoffConversation(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) return { ok: false, error: '请先选择工作区后再开新窗口。' };
      const snap = getDashboardSnapshot({ workspacePath });
      const content = snap?.latestHandoff?.content || '';
      if (!content.trim()) return { ok: false, error: '当前工作区还没有可用的交接账本。' };
      if (!hostBridge) return { ok: false, error: 'hostBridge_unavailable' };

      let projectId = String(data.projectId || '').trim();
      if (!projectId) {
        const convRes = await this.listHandoffConversations({ workspacePath });
        projectId = convRes.conversations?.[0]?.projectId || '';
      }

      const model = ['flash', 'pro', 'flash_lite'].includes(data.model) ? data.model : 'flash';
      const title = String(data.title || '记忆续接会话').trim().slice(0, 80) || '记忆续接会话';
      const promptText = `请先阅读以下四段式交接账本并接续任务：\n\n${content}`;

      const created = await hostBridge.createConversation({
        ...(projectId ? { projectId } : {}),
        title,
        model,
        prompt: [{ text: promptText }],
      });
      const convObj = created?.conversation || created || {};
      return {
        ok: true,
        conversationId: convObj.id || '',
        title,
        model,
        projectId,
        workspacePath,
      };
    },

    getLogs(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) return { ok: true, workspacePath: null, dailyLogs: [], reflections: [] };
      const limit = Math.min(30, Math.max(1, Number(data.limit) || 10));
      const dailyFiles = listRecentDailyLogs(workspacePath, limit).map((f) => ({
        date: f.date,
        filePath: f.filePath,
        entries: getAnchoredRecords(f.filePath).map(parseLogEntry),
        raw: f.content,
      }));
      const reflectionFiles = listRecentReflections(workspacePath, limit).map((f) => ({
        date: f.date,
        filePath: f.filePath,
        entries: getAnchoredRecords(f.filePath).map(parseLogEntry),
        raw: f.content,
      }));
      return { ok: true, workspacePath, dailyLogs: dailyFiles, reflections: reflectionFiles };
    },

    addReflection(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      if (!workspacePath) return { ok: false, error: '请先选择工作区后再写入复盘。' };
      return writeReflection({
        workspacePath,
        achievements: data.achievements || '',
        lessons: data.lessons || '',
        nextSteps: data.nextSteps || '',
      });
    },

    getSkills(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      const scope = ['all', 'workspace', 'global'].includes(data.scope) ? data.scope : 'all';
      return { ok: true, workspacePath, skills: listSkills({ workspacePath, scope }) };
    },

    createSkill(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      return recordSkill({
        workspacePath,
        scope: data.scope === 'global' ? 'global' : 'workspace',
        name: data.name || '',
        trigger: data.trigger || '',
        checklist: data.checklist || '',
        riskLevel: data.riskLevel || 'normal',
      });
    },

    toggleSkillPin(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      return toggleSkillPin({ workspacePath, id: data.id, pinned: data.pinned });
    },

    async searchArchive(data = {}) {
      const workspacePath = resolveWorkspaceArg(data.workspacePath);
      const query = String(data.query || '').trim();
      const scope = ['all', 'workspace', 'global'].includes(data.scope) ? data.scope : 'all';
      const limit = Math.min(30, Math.max(1, Number(data.limit) || 12));
      if (!query) {
        // Return recent session archive lines when query is empty
        return {
          ok: true,
          workspacePath,
          engine: 'recent-archive',
          results: listRecentSessionsPreview(workspacePath, limit),
        };
      }
      const cfg = loadConfig();
      const res = await searchMemoriesHybrid({
        query,
        workspacePath,
        scope,
        includeArchive: true,
        crossWorkspace: scope === 'all' && cfg.crossWorkspaceRecall !== false,
        semanticEnabled: cfg.semanticEnabled !== false,
        limit,
        minScore: 0.15,
        maxUncachedEmbeds: 36,
      });
      return {
        ok: true,
        workspacePath,
        engine: res.semanticUsed ? 'C2-e5-small+BM25' : 'C1-BM25',
        results: res.hits,
      };
    },

    getConfig() {
      return {
        ok: true,
        memoryRoot: MEMORY_ROOT,
        config: loadConfig(),
        defaults: DEFAULT_CONFIG,
      };
    },

    saveConfig(data = {}) {
      return saveConfig(data.patch || data);
    },

    resetConfig() {
      return resetConfig();
    },
  };
}

function listRecentSessionsPreview(workspacePath, limit = 10) {
  if (!workspacePath) return [];
  const snap = getDashboardSnapshot({ workspacePath });
  const wsDir = snap?.workspace?.dir;
  if (!wsDir) return [];
  const archiveDir = `${wsDir}/archive`;
  if (!fs.existsSync(archiveDir)) return [];
  const files = fs
    .readdirSync(archiveDir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => {
      const fp = `${archiveDir}/${f}`;
      return { f, fp, mtimeMs: fs.statSync(fp).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 6);

  const items = [];
  for (const file of files) {
    try {
      const lines = fs.readFileSync(file.fp, 'utf8').split('\n').filter(Boolean);
      for (const line of lines.slice(-5).reverse()) {
        const entry = JSON.parse(line);
        items.push({
          id: entry.id || `${file.f}#${entry.stepIndex || 0}`,
          layer: 'archive',
          scope: 'workspace',
          score: 1,
          text: `[归档 ${entry.date || ''}] 问: ${entry.user || ''}\n答: ${entry.assistant || ''}`,
          filePath: file.fp,
        });
        if (items.length >= limit) return items;
      }
    } catch {
      // Ignore malformed line
    }
  }
  return items;
}
