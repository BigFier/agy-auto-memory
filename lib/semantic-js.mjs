import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFileAtomicWithRetry } from './fs-atomic.mjs';
import { MODELS_DIR, SEMANTIC_CACHE_DIR, SEMANTIC_CACHE_FILE } from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const E5_MODEL_NAME = 'multilingual-e5-small';

export const D6_FUSION_WEIGHTS = Object.freeze({
  dense: 0.7,
  lexical: 0.3,
});

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function encodeVecBase64(vec) {
  const f32 = vec instanceof Float32Array ? vec : Float32Array.from(vec);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString('base64');
}

function decodeVecBase64(b64) {
  const buf = Buffer.from(b64, 'base64');
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(ab);
}

export function cosineDot(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

/**
 * D6 min-max weighted fusion (dense 0.7 / lexical 0.3).
 * Pairs: [{ id, dense: number | null, lex: number | null }]
 */
export function fuseD6(pairs) {
  const list = Array.isArray(pairs) ? pairs.filter((p) => p && typeof p.id === 'string') : [];
  const normArm = (key) => {
    const vals = list
      .map((p) => (typeof p[key] === 'number' && Number.isFinite(p[key]) ? p[key] : null))
      .filter((v) => v !== null);
    if (vals.length === 0) return { lo: 0, hi: -1 };
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    return hi > lo ? { lo, hi, flat: false } : { lo, hi: lo, flat: true };
  };

  const dn = normArm('dense');
  const ln = normArm('lex');
  const normVal = (v, arm) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
    if (arm.hi < arm.lo) return 0;
    if (arm.flat) return 0.5;
    return (v - arm.lo) / (arm.hi - arm.lo);
  };

  return list
    .map((p) => {
      const denseN = normVal(p.dense, dn);
      const lexN = normVal(p.lex, ln);
      const fused = D6_FUSION_WEIGHTS.dense * denseN + D6_FUSION_WEIGHTS.lexical * lexN;
      return { id: p.id, denseN, lexN, fused };
    })
    .sort((a, b) => (b.fused !== a.fused ? b.fused - a.fused : a.id.localeCompare(b.id)));
}

function getModelDirCandidates() {
  const out = [];
  if (process.env.AGY_SEMANTIC_MODEL_DIR) {
    out.push(path.resolve(process.env.AGY_SEMANTIC_MODEL_DIR));
  }
  out.push(MODELS_DIR);
  out.push(path.join(PLUGIN_ROOT, 'models'));
  return Array.from(new Set(out));
}

function getPeerCandidates() {
  return [
    path.join(PLUGIN_ROOT, 'node_modules', '@huggingface', 'transformers'),
  ];
}

export function probeSemanticAssets() {
  const modelRoot = getModelDirCandidates().find((dir) =>
    fs.existsSync(path.join(dir, E5_MODEL_NAME, 'onnx', 'model_quantized.onnx')),
  );
  const peerDir = getPeerCandidates().find((dir) => fs.existsSync(path.join(dir, 'package.json')));
  const onnxPath = modelRoot ? path.join(modelRoot, E5_MODEL_NAME, 'onnx', 'model_quantized.onnx') : '';
  return {
    modelRoot: modelRoot || '',
    onnxPath,
    assetPresent: Boolean(onnxPath),
    peerPresent: Boolean(peerDir),
    peerDir: peerDir || '',
    ready: Boolean(onnxPath && peerDir) && process.env.AGY_SEMANTIC_DISABLE !== '1',
  };
}

async function importTransformersPeer() {
  try {
    return await import('@huggingface/transformers');
  } catch {
    // Fallback to probed package directories
  }
  for (const dir of getPeerCandidates()) {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    const mjsEntry = path.join(dir, 'dist', 'transformers.node.mjs');
    if (fs.existsSync(mjsEntry)) {
      return import(pathToFileURL(mjsEntry).href);
    }
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const entry = path.join(dir, String(pkg.main || 'dist/transformers.node.mjs'));
    if (fs.existsSync(entry)) {
      return import(pathToFileURL(entry).href);
    }
  }
  const err = new Error('Optional @huggingface/transformers peer package not found.');
  err.code = 'AGY_SEMANTIC_PEER_MISSING';
  throw err;
}

function loadVectorCache(cacheFile = SEMANTIC_CACHE_FILE) {
  try {
    if (!fs.existsSync(cacheFile)) return new Map();
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const entries = parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
    const map = new Map();
    for (const [id, rec] of Object.entries(entries)) {
      if (rec && typeof rec.hash === 'string' && typeof rec.b64 === 'string') {
        map.set(id, { hash: rec.hash, vec: decodeVecBase64(rec.b64), b64: rec.b64 });
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

const MAX_VECTOR_CACHE_ENTRIES = 3000;

function saveVectorCache(cacheMap, cacheFile = SEMANTIC_CACHE_FILE, activeIds = null) {
  try {
    const entries = {};
    const keys = Array.from(cacheMap.keys());
    let keepKeys = keys;
    if (keys.length > MAX_VECTOR_CACHE_ENTRIES) {
      const activeSet = activeIds instanceof Set ? activeIds : new Set();
      const preferred = keys.filter((k) => activeSet.has(k));
      const others = keys.filter((k) => !activeSet.has(k));
      keepKeys = [...preferred, ...others.slice(-(MAX_VECTOR_CACHE_ENTRIES - preferred.length))];
    }
    for (const id of keepKeys) {
      const rec = cacheMap.get(id);
      if (rec) entries[id] = { hash: rec.hash, b64: rec.b64 || encodeVecBase64(rec.vec) };
    }
    writeFileAtomicWithRetry(
      cacheFile,
      JSON.stringify({ model: `${E5_MODEL_NAME}/q8`, entries }),
    );
  } catch {
    // Non-fatal: cache write failure never breaks recall
  }
}

let sharedEmbedderPromise = null;
let sharedDegradedReason = '';

export function resetSemanticStateForTest() {
  sharedEmbedderPromise = null;
  sharedDegradedReason = '';
}

async function getOrLoadEmbedder(injectEmbedder = null) {
  if (injectEmbedder) return injectEmbedder;
  if (process.env.AGY_SEMANTIC_DISABLE === '1') {
    throw new Error('Semantic engine disabled by AGY_SEMANTIC_DISABLE=1');
  }
  if (sharedDegradedReason) {
    throw new Error(sharedDegradedReason);
  }
  if (!sharedEmbedderPromise) {
    sharedEmbedderPromise = (async () => {
      const probe = probeSemanticAssets();
      if (!probe.assetPresent) {
        throw new Error(`Model ${E5_MODEL_NAME}/onnx/model_quantized.onnx not found.`);
      }
      const mod = await importTransformersPeer();
      const { pipeline, env } = mod;
      env.allowRemoteModels = false;
      env.localModelPath = probe.modelRoot;
      const extractor = await pipeline('feature-extraction', E5_MODEL_NAME, { dtype: 'q8' });
      return {
        model: `${E5_MODEL_NAME}/q8`,
        async embedQuery(text) {
          const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 512);
          const out = await extractor(`query: ${clean}`, {
            pooling: 'mean',
            normalize: true,
            truncation: true,
          });
          return Float32Array.from(out.data);
        },
        async embedPassage(text) {
          const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
          const out = await extractor(`passage: ${clean}`, {
            pooling: 'mean',
            normalize: true,
            truncation: true,
          });
          return Float32Array.from(out.data);
        },
      };
    })().catch((err) => {
      sharedDegradedReason = err?.message || String(err);
      sharedEmbedderPromise = null;
      throw err;
    });
  }
  return sharedEmbedderPromise;
}

/**
 * Compute C2 dense similarity scores for query + docs with incremental disk cache.
 * Fails closed to null when model/peer is unavailable so caller cleanly uses lexical BM25.
 */
export async function rankDocumentsSemantic({
  query,
  docs,
  injectEmbedder = null,
  cacheFile = SEMANTIC_CACHE_FILE,
  maxUncachedEmbeds = 24,
} = {}) {
  if (!query || !Array.isArray(docs) || docs.length === 0) {
    return null;
  }

  let embedder;
  try {
    embedder = await getOrLoadEmbedder(injectEmbedder);
  } catch (err) {
    return {
      ok: false,
      degraded: err?.message || 'Semantic engine unavailable',
      scoresById: new Map(),
      topDense: 0,
      secondDense: 0,
      margin: 0,
    };
  }

  const cache = injectEmbedder ? new Map() : loadVectorCache(cacheFile);
  let dirty = false;

  // Prioritize durable/structured layers first, then newest mtimeMs, when embedding uncached docs within budget
  const ordered = [...docs].sort((a, b) => {
    const rank = (d) => (d.layer === 'archive' ? 2 : d.layer === 'daily_log' ? 1 : 0);
    const rDiff = rank(a) - rank(b);
    return rDiff !== 0 ? rDiff : (b.mtimeMs || 0) - (a.mtimeMs || 0);
  });

  const qVec = await embedder.embedQuery(query);
  const scoresById = new Map();
  let embeddedNow = 0;

  for (const doc of ordered) {
    const hash = sha256Hex(doc.text);
    const cached = cache.get(doc.id);
    let dVec = cached && cached.hash === hash ? cached.vec : null;
    if (!dVec) {
      if (embeddedNow >= maxUncachedEmbeds) continue;
      dVec = await embedder.embedPassage(doc.text);
      const vec = dVec instanceof Float32Array ? dVec : Float32Array.from(dVec);
      cache.set(doc.id, { hash, vec, b64: encodeVecBase64(vec) });
      dVec = vec;
      embeddedNow++;
      dirty = true;
    }
    const sim = cosineDot(qVec, dVec);
    scoresById.set(doc.id, sim);
  }

  if (dirty && !injectEmbedder) {
    const activeIds = new Set(docs.map((d) => d.id));
    saveVectorCache(cache, cacheFile, activeIds);
  }

  const sortedVals = Array.from(scoresById.values()).sort((a, b) => b - a);
  const topDense = sortedVals[0] || 0;
  const secondDense = sortedVals[1] || 0;
  const margin = sortedVals.length >= 2 ? topDense - secondDense : topDense > 0 ? 0.05 : 0;

  return {
    ok: true,
    model: embedder.model || `${E5_MODEL_NAME}/q8`,
    degraded: '',
    scoresById,
    topDense,
    secondDense,
    margin,
    embeddedNow,
  };
}
