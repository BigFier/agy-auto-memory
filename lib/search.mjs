import fs from 'node:fs';
import path from 'node:path';
import { parseAnchoredMarkdown } from './anchor.mjs';
import {
  GLOBAL_HUB_DIR,
  GLOBAL_MEMORY_FILE,
  WORKSPACES_DIR,
  encodeWorkspaceKey,
  getWorkspacePaths,
} from './paths.mjs';
import { fuseD6, rankDocumentsSemantic } from './semantic-js.mjs';

const PURE_STOP_CHARS = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '这', '那', '个', '有',
  '都', '也', '很', '啊', '吗', '呢', '吧', '呀', '么', '什', '啥', '但', '并',
  '每', '次', '意', '思', '嘛', '哦', '嗯', '唉',
]);

// Unambiguous pronouns/modal particles safe to split CJK chunks on so filler chars don't glue onto real nouns.
const SPLIT_PARTICLES_RE = /[的了吗呢吧呀啊嘛哦嗯唉你我他她它]+/g;

const STOPWORDS = new Set([
  ...PURE_STOP_CHARS,
  '和', '与', '就', '不', '人', '一', '上', '下', '到', '说', '要', '去', '会', '着', '看', '好',
  '可', '而', '把', '被', '给', '对', '从', '向', '为', '因', '所', '来', '走', '让', '还', '只', '又', '再',
  '按', '做', '用',
  '但是', '这个', '那个', '每次', '什么', '意思', '是什么', '怎么', '怎样', '如何', '为什么', '为何', '是不是',
  '有没有', '可以', '已经', '现在', '刚才', '之前', '之后', '时候', '问题', '情况', '东西',
  '觉得', '建议', '派给', '不太', '太会', '会用', '行吗', '好吗', '怎么说', '可以吗',
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'to', 'of', 'in', 'on', 'at',
  'for', 'and', 'or', 'but', 'this', 'that', 'it', 'with', 'from', 'by', 'as', 'if',
]);

function isAllPureStopChars(str) {
  for (const ch of str) {
    if (!PURE_STOP_CHARS.has(ch)) return false;
  }
  return str.length > 0;
}

/**
 * Bilingual tokenizer (English words + Chinese unigrams & bigrams) so local search works
 * cleanly on Chinese technical prose, mixed code identifiers, and English queries without
 * external embedding models.
 */
export function tokenize(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const lower = text.toLowerCase();
  const tokens = new Set();

  // Latin / numeric words & snake/kebab segments
  const asciiWords = lower.match(/[a-z0-9_.-]{2,}/g) || [];
  for (const w of asciiWords) {
    if (!STOPWORDS.has(w)) tokens.add(w);
    for (const part of w.split(/[._-]+/)) {
      if (part.length >= 2 && !STOPWORDS.has(part)) tokens.add(part);
    }
  }

  // CJK contiguous runs split on pronouns/modal particles -> non-stopword unigrams + bigrams + trigrams
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) || [];
  for (const rawRun of cjkRuns) {
    const subRuns = rawRun.split(SPLIT_PARTICLES_RE).filter(Boolean);
    for (const run of subRuns) {
      if (STOPWORDS.has(run)) continue;
      for (let i = 0; i < run.length; i++) {
        const uni = run[i];
        if (!STOPWORDS.has(uni)) tokens.add(uni);
        if (i + 1 < run.length) {
          const bi = run.slice(i, i + 2);
          if (!STOPWORDS.has(bi) && !isAllPureStopChars(bi)) tokens.add(bi);
        }
        if (i + 2 < run.length) {
          const tri = run.slice(i, i + 3);
          if (!STOPWORDS.has(tri) && !isAllPureStopChars(tri)) tokens.add(tri);
        }
      }
    }
  }

  return Array.from(tokens);
}

function collectAnchoredDocs(filePath, layer, scope, extra = {}) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = parseAnchoredMarkdown(raw);
  const stat = fs.statSync(filePath);
  const { allowUnanchored = false, crossWorkspace = false, workspaceLabel = null } = extra;

  if (!parsed.ok || parsed.records.length === 0) {
    if (!allowUnanchored || !raw.trim()) return [];
    return [
      {
        id: `${extra.idPrefix || ''}${path.basename(filePath)}`,
        layer,
        scope,
        filePath,
        text: raw.trim(),
        pinned: /\[PINNED\]/.test(raw),
        mtimeMs: stat.mtimeMs,
        crossWorkspace,
        workspaceLabel,
      },
    ];
  }

  return parsed.records.map((rec) => ({
    id: rec.id,
    layer,
    scope,
    filePath,
    text: rec.body,
    pinned: /\[PINNED\]/.test(rec.body),
    mtimeMs: stat.mtimeMs,
    crossWorkspace,
    workspaceLabel,
  }));
}

function collectSkills(hubDir, scope, extra = {}) {
  const procFile = path.join(hubDir, 'procedures.json');
  if (!fs.existsSync(procFile)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(procFile, 'utf8'));
    return (data.items || [])
      .filter((x) => !x.archived)
      .map((x) => ({
        id: x.id,
        layer: 'skill',
        scope,
        filePath: procFile,
        text: `[技能: ${x.name}] 触发条件: ${x.trigger || '相关任务'} | 检查清单:\n${x.checklist}`,
        pinned: Boolean(x.pinned || (x.evidenceCount || 0) >= 2),
        mtimeMs: Date.parse(x.updatedAt || x.createdAt || '') || Date.now(),
        crossWorkspace: Boolean(extra.crossWorkspace),
        workspaceLabel: extra.workspaceLabel || null,
      }));
  } catch {
    return [];
  }
}

function collectArchiveDocs(
  archiveDir,
  {
    limitFiles = 12,
    limitLinesPerFile = 40,
    excludeConversationId = null,
    compactionStepIndex = -1,
    crossWorkspace = false,
    workspaceLabel = null,
  } = {},
) {
  if (!fs.existsSync(archiveDir)) return [];
  const safeConv = excludeConversationId
    ? `${String(excludeConversationId).replace(/[^A-Za-z0-9_.-]/g, '_')}.jsonl`
    : null;
  const files = fs
    .readdirSync(archiveDir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => {
      const fp = path.join(archiveDir, f);
      return { name: f, fp, mtimeMs: fs.statSync(fp).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limitFiles);

  const docs = [];
  for (const { name, fp, mtimeMs } of files) {
    try {
      const isCurrentConv = Boolean(!crossWorkspace && safeConv && name === safeConv);
      if (isCurrentConv && compactionStepIndex < 0) {
        continue;
      }
      const lines = fs.readFileSync(fp, 'utf8').split('\n').filter(Boolean);
      for (const line of lines.slice(-limitLinesPerFile)) {
        const entry = JSON.parse(line);
        if (isCurrentConv && compactionStepIndex >= 0 && Number(entry.stepIndex) >= compactionStepIndex) {
          continue;
        }
        const text = `[归档 ${entry.date || ''}] 问: ${entry.user || ''}\n答: ${entry.assistant || ''}`;
        docs.push({
          id: entry.id || `${path.basename(fp)}#${entry.stepIndex || 0}`,
          layer: 'archive',
          scope: 'workspace',
          filePath: fp,
          text,
          pinned: false,
          mtimeMs: Date.parse(entry.createdAt || '') || mtimeMs,
          crossWorkspace,
          workspaceLabel,
        });
      }
    } catch {
      // Ignore malformed archive line
    }
  }
  return docs;
}

function collectSingleWorkspaceDocs({
  wsRoot,
  wsMemoryFile,
  wsHubDir,
  wsPlanFile,
  wsHandoffDir,
  wsReflectionsDir,
  wsArchiveDir,
  wsLabel,
  wsKey,
  includeArchive = false,
  includeDailyLog = true,
  excludeConversationId = null,
  compactionStepIndex = -1,
  crossWorkspace = false,
}) {
  const docs = [];
  const extra = { crossWorkspace, workspaceLabel: wsLabel, idPrefix: `${wsKey}:` };
  docs.push(...collectAnchoredDocs(wsMemoryFile, 'workspace_memory', 'workspace', extra));
  docs.push(...collectSkills(wsHubDir, 'workspace', extra));

  if (fs.existsSync(wsPlanFile)) {
    docs.push(...collectAnchoredDocs(wsPlanFile, 'plan', 'workspace', { ...extra, allowUnanchored: true }));
  }

  const latestHandoff = path.join(wsHandoffDir, 'LATEST.md');
  if (fs.existsSync(latestHandoff)) {
    docs.push(...collectAnchoredDocs(latestHandoff, 'handoff', 'workspace', { ...extra, allowUnanchored: true }));
  }

  const maxLogFiles = crossWorkspace ? 10 : 30;
  if (includeDailyLog && fs.existsSync(wsRoot)) {
    const logFiles = fs
      .readdirSync(wsRoot)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort()
      .reverse()
      .slice(0, maxLogFiles);
    for (const f of logFiles) {
      const logDocs = collectAnchoredDocs(path.join(wsRoot, f), 'daily_log', 'workspace', extra);
      for (const d of logDocs) {
        if (!crossWorkspace && excludeConversationId && d.text.includes(`会话ID: ${excludeConversationId}`)) {
          if (compactionStepIndex < 0) continue;
          const stepMatch = /\|\s*步序:\s*(\d+)/.exec(d.text);
          const logStep = stepMatch ? Number(stepMatch[1]) : null;
          if (logStep === null || logStep >= compactionStepIndex) continue;
        }
        docs.push(d);
      }
    }
  }

  const maxRefFiles = crossWorkspace ? 5 : 14;
  if (fs.existsSync(wsReflectionsDir)) {
    const refFiles = fs
      .readdirSync(wsReflectionsDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort()
      .reverse()
      .slice(0, maxRefFiles);
    for (const f of refFiles) {
      docs.push(...collectAnchoredDocs(path.join(wsReflectionsDir, f), 'reflection', 'workspace', extra));
    }
  }

  if (includeArchive) {
    docs.push(
      ...collectArchiveDocs(wsArchiveDir, {
        limitFiles: crossWorkspace ? 4 : 12,
        limitLinesPerFile: crossWorkspace ? 20 : 40,
        excludeConversationId,
        compactionStepIndex,
        crossWorkspace,
        workspaceLabel: wsLabel,
      }),
    );
  }

  return docs;
}

export function gatherDocuments({
  workspacePath = null,
  scope = 'all',
  includeArchive = false,
  includeCrossArchive = true,
  includeCrossDailyLog = true,
  excludeConversationId = null,
  compactionStepIndex = -1,
  crossWorkspace = false,
}) {
  const docs = [];

  if (scope === 'all' || scope === 'global') {
    docs.push(...collectAnchoredDocs(GLOBAL_MEMORY_FILE, 'global_memory', 'global'));
    docs.push(...collectSkills(GLOBAL_HUB_DIR, 'global'));
  }

  const currentKey = workspacePath ? encodeWorkspaceKey(workspacePath) : null;

  if (workspacePath && (scope === 'all' || scope === 'workspace')) {
    const ws = getWorkspacePaths(workspacePath);
    docs.push(
      ...collectSingleWorkspaceDocs({
        wsRoot: ws.root,
        wsMemoryFile: ws.memoryFile,
        wsHubDir: ws.hubDir,
        wsPlanFile: ws.planFile,
        wsHandoffDir: ws.handoffDir,
        wsReflectionsDir: ws.reflectionsDir,
        wsArchiveDir: ws.archiveDir,
        wsLabel: ws.workspacePath,
        wsKey: ws.key,
        includeArchive,
        excludeConversationId,
        compactionStepIndex,
        crossWorkspace: false,
      }),
    );
  }

  // Cross-workspace scan across all other workspaces under WORKSPACES_DIR
  if (crossWorkspace && (scope === 'all' || scope === 'cross_workspace') && fs.existsSync(WORKSPACES_DIR)) {
    const entries = fs.readdirSync(WORKSPACES_DIR);
    for (const key of entries) {
      if (currentKey && key === currentKey) continue;
      const root = path.join(WORKSPACES_DIR, key);
      try {
        if (!fs.statSync(root).isDirectory()) continue;
      } catch {
        continue;
      }
      let wsLabel = key;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(root, 'meta.json'), 'utf8'));
        if (meta?.workspacePath) wsLabel = meta.workspacePath;
      } catch {
        // Fallback to directory key
      }
      docs.push(
        ...collectSingleWorkspaceDocs({
          wsRoot: root,
          wsMemoryFile: path.join(root, 'MEMORY.md'),
          wsHubDir: path.join(root, 'hub'),
          wsPlanFile: path.join(root, 'handoff', 'PLAN.md'),
          wsHandoffDir: path.join(root, 'handoff'),
          wsReflectionsDir: path.join(root, 'reflections'),
          wsArchiveDir: path.join(root, 'archive'),
          wsLabel,
          wsKey: key,
          includeArchive: Boolean(includeArchive && includeCrossArchive),
          includeDailyLog: Boolean(includeCrossDailyLog),
          excludeConversationId: null,
          compactionStepIndex: -1,
          crossWorkspace: true,
        }),
      );
    }
  }

  return docs;
}

const LAYER_WEIGHT = {
  workspace_memory: 1.35,
  global_memory: 1.25,
  skill: 1.3,
  handoff: 1.25,
  plan: 1.15,
  reflection: 1.1,
  daily_log: 1.0,
  archive: 0.85,
};

function computeLexicalMap(query, docs) {
  const qTokens = tokenize(query);
  const result = new Map();
  if (qTokens.length === 0 || docs.length === 0) return result;

  const docTokenSets = docs.map((d) => {
    const toks = tokenize(d.text);
    const freq = new Map();
    for (const t of toks) freq.set(t, (freq.get(t) || 0) + 1);
    return { doc: d, len: toks.length || 1, freq };
  });

  const avgLen =
    docTokenSets.reduce((sum, item) => sum + item.len, 0) / Math.max(docTokenSets.length, 1);

  const df = new Map();
  for (const qt of qTokens) {
    let count = 0;
    for (const item of docTokenSets) {
      if (item.freq.has(qt)) count++;
    }
    df.set(qt, count);
  }

  const N = docTokenSets.length;
  const k1 = 1.4;
  const b = 0.7;
  const now = Date.now();
  const qLower = query.toLowerCase().trim();

  const hasMeaningfulQueryTokens = qTokens.some((t) => t.length >= 2);
  for (const item of docTokenSets) {
    let matchedTokens = 0;
    const matchedMulti = [];
    const perTokenScores = [];
    for (const qt of qTokens) {
      const tf = item.freq.get(qt) || 0;
      if (tf === 0) continue;
      matchedTokens++;
      if (qt.length >= 2) matchedMulti.push(qt);
      const n = df.get(qt) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const denom = tf + k1 * (1 - b + b * (item.len / avgLen));
      const tokenWeight = qt.length >= 2 ? 1.0 : 0.35;
      perTokenScores.push({
        token: qt,
        score: tokenWeight * idf * ((tf * (k1 + 1)) / denom),
      });
    }

    if (matchedTokens === 0) continue;

    // Deduplicate overlapping CJK n-grams (e.g. 用浏览/浏览/览器/浏览器 -> 1 distinct concept)
    matchedMulti.sort((a, b) => b.length - a.length);
    const distinctMulti = [];
    const subsumedSet = new Set();
    for (const t of matchedMulti) {
      const isCjk = /^[\u4e00-\u9fff]+$/.test(t);
      const overlaps = distinctMulti.some((k) => {
        if (k.includes(t)) return true;
        if (isCjk && t.length >= 3 && k.length >= 3 && /^[\u4e00-\u9fff]+$/.test(k)) {
          for (let i = 0; i <= t.length - 2; i++) {
            if (k.includes(t.slice(i, i + 2))) return true;
          }
        }
        return false;
      });
      if (overlaps) {
        subsumedSet.add(t);
      } else {
        distinctMulti.push(t);
      }
    }

    let bm25 = 0;
    for (const { token, score } of perTokenScores) {
      bm25 += subsumedSet.has(token) ? score * 0.2 : score;
    }
    const meaningfulMatches = distinctMulti.length;

    const textLower = item.doc.text.toLowerCase();
    const phraseBonus = qLower.length >= 4 && textLower.includes(qLower) ? 1.5 : 0;
    const ageDays = Math.max(0, (now - (item.doc.mtimeMs || now)) / (1000 * 3600 * 24));
    const recency = 0.75 + 0.35 * Math.exp(-ageDays / 30);
    const layerMult = LAYER_WEIGHT[item.doc.layer] || 1.0;
    const pinMult = item.doc.pinned ? 1.25 : 1.0;
    const wsMult = item.doc.crossWorkspace ? 0.85 : 1.0;
    const unigramOnlyPenalty = hasMeaningfulQueryTokens && meaningfulMatches === 0 && phraseBonus === 0 ? 0.25 : 1.0;
    const coverage = matchedTokens / Math.max(qTokens.length, 1);
    const lexScore =
      (bm25 + phraseBonus) *
      layerMult *
      recency *
      pinMult *
      wsMult *
      unigramOnlyPenalty *
      (0.6 + 0.4 * coverage);

    result.set(item.doc.id, { lexScore, matchedTokens, meaningfulMatches });
  }

  return result;
}

/**
 * Synchronous C1 lexical BM25 search (for fast UI filter & sync callers).
 */
export function searchMemories({
  query,
  workspacePath = null,
  scope = 'all',
  includeArchive = false,
  limit = 8,
  excludeIds = new Set(),
  excludeConversationId = null,
  compactionStepIndex = -1,
  minScore = 0.25,
  crossWorkspace = false,
}) {
  const docs = gatherDocuments({
    workspacePath,
    scope,
    includeArchive,
    excludeConversationId,
    compactionStepIndex,
    crossWorkspace,
  }).filter((d) => !excludeIds.has(d.id));

  const lexMap = computeLexicalMap(query, docs);
  const scored = [];
  for (const doc of docs) {
    const lex = lexMap.get(doc.id);
    if (!lex || lex.lexScore < minScore) continue;
    scored.push({
      ...doc,
      score: Number(lex.lexScore.toFixed(3)),
      lexScore: Number(lex.lexScore.toFixed(3)),
      matchedTokens: lex.matchedTokens,
      matchMode: 'lex',
    });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Hybrid C2 JS semantic (e5-small q8) + C1 lexical BM25 search with D6 fusion & cross-workspace support.
 * Automatically falls back to C1 lexical when semantic engine is disabled or unavailable.
 */
export async function searchMemoriesHybrid({
  query,
  workspacePath = null,
  scope = 'all',
  includeArchive = false,
  includeCrossArchive = true,
  includeCrossDailyLog = true,
  limit = 8,
  excludeIds = new Set(),
  excludeConversationId = null,
  compactionStepIndex = -1,
  minScore = 0.25,
  crossWorkspace = true,
  semanticEnabled = true,
  injectEmbedder = null,
  cacheFile = undefined,
  maxUncachedEmbeds = 24,
} = {}) {
  const docs = gatherDocuments({
    workspacePath,
    scope,
    includeArchive,
    includeCrossArchive,
    includeCrossDailyLog,
    excludeConversationId,
    compactionStepIndex,
    crossWorkspace,
  }).filter((d) => !excludeIds.has(d.id));

  if (docs.length === 0 || !String(query || '').trim()) {
    return { hits: [], semanticUsed: false, semanticStats: null, degraded: '' };
  }

  const lexMap = computeLexicalMap(query, docs);
  let semRes = null;
  if (semanticEnabled) {
    semRes = await rankDocumentsSemantic({
      query,
      docs,
      injectEmbedder,
      cacheFile,
      maxUncachedEmbeds,
    });
  }

  // Fallback to pure C1 BM25 if semantic engine is off or degraded
  if (!semRes || !semRes.ok) {
    const hits = [];
    for (const doc of docs) {
      const lex = lexMap.get(doc.id);
      if (!lex || lex.lexScore < minScore) continue;
      hits.push({
        ...doc,
        score: Number(lex.lexScore.toFixed(3)),
        lexScore: Number(lex.lexScore.toFixed(3)),
        matchedTokens: lex.matchedTokens,
        meaningfulMatches: lex.meaningfulMatches || 0,
        matchMode: 'lex',
      });
    }
    hits.sort((a, b) => b.score - a.score);
    return {
      hits: hits.slice(0, limit),
      semanticUsed: false,
      semanticStats: semRes,
      degraded: semRes?.degraded || '',
    };
  }

  // D6 fusion across docs that have either lexical hit or dense score
  const pairs = docs.map((d) => {
    const lex = lexMap.get(d.id);
    const dense = semRes.scoresById.has(d.id) ? semRes.scoresById.get(d.id) : null;
    return {
      id: d.id,
      dense,
      lex: lex ? lex.lexScore : null,
    };
  });

  const fusedList = fuseD6(pairs);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const now = Date.now();
  const ranked = [];

  for (const f of fusedList) {
    const doc = docById.get(f.id);
    const lex = lexMap.get(f.id);
    const denseScore = semRes.scoresById.get(f.id) ?? 0;
    const lexScore = lex ? lex.lexScore : 0;

    // Filter out weak noise when neither semantic nor lexical signal is meaningful
    if (lexScore < minScore && denseScore < 0.82) continue;

    const ageDays = Math.max(0, (now - (doc.mtimeMs || now)) / (1000 * 3600 * 24));
    const recency = 0.85 + 0.15 * Math.exp(-ageDays / 30);
    const layerMult = 0.85 + 0.15 * (LAYER_WEIGHT[doc.layer] || 1.0);
    const pinMult = doc.pinned ? 1.15 : 1.0;
    const wsMult = doc.crossWorkspace ? 0.9 : 1.0;
    const combinedScore = f.fused * recency * layerMult * pinMult * wsMult;

    ranked.push({
      ...doc,
      score: Number(combinedScore.toFixed(3)),
      fusedScore: Number(f.fused.toFixed(3)),
      denseScore: Number(denseScore.toFixed(4)),
      lexScore: Number(lexScore.toFixed(3)),
      matchedTokens: lex ? lex.matchedTokens : 0,
      meaningfulMatches: lex ? lex.meaningfulMatches || 0 : 0,
      matchMode: lexScore > 0 && denseScore > 0 ? 'sem+lex' : denseScore > 0 ? 'sem' : 'lex',
    });
  }

  ranked.sort((a, b) => b.score - a.score);
  return {
    hits: ranked.slice(0, limit),
    semanticUsed: true,
    semanticStats: {
      ok: true,
      model: semRes.model,
      topDense: semRes.topDense,
      secondDense: semRes.secondDense,
      margin: semRes.margin,
      embeddedNow: semRes.embeddedNow,
    },
    degraded: '',
  };
}
