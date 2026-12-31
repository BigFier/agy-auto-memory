import fs from 'node:fs';
import { extractCleanUserRequest, redactSecrets } from './redact.mjs';

/**
 * Parse an Antigravity transcript.jsonl file cleanly.
 * Extracts completed turns, latest token usage (for optional context watermark alerts),
 * and touched file paths / errors from tool calls.
 */
export function parseTranscript(transcriptPath, { afterStepIndex = -1 } = {}) {
  const result = {
    steps: [],
    latestTokenUsage: null,
    lastStepIndex: afterStepIndex,
    compactionStepIndex: -1,
  };

  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return result;
  }

  let raw;
  try {
    raw = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return result;
  }

  const lines = raw.split('\n');
  let maxSeenInputTokens = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    let step;
    try {
      step = JSON.parse(line);
    } catch {
      continue;
    }

    const idx = typeof step.step_index === 'number' ? step.step_index : -1;
    if (typeof step.content === 'string' && step.content.includes('<CONTEXT_SUMMARY>')) {
      result.compactionStepIndex = Math.max(result.compactionStepIndex, idx);
    }
    if (typeof step.input_tokens === 'number') {
      if (maxSeenInputTokens > 60000 && step.input_tokens < maxSeenInputTokens * 0.5) {
        result.compactionStepIndex = Math.max(result.compactionStepIndex, idx);
      }
      if (step.input_tokens > maxSeenInputTokens) {
        maxSeenInputTokens = step.input_tokens;
      }
      result.latestTokenUsage = {
        inputTokens: step.input_tokens,
        outputTokens: step.output_tokens || 0,
        cacheReadTokens: step.cache_read_tokens || 0,
        totalTokens: step.input_tokens + (step.output_tokens || 0),
        stepIndex: idx,
      };
    }

    if (idx <= afterStepIndex) continue;
    if (idx > result.lastStepIndex) result.lastStepIndex = idx;

    if (step.status === 'ERROR') {
      const errSnippet = redactSecrets(String(step.content || '')).slice(0, 180).trim();
      if (errSnippet) {
        result.steps.push({
          stepIndex: idx,
          role: 'tool_error',
          createdAt: step.created_at || null,
          text: errSnippet,
          files: [],
          errors: [errSnippet],
        });
      }
      continue;
    }

    if (step.status !== 'DONE') continue;

    if (step.type === 'USER_INPUT') {
      const text = extractCleanUserRequest(step.content || '');
      if (text) {
        result.steps.push({
          stepIndex: idx,
          role: 'user',
          createdAt: step.created_at || null,
          text,
          files: [],
          errors: [],
        });
      }
    } else if (step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE') {
      const files = [];
      if (Array.isArray(step.tool_calls)) {
        for (const tc of step.tool_calls) {
          const args = tc?.args || {};
          for (const key of ['Path', 'TargetFile', 'path', 'file_path']) {
            if (typeof args[key] === 'string' && args[key].trim()) {
              files.push(args[key].trim());
            }
          }
        }
      }
      const text = typeof step.content === 'string' ? redactSecrets(step.content).trim() : '';
      if (text || files.length > 0) {
        result.steps.push({
          stepIndex: idx,
          role: 'assistant',
          createdAt: step.created_at || null,
          text,
          files: Array.from(new Set(files)),
          errors: [],
        });
      }
    }
  }

  return result;
}
