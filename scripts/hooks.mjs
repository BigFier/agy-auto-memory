import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyDialogueAct, decideActivation } from '../lib/activation.mjs';
import {
  GLOBAL_HUB_DIR,
  SESSIONS_DIR,
  getWorkspacePaths,
  resolveWorkspaceFromPayload,
} from '../lib/paths.mjs';
import { extractCleanUserRequest } from '../lib/redact.mjs';
import { searchMemoriesHybrid } from '../lib/search.mjs';
import {
  bumpRecallStats,
  getLatestHandoff,
  loadConfig,
  readSessionState,
  touchWorkspaceSeen,
  writeSessionState,
} from '../lib/store.mjs';
import { buildTier0Catalog, composeTieredRecall } from '../lib/tiered-inject.mjs';
import { parseTranscript } from '../lib/transcript.mjs';
import { runStopWorker } from './stop-worker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readStdin() {
  return new Promise((resolve) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
    });
    process.stdin.on('end', () => {
      try {
        resolve(raw.trim() ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    process.stdin.on('error', () => resolve({}));
  });
}

function writeJsonOut(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function hasUserInputInTranscript(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return false;
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, bytes);
    return head.split('\n').some((l) => l.includes('"USER_INPUT"') && l.includes('"USER_EXPLICIT"'));
  } catch {
    return false;
  }
}

function isSubagent(payload) {
  if (typeof payload?.parentConversationId === 'string' && payload.parentConversationId.trim()) {
    return true;
  }
  if (
    typeof payload?.lastUserInput === 'string' &&
    !payload.lastUserInput.trim() &&
    payload?.transcriptPath &&
    !hasUserInputInTranscript(payload.transcriptPath)
  ) {
    return true;
  }
  return false;
}

function clipText(text, maxChars) {
  if (!text || text.length <= maxChars) return text || '';
  return `${text.slice(0, maxChars)}\n... [truncated, use memory_read for full text]`;
}

function loadTopSkills(hubDir, limit = 4) {
  const procFile = path.join(hubDir, 'procedures.json');
  if (!fs.existsSync(procFile)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(procFile, 'utf8'));
    return (data.items || [])
      .filter((x) => !x.archived && (x.pinned || (x.evidenceCount || 0) >= 2))
      .slice(0, limit);
  } catch {
    return [];
  }
}

async function handleSessionStart(payload) {
  if (isSubagent(payload)) {
    writeJsonOut({});
    return;
  }

  const config = loadConfig();
  const workspacePath = resolveWorkspaceFromPayload(payload);
  const { previousSeenAt, ws } = touchWorkspaceSeen(workspacePath);
  const sections = [];

  if (previousSeenAt) {
    const gap = Date.now() - Date.parse(previousSeenAt);
    if (gap >= config.welcomeBackGapMs) {
      const hours = Math.round(gap / (1000 * 3600));
      sections.push(`> 欢迎回到工作区 \`${workspacePath}\`（距上次活跃约 ${hours} 小时）。`);
    }
  }

  // OpenViking Tier-0 Catalog (project <= 60%, whiteboard & user >= 10% floor)
  const tier0 = buildTier0Catalog({
    workspacePath,
    maxTokens: config.tier0MaxTokens || 800,
    projectRatio: 0.6,
    floorRatio: 0.1,
  });
  if (tier0.text) {
    sections.push(`## Tier-0 分层记忆目录（指引层 · 需原文请调 memory_read / memory_search）\n${tier0.text}`);
  }

  if (ws) {
    const handoff = getLatestHandoff(workspacePath);
    if (handoff?.content) {
      sections.push(`## 最近跨窗口交接账本\n${clipText(handoff.content.trim(), 1000)}`);
    }

    const skills = [...loadTopSkills(GLOBAL_HUB_DIR, 3), ...loadTopSkills(ws.hubDir, 3)];
    if (skills.length > 0) {
      const skillLines = skills.map(
        (s) => `- **${s.name}**（触发: ${s.trigger || '相关任务'}）: ${clipText(s.checklist.replace(/\s+/g, ' '), 180)}`,
      );
      sections.push(`## 已固化技能清单\n${skillLines.join('\n')}`);
    }
  }

  if (payload.conversationId) {
    writeSessionState(payload.conversationId, {
      workspacePath,
      injectedIds: [],
      startupInjected: true,
      watermarkWarned: false,
    });
  }

  if (sections.length === 0) {
    writeJsonOut({});
    return;
  }

  const msg = `[agy-auto-memory 启动上下文 · 仅作参考，请优先以当前代码和用户输入为准]\n\n${clipText(sections.join('\n\n'), config.maxInjectChars)}`;
  bumpRecallStats(workspacePath, tier0.lines.length, tier0.includedIds);
  writeJsonOut({
    injectSteps: [{ systemMessage: { systemMessage: msg } }],
  });
}

async function handlePreInvocation(payload) {
  if (isSubagent(payload)) {
    writeJsonOut({});
    return;
  }

  const config = loadConfig();
  const workspacePath = resolveWorkspaceFromPayload(payload);
  const rawInput = typeof payload?.lastUserInput === 'string' ? payload.lastUserInput : '';
  const query = extractCleanUserRequest(rawInput).slice(0, config.maxQueryChars || 500);
  const convId = payload?.conversationId || '';
  const session = readSessionState(convId);

  const parsedTranscript = payload?.transcriptPath ? parseTranscript(payload.transcriptPath) : null;
  const compactionStepIndex = parsedTranscript ? parsedTranscript.compactionStepIndex : -1;

  const isFirstTurnCall = payload?.invocationNum === 0;
  const promptChanged = Boolean(query && query !== session.lastPrompt);
  const shouldSkipQuery =
    !query || query.length < config.minPromptLength || ['/', '!', '#'].includes(query[0]);

  const injectSteps = [];
  const nextPatch = {};
  const injectedSet = new Set(Array.isArray(session.injectedIds) ? session.injectedIds : []);

  // Fallback Tier-0 startup context injection if SessionStart was skipped on a fresh chat
  if (
    !session.startupInjected &&
    isFirstTurnCall &&
    (!parsedTranscript || parsedTranscript.steps.length <= 1)
  ) {
    const tier0 = buildTier0Catalog({
      workspacePath,
      maxTokens: config.tier0MaxTokens || 800,
      projectRatio: 0.6,
      floorRatio: 0.1,
    });
    if (tier0.text) {
      injectSteps.push({
        systemMessage: {
          systemMessage: `[agy-auto-memory 启动上下文 · Tier-0 目录]\n\n${clipText(tier0.text, config.maxInjectChars)}`,
        },
      });
    }
    nextPatch.startupInjected = true;
  }

  if ((isFirstTurnCall || promptChanged) && !shouldSkipQuery) {
    const preAct = classifyDialogueAct(query);
    const searchRes = await searchMemoriesHybrid({
      query,
      workspacePath,
      scope: 'all',
      includeArchive: preAct.mark === 1,
      includeCrossArchive: false,
      includeCrossDailyLog: false,
      limit: config.maxRecallResults || 8,
      excludeIds: injectedSet,
      excludeConversationId: convId || null,
      compactionStepIndex,
      crossWorkspace: config.crossWorkspaceRecall !== false,
      semanticEnabled: config.semanticEnabled !== false,
      maxUncachedEmbeds: 24,
    });

    const activation = decideActivation({
      query,
      hits: searchRes.hits,
      semanticStats: searchRes.semanticStats,
      echoSuppressionEnabled: config.echoSuppressionEnabled !== false,
    });

    if (activation.decision !== 'suppress' && searchRes.hits.length > 0) {
      const tiered = composeTieredRecall({
        hits: searchRes.hits,
        activation,
        config,
        semanticUsed: searchRes.semanticUsed,
      });

      if (tiered.text) {
        injectSteps.push({
          systemMessage: { systemMessage: clipText(tiered.text, config.maxInjectChars) },
        });
        tiered.tier1Ids.forEach((id) => injectedSet.add(id));
        nextPatch.injectedIds = Array.from(injectedSet).slice(-80);
        bumpRecallStats(workspacePath, tiered.tier1Ids.length, tiered.tier1Ids);
      }
    }
    nextPatch.lastPrompt = query;
  }

  // Optional watermark sensing (disabled by default per user preference)
  if (config.handoffWatermarkEnabled === true && !session.watermarkWarned && parsedTranscript) {
    const usage = parsedTranscript.latestTokenUsage;
    const threshold = Math.floor(config.contextWindow * config.handoffWatermark);
    if (usage && usage.totalTokens >= threshold) {
      const pct = Math.round((usage.totalTokens / config.contextWindow) * 100);
      injectSteps.push({
        systemMessage: {
          systemMessage: `[agy-auto-memory 水位预警] 当前会话上下文已使用约 ${usage.totalTokens.toLocaleString()} tokens（约 ${pct}%，已达 ${Math.round(config.handoffWatermark * 100)}% 交接水位线）。请在回答收尾时主动调用 \`memory_handoff\` 生成四段式交接账本，并提示用户开启新窗口继续任务。`,
        },
      });
      nextPatch.watermarkWarned = true;
    }
  }

  if (convId && Object.keys(nextPatch).length > 0) {
    writeSessionState(convId, nextPatch);
  }

  if (injectSteps.length === 0) {
    writeJsonOut({});
    return;
  }
  writeJsonOut({ injectSteps });
}

async function handleStop(payload) {
  const allowStop = { decision: '' };
  if (isSubagent(payload) || !payload?.conversationId || !payload?.transcriptPath) {
    writeJsonOut(allowStop);
    return;
  }

  const workspacePath = resolveWorkspaceFromPayload(payload);
  const job = {
    conversationId: payload.conversationId,
    transcriptPath: payload.transcriptPath,
    workspacePath,
    terminationReason: payload.terminationReason || 'NO_TOOL_CALL',
    createdAt: new Date().toISOString(),
  };

  if (process.env.AGY_MEMORY_SYNC === '1') {
    await runStopWorker(job);
    writeJsonOut(allowStop);
    return;
  }

  try {
    const pendingDir = path.join(SESSIONS_DIR, 'pending');
    fs.mkdirSync(pendingDir, { recursive: true });
    const jobFile = path.join(pendingDir, `${crypto.randomUUID()}.json`);
    fs.writeFileSync(jobFile, JSON.stringify(job), 'utf8');

    const child = spawn(
      process.execPath,
      [path.join(__dirname, 'stop-worker.mjs'), jobFile],
      { detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.unref();
  } catch {
    // Never block Antigravity Stop hook even on worker dispatch errors
  }

  writeJsonOut(allowStop);
}

const mode = process.argv[2] || '';
const payload = await readStdin();

try {
  if (mode === 'SessionStart') {
    await handleSessionStart(payload);
  } else if (mode === 'PreInvocation') {
    await handlePreInvocation(payload);
  } else if (mode === 'Stop') {
    await handleStop(payload);
  } else {
    writeJsonOut({});
  }
} catch (err) {
  try {
    fs.mkdirSync(path.dirname(SESSIONS_DIR), { recursive: true });
    fs.appendFileSync(
      path.join(path.dirname(SESSIONS_DIR), 'hook-errors.log'),
      `[${new Date().toISOString()}] ${mode}: ${err?.stack || err}\n`,
      'utf8',
    );
  } catch {}
  writeJsonOut(mode === 'Stop' ? { decision: '' } : {});
}
