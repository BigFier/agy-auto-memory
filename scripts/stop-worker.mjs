import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  compactMemoryNotesWithLlm,
  consolidateTurnWithLlm,
  distillLogWithLlm,
  refreshPlanWithLlm,
} from '../lib/llm-worker.mjs';
import { formatLocalDate, formatLocalTime, getWorkspacePaths } from '../lib/paths.mjs';
import { redactSecrets } from '../lib/redact.mjs';
import { gatherDocuments } from '../lib/search.mjs';
import { probeSemanticAssets, rankDocumentsSemantic } from '../lib/semantic-js.mjs';
import {
  addMemoryNote,
  appendDailyLog,
  compactGlobalMemory,
  compactWorkspaceMemory,
  distillOldDailyLogs,
  ensureWorkspaceLayout,
  listRecentDailyLogs,
  loadConfig,
  pruneOldArchives,
  readStopState,
  refreshWorkspacePlan,
  retireIdleMemories,
  writeStopState,
} from '../lib/store.mjs';
import { parseTranscript } from '../lib/transcript.mjs';

function cleanSummaryLine(raw) {
  let s = String(raw || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^(?:\s*[-*•]|\s*\d+\.)\s+/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s+/, '')
    .trim();
  // Strip unmatched leading/trailing bold markers left by section fragments
  const boldCount = (s.match(/\*\*/g) || []).length;
  if (boldCount % 2 === 1) {
    s = s.replace(/\*\*/g, '');
  }
  return s.trim();
}

function pickSummarySentences(text, maxLines = 4) {
  if (!text) return [];
  const cleaned = text
    .replace(/```[\s\S]*?```/g, '')
    .split(/\n+/)
    .map(cleanSummaryLine)
    .filter((l) => l.length >= 12 && l.length <= 220);

  // Prefer lines mentioning concrete actions, conclusions, paths, or rules
  const priority = cleaned.filter((l) =>
    /(完成|修改|修复|新增|创建|决定|采用|注意|原因|报错|失败|配置|约定|路径|测试|验证|fixed|added|updated|created|error|failed)/i.test(
      l,
    ),
  );
  const chosen = priority.length > 0 ? priority : cleaned;
  return Array.from(new Set(chosen)).slice(0, maxLines);
}

function buildTopic(userSteps) {
  if (!userSteps.length) return '会话工作记录';
  const latest = userSteps[userSteps.length - 1].text
    .replace(/https?:\/\/\S+/g, (u) => {
      try {
        return new URL(u).hostname;
      } catch {
        return '链接';
      }
    })
    .replace(/\s+/g, ' ')
    .trim();
  const firstClause = latest.split(/[。！？\n]/)[0].trim();
  return (firstClause || latest).slice(0, 42) || '会话工作记录';
}

function splitNoteItem(rawItem) {
  const text = String(rawItem || '').trim();
  if (!text) return null;
  const pipeIdx = text.search(/[|｜]/);
  const title = (pipeIdx > 0 ? text.slice(0, pipeIdx) : text.slice(0, 24)).trim();
  const content = (pipeIdx > 0 ? text.slice(pipeIdx + 1) : text).trim();
  if (!content) return null;
  return { title, content };
}

function writeDeterministicDailyLog({
  workspacePath,
  dateStr,
  userSteps,
  lastUser,
  lastAssistant,
  touchedFiles,
  allErrors,
  conversationId,
  stepIndex,
}) {
  const bullets = [];
  if (lastUser) bullets.push(`需求: ${lastUser.replace(/\s+/g, ' ').slice(0, 160)}`);
  for (const line of pickSummarySentences(lastAssistant, 3)) {
    bullets.push(`结论: ${line}`);
  }
  appendDailyLog({
    workspacePath,
    date: dateStr,
    time: formatLocalTime(),
    topic: buildTopic(userSteps),
    bullets,
    files: touchedFiles,
    errors: allErrors,
    conversationId,
    stepIndex,
  });
}

export async function runStopWorker(job, { fetchImpl } = {}) {
  const { conversationId, transcriptPath, workspacePath } = job || {};
  if (!conversationId || !transcriptPath) return { ok: false, skipped: true };

  const stopState = readStopState(conversationId);
  const isFirstConsolidation = typeof stopState.lastConsolidatedStepIndex !== 'number';
  const afterStepIndex = isFirstConsolidation ? -1 : stopState.lastConsolidatedStepIndex;

  const parsed = parseTranscript(transcriptPath, { afterStepIndex });
  if (parsed.steps.length === 0) {
    return { ok: true, consolidated: 0 };
  }

  // On the very first consolidation of an existing long transcript, only summarize from the latest user turn onward.
  let turnSteps = parsed.steps;
  if (isFirstConsolidation) {
    const lastUserIdx = parsed.steps.findLastIndex((s) => s.role === 'user');
    if (lastUserIdx >= 0) {
      turnSteps = parsed.steps.slice(lastUserIdx);
    }
  }

  const userSteps = turnSteps.filter((s) => s.role === 'user');
  const assistantSteps = turnSteps.filter((s) => s.role === 'assistant');
  const errorSteps = turnSteps.filter((s) => s.role === 'tool_error');

  const touchedFiles = Array.from(
    new Set(assistantSteps.flatMap((s) => s.files || [])),
  );
  const allErrors = Array.from(new Set(errorSteps.flatMap((s) => s.errors || [])));

  const lastUser = userSteps.length ? userSteps[userSteps.length - 1].text : '';
  const lastAssistant = assistantSteps.length ? assistantSteps[assistantSteps.length - 1].text : '';

  if (workspacePath) {
    const ws = ensureWorkspaceLayout(workspacePath);
    // Append full turn slice to searchable archive
    const safeConv = String(conversationId).replace(/[^A-Za-z0-9_.-]/g, '_');
    const archiveFile = path.join(ws.archiveDir, `${safeConv}.jsonl`);
    const dateStr = formatLocalDate();
    const archiveEntry = {
      id: `${safeConv}:${parsed.lastStepIndex}`,
      date: dateStr,
      createdAt: new Date().toISOString(),
      stepIndex: parsed.lastStepIndex,
      user: redactSecrets(lastUser).slice(0, 1200),
      assistant: redactSecrets(lastAssistant).slice(0, 2000),
      files: touchedFiles,
    };
    if (archiveEntry.user || archiveEntry.assistant) {
      fs.appendFileSync(archiveFile, `${JSON.stringify(archiveEntry)}\n`, 'utf8');
    }

    const isSubstantive =
      lastUser.length >= 12 || touchedFiles.length > 0 || allErrors.length > 0 || lastAssistant.length >= 120;

    const cfg = loadConfig();
    const allowLlm =
      cfg.llmConsolidateEnabled !== false &&
      process.env.AGY_LLM_DISABLE !== '1' &&
      (process.env.AGY_MEMORY_SYNC !== '1' || process.env.AGY_LLM_TEST === '1');

    let llmStatus = allowLlm ? 'non-substantive' : 'deterministic-disabled';
    if (isSubstantive) {
      let handledByLlm = false;
      if (allowLlm) {
        try {
          const logTail = listRecentDailyLogs(workspacePath, 1)[0]?.content?.slice(-1500) || '';
          const llmRes = await consolidateTurnWithLlm({
            userText: lastUser,
            assistantText: lastAssistant,
            touchedFiles,
            errors: allErrors,
            logTail,
            config: cfg,
            fetchImpl,
          });
          if (llmRes && llmRes.ok) {
            handledByLlm = true;
            llmStatus = llmRes.skip ? 'llm-skipped-chitchat' : 'llm-ok';
            if (!llmRes.skip) {
              const fallbackBullets = [];
              if (lastUser) fallbackBullets.push(`需求: ${lastUser.replace(/\s+/g, ' ').slice(0, 160)}`);
              for (const line of pickSummarySentences(lastAssistant, 2)) {
                fallbackBullets.push(`结论: ${line}`);
              }
              appendDailyLog({
                workspacePath,
                date: dateStr,
                time: formatLocalTime(),
                topic: llmRes.topic || buildTopic(userSteps),
                bullets: llmRes.logBullets?.length ? llmRes.logBullets : fallbackBullets,
                files: touchedFiles,
                errors: allErrors,
                conversationId,
                stepIndex: parsed.lastStepIndex,
              });

              for (const rawNote of llmRes.noteItems || []) {
                const parsedItem = splitNoteItem(rawNote);
                if (!parsedItem) continue;
                addMemoryNote({
                  workspacePath,
                  scope: 'workspace',
                  category: 'fact',
                  title: parsedItem.title,
                  content: parsedItem.content,
                  source: 'llm-stop',
                });
              }

              if (cfg.autoPromoteGlobalEnabled === true) {
                for (const rawUser of llmRes.userItems || []) {
                  const parsedItem = splitNoteItem(rawUser);
                  if (!parsedItem) continue;
                  addMemoryNote({
                    workspacePath,
                    scope: 'global',
                    category: 'preference',
                    title: parsedItem.title,
                    content: parsedItem.content,
                    source: 'llm-stop',
                  });
                }
              }
            }
          } else if (llmRes?.error) {
            llmStatus = `fallback:${String(llmRes.error).slice(0, 80)}`;
          }
        } catch (err) {
          llmStatus = `fallback:${String(err?.message || err).slice(0, 80)}`;
        }
      }

      if (!handledByLlm) {
        writeDeterministicDailyLog({
          workspacePath,
          dateStr,
          userSteps,
          lastUser,
          lastAssistant,
          touchedFiles,
          allErrors,
          conversationId,
          stepIndex: parsed.lastStepIndex,
        });
      }
    }

    if (allowLlm) {
      try {
        await distillOldDailyLogs({
          workspacePath,
          maxAgeDays: cfg.distillAfterDays || 30,
          distillFn: (args) => distillLogWithLlm({ ...args, config: cfg, fetchImpl }),
        });
      } catch {
        // Best-effort 30-day distillation
      }
    }

    try {
      pruneOldArchives({
        workspacePath,
        retentionDays: cfg.archiveRetentionDays || 90,
      });
    } catch {
      // Best-effort archive retention cleanup
    }

    try {
      retireIdleMemories({
        workspacePath,
        maxIdleDays: cfg.forgetAfterDays || 14,
      });
    } catch {
      // Best-effort idle memory retirement
    }

    try {
      await compactWorkspaceMemory({
        workspacePath,
        threshold: cfg.compactNoteThreshold || 35,
        compactFn: allowLlm ? (args) => compactMemoryNotesWithLlm({ ...args, config: cfg, fetchImpl }) : null,
      });
    } catch {
      // Best-effort periodic memory compaction
    }

    try {
      await compactGlobalMemory({
        threshold: 20,
        compactFn: allowLlm ? (args) => compactMemoryNotesWithLlm({ ...args, config: cfg, fetchImpl }) : null,
      });
    } catch {
      // Best-effort periodic global memory compaction
    }

    if (allowLlm && cfg.autoRefreshPlanEnabled !== false) {
      try {
        await refreshWorkspacePlan({
          workspacePath,
          intervalHours: cfg.planRefreshIntervalHours || 4,
          refreshFn: (args) => refreshPlanWithLlm({ ...args, config: cfg, fetchImpl }),
        });
      } catch {
        // Best-effort periodic PLAN.md whiteboard refresh
      }
    }

    writeStopState(conversationId, {
      lastConsolidatedStepIndex: parsed.lastStepIndex,
      workspacePath: workspacePath || stopState.workspacePath || null,
      lastLlmStatus: llmStatus,
    });
  } else {
    writeStopState(conversationId, {
      lastConsolidatedStepIndex: parsed.lastStepIndex,
      workspacePath: workspacePath || stopState.workspacePath || null,
    });
  }

  // Warm up C2 semantic vector cache in detached background worker (never during sync tests)
  if (workspacePath && process.env.AGY_MEMORY_SYNC !== '1') {
    try {
      const cfg = loadConfig();
      if (cfg.semanticEnabled !== false && probeSemanticAssets().ready) {
        const docs = gatherDocuments({
          workspacePath,
          scope: 'all',
          includeArchive: true,
          crossWorkspace: false,
        });
        await rankDocumentsSemantic({ query: lastUser || 'warmup', docs, maxUncachedEmbeds: 32 });
      }
    } catch {
      // Cache warmup is strictly best-effort
    }
  }

  return { ok: true, consolidated: parsed.steps.length, lastStepIndex: parsed.lastStepIndex };
}

// Executed as detached CLI worker: `node stop-worker.mjs <jobFile>`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const jobFile = process.argv[2];
  if (jobFile && fs.existsSync(jobFile)) {
    try {
      const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
      await runStopWorker(job);
    } finally {
      try {
        fs.unlinkSync(jobFile);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}
