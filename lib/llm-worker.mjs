import { redactSecrets } from './redact.mjs';

function normalizeBaseUrl(raw) {
  const url = String(raw || 'http://127.0.0.1:8080/v1').trim().replace(/\/+$/, '');
  return url.endsWith('/v1') ? url : `${url}/v1`;
}

/**
 * Call any OpenAI-compatible local gateway (default: http://127.0.0.1:8080/v1).
 * Never sends unredacted credentials. Returns trimmed content string or throws on error/timeout.
 */
export async function callGatewayChat({
  baseUrl = 'http://127.0.0.1:8080/v1',
  model = 'local-model',
  messages,
  timeoutMs = 25000,
  temperature = 0.2,
  maxTokens = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is unavailable in this Node runtime.');
  }
  const endpoint = `${normalizeBaseUrl(baseUrl)}/chat/completions`;
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
      stream: false,
    }),
    signal: AbortSignal.timeout(Math.max(2000, Number(timeoutMs) || 15000)),
  });
  if (!resp.ok) {
    throw new Error(`Gateway HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Gateway returned empty completion.');
  }
  return content.trim();
}

export function parseConsolidationOutput(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n').trim();
  if (!text || text === '(无)' || /^(\(无\)|无)$/m.test(text)) {
    return { skip: true, topic: '', logBullets: [], noteItems: [], userItems: [] };
  }

  let section = '';
  let topic = '';
  const logBullets = [];
  const noteItems = [];
  const userItems = [];

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const tagMatch = /^\[(TOPIC|LOG|NOTE|USER)\](?:\s+(.*))?$/i.exec(line);
    if (tagMatch) {
      section = tagMatch[1].toLowerCase();
      const rest = (tagMatch[2] || '').trim();
      if (!rest) continue;
      if (section === 'topic' && !topic) {
        topic = rest.replace(/^<|>$/g, '').replace(/^[-*•]\s*/, '').trim().slice(0, 60);
      } else {
        const inlineBullet = rest.replace(/^[-*•]\s*/, '').trim();
        if (inlineBullet && inlineBullet !== '(无)' && inlineBullet !== '无') {
          if (section === 'log') logBullets.push(inlineBullet);
          else if (section === 'note') noteItems.push(inlineBullet);
          else if (section === 'user') userItems.push(inlineBullet);
        }
      }
      continue;
    }

    if (section === 'topic' && !topic) {
      topic = line.replace(/^<|>$/g, '').replace(/^[-*•]\s*/, '').trim().slice(0, 60);
      continue;
    }

    const bullet = line.replace(/^[-*•]\s*/, '').trim();
    if (!bullet || bullet === '(无)' || bullet === '无') continue;
    if (section === 'log') logBullets.push(bullet);
    else if (section === 'note') noteItems.push(bullet);
    else if (section === 'user') userItems.push(bullet);
  }

  if (!topic && logBullets.length === 0 && noteItems.length === 0 && userItems.length === 0) {
    return { skip: true, topic: '', logBullets: [], noteItems: [], userItems: [] };
  }

  return {
    skip: false,
    topic: topic || '会话工作记录',
    logBullets: logBullets.slice(0, 4),
    noteItems: noteItems.slice(0, 1),
    userItems: userItems.slice(0, 2),
  };
}

/**
 * Use the configured OpenAI-compatible local model to distill one conversation turn into:
 *   [TOPIC] + [LOG] + optional [NOTE] (workspace durable) + optional [USER] (global rule).
 */
export async function consolidateTurnWithLlm({
  userText = '',
  assistantText = '',
  touchedFiles = [],
  errors = [],
  logTail = '',
  config = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const safeUser = redactSecrets(String(userText || '')).slice(0, 1500);
  const safeAsst = redactSecrets(String(assistantText || '')).slice(0, 2500);
  const safeTail = redactSecrets(String(logTail || '')).slice(-800);

  const systemPrompt = [
    '你是用户的后台记忆管家。刚结束一轮对话，请判断是否值得沉淀进长期记忆，并提炼要点。',
    '规则：',
    '1. 纯寒暄、简单确认（好的/收到）、无新信息测试 → 只输出一行：(无)',
    '2. 有实质进展、问题排查、配置变更、决策结论时，用第三人称客观陈述，只写结果与事实，禁止“我排查了/我考虑”等过程腔。',
    '3. [LOG] 写项目当日进度要点（1-3 条，每条一句话，尽量包含关键路径/数值/结论，不要与今日已有日志尾部重复）。',
    '4. [NOTE] 仅在出现跨周长期复用的架构决策、硬性规范、固定端口/路径或通用避坑规则时填写（每轮 0-1 条，大多数回合应省略 [NOTE]）。禁止把单次部署步骤、文件上传进度、一次性操作流水或临时草案写进 [NOTE]，这些内容只能放在 [LOG]。',
    '5. [USER] 默认省略！仅当用户明确说出“所有工作区通用/全局都要记住/以后每个项目都这样”才填写 0-1 条（格式：标题 | 跨工作区通用规范）；特定领域习惯或单个代码库规范一律不写 [USER]，只能归入 [NOTE] 或 [LOG]。',
    '',
    '严格按以下标签输出（无内容的段落可省略）：',
    '[TOPIC]',
    '8到20字的精准主题标题',
    '[LOG]',
    '- 要点1',
    '[NOTE]',
    '- 标题 | 长期项目结论',
    '[USER]',
    '- 标题 | 跨项目通用规范',
  ].join('\n');

  const userPrompt = [
    safeTail ? `今日已有日志尾部（避免重复记录）：\n${safeTail}\n` : '',
    `本轮用户提问：\n${safeUser || '(无)'}`,
    `\n本轮助手结论：\n${safeAsst || '(无)'}`,
    touchedFiles.length ? `\n涉及文件：${touchedFiles.slice(0, 10).join(', ')}` : '',
    errors.length ? `\n工具报错：${errors.slice(0, 3).join('；')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const raw = await callGatewayChat({
      baseUrl: config.llmBaseUrl || 'http://127.0.0.1:8080/v1',
      model: config.llmModel || 'local-model',
      timeoutMs: config.llmTimeoutMs || 15000,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      fetchImpl,
    });
    return { ok: true, ...parseConsolidationOutput(raw), raw };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * Distill an expired (>30 days) daily log file into durable [NOTE] items before archiving it.
 */
export async function distillLogWithLlm({
  date,
  logContent,
  existingNotesTail = '',
  config = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const safeLog = redactSecrets(String(logContent || '')).slice(0, 6000);
  const safeNotes = redactSecrets(String(existingNotesTail || '')).slice(-1200);
  const prompt = [
    `请通读 ${date} 的旧工作日志，从中只提炼跨月依然通用的硬性方法教训、环境避坑或固定路径约定，忽略一次性流水与已过时操作。`,
    '严禁把可能已被后续进展取代的旧版本号、临时打包编号、一次性草稿或阶段性进度写回长期记忆；若无此类跨月硬规范，只输出 `(无)`。',
    '若有值得保留的要点，每行输出一条：`- 标题 | 精炼长期结论`（最多 2 条）；宁缺毋滥。',
    safeNotes ? `\n已有项目笔记尾部（勿重复提炼）：\n${safeNotes}` : '',
    `\n待蒸馏日志（${date}）：\n${safeLog}`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const raw = await callGatewayChat({
      baseUrl: config.llmBaseUrl || 'http://127.0.0.1:8080/v1',
      model: config.llmModel || 'local-model',
      timeoutMs: config.llmTimeoutMs || 15000,
      messages: [
        { role: 'system', content: '你是知识蒸馏引擎，只提炼高信噪比长期结论。' },
        { role: 'user', content: prompt },
      ],
      fetchImpl,
    });
    const clean = raw.trim();
    if (!clean || clean === '(无)' || /^(\(无\)|无)$/m.test(clean)) {
      return { ok: true, items: [] };
    }
    const items = clean
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*•]\s*/, '').trim())
      .filter((l) => l.length >= 6 && l !== '(无)')
      .slice(0, 4);
    return { ok: true, items };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export function parseMemoryCompactionOutput(raw) {
  const merges = [];
  const lines = String(raw || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === '(无)') continue;
    const m = /^\[MERGE\]\s*keep=(mem_[0-9a-f]{32})\s+drop=([mem_0-9a-f,_\s]+?)\s*[|｜]\s*([^|｜]+?)\s*[|｜]\s*(.+)$/i.exec(
      trimmed,
    );
    if (!m) continue;
    const keepId = m[1];
    const dropIds = m[2]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^mem_[0-9a-f]{32}$/.test(s) && s !== keepId);
    const title = m[3].trim();
    const content = m[4].trim();
    if (dropIds.length > 0 && title && content) {
      merges.push({ keepId, dropIds, title, content });
    }
  }
  return merges;
}

/**
 * Use the configured OpenAI-compatible local model to identify duplicate or superseded non-pinned workspace notes.
 */
export async function compactMemoryNotesWithLlm({
  notes = [],
  config = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!Array.isArray(notes) || notes.length < 2) {
    return { ok: true, merges: [] };
  }

  const formatted = notes
    .map((n) => {
      const safeTitle = redactSecrets(String(n.title || '')).replace(/\s+/g, ' ').trim();
      const safeContent = redactSecrets(String(n.content || '')).replace(/\s+/g, ' ').trim();
      return `[${n.id}] (${n.category || 'fact'} | ${n.recordedAt || ''}) ${safeTitle} || ${safeContent}`;
    })
    .join('\n');

  const prompt = [
    '请审阅以下同一工作区的记忆条目，找出明显讨论同一主题且重复、或后续定稿明确取代前期临时草案的分组，并将其合并为一条完整结论。',
    '规则：',
    '1. 不同子主题、不同文件、不同数值约束的独立事实绝对不要硬并。',
    '2. 每组必须保留较新或最权威的一条 ID 作为 keep，被取代/重复的旧条目 ID 放入 drop（逗号分隔）。',
    '3. 仅当确实有重复或覆盖时才输出，严格按单行格式：',
    '[MERGE] keep=mem_xxx drop=mem_yyy,mem_zzz | 合并后标题 | 合并后完整结论',
    '4. 如果没有任何需要合并的条目，只输出 `(无)`。',
    '',
    '待整理条目：',
    formatted,
  ].join('\n');

  try {
    const raw = await callGatewayChat({
      baseUrl: config.llmBaseUrl || 'http://127.0.0.1:8080/v1',
      model: config.llmModel || 'local-model',
      timeoutMs: Math.max(60000, Number(config.llmTimeoutMs) || 20000),
      messages: [
        { role: 'system', content: '你是谨慎的知识库整理引擎，只在确认语义重复或明确迭代覆盖时合并条目。' },
        { role: 'user', content: prompt },
      ],
      fetchImpl,
    });
    return { ok: true, merges: parseMemoryCompactionOutput(raw), raw };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), merges: [] };
  }
}

/**
 * Use the configured OpenAI-compatible local model to synthesize recent daily logs + pinned rules into an updated PLAN.md whiteboard.
 */
export async function refreshPlanWithLlm({
  currentPlan = '',
  recentLogs = [],
  pinnedNotes = [],
  workspacePath = '',
  today = '',
  config = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!Array.isArray(recentLogs) || recentLogs.length === 0) {
    return { ok: true, unchanged: true, raw: '' };
  }

  const safePlan = redactSecrets(String(currentPlan || '')).trim();
  const safePinned = pinnedNotes
    .slice(0, 8)
    .map((n) => `- ${redactSecrets(String(n.title || '')).trim()}: ${redactSecrets(String(n.content || '')).replace(/\s+/g, ' ').trim().slice(0, 200)}`)
    .join('\n');
  const safeLogs = recentLogs
    .slice(0, 3)
    .map((l) => `### 日志 ${l.date}\n${redactSecrets(String(l.content || '')).slice(-3500)}`)
    .join('\n\n');

  const prompt = [
    `请对照工作区（${workspacePath || 'workspace'}）现有的 PLAN.md 进度白板与近期每日日志，判断近期日志中是否出现了新的已完成里程碑、关键版本/路径变更、新阻塞项或下一步计划变动。`,
    '规则：',
    '1. 如果近期日志相对现有白板没有新增阶段进展或下一步变更，只输出一行：`(无变化)`。',
    `2. 如有实际进展，输出更新后的完整 Markdown 白板正文（标题标注 \`Updated ${today || 'today'}\`），保留原有目录、锁定规则与关键编号等硬信息，将已完成事项标为 \`[x]\`，将当前待办与下一步更新为 \`[ ]\`，已过时的历史流水精炼归并，保持白板紧凑。`,
    '3. 严禁编造日志和原白板里没有的指标、文件名或编号。',
    '4. 下方“仅供背景参考的置顶长期约定”已保存在 MEMORY.md 中，绝对禁止抄写、引用或追加到 PLAN.md 输出正文末尾。',
    '',
    safePlan ? `当前 PLAN.md：\n${safePlan}\n` : '当前 PLAN.md：(空)\n',
    safePinned ? `仅供背景参考（严禁写入白板正文）的置顶约定：\n${safePinned}\n` : '',
    `近期每日日志（最新优先）：\n${safeLogs}`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const raw = await callGatewayChat({
      baseUrl: config.llmBaseUrl || 'http://127.0.0.1:8080/v1',
      model: config.llmModel || 'local-model',
      timeoutMs: Math.max(60000, Number(config.llmTimeoutMs) || 20000),
      messages: [
        { role: 'system', content: '你是项目进度白板维护引擎，只依据给定日志和原白板输出精准更新的 Markdown 白板或 (无变化)。严禁把置顶长期约定参考段抄写进白板输出。' },
        { role: 'user', content: prompt },
      ],
      fetchImpl,
    });
    const stripped = String(raw || '')
      .replace(/^```(?:markdown|md)?\s*\n/i, '')
      .replace(/\n```\s*$/i, '')
      .replace(/\n+(?:仅供背景参考[^：\n]*|工作区置顶长期约定)[：:][\s\S]*$/g, '')
      .trim();
    if (!stripped || stripped === '(无变化)' || stripped === '无变化' || stripped.length < 40) {
      return { ok: true, unchanged: true, raw };
    }
    return { ok: true, unchanged: false, content: stripped, raw };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), unchanged: false };
  }
}
