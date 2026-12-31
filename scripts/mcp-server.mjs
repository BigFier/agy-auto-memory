import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  GLOBAL_MEMORY_FILE,
  MEMORY_ROOT,
  getWorkspacePaths,
  normalizeWorkspacePath,
} from '../lib/paths.mjs';
import { searchMemoriesHybrid } from '../lib/search.mjs';
import { probeSemanticAssets } from '../lib/semantic-js.mjs';
import {
  addMemoryNote,
  forgetMemory,
  getWorkspaceStatus,
  loadConfig,
  readPlan,
  recordSkill,
  writeHandoff,
  writePlan,
  writeReflection,
} from '../lib/store.mjs';

const SERVER_INFO = {
  name: 'agy-auto-memory',
  version: '1.1.0',
};

const TOOLS = [
  {
    name: 'memory_search',
    description:
      'Hybrid C2 semantic (e5-small q8) + BM25 search across global user memory, current and cross-workspace memories/logs/reflections/plans/handoffs, and archived transcripts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (Chinese or English keywords/phrases).' },
        workspacePath: { type: 'string', description: 'Current workspace root path.' },
        scope: {
          type: 'string',
          enum: ['all', 'workspace', 'global', 'cross_workspace'],
          description: 'Search scope (default: all, which includes cross-workspace when crossWorkspace=true).',
        },
        crossWorkspace: {
          type: 'boolean',
          description: 'Include memories from other workspaces under the configured memory root (default: true when scope=all).',
        },
        includeArchive: {
          type: 'boolean',
          description: 'Also search archived past conversation transcripts (default: true).',
        },
        semantic: {
          type: 'boolean',
          description: 'Use C2 JS semantic embedding fusion (default: true).',
        },
        limit: { type: 'integer', description: 'Max results to return (default: 8).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_read',
    description:
      'Read a specific memory file (e.g. global MEMORY.md, workspace MEMORY.md, daily log, reflection, PLAN.md, or LATEST handoff) inside the configured memory root (~/.agy-auto-memory or $AGY_MEMORY_ROOT).',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute file path returned by memory_search/memory_status.' },
        workspacePath: { type: 'string', description: 'Optional workspace root if reading by kind.' },
        kind: {
          type: 'string',
          enum: ['global', 'workspace', 'plan', 'handoff'],
          description: 'Shortcut kind when filePath is omitted.',
        },
      },
    },
  },
  {
    name: 'memory_note',
    description:
      'Persist an important long-term memory note (decision, rule, preference, pitfall, or fact) to either global user MEMORY.md or workspace MEMORY.md.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string', description: 'Current workspace root path (required when scope=workspace).' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global'],
          description:
            'Use global ONLY for cross-domain user preferences/rules that apply across ALL unrelated project types (never video, academic paper, or single-repo habits); use workspace for project-specific knowledge.',
        },
        category: {
          type: 'string',
          enum: ['decision', 'rule', 'pitfall', 'preference', 'fact', 'episode'],
          description: 'Memory category.',
        },
        title: { type: 'string', description: 'Short descriptive heading.' },
        content: { type: 'string', description: 'Concise, durable memory details (secrets auto-redacted).' },
        pinned: { type: 'boolean', description: 'Pin for priority injection on SessionStart and search boost.' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'memory_plan',
    description: 'Read or update the workspace whiteboard (handoff/PLAN.md), auto-archiving prior versions.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['read', 'write'], description: 'Read or overwrite PLAN.md.' },
        workspacePath: { type: 'string', description: 'Current workspace root path.' },
        content: { type: 'string', description: 'Full Markdown whiteboard content when action=write.' },
      },
      required: ['action', 'workspacePath'],
    },
  },
  {
    name: 'memory_handoff',
    description:
      'Write a strict 4-section cross-window handoff ledger (status, goal, failedAttempts, nextSteps) before ending or rotating a long session.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string', description: 'Current workspace root path.' },
        status: { type: 'string', description: 'Current task status (>= 10 chars).' },
        goal: { type: 'string', description: 'Explicit end goal and acceptance criteria (>= 10 chars).' },
        failedAttempts: { type: 'string', description: 'Tried approaches, dead ends, and root causes (>= 10 chars).' },
        nextSteps: { type: 'string', description: 'Exact next actions and file paths (>= 10 chars).' },
      },
      required: ['workspacePath', 'status', 'goal', 'failedAttempts', 'nextSteps'],
    },
  },
  {
    name: 'memory_reflect',
    description: 'Write a structured daily reflection (achievements, lessons, nextSteps) for the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string', description: 'Current workspace root path.' },
        achievements: { type: 'string', description: 'Key outcomes accomplished today.' },
        lessons: { type: 'string', description: 'Pitfalls and lessons learned.' },
        nextSteps: { type: 'string', description: 'Next priorities.' },
      },
      required: ['workspacePath', 'achievements', 'lessons', 'nextSteps'],
    },
  },
  {
    name: 'memory_skill',
    description:
      'Crystallize a repeated workflow or verified fix checklist into hub/procedures.json (auto-promotes at evidenceCount >= 2).',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string', description: 'Workspace path (if scope=workspace).' },
        scope: { type: 'string', enum: ['workspace', 'global'] },
        name: { type: 'string', description: 'Short skill name.' },
        trigger: { type: 'string', description: 'When this skill should activate.' },
        checklist: { type: 'string', description: 'Concrete verification/execution steps.' },
        riskLevel: { type: 'string', enum: ['normal', 'high'] },
      },
      required: ['name', 'checklist'],
    },
  },
  {
    name: 'memory_forget',
    description: 'Archive/remove an outdated or incorrect memory record by its mem_... ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Memory anchor ID (mem_32hex).' },
        workspacePath: { type: 'string', description: 'Current workspace root path.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'memory_status',
    description: 'Inspect agy-auto-memory storage paths (~/.agy-auto-memory or $AGY_MEMORY_ROOT), layer counts, and watermark config.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string', description: 'Current workspace root path.' },
      },
    },
  },
];

function isInsideMemoryRoot(targetPath) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(MEMORY_ROOT);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveWorkspaceArg(args) {
  return normalizeWorkspacePath(args?.workspacePath || process.env.AGY_WORKSPACE_PATH || '');
}

async function executeTool(name, args = {}) {
  const workspacePath = resolveWorkspaceArg(args);

  switch (name) {
    case 'memory_search': {
      const cfg = loadConfig();
      const scope = args.scope || 'all';
      const crossWs =
        scope === 'cross_workspace'
          ? true
          : scope === 'all' && args.crossWorkspace !== false && cfg.crossWorkspaceRecall !== false;
      const res = await searchMemoriesHybrid({
        query: String(args.query || ''),
        workspacePath,
        scope,
        includeArchive: args.includeArchive !== false,
        limit: Number(args.limit) > 0 ? Math.min(Number(args.limit), 20) : 8,
        minScore: 0.15,
        crossWorkspace: crossWs,
        semanticEnabled: args.semantic !== false && cfg.semanticEnabled !== false,
        maxUncachedEmbeds: 80,
      });
      return {
        count: res.hits.length,
        engine: res.semanticUsed ? 'C2-e5-small+BM25' : 'C1-BM25',
        degraded: res.degraded || '',
        results: res.hits,
      };
    }

    case 'memory_read': {
      let target = args.filePath ? path.resolve(String(args.filePath)) : null;
      if (!target) {
        if (args.kind === 'global') target = GLOBAL_MEMORY_FILE;
        else if (workspacePath) {
          const ws = getWorkspacePaths(workspacePath);
          if (args.kind === 'workspace') target = ws.memoryFile;
          else if (args.kind === 'plan') target = ws.planFile;
          else if (args.kind === 'handoff') target = path.join(ws.handoffDir, 'LATEST.md');
        }
      }
      if (!target || !isInsideMemoryRoot(target)) {
        throw new Error(`Target path must resolve inside ${MEMORY_ROOT}.`);
      }
      if (!fs.existsSync(target)) {
        return { exists: false, filePath: target, content: '' };
      }
      return { exists: true, filePath: target, content: fs.readFileSync(target, 'utf8') };
    }

    case 'memory_note': {
      const res = addMemoryNote({
        workspacePath,
        scope: args.scope || 'workspace',
        category: args.category || 'decision',
        title: args.title || '',
        content: args.content || '',
        pinned: Boolean(args.pinned),
        source: 'mcp_memory_note',
      });
      if (!res.ok) throw new Error(res.error || 'Failed to write memory note.');
      return res;
    }

    case 'memory_plan': {
      if (!workspacePath) throw new Error('workspacePath is required.');
      if (args.action === 'read') return readPlan({ workspacePath });
      if (args.action === 'write') {
        const res = writePlan({ workspacePath, content: args.content || '' });
        if (!res.ok) throw new Error(res.error || 'Failed to write PLAN.md.');
        return res;
      }
      throw new Error(`Unsupported action: ${args.action}`);
    }

    case 'memory_handoff': {
      if (!workspacePath) throw new Error('workspacePath is required.');
      const res = writeHandoff({
        workspacePath,
        status: args.status,
        goal: args.goal,
        failedAttempts: args.failedAttempts,
        nextSteps: args.nextSteps,
      });
      if (!res.ok) throw new Error(res.error || 'Handoff rejected.');
      return res;
    }

    case 'memory_reflect': {
      if (!workspacePath) throw new Error('workspacePath is required.');
      const res = writeReflection({
        workspacePath,
        achievements: args.achievements,
        lessons: args.lessons,
        nextSteps: args.nextSteps,
      });
      if (!res.ok) throw new Error(res.error || 'Reflection rejected.');
      return res;
    }

    case 'memory_skill': {
      const res = recordSkill({
        workspacePath,
        scope: args.scope || 'workspace',
        name: args.name,
        trigger: args.trigger,
        checklist: args.checklist,
        riskLevel: args.riskLevel || 'normal',
      });
      if (!res.ok) throw new Error(res.error || 'Failed to record skill.');
      return res;
    }

    case 'memory_forget': {
      return forgetMemory({ workspacePath, id: args.id });
    }

    case 'memory_status': {
      return {
        ...getWorkspaceStatus(workspacePath),
        semanticEngine: probeSemanticAssets(),
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function sendResponse(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg || {};
  if (!method) return;

  // Notifications have no id and expect no reply
  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      const clientProto = params?.protocolVersion || '2024-11-05';
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    if (method === 'ping') {
      sendResponse({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendResponse({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const data = await executeTool(toolName, toolArgs);
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          isError: false,
        },
      });
      return;
    }

    sendResponse({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    if (method === 'tools/call') {
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Error: ${err.message}` }],
          isError: true,
        },
      });
      return;
    }
    sendResponse({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err.message },
    });
  }
}

let requestQueue = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    requestQueue = requestQueue.then(() => handleRequest(parsed)).catch(() => {});
  } catch {
    // Ignore malformed JSON line
  }
});
