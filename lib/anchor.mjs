import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicWithRetry } from './fs-atomic.mjs';

const ANCHOR_RE = /^<!--\s*memory:(mem_[0-9a-f]{32})\s*-->$/;
const RESERVED_COMMENT_RE = /<!--\s*memory:[^>]*-->/;

export function createMemoryId() {
  return `mem_${crypto.randomBytes(16).toString('hex')}`;
}

export function formatAnchor(id) {
  return `<!-- memory:${id} -->`;
}

/**
 * Parse an anchored Markdown memory file into header + records.
 * Fail-closed: if malformed/duplicate anchors or broken structure is found, returns ok: false.
 */
export function parseAnchoredMarkdown(content) {
  const text = typeof content === 'string' ? content.replace(/\r\n/g, '\n') : '';
  if (!text.trim()) {
    return { ok: true, header: '', records: [] };
  }

  const lines = text.split('\n');
  const records = [];
  const seenIds = new Set();
  const headerLines = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const anchorMatch = ANCHOR_RE.exec(trimmed);

    if (anchorMatch) {
      const id = anchorMatch[1];
      if (seenIds.has(id)) {
        return { ok: false, error: `Duplicate memory anchor ${id} at line ${i + 1}` };
      }
      seenIds.add(id);
      if (current) {
        current.body = current.lines.join('\n').trim();
        records.push({ id: current.id, body: current.body });
      }
      current = { id, lines: [] };
      continue;
    }

    if (RESERVED_COMMENT_RE.test(line)) {
      return { ok: false, error: `Malformed reserved memory comment at line ${i + 1}` };
    }

    if (current) {
      current.lines.push(line);
    } else {
      headerLines.push(line);
    }
  }

  if (current) {
    current.body = current.lines.join('\n').trim();
    if (!current.body) {
      return { ok: false, error: `Empty body for anchor ${current.id}` };
    }
    records.push({ id: current.id, body: current.body });
  }

  return {
    ok: true,
    header: headerLines.join('\n').trim(),
    records,
  };
}

/**
 * Safely append an anchored Markdown section to filePath.
 * Fail-closed: refuses to modify the file if existing content fails anchor validation
 * or if the new body contains reserved anchor syntax.
 */
export function appendAnchoredRecord(filePath, { defaultHeader = '', body, id = createMemoryId() }) {
  if (typeof body !== 'string' || !body.trim()) {
    return { ok: false, error: 'Record body cannot be empty.' };
  }
  const cleanBody = body.replace(/\r\n/g, '\n').trim();
  const bodyLines = cleanBody.split('\n');
  for (let i = 0; i < bodyLines.length; i++) {
    if (RESERVED_COMMENT_RE.test(bodyLines[i])) {
      return { ok: false, error: `Body contains reserved memory anchor syntax at body line ${i + 1}.` };
    }
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  let existing = '';
  if (fs.existsSync(filePath)) {
    existing = fs.readFileSync(filePath, 'utf8');
    const parsed = parseAnchoredMarkdown(existing);
    if (!parsed.ok) {
      return { ok: false, error: `Fail-closed on ${filePath}: ${parsed.error}` };
    }
    if (parsed.records.some((r) => r.id === id)) {
      return { ok: false, error: `Anchor ${id} already exists in ${filePath}` };
    }
  }

  const block = `${formatAnchor(id)}\n${cleanBody}\n`;
  let nextContent;
  if (!existing.trim()) {
    const hdr = defaultHeader ? `${defaultHeader.trim()}\n\n` : '';
    nextContent = `${hdr}${block}`;
  } else {
    const sep = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
    nextContent = `${existing}${sep}${block}`;
  }

  try {
    writeFileAtomicWithRetry(filePath, nextContent);
    return { ok: true, id, filePath };
  } catch (err) {
    return { ok: false, error: err.message, recoveryPath: err.recoveryPath };
  }
}

/**
 * Remove a specific memory record by ID from an anchored Markdown file.
 */
export function removeAnchoredRecord(filePath, targetId) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, error: 'File not found.' };
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const parsed = parseAnchoredMarkdown(existing);
  if (!parsed.ok) {
    return { ok: false, error: `Fail-closed on ${filePath}: ${parsed.error}` };
  }
  const before = parsed.records.length;
  const remaining = parsed.records.filter((r) => r.id !== targetId);
  if (remaining.length === before) {
    return { ok: false, removed: false };
  }

  const parts = [];
  if (parsed.header) parts.push(parsed.header);
  for (const r of remaining) {
    parts.push(`${formatAnchor(r.id)}\n${r.body}`);
  }
  const nextContent = parts.length ? `${parts.join('\n\n')}\n` : '';
  try {
    writeFileAtomicWithRetry(filePath, nextContent);
    return { ok: true, removed: true };
  } catch (err) {
    return { ok: false, error: err.message, recoveryPath: err.recoveryPath };
  }
}

/**
 * Replace the body of a specific anchored record in-place while preserving its anchor ID.
 * Fail-closed: refuses to write if existing file is corrupted or new body embeds reserved anchors.
 */
export function updateAnchoredRecord(filePath, targetId, nextBody) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, error: 'File not found.' };
  }
  if (typeof nextBody !== 'string' || !nextBody.trim()) {
    return { ok: false, error: 'Record body cannot be empty.' };
  }
  const cleanBody = nextBody.replace(/\r\n/g, '\n').trim();
  const bodyLines = cleanBody.split('\n');
  for (let i = 0; i < bodyLines.length; i++) {
    if (RESERVED_COMMENT_RE.test(bodyLines[i])) {
      return { ok: false, error: `Body contains reserved memory anchor syntax at body line ${i + 1}.` };
    }
  }

  const existing = fs.readFileSync(filePath, 'utf8');
  const parsed = parseAnchoredMarkdown(existing);
  if (!parsed.ok) {
    return { ok: false, error: `Fail-closed on ${filePath}: ${parsed.error}` };
  }
  let found = false;
  const updated = parsed.records.map((r) => {
    if (r.id === targetId) {
      found = true;
      return { id: r.id, body: cleanBody };
    }
    return r;
  });
  if (!found) {
    return { ok: false, error: `Record ${targetId} not found in ${filePath}` };
  }

  const parts = [];
  if (parsed.header) parts.push(parsed.header);
  for (const r of updated) {
    parts.push(`${formatAnchor(r.id)}\n${r.body}`);
  }
  const nextContent = parts.length ? `${parts.join('\n\n')}\n` : '';
  try {
    writeFileAtomicWithRetry(filePath, nextContent);
    return { ok: true, id: targetId, filePath };
  } catch (err) {
    return { ok: false, error: err.message, recoveryPath: err.recoveryPath };
  }
}
