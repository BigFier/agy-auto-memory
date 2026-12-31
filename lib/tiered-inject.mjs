import fs from 'node:fs';
import path from 'node:path';
import { GLOBAL_MEMORY_FILE, getWorkspacePaths } from './paths.mjs';
import {
  getAnchoredRecords,
  listRecentDailyLogs,
  listRecentReflections,
  readPlan,
} from './store.mjs';

const LAYER_ORDER = ['project', 'whiteboard', 'user', 'reflection', 'log'];

/**
 * Conservative CJK-aware token estimator: max(ceil(chars/2), ceil(chars/4)+4).
 */
export function estimateTokensConservative(text) {
  const s = String(text || '');
  if (!s) return 0;
  return Math.max(Math.ceil(s.length / 2), Math.ceil(s.length / 4) + 4);
}

function cleanLine(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(text, maxChars) {
  const s = String(text || '').trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1))}…`;
}

function summarizeRecord(body, fallbackTag = '') {
  const lines = String(body || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let title = '';
  let conclusion = '';
  for (const line of lines) {
    if (!title && /^#{1,6}\s+/.test(line)) {
      title = line.replace(/^#{1,6}\s+/, '').replace(/\s*\[PINNED\]\s*/g, '').trim();
      continue;
    }
    if (/^-\s*类型:/.test(line) || /^-\s*会话ID:/.test(line)) continue;
    const stripped = line.replace(/^[-*•>\d.]+\s*/, '').trim();
    if (stripped && !conclusion) {
      conclusion = stripped;
    }
  }
  if (!title && fallbackTag) title = fallbackTag;
  const summary = clip(cleanLine(conclusion || title), 80);
  const shortTitle = clip(cleanLine(title), 36);
  return shortTitle && summary && shortTitle !== summary
    ? `${shortTitle} · ${summary}`
    : summary || shortTitle;
}

function splitPlanUnits(planText) {
  const lines = String(planText || '').replace(/\r\n/g, '\n').split('\n');
  const units = [];
  let currentHeading = '';
  let buf = [];

  const flush = () => {
    const body = buf.join('\n').trim();
    if (body || currentHeading) {
      units.push({
        heading: currentHeading || 'PLAN',
        body: currentHeading ? `## ${currentHeading}\n${body}` : body,
      });
    }
    buf = [];
  };

  for (const line of lines) {
    const hm = /^#{1,4}\s+(.+)$/.exec(line.trim());
    if (hm) {
      flush();
      currentHeading = hm[1].trim();
    } else if (line.trim()) {
      buf.push(line);
    }
  }
  flush();

  if (units.length <= 1) {
    const bullets = lines.filter((l) => /^\s*[-*•]\s+/.test(l));
    if (bullets.length >= 2) {
      return bullets.map((b, i) => ({
        heading: `白板项 ${i + 1}`,
        body: b.replace(/^\s*[-*•]\s+/, '').trim(),
      }));
    }
  }
  return units;
}

/**
 * Gather Tier-0 candidates across the 5 canonical OpenViking layers:
 * project > whiteboard > user > reflection > log.
 */
function collectTier0Candidates(workspacePath) {
  const byLayer = {
    project: [],
    whiteboard: [],
    user: [],
    reflection: [],
    log: [],
  };

  // user (global MEMORY.md)
  const globalRecs = getAnchoredRecords(GLOBAL_MEMORY_FILE);
  const globalSorted = [
    ...globalRecs.filter((r) => /\[PINNED\]/.test(r.body)),
    ...globalRecs.filter((r) => !/\[PINNED\]/.test(r.body)).reverse(),
  ];
  for (const r of globalSorted) {
    byLayer.user.push({
      id: r.id,
      layer: 'user',
      pinned: /\[PINNED\]/.test(r.body),
      line: `- [user | ${r.id.slice(0, 12)}] ${summarizeRecord(r.body)}`,
    });
  }

  if (workspacePath) {
    const ws = getWorkspacePaths(workspacePath);
    // project (workspace MEMORY.md)
    const wsRecs = getAnchoredRecords(ws.memoryFile);
    const wsSorted = [
      ...wsRecs.filter((r) => /\[PINNED\]/.test(r.body)),
      ...wsRecs.filter((r) => !/\[PINNED\]/.test(r.body)).reverse(),
    ];
    for (const r of wsSorted) {
      byLayer.project.push({
        id: r.id,
        layer: 'project',
        pinned: /\[PINNED\]/.test(r.body),
        line: `- [project | ${r.id.slice(0, 12)}] ${summarizeRecord(r.body)}`,
      });
    }

    // whiteboard (PLAN.md)
    const plan = readPlan({ workspacePath });
    if (plan.ok && plan.exists && plan.content.trim()) {
      const units = splitPlanUnits(plan.content);
      units.forEach((u, idx) => {
        byLayer.whiteboard.push({
          id: `plan:${idx}`,
          layer: 'whiteboard',
          pinned: true,
          line: `- [whiteboard | PLAN] ${summarizeRecord(u.body, u.heading)}`,
        });
      });
    }

    // reflection (latest 1)
    const refs = listRecentReflections(workspacePath, 1);
    if (refs.length > 0) {
      const refRecs = getAnchoredRecords(refs[0].filePath);
      for (const r of refRecs.slice(-3).reverse()) {
        byLayer.reflection.push({
          id: r.id,
          layer: 'reflection',
          pinned: false,
          line: `- [reflection | ${refs[0].date}] ${summarizeRecord(r.body)}`,
        });
      }
    }

    // daily log (latest 1)
    const logs = listRecentDailyLogs(workspacePath, 1);
    if (logs.length > 0) {
      const logRecs = getAnchoredRecords(logs[0].filePath);
      for (const r of logRecs.slice(-8).reverse()) {
        byLayer.log.push({
          id: r.id,
          layer: 'log',
          pinned: false,
          line: `- [log | ${logs[0].date}] ${summarizeRecord(r.body)}`,
        });
      }
    }
  }

  return byLayer;
}

/**
 * Build OpenViking Tier-0 Catalog with per-layer quota protection:
 *   - project <= projectRatio * maxTokens (0.60)
 *   - whiteboard & user each reserved floorRatio * maxTokens (0.10) before general fill
 *   - transparent [层账] & [降级] lines so no layer is silently starved
 */
export function buildTier0Catalog({
  workspacePath = null,
  maxTokens = 800,
  projectRatio = 0.6,
  floorRatio = 0.1,
} = {}) {
  const byLayer = collectTier0Candidates(workspacePath);
  const projectCapTokens = Math.floor(maxTokens * projectRatio);
  const userCapTokens = Math.floor(maxTokens * 0.3);
  const floorTokens = Math.floor(maxTokens * floorRatio);
  const floorLayers = ['whiteboard', 'user', 'log'];

  const selected = [];
  const selectedIds = new Set();
  const usedTokensByLayer = { project: 0, whiteboard: 0, user: 0, reflection: 0, log: 0 };
  const keptCountByLayer = { project: 0, whiteboard: 0, user: 0, reflection: 0, log: 0 };
  let totalTokens = 0;

  const canFit = (item, layerCap = Infinity) => {
    const t = estimateTokensConservative(item.line);
    if (totalTokens + t > maxTokens) return false;
    if (usedTokensByLayer[item.layer] + t > layerCap) return false;
    return true;
  };

  const accept = (item) => {
    const t = estimateTokensConservative(item.line);
    selected.push(item);
    selectedIds.add(item.id);
    usedTokensByLayer[item.layer] += t;
    keptCountByLayer[item.layer] += 1;
    totalTokens += t;
  };

  // Pass 1: Reserve floor budget for whiteboard, user, and log layers
  for (const layer of floorLayers) {
    for (const item of byLayer[layer]) {
      if (selectedIds.has(item.id)) continue;
      if (usedTokensByLayer[layer] >= floorTokens) break;
      if (canFit(item, floorTokens)) {
        accept(item);
      } else {
        break;
      }
    }
  }

  // Pass 2: Fill remaining budget in priority order (project <= 60%, user <= 30%)
  for (const layer of LAYER_ORDER) {
    const cap = layer === 'project' ? projectCapTokens : layer === 'user' ? userCapTokens : Infinity;
    for (const item of byLayer[layer]) {
      if (selectedIds.has(item.id)) continue;
      if (canFit(item, cap)) {
        accept(item);
      }
    }
  }

  // Group output cleanly by layer order
  const lines = [];
  for (const layer of LAYER_ORDER) {
    for (const item of selected) {
      if (item.layer === layer) lines.push(item.line);
    }
  }

  const accountingParts = LAYER_ORDER.map(
    (l) => `${l}:${keptCountByLayer[l]}/${byLayer[l].length}`,
  );
  const degradedLayers = LAYER_ORDER.filter(
    (l) => byLayer[l].length > 0 && keptCountByLayer[l] === 0,
  );

  const footer = [`[层账] ${accountingParts.join(' | ')} (tokens≈${totalTokens}/${maxTokens})`];
  if (degradedLayers.length > 0) {
    footer.push(`[降级] 受预算配额限制，以下层候选未进目录: ${degradedLayers.join(', ')}`);
  }

  const text = lines.length > 0 ? `${lines.join('\n')}\n${footer.join('\n')}` : '';
  return {
    text,
    lines,
    totalTokens,
    maxTokens,
    includedIds: Array.from(selectedIds).filter((id) => id.startsWith('mem_')),
    keptCountByLayer,
    candidateCountByLayer: Object.fromEntries(LAYER_ORDER.map((l) => [l, byLayer[l].length])),
    degradedLayers,
  };
}

/**
 * Render OpenViking Tier-1 (Candidate Summaries <= 140 chars x K) and
 * on-demand Tier-2 (Evidence Blocks <= 2400 chars total) for PreInvocation recall.
 */
export function composeTieredRecall({
  hits = [],
  activation = null,
  config = {},
  semanticUsed = false,
} = {}) {
  if (!Array.isArray(hits) || hits.length === 0) {
    return { text: '', tier1Ids: [], tier2Ids: [], tier1Count: 0, tier2Count: 0 };
  }
  if (activation?.decision === 'suppress') {
    return { text: '', tier1Ids: [], tier2Ids: [], tier1Count: 0, tier2Count: 0 };
  }

  const K = Number(config.tier1Limit) || 8;
  const L1 = Number(config.tier1SnippetChars) || 140;
  const B2 = Number(config.tier2MaxChars) || 2400;

  const tier1Hits = hits.slice(0, K);
  const tier1Ids = tier1Hits.map((h) => h.id);
  const tier1Lines = tier1Hits.map((h) => {
    const scopeTag = h.crossWorkspace
      ? `跨区:${h.workspaceLabel ? path.basename(h.workspaceLabel) : 'other'}`
      : h.scope === 'global'
        ? '全局'
        : '工作区';
    const modeTag = h.matchMode || (semanticUsed ? 'sem+lex' : 'lex');
    const summary = clip(cleanLine(h.text), L1);
    return `- [${scopeTag}/${h.layer} | ${modeTag} | score=${h.score} | id=${h.id}] ${summary}`;
  });

  const sections = [
    `### Tier-1 候选摘要（命中 ${tier1Hits.length} 条 | lane=${activation?.lane || 'explicit'} | mode=${semanticUsed ? 'C2-e5+BM25' : 'C1-BM25'}）\n${tier1Lines.join('\n')}`,
  ];

  // Tier-2: expand evidence blocks ONLY when decision === 'emit'
  const tier2Ids = [];
  if (activation?.decision === 'emit') {
    const maxBlocks = 2;
    let usedB2 = 0;
    const blocks = [];
    for (const h of tier1Hits.slice(0, maxBlocks)) {
      const raw = String(h.text || '').trim();
      if (!raw) continue;
      const remain = B2 - usedB2;
      if (remain < 120) break;
      const body =
        raw.length <= remain
          ? raw
          : `${raw.slice(0, remain)}\n... [已截断，全文 ${raw.length} 字符，可用 memory_read 查看]`;
      blocks.push(`[证据 ${h.id} (${h.layer})]\n${body}`);
      tier2Ids.push(h.id);
      usedB2 += body.length;
    }
    if (blocks.length > 0) {
      sections.push(`### Tier-2 原文证据块\n${blocks.join('\n\n')}`);
    }
  }

  return {
    text: `[agy-auto-memory 分层联想召回]\n${sections.join('\n\n')}`,
    tier1Ids,
    tier2Ids,
    tier1Count: tier1Hits.length,
    tier2Count: tier2Ids.length,
  };
}
