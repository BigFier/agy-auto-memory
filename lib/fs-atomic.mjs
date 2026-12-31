import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS_MS = [25, 60, 120, 220];

function sleepSync(ms) {
  if (ms <= 0) return;
  try {
    const buf = new SharedArrayBuffer(4);
    const view = new Int32Array(buf);
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Fallback busy wait if SharedArrayBuffer unavailable
    }
  }
}

/**
 * Atomic file write with Windows EPERM/EACCES/EBUSY backoff retries.
 * If all retries fail, preserves the rendered tmp file as recoveryPath for forensic inspection.
 */
export function writeFileAtomicWithRetry(
  filePath,
  content,
  { renameFn = fs.renameSync, retryDelaysMs = RETRY_DELAYS_MS } = {},
) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');

  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      renameFn(tmpPath, filePath);
      return { ok: true, filePath, attempts: attempt + 1 };
    } catch (err) {
      lastErr = err;
      if (!TRANSIENT_RENAME_CODES.has(err?.code) || attempt >= retryDelaysMs.length) {
        break;
      }
      sleepSync(retryDelaysMs[attempt]);
    }
  }

  // Preserve candidate snapshot as recoveryPath instead of destroying rendered content
  const recoveryPath = `${filePath}.recovery-${Date.now()}.tmp`;
  try {
    fs.renameSync(tmpPath, recoveryPath);
  } catch {
    // Keep tmpPath as fallback recoveryPath if second rename also fails
  }
  const finalRecovery = fs.existsSync(recoveryPath) ? recoveryPath : tmpPath;
  const wrapped = new Error(
    `Atomic write failed for ${filePath} (${lastErr?.code || 'ERR'}): ${lastErr?.message || lastErr}. Recovery preserved at ${finalRecovery}`,
  );
  wrapped.code = lastErr?.code;
  wrapped.recoveryPath = finalRecovery;
  throw wrapped;
}

export function writeJsonAtomicWithRetry(filePath, value, opts) {
  return writeFileAtomicWithRetry(filePath, JSON.stringify(value, null, 2) + '\n', opts);
}
