/**
 * Dual-lane activation & Echo Trap suppression backed by upstream DSH `fv2` policy
 * (`semantic-decide.mjs` + `policies/activation_policy_v2.json` + `policies/recall_intent_lr_v1.json`).
 *
 * Bridges C2 (`e5-small q8` + D6 fusion) features into `decideActivationV2`, plus
 * non-overlapping concept gating and C1 lexical fallback for zero-network / unit contexts.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize } from './search.mjs';
import {
  decideActivationV2,
  lexicalContainment,
  loadAndVerifyPolicy,
} from './semantic-decide.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INTENT_POLICY_PATH = path.join(__dirname, 'policies', 'recall_intent_lr_v1.json');
const ACT_POLICY_PATH = path.join(__dirname, 'policies', 'activation_policy_v2.json');

// Aligned with DSH `lib/index.js` jsDecideDeltaExp=0.01 calibration for e5-small's tighter cosine spread
const E5_DELTA_EXP_OVERRIDE = 0.01;

const INTERROGATIVE_RE =
  /[?？]|(什么|如何|怎么|怎样|哪些|哪个|哪条|为什么|为何|多少|是不是|对不对|有没有|能否|是否|怎么用|怎么回事|是什么|在哪|\b(how|what|why|which|where|when|does|is|are|can)\b)/i;
const RECALL_CUE_RE =
  /(之前|上次|当时|早前|以往|历史|记录里|记忆里|以前|还记得|回顾|前面|刚才|上轮|曾经|prev(ious)?|earlier|before|last time|remember)/i;
const ERROR_CUE_RE =
  /(报错|失败|异常|不工作|掉线|失效|崩溃|卡住|超时|又出现|又不对|error|failed|exception|bug|crash|broken|eaddrinuse|eperm)/i;
const REQUEST_CUE_RE =
  /(帮我|请|找出来|查一下|看看|汇报|总结|修改|实现|加上|排查|检查|对比|分析)/;
const PLANNING_CUE_RE = /(准备|打算|计划|接下来|下一步|待会|稍后)/;
const EVIDENCE_INTENT_RE =
  /(原文|逐字|引用|行号|命令|复现|具体怎么|怎么写|怎么改|报错|堆栈|代码|配置|路径|文件|为什么|在哪|细节|file|path|command|exact|error|stack)/i;
const ACK_ONLY_RE =
  /^(好的|好|嗯|嗯嗯|收到|谢谢|感谢|明白了|知道了|了解|行|可以|没问题|ok|okay|thanks|thank you|got it|continue|继续|开始吧)[！!。.，,\s]*$/i;

let cachedPolicyCtx = null;
let policyLoadError = null;

function getUpstreamPolicyCtx() {
  if (cachedPolicyCtx) return cachedPolicyCtx;
  if (policyLoadError) return null;
  try {
    const loaded = loadAndVerifyPolicy(INTENT_POLICY_PATH, ACT_POLICY_PATH);
    const e5Policy = {
      ...loaded.policy,
      thresholds: {
        ...loaded.policy.thresholds,
        deltaExp: E5_DELTA_EXP_OVERRIDE,
      },
    };
    cachedPolicyCtx = { head: loaded.head, policy: e5Policy };
    return cachedPolicyCtx;
  } catch (err) {
    policyLoadError = err;
    return null;
  }
}

export { lexicalContainment };

export function classifyDialogueAct(query) {
  const text = String(query || '').trim();
  if (!text) return { act: 'empty', mark: 0, evidenceIntent: false };
  if (ACK_ONLY_RE.test(text)) {
    return { act: 'acknowledgement', mark: 0, evidenceIntent: false };
  }

  const evidenceIntent = EVIDENCE_INTENT_RE.test(text);
  if (ERROR_CUE_RE.test(text)) return { act: 'error_report', mark: 1, evidenceIntent: true };
  if (RECALL_CUE_RE.test(text)) return { act: 'recall_request', mark: 1, evidenceIntent };
  if (INTERROGATIVE_RE.test(text)) return { act: 'question', mark: 1, evidenceIntent };
  if (REQUEST_CUE_RE.test(text)) return { act: 'request', mark: 1, evidenceIntent };
  if (PLANNING_CUE_RE.test(text)) return { act: 'planning', mark: 0, evidenceIntent };
  return { act: 'statement', mark: 0, evidenceIntent };
}

function buildResult({
  decision,
  lane,
  act,
  mark,
  evidenceIntent,
  reasonCodes,
  echoRisk,
  intentProb = null,
  policyVersion = 'activation_policy_v2',
}) {
  return {
    decision,
    lane,
    act,
    mark,
    evidenceIntent,
    intentProb,
    policyVersion,
    reasonCodes,
    echoRisk,
  };
}

/**
 * Decide whether retrieved hits should be emitted (Tier-1 + Tier-2), prefetched (Tier-1 only),
 * or suppressed (echo / ack / low signal) using upstream DSH fv2 policy + C1/e5 bridges.
 */
export function decideActivation({
  query,
  hits = [],
  semanticStats = null,
  echoSuppressionEnabled = true,
} = {}) {
  const { act, mark, evidenceIntent } = classifyDialogueAct(query);
  const initialLane = mark === 1 ? 'explicit' : 'proactive';

  if (act === 'empty' || act === 'acknowledgement') {
    return buildResult({
      decision: 'suppress',
      lane: initialLane,
      act,
      mark,
      evidenceIntent: false,
      reasonCodes: ['ack_suppressed'],
      echoRisk: { hit: false, containment: 0, denseTop: 0 },
    });
  }

  if (tokenize(query).length === 0) {
    return buildResult({
      decision: 'suppress',
      lane: initialLane,
      act,
      mark,
      evidenceIntent: false,
      reasonCodes: ['no_content_tokens'],
      echoRisk: { hit: false, containment: 0, denseTop: 0 },
    });
  }

  if (!Array.isArray(hits) || hits.length === 0) {
    return buildResult({
      decision: 'suppress',
      lane: initialLane,
      act,
      mark,
      evidenceIntent,
      reasonCodes: ['no_candidates'],
      echoRisk: { hit: false, containment: 0, denseTop: 0 },
    });
  }

  const top1 = hits[0];
  const top2 = hits[1] || null;
  const containment = lexicalContainment(query, top1.text || '');
  const denseTop = typeof top1.denseScore === 'number' ? top1.denseScore : (semanticStats?.topDense || 0);
  const lexTop = typeof top1.lexScore === 'number' ? top1.lexScore : (top1.score || 0);
  const meaningfulMatches =
    typeof top1.meaningfulMatches === 'number' ? top1.meaningfulMatches : (top1.matchedTokens || 0);
  const semOk = Boolean(semanticStats?.ok);

  // Align margin with upstream D6 candidate rank separation (`ordered[0].dense - ordered[1].dense`, >= 0)
  const topPairMargin =
    semOk && top2 && typeof top1.denseScore === 'number' && typeof top2.denseScore === 'number'
      ? Math.max(0, top1.denseScore - top2.denseScore)
      : 0;
  const rawSemMargin = semOk ? (semanticStats.margin || 0) : 0;
  const margin = semOk ? Math.max(topPairMargin, rawSemMargin) : 0;

  const isCross = Boolean(top1.crossWorkspace);
  const isRecallOrError = act === 'recall_request' || act === 'error_report';

  // e5-small calibrated dual-arm Echo Trap guard when mark === 0 (never blocks explicit questions/recall/errors):
  // upstream intentProb >= 0.5 can misclassify ASCII-heavy declarative restatements, letting 98% containment pass.
  const containmentArm = containment >= 0.35;
  const denseEchoArm = semOk && denseTop >= 0.90;
  if (echoSuppressionEnabled && mark === 0 && (containmentArm || denseEchoArm)) {
    return buildResult({
      decision: 'suppress',
      lane: 'proactive',
      act,
      mark,
      evidenceIntent,
      reasonCodes: ['echo_veto_proactive'],
      echoRisk: {
        hit: true,
        containment: Number(containment.toFixed(3)),
        denseTop: Number(denseTop.toFixed(3)),
        containmentArm,
        denseEchoArm,
      },
    });
  }
  const candidateHit = isCross
    ? (meaningfulMatches >= 2 && lexTop >= 2.2) ||
      (semOk && margin >= 0.02 && (meaningfulMatches >= 1 || isRecallOrError)) ||
      (semOk && denseTop >= 0.885 && margin >= 0.025)
    : (meaningfulMatches >= 1 && lexTop >= 1.0) ||
      lexTop >= 3.0 ||
      (semOk && isRecallOrError && denseTop >= 0.865 && margin >= 0.012) ||
      (semOk && denseTop >= 0.885 && margin >= 0.025) ||
      hits.some((h) => h.pinned && lexTop >= 1.0);

  const policyCtx = getUpstreamPolicyCtx();
  if (policyCtx && semOk) {
    const fv2 = decideActivationV2(
      {
        text: String(query || '').slice(0, 2000),
        denseTop,
        margin,
        containment: echoSuppressionEnabled ? containment : 0,
        mark,
        nCand: hits.length,
        candidateHit,
        hardGates: {},
      },
      policyCtx.head,
      policyCtx.policy,
    );

    const intentProb = fv2.features?.intentProb ?? null;
    const echoSnapshot = {
      hit: Boolean(fv2.reasonCodes?.includes('echo_veto_proactive')),
      containment: Number(containment.toFixed(3)),
      denseTop: Number(denseTop.toFixed(3)),
      arms: fv2.features?.echoRisk?.arms || null,
    };

    if (fv2.decision === 'suppress') {
      // Upstream tauLo=0.35 explicit-weak band + unseen-identifier structural question bridge for e5-small:
      // when mark===1 (question/recall/error) with a verified candidateHit passes tauLo (0.35) or strong multi-entity lexical anchor,
      // don't drop it just because BGE-M3 calibrated denseTopArm (0.7) is below e5-small's cosine baseline.
      const reasons = fv2.reasonCodes || ['suppress_low_signal'];
      const notEchoVeto = !reasons.includes('echo_veto_proactive');
      const explicitFallbackHit =
        mark === 1 &&
        candidateHit &&
        notEchoVeto &&
        ((intentProb !== null && intentProb >= (policyCtx.policy.thresholds?.tauLo || 0.35)) ||
          (meaningfulMatches >= 2 && lexTop >= 2.5));

      if (!explicitFallbackHit) {
        return buildResult({
          decision: 'suppress',
          lane: fv2.lane || initialLane,
          act,
          mark,
          evidenceIntent,
          intentProb,
          reasonCodes: reasons,
          echoRisk: echoSnapshot,
        });
      }

      const promoted = evidenceIntent || (meaningfulMatches >= 2 && lexTop >= 4.0) ? 'emit' : 'prefetch';
      return buildResult({
        decision: promoted,
        lane: 'explicit',
        act,
        mark,
        evidenceIntent,
        intentProb,
        reasonCodes: [...reasons, 'explicit_taulo_bridge'],
        echoRisk: echoSnapshot,
      });
    }

    // For non-question / non-recall utterances (mark === 0) where LR head crossed tauLane,
    // still require at least 2 distinct matched entities so casual commands don't pop UI recall cards.
    if (mark === 0 && (!candidateHit || meaningfulMatches < 2 || lexTop < 3.0)) {
      return buildResult({
        decision: 'suppress',
        lane: fv2.lane || 'proactive',
        act,
        mark,
        evidenceIntent,
        intentProb,
        reasonCodes: ['suppress_proactive_single_concept'],
        echoRisk: echoSnapshot,
      });
    }

    let finalDecision = fv2.decision;
    const reasons = Array.isArray(fv2.reasonCodes) ? [...fv2.reasonCodes] : [];
    if (mark === 0 && finalDecision === 'emit') {
      finalDecision = 'prefetch';
      reasons.push('proactive_capped_prefetch');
    } else if (
      mark === 1 &&
      finalDecision === 'prefetch' &&
      candidateHit &&
      (evidenceIntent || (meaningfulMatches >= 2 && lexTop >= 4.0))
    ) {
      finalDecision = 'emit';
      reasons.push('lexical_evidence_promote');
    }

    return buildResult({
      decision: finalDecision,
      lane: fv2.lane || initialLane,
      act,
      mark,
      evidenceIntent,
      intentProb,
      reasonCodes: reasons,
      echoRisk: echoSnapshot,
    });
  }

  // Fallback path when semantic engine is disabled/unavailable (C1 BM25 only) or policy missing
  if (mark === 1 && candidateHit) {
    const decision = evidenceIntent || lexTop >= 1.5 ? 'emit' : 'prefetch';
    return buildResult({
      decision,
      lane: 'explicit',
      act,
      mark,
      evidenceIntent,
      reasonCodes: [decision === 'emit' ? 'c1_explicit_emit' : 'c1_explicit_prefetch'],
      echoRisk: { hit: false, containment: Number(containment.toFixed(3)), denseTop: Number(denseTop.toFixed(3)) },
    });
  }

  if (mark === 0 && lexTop >= 3.0 && meaningfulMatches >= 2) {
    return buildResult({
      decision: 'prefetch',
      lane: 'proactive',
      act,
      mark,
      evidenceIntent,
      reasonCodes: ['c1_proactive_margin'],
      echoRisk: { hit: false, containment: Number(containment.toFixed(3)), denseTop: Number(denseTop.toFixed(3)) },
    });
  }

  return buildResult({
    decision: 'suppress',
    lane: initialLane,
    act,
    mark,
    evidenceIntent,
    reasonCodes: ['suppress_low_signal'],
    echoRisk: { hit: false, containment: Number(containment.toFixed(3)), denseTop: Number(denseTop.toFixed(3)) },
  });
}
