import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Response, SidecarApp } from 'sidecar_sdk';
import { createWorkbenchApi } from './server-lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();

function createSidecarHostBridge(sidecarApp) {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return null;

  const callLs = async (method, body = {}) => {
    const resp = await fetch(`http://${lsAddr}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) {
      throw new Error(`ConversationService/${method} HTTP ${resp.status}`);
    }
    return resp.json();
  };

  return {
    listConversations: () => callLs('ListConversations', { pageSize: 25, includeArchived: false }),
    getConversation: (conversationId) => callLs('GetConversation', { conversationId }),
    getConversationMetadata: (conversationId) => sidecarApp.getConversationMetadata(conversationId),
    sendMessage: (conversationId, message, opts) => sidecarApp.sendMessage(conversationId, message, opts),
    createConversation: (payload) => callLs('CreateConversation', payload),
  };
}

const api = createWorkbenchApi({ hostBridge: createSidecarHostBridge(app) });

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

app.api(
  '/styles.css',
  () => new Response(readFileSync(join(__dirname, 'styles.css'), 'utf-8'), { contentType: 'text/css; charset=utf-8' }),
  'GET',
);

app.api(
  '/app.js',
  () => new Response(readFileSync(join(__dirname, 'app.js'), 'utf-8'), { contentType: 'application/javascript; charset=utf-8' }),
  'GET',
);

app.api('/api/overview', (data) => api.getOverview(data), 'GET');
app.api('/api/workspaces', () => api.getWorkspaces(), 'GET');
app.api('/api/memories', (data) => api.getMemories(data), 'GET');
app.api('/api/memories/create', (data) => api.createMemory(data), 'POST');
app.api('/api/memories/update', (data) => api.updateMemory(data), 'POST');
app.api('/api/memories/forget', (data) => api.forgetMemory(data), 'POST');
app.api('/api/memories/maintain', (data) => api.maintainMemories(data), 'POST');

app.api('/api/plan', (data) => api.getPlan(data), 'GET');
app.api('/api/plan/save', (data) => api.savePlan(data), 'POST');
app.api('/api/plan/refresh', (data) => api.refreshPlan(data), 'POST');

app.api('/api/handoffs', (data) => api.getHandoffs(data), 'GET');
app.api('/api/handoffs/create', (data) => api.createHandoff(data), 'POST');
app.api('/api/handoffs/conversations', (data) => api.listHandoffConversations(data), 'GET');
app.api('/api/handoffs/trigger', (data) => api.triggerOldHandoff(data), 'POST');
app.api('/api/handoffs/progress', (data) => api.checkHandoffProgress(data), 'GET');
app.api('/api/handoffs/launch', (data) => api.launchHandoffConversation(data), 'POST');

app.api('/api/logs', (data) => api.getLogs(data), 'GET');
app.api('/api/logs/reflect', (data) => api.addReflection(data), 'POST');
app.api('/api/logs/forget', (data) => api.forgetMemory(data), 'POST');

app.api('/api/skills', (data) => api.getSkills(data), 'GET');
app.api('/api/skills/create', (data) => api.createSkill(data), 'POST');
app.api('/api/skills/toggle-pin', (data) => api.toggleSkillPin(data), 'POST');
app.api('/api/skills/forget', (data) => api.forgetMemory(data), 'POST');

app.api('/api/archive/search', (data) => api.searchArchive(data), 'GET');

app.api('/api/config', () => api.getConfig(), 'GET');
app.api('/api/config/save', (data) => api.saveConfig(data), 'POST');
app.api('/api/config/reset', () => api.resetConfig(), 'POST');

app.run();
