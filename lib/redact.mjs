// Secret redaction, Antigravity XML envelope stripping, and write-hygiene gates.

const SECRET_PATTERNS = [
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bsm_[A-Za-z0-9_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(?<=(?:api[_-]?key|secret|token|password|passwd|access_token|refresh_token)\s*[:=]\s*["']?)[^\s"'`,;]{8,}/gi,
];

// 34-pattern GBK<->UTF-8 mojibake signatures (aligned with dsh-auto-memory)
const GBK_MOJIBAKE_RE =
  /涓婁紶|涓嬭浇|鏉ユ簮|鈥|鈶|鈮|鐨勪|鐨勫|瀹夎|鍙戦|鐢ㄦ埛|鎴戠殑|鏁版嵁|鎸佷箙|璁＄畻|婧愪簬|鏂囦欢|瀹樻柟|娴嬭瘯|鍥剧墖|杩涜涓|鎵撳紑|杈撳嚭|鏌ヨ|鑾峰彇|閰嶇疆|缂撳瓨|瀛樺偍|鍒濆|璇曟嵎|璋冭瘯|瀛︿範|鎬ц兘|锟斤拷|烫烫烫/g;
const HARD_MOJIBAKE_RE = /锟斤拷|烫烫烫|\uFFFD{3,}/;

const RAW_JSON_MARK_RE =
  /memoryBlock|"uid"\s*:|"updatedAt"\s*:|"role"\s*:\s*"(?:user|assistant|system)"/i;
const BASE64_LINE_RE = /^[A-Za-z0-9+/]{200,}={0,2}$/;

/**
 * Replace credential-like substrings so secrets never persist into memory files or prompts.
 */
export function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return '';
  let out = text;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED_SECRET]');
  }
  return out;
}

/**
 * Strip Antigravity prompt wrappers such as <USER_REQUEST>, <ADDITIONAL_METADATA>,
 * and <USER_SETTINGS_CHANGE> from transcript user messages.
 */
export function extractCleanUserRequest(raw) {
  if (typeof raw !== 'string') return '';
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(raw);
  const body = match ? match[1] : raw;
  return redactSecrets(
    body
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
      .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/g, '')
      .trim(),
  );
}

export function mojibakeCount(text) {
  const t = String(text || '');
  if (!t) return 0;
  return (t.match(GBK_MOJIBAKE_RE) || []).length;
}

export function mojibakeDensity(text) {
  const t = String(text || '');
  if (!t) return 0;
  return (mojibakeCount(t) * 8) / Math.max(1, t.length);
}

/**
 * Detect corrupted/garbage/runaway repetition/mojibake/raw-profile text before persisting to Markdown memory.
 * Returns { ok: boolean, reason?: string }.
 */
export function checkWriteHygiene(text, { maxChars = 200000 } = {}) {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'Content must be a string.' };
  }
  const trimmed = text.trim();
  if (trimmed.length < 3) {
    return { ok: false, reason: 'Content is too short.' };
  }
  if (trimmed.length > maxChars) {
    return { ok: false, reason: `Content exceeds max length (${maxChars} chars).` };
  }
  if (HARD_MOJIBAKE_RE.test(trimmed) || (mojibakeCount(trimmed) >= 2 && mojibakeDensity(trimmed) > 0.001)) {
    return { ok: false, reason: 'Detected garbled GBK/UTF-8 mojibake encoding.' };
  }
  // Reject extreme repeated-character loops (e.g. "aaaaaaa..." >= 24 chars)
  if (/(.)\1{23,}/.test(trimmed)) {
    return { ok: false, reason: 'Detected runaway character repetition.' };
  }
  // Reject >= 3 consecutive identical substantive non-empty lines
  let seq = 0;
  let prev = '';
  for (const line of trimmed.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.length < 4 || !/[A-Za-z0-9\u4e00-\u9fff]/.test(t)) {
      seq = 0;
      prev = '';
      continue;
    }
    if (t === prev) {
      seq++;
      if (seq >= 3) {
        return { ok: false, reason: 'Detected >= 3 consecutive duplicate lines.' };
      }
    } else {
      prev = t;
      seq = 1;
    }
  }
  // Reject raw JSON-RPC or external AI profile JSON dumps
  if (/^\s*\{\s*"jsonrpc"\s*:/.test(trimmed) || RAW_JSON_MARK_RE.test(trimmed)) {
    return { ok: false, reason: 'Rejected raw JSON-RPC or external profile JSON payload.' };
  }
  // Reject long raw base64 lines
  if (trimmed.split(/\r?\n/).some((l) => BASE64_LINE_RE.test(l.trim()))) {
    return { ok: false, reason: 'Rejected raw base64 residue line.' };
  }
  return { ok: true };
}

/**
 * Tail 60-line dedup guard: checks whether the first substantive line of incoming text
 * (ignoring timestamp suffix like "（15:18）") already appears in the tail 60 lines of existing content.
 */
export function isTailDuplicate(existingText, incomingText, tailLines = 60) {
  if (!existingText || !incomingText) return false;
  const firstLine = String(incomingText)
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('<!--'));
  if (!firstLine) return false;
  const normalizedProbe = firstLine.replace(/（\d{2}:\d{2}）$/, '').trim().slice(0, 60);
  if (normalizedProbe.length < 6) return false;
  const tail = String(existingText).trim().split(/\r?\n/).slice(-tailLines);
  return tail.some((line) => line.includes(normalizedProbe));
}
