import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendAnchoredRecord } from '../lib/anchor.mjs';
import { encodeWorkspaceKey, normalizeWorkspacePath } from '../lib/paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const TEMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-test-'));
const TEST_ENV = {
  ...process.env,
  AGY_MEMORY_ROOT: path.join(TEMP_ROOT, 'memory'),
  AGY_MEMORY_SYNC: '1',
};
const SYNTHETIC_KEY = ['sk', 'proj', 'test00000000000000000000'].join('-');

function runHook(hookName, payload) {
  const out = execFileSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'hooks.mjs'), hookName], {
    cwd: PLUGIN_ROOT,
    env: TEST_ENV,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  return JSON.parse(out.trim());
}

async function runMcpSession(requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'mcp-server.mjs')], {
      cwd: PLUGIN_ROOT,
      env: TEST_ENV,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', () => {
      if (stderr.trim()) return reject(new Error(stderr));
      const lines = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      resolve(lines);
    });
    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
    child.stdin.end();
  });
}

try {
  // 0. file:// URI normalization & workspace key isolation
  if (process.platform === 'win32') {
    assert.equal(normalizeWorkspacePath('file:///e%3A/projects/demo-app'), path.resolve('E:\\projects\\demo-app'));
    assert.equal(encodeWorkspaceKey('E:\\projects\\demo-app'), '--E--projects-demo-app--');
  } else {
    assert.equal(normalizeWorkspacePath('file:///tmp/demo-app'), '/tmp/demo-app');
    assert.equal(encodeWorkspaceKey('/tmp/demo-app'), '--tmp-demo-app--');
  }

  const wsA = path.join(TEMP_ROOT, 'proj-alpha');
  const wsB = path.join(TEMP_ROOT, 'proj-beta');
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });

  // 1. Anchor fail-closed guard
  const corruptMd = path.join(TEMP_ROOT, 'corrupt.md');
  fs.writeFileSync(corruptMd, '<!-- memory:broken -->\nhello\n', 'utf8');
  const failRes = appendAnchoredRecord(corruptMd, { body: 'should not write' });
  assert.equal(failRes.ok, false);
  assert.equal(fs.readFileSync(corruptMd, 'utf8'), '<!-- memory:broken -->\nhello\n');

  // 2. MCP server: initialize, tools/list, global & workspace notes, dedup, plan, reflect, skill, handoff gate
  const mcpReplies = await runMcpSession([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'memory_note',
        arguments: {
          scope: 'global',
          category: 'preference',
          title: '中文汇报规范',
          content: `始终使用中文简洁回答，不要泄露 API Key ${SYNTHETIC_KEY}`,
          pinned: true,
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: {
        name: 'memory_note',
        arguments: {
          scope: 'global',
          category: 'preference',
          title: '中文汇报规范',
          content: `始终使用中文简洁回答，不要泄露 API Key ${SYNTHETIC_KEY}`,
          pinned: true,
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'memory_note',
        arguments: {
          workspacePath: wsA,
          scope: 'workspace',
          category: 'decision',
          title: 'Alpha 端口约定',
          content: 'Alpha 服务固定监听 18080 端口，禁止改用 8999。',
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'memory_handoff',
        arguments: { workspacePath: wsA, status: '太短', goal: 'x', failedAttempts: 'y', nextSteps: 'z' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'memory_handoff',
        arguments: {
          workspacePath: wsA,
          status: '已完成 Alpha 核心端口改造与基础单测验证。',
          goal: '完成 Alpha 服务迁移并在新窗口继续联调鉴权模块。',
          failedAttempts: '8999 端口与本机冲突且无权强杀占用进程，已改用 18080。',
          nextSteps: '新窗口直接联调 auth.mjs 并运行全量回归。',
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'memory_plan',
        arguments: { action: 'write', workspacePath: wsA, content: '# PLAN\n- 第一阶段：端口改造\n' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'memory_plan',
        arguments: { action: 'write', workspacePath: wsA, content: '# PLAN\n- 第二阶段：鉴权联调\n' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'memory_skill',
        arguments: {
          scope: 'workspace',
          workspacePath: wsA,
          name: '端口冲突排查',
          trigger: '服务启动报 EADDRINUSE',
          checklist: '1. 检查占用进程\n2. 切换可用端口并更新配置',
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'memory_skill',
        arguments: {
          scope: 'workspace',
          workspacePath: wsA,
          name: '端口冲突排查',
          trigger: '服务启动报 EADDRINUSE',
          checklist: '1. 检查占用进程\n2. 切换可用端口并更新配置',
        },
      },
    },
  ]);

  assert.equal(mcpReplies.find((r) => r.id === 2).result.tools.length, 9);
  const globalNoteRes = JSON.parse(mcpReplies.find((r) => r.id === 3).result.content[0].text);
  const dupNoteRes = JSON.parse(mcpReplies.find((r) => r.id === 31).result.content[0].text);
  assert.equal(globalNoteRes.ok, true);
  assert.equal(dupNoteRes.deduplicated, true);
  const globalContent = fs.readFileSync(globalNoteRes.filePath, 'utf8');
  assert.ok(globalContent.includes('[REDACTED_SECRET]'));
  assert.ok(!globalContent.includes(SYNTHETIC_KEY));

  assert.equal(mcpReplies.find((r) => r.id === 5).result.isError, true);
  assert.equal(mcpReplies.find((r) => r.id === 6).result.isError, false);
  const skill2Res = JSON.parse(mcpReplies.find((r) => r.id === 10).result.content[0].text);
  assert.equal(skill2Res.promoted, true);

  // Verify old PLAN archived on overwrite
  const planArchiveDir = path.join(TEST_ENV.AGY_MEMORY_ROOT, 'workspaces', encodeWorkspaceKey(wsA), 'handoff', 'plan-archive');
  assert.equal(fs.readdirSync(planArchiveDir).length, 1);

  // 3. Test SessionStart on workspace B: sees global memory, NEVER sees Alpha's workspace memory
  const startB = runHook('SessionStart', {
    conversationId: 'conv-b-1',
    workspacePaths: [wsB],
  });
  const startBText = startB.injectSteps[0].systemMessage.systemMessage;
  assert.ok(startBText.includes('中文汇报规范'));
  assert.ok(!startBText.includes('18080'));

  // 4. Test PreInvocation on workspace A with watermark disabled by default + no empty template hits
  const fakeTranscript = path.join(TEMP_ROOT, 'transcript-a.jsonl');
  fs.writeFileSync(
    fakeTranscript,
    [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'ERROR',
        content: 'ancient 2026-11-04 historical error that should not sweep into today log',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        content: '<USER_REQUEST>\n帮我看下 Alpha 的端口为什么不能用 8999\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        input_tokens: 240000,
        output_tokens: 5000,
        content: '已完成排查，Alpha 服务固定使用 18080 端口避开冲突，并更新了配置。',
        tool_calls: [{ name: 'write_file', args: { Path: path.join(wsA, 'config.json') } }],
      }),
    ].join('\n') + '\n',
    'utf8',
  );

  const preA = runHook('PreInvocation', {
    conversationId: 'conv-a-1',
    workspacePaths: [wsA],
    transcriptPath: fakeTranscript,
    invocationNum: 0,
    lastUserInput: 'Alpha 端口为什么是 18080',
  });
  // Only recall step (no watermark nag because handoffWatermarkEnabled is false)
  assert.equal(preA.injectSteps.length, 1);
  assert.ok(preA.injectSteps[0].systemMessage.systemMessage.includes('Alpha 端口约定'));

  // 5. Test Stop hook archival + same-session uncompacted echo suppression
  const stopA = runHook('Stop', {
    conversationId: 'conv-a-1',
    workspacePaths: [wsA],
    transcriptPath: fakeTranscript,
    terminationReason: 'NO_TOOL_CALL',
  });
  assert.equal(stopA.decision, '');

  // Next turn in SAME uncompacted conv-a-1 must NOT echo conv-a-1's own just-saved archive/log
  const preASameSession = runHook('PreInvocation', {
    conversationId: 'conv-a-1',
    workspacePaths: [wsA],
    transcriptPath: fakeTranscript,
    invocationNum: 0,
    lastUserInput: '避开冲突 config.json 排查结果',
  });
  const combinedEchoCheck = (preASameSession.injectSteps || []).map((s) => s.systemMessage.systemMessage).join('\n');
  assert.ok(!combinedEchoCheck.includes('conv-a-1:1'));

  // 6. Simulate compaction (<CONTEXT_SUMMARY> + token drop): pre-compaction archive MUST now become recallable,
  //    while any turn/daily_log written AFTER compaction must STILL be suppressed from same-session echo!
  fs.appendFileSync(
    fakeTranscript,
    [
      JSON.stringify({
        step_index: 3,
        source: 'SYSTEM',
        type: 'USER_INPUT',
        status: 'DONE',
        content: '<CONTEXT_SUMMARY>\nSummary after compaction\n</CONTEXT_SUMMARY>',
        input_tokens: 20000,
        output_tokens: 1000,
      }),
      JSON.stringify({
        step_index: 4,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        content: '<USER_REQUEST>\n压缩后继续追问一下唯一标记词 PostCompactMarkerXYZ 的处理进度\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 5,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        input_tokens: 25000,
        output_tokens: 500,
        content: '已完成 PostCompactMarkerXYZ 的同步检查，状态正常。',
      }),
    ].join('\n') + '\n',
    'utf8',
  );
  runHook('Stop', {
    conversationId: 'conv-a-1',
    workspacePaths: [wsA],
    transcriptPath: fakeTranscript,
    terminationReason: 'NO_TOOL_CALL',
  });
  const preAAfterCompaction = runHook('PreInvocation', {
    conversationId: 'conv-a-1',
    workspacePaths: [wsA],
    transcriptPath: fakeTranscript,
    invocationNum: 0,
    lastUserInput: '刚才压缩前的 config.json 避开冲突细节以及 PostCompactMarkerXYZ 进度',
  });
  const afterCompactionText = (preAAfterCompaction.injectSteps || []).map((s) => s.systemMessage.systemMessage).join('\n');
  assert.ok(afterCompactionText.includes('config.json'));
  assert.ok(!afterCompactionText.includes('PostCompactMarkerXYZ'));
  assert.ok(!afterCompactionText.includes('ancient 2026-11-04'));

  // 7. Test memory_forget removes anchored record cleanly
  const wsANoteRes = JSON.parse(mcpReplies.find((r) => r.id === 4).result.content[0].text);
  const forgetReply = await runMcpSession([
    {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: { name: 'memory_forget', arguments: { workspacePath: wsA, id: wsANoteRes.id } },
    },
  ]);
  const forgetRes = JSON.parse(forgetReply[0].result.content[0].text);
  assert.ok(forgetRes.removedCount >= 1);
  assert.ok(!fs.readFileSync(wsANoteRes.filePath, 'utf8').includes(wsANoteRes.id));

  // 8. Test Sidecar Workbench API (overview, CRUD memory + pin toggle, plan save & archive, handoff, skills, config save/reset)
  const workbenchOut = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { createWorkbenchApi } from './sidecars/memory_board/server-lib.mjs';
      const wsA = ${JSON.stringify(wsA)};
      const api = createWorkbenchApi();
      const created = api.createMemory({
        workspacePath: wsA,
        scope: 'workspace',
        category: 'decision',
        title: 'UI 侧栏端口规范',
        content: '默认绑定 127.0.0.1 回环地址。',
        pinned: false,
      });
      assert.equal(created.ok, true);
      const updated = api.updateMemory({
        workspacePath: wsA,
        id: created.id,
        title: 'UI 侧栏端口规范（已更新）',
        pinned: true,
      });
      assert.equal(updated.ok, true);
      const listRes = await api.getMemories({ workspacePath: wsA, scope: 'workspace', query: '回环地址' });
      const found = listRes.notes.find((n) => n.id === created.id);
      assert.ok(found);
      assert.equal(found.pinned, true);
      assert.equal(found.title, 'UI 侧栏端口规范（已更新）');

      assert.equal(api.savePlan({ workspacePath: wsA, content: '# Phase 1\\n- done' }).ok, true);
      assert.equal(api.savePlan({ workspacePath: wsA, content: '# Phase 2\\n- next' }).ok, true);
      const planRes = api.getPlan({ workspacePath: wsA });
      assert.ok(planRes.plan.content.includes('Phase 2'));
      assert.ok(planRes.history.length >= 1);

      const cfgSaved = api.saveConfig({ patch: { maxRecallResults: 9, handoffWatermarkEnabled: true } });
      assert.equal(cfgSaved.config.maxRecallResults, 9);
      assert.equal(cfgSaved.config.handoffWatermarkEnabled, true);
      const cfgReset = api.resetConfig();
      assert.equal(cfgReset.config.handoffWatermarkEnabled, false);

      const archRes = await api.searchArchive({ workspacePath: wsA, query: 'config.json' });
      assert.ok(archRes.results.length >= 1);

      const delRes = api.forgetMemory({ workspacePath: wsA, id: created.id });
      assert.ok(delRes.removedCount >= 1);
      console.log('WORKBENCH_API_OK');
      `,
    ],
    { cwd: PLUGIN_ROOT, env: TEST_ENV, encoding: 'utf8' },
  );
  assert.ok(workbenchOut.includes('WORKBENCH_API_OK'));

  // 9. Live HTTP check of memory_board/main.mjs (skipped when host-provided sidecar_sdk is absent)
  const hasSidecarSdk = (() => {
    try {
      execFileSync(process.execPath, ['--input-type=module', '-e', "import('sidecar_sdk').then(() => process.exit(0), () => process.exit(1))"], {
        cwd: path.join(PLUGIN_ROOT, 'sidecars', 'memory_board'),
        stdio: 'ignore',
      });
      return true;
    } catch {
      return false;
    }
  })();

  if (hasSidecarSdk) {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'sidecars', 'memory_board', 'main.mjs')], {
        cwd: path.join(PLUGIN_ROOT, 'sidecars', 'memory_board'),
        env: {
          ...TEST_ENV,
          ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:0',
          ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
          ANTIGRAVITY_SIDECAR_WEB_PORT: '0',
          ANTIGRAVITY_SIDECAR_UI_TOKEN: 'test-ui-token',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (d) => (stderr += d.toString()));
      child.stdout.on('data', async (d) => {
        const text = d.toString();
        const m = /listening on 127\.0\.0\.1:(\d+)/.exec(text);
        if (!m) return;
        const port = m[1];
        try {
          const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
          assert.equal(htmlRes.status, 200);
          const html = await htmlRes.text();
          assert.ok(html.includes('AGY Auto Memory'));

          const ovRes = await fetch(`http://127.0.0.1:${port}/api/overview?workspacePath=${encodeURIComponent(wsA)}`);
          const ovJson = await ovRes.json();
          assert.equal(ovJson.ok, true);

          const unauthPost = await fetch(`http://127.0.0.1:${port}/api/config/save`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ patch: { maxRecallResults: 5 } }),
          });
          assert.equal(unauthPost.status, 401);

          const authPost = await fetch(`http://127.0.0.1:${port}/api/config/save`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'test-ui-token' },
            body: JSON.stringify({ patch: { maxRecallResults: 8 } }),
          });
          const authJson = await authPost.json();
          assert.equal(authJson.config.maxRecallResults, 8);

          child.kill();
          resolve();
        } catch (err) {
          child.kill();
          reject(err);
        }
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code && code !== 0 && stderr) reject(new Error(stderr));
      });
    });
  } else {
    console.log('NOTE: Host-provided sidecar_sdk not present outside Antigravity; skipped live HTTP sidecar mount check.');
  }

  // 10. C2 JS semantic search (e5-small q8) + cross-workspace search + OpenViking Tier-0/1/2 quotas + Echo suppression
  const c2Reply = await runMcpSession([
    {
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/call',
      params: {
        name: 'memory_note',
        arguments: {
          workspacePath: wsA,
          scope: 'workspace',
          category: 'decision',
          title: '自动升级覆盖配置锁',
          content: '将 settings.json 中的 autoUpdate 设为 false，禁止静默升级覆盖自定义配置。',
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: {
        name: 'memory_search',
        arguments: {
          workspacePath: wsB,
          scope: 'all',
          crossWorkspace: true,
          query: '怎样防止客户端自动升级把自定义设置洗掉',
          limit: 5,
        },
      },
    },
    {
      jsonrpc: '2.0',
      id: 103,
      method: 'tools/call',
      params: {
        name: 'memory_status',
        arguments: { workspacePath: wsA },
      },
    },
  ]);

  const c2Status = JSON.parse(c2Reply.find((r) => r.id === 103).result.content[0].text);
  const c2Search = JSON.parse(c2Reply.find((r) => r.id === 102).result.content[0].text);
  if (c2Status.semanticEngine.ready) {
    assert.equal(c2Search.engine, 'C2-e5-small+BM25');
    assert.ok(c2Search.results.length >= 1);
    const crossHit = c2Search.results.find((r) => r.text.includes('自动升级覆盖配置锁'));
    assert.ok(crossHit, `Expected cross-workspace hit, got: ${JSON.stringify(c2Search.results.map((r) => ({ id: r.id, score: r.score, denseScore: r.denseScore, lexScore: r.lexScore, crossWorkspace: r.crossWorkspace, head: r.text.slice(0, 30) })))}`);
    assert.equal(crossHit.crossWorkspace, true);
  } else {
    assert.equal(c2Search.engine, 'C1-BM25');
    console.log('NOTE: Optional e5-small q8 model not installed; verified C1-BM25 fallback path.');
  }

  // Echo suppression in PreInvocation: declarative echo of existing memory MUST be suppressed; explicit question MUST fire
  const echoPre = runHook('PreInvocation', {
    conversationId: 'conv-echo-test',
    workspacePaths: [wsA],
    invocationNum: 0,
    lastUserInput: '已将 settings.json 中的 autoUpdate 设为 false 禁止静默升级覆盖自定义配置',
  });
  assert.equal((echoPre.injectSteps || []).filter((s) => s.systemMessage.systemMessage.includes('分层联想召回')).length, 0);

  // Casual low-signal filler with stopwords only must not trigger PreInvocation recall
  const fillerPre = runHook('PreInvocation', {
    conversationId: 'conv-filler-test',
    workspacePaths: [wsA],
    invocationNum: 0,
    lastUserInput: '但是这个每次都有啊，啥意思',
  });
  assert.equal(
    (fillerPre.injectSteps || []).filter((s) => s.systemMessage.systemMessage.includes('分层联想召回')).length,
    0,
    `Unexpected recall on casual filler: ${JSON.stringify(fillerPre)}`
  );

  // Meta-conversational question ("按你的建议来，你觉得如何好") and single-entity proactive mention must not false-trigger
  const metaQPre = runHook('PreInvocation', {
    conversationId: 'conv-metaq-test',
    workspacePaths: [wsB],
    invocationNum: 0,
    lastUserInput: '按你的建议来，你觉得如何好',
  });
  assert.equal(
    (metaQPre.injectSteps || []).filter((s) => s.systemMessage.systemMessage.includes('分层联想召回')).length,
    0,
    `Unexpected recall on meta question: ${JSON.stringify(metaQPre)}`
  );

  const singleConceptPre = runHook('PreInvocation', {
    conversationId: 'conv-single-concept-test',
    workspacePaths: [wsB],
    invocationNum: 0,
    lastUserInput: '你先去跑一下构建脚本吧',
  });
  assert.equal(
    (singleConceptPre.injectSteps || []).filter((s) => s.systemMessage.systemMessage.includes('分层联想召回')).length,
    0,
    `Unexpected proactive recall on single concept: ${JSON.stringify(singleConceptPre)}`
  );

  const explicitPre = runHook('PreInvocation', {
    conversationId: 'conv-explicit-test',
    workspacePaths: [wsA],
    invocationNum: 0,
    lastUserInput: '之前为什么客户端自动升级会把自定义设置洗掉？',
  });
  const explicitText = (explicitPre.injectSteps || []).map((s) => s.systemMessage.systemMessage).join('\n');
  assert.ok(explicitText.includes('Tier-1'));
  assert.ok(explicitText.includes('Tier-2'));
  assert.ok(explicitText.includes('自动升级覆盖配置锁'));

  // Upstream DSH fv2 policy artifact & LR intent verification
  const fv2Verify = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { loadAndVerifyPolicy } from './lib/semantic-decide.mjs';
      import { decideActivation } from './lib/activation.mjs';
      const loaded = loadAndVerifyPolicy('./lib/policies/recall_intent_lr_v1.json', './lib/policies/activation_policy_v2.json');
      assert.equal(loaded.policy.policyVersion, 'activation_policy_v2');
      const hit = { id: 'h1', text: '之前约定使用本地网关端口 8080', lexScore: 6.5, denseScore: 0.89, matchedTokens: 3, meaningfulMatches: 2 };
      const res = decideActivation({
        query: '之前本地网关端口是多少？',
        hits: [hit],
        semanticStats: { ok: true, topDense: 0.89, secondDense: 0.84, margin: 0.05 },
      });
      assert.equal(res.policyVersion, 'activation_policy_v2');
      assert.equal(res.decision, 'emit');
      assert.ok(typeof res.intentProb === 'number' && res.intentProb > 0.45);
      console.log('FV2_OK');
      `,
    ],
    { cwd: PLUGIN_ROOT, env: TEST_ENV, encoding: 'utf8' },
  );
  assert.ok(fv2Verify.includes('FV2_OK'));

  // OpenViking Tier-0 quota protection: flood project layer and verify whiteboard + user still survive
  const quotaOut = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { addMemoryNote, writePlan } from './lib/store.mjs';
      import { buildTier0Catalog } from './lib/tiered-inject.mjs';
      const ws = ${JSON.stringify(wsB)};
      writePlan({ workspacePath: ws, content: '# PLAN\\n## 核心交付\\n完成 OpenViking 分层目录与配额校验' });
      for (let i = 0; i < 20; i++) {
        addMemoryNote({
          workspacePath: ws,
          scope: 'workspace',
          category: 'fact',
          title: '冗余项目条目_' + i,
          content: '这是用于测试项目层配额上限的长文本条目编号 ' + i + '，确保不会挤占白板和全局用户层。',
        });
      }
      const cat = buildTier0Catalog({ workspacePath: ws, maxTokens: 300, projectRatio: 0.6, floorRatio: 0.1 });
      assert.ok(cat.keptCountByLayer.project > 0);
      assert.ok(cat.keptCountByLayer.whiteboard >= 1, 'whiteboard floor must be protected');
      assert.ok(cat.keptCountByLayer.user >= 1, 'user floor must be protected');
      assert.ok(cat.totalTokens <= 300);
      console.log('TIER0_QUOTA_OK');
      `,
    ],
    { cwd: PLUGIN_ROOT, env: TEST_ENV, encoding: 'utf8' },
  );
  assert.ok(quotaOut.includes('TIER0_QUOTA_OK'));

  // 11. Windows EPERM atomic write retry, write hygiene gates, tail dedup, and optional LLM consolidation/distillation
  const wave2Out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import path from 'node:path';
      import { appendAnchoredRecord, createMemoryId } from './lib/anchor.mjs';
      import { writeFileAtomicWithRetry } from './lib/fs-atomic.mjs';
      import { parseConsolidationOutput, parseMemoryCompactionOutput } from './lib/llm-worker.mjs';
      import { checkWriteHygiene } from './lib/redact.mjs';
      import { addMemoryNote, appendDailyLog, bumpRecallStats, compactGlobalMemory, compactWorkspaceMemory, distillOldDailyLogs, ensureWorkspaceLayout, listMemoryNotes, listRecentDailyLogs, moveGlobalNoteToWorkspace, pruneOldArchives, readPlan, readStopState, refreshWorkspacePlan, retireIdleMemories, saveConfig, writePlan } from './lib/store.mjs';
      import { buildTier0Catalog } from './lib/tiered-inject.mjs';
      import { createWorkbenchApi } from './sidecars/memory_board/server-lib.mjs';
      import { runStopWorker } from './scripts/stop-worker.mjs';

      const tempDir = ${JSON.stringify(path.join(TEMP_ROOT, 'wave2-checks'))};
      fs.mkdirSync(tempDir, { recursive: true });

      // 11a. EPERM transient retry succeeds on 3rd attempt
      let attempts = 0;
      const targetOk = path.join(tempDir, 'retry-ok.txt');
      const okRes = writeFileAtomicWithRetry(targetOk, 'recovered-content', {
        retryDelaysMs: [5, 5, 5, 5],
        renameFn(src, dst) {
          attempts += 1;
          if (attempts < 3) {
            const err = new Error('locked');
            err.code = 'EPERM';
            throw err;
          }
          fs.renameSync(src, dst);
        },
      });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.attempts, 3);
      assert.equal(fs.readFileSync(targetOk, 'utf8'), 'recovered-content');

      // 11b. Permanent EPERM throws with recoveryPath preserved
      const targetFail = path.join(tempDir, 'retry-fail.txt');
      let capturedRecovery = null;
      assert.throws(
        () =>
          writeFileAtomicWithRetry(targetFail, 'preserved-content', {
            retryDelaysMs: [5, 5],
            renameFn() {
              const err = new Error('permanent lock');
              err.code = 'EPERM';
              throw err;
            },
          }),
        (err) => {
          capturedRecovery = err.recoveryPath;
          return err.code === 'EPERM' && Boolean(err.recoveryPath);
        },
      );
      assert.ok(capturedRecovery && fs.existsSync(capturedRecovery));
      assert.equal(fs.readFileSync(capturedRecovery, 'utf8'), 'preserved-content');

      // 11c. Write hygiene gates (GBK mojibake & consecutive duplicate lines)
      const badGbk = checkWriteHygiene('这是测试文本 锟斤拷 出现乱码 烫烫烫');
      assert.equal(badGbk.ok, false);
      assert.match(badGbk.reason, /乱码|GBK/);

      const badDup = checkWriteHygiene('重复段落文本一二三\\n重复段落文本一二三\\n重复段落文本一二三');
      assert.equal(badDup.ok, false);
      assert.match(badDup.reason, /duplicate|重复/i);

      // 11d. 60-line tail dedup on appendDailyLog
      const ws = ${JSON.stringify(wsB)};
      const firstLog = appendDailyLog({
        workspacePath: ws,
        date: '2026-11-12',
        time: '10:00:00',
        topic: '尾部去重验证',
        bullets: ['验证同一个条目短时间内不会重复写入日志。'],
      });
      assert.equal(firstLog.ok, true);
      const dupLog = appendDailyLog({
        workspacePath: ws,
        date: '2026-11-12',
        time: '10:00:00',
        topic: '尾部去重验证',
        bullets: ['验证同一个条目短时间内不会重复写入日志。'],
      });
      assert.equal(dupLog.ok, true);
      assert.equal(dupLog.deduplicated, true);

      // 11e. Stop worker LLM consolidation + note promotion + 30-day distillation + fallback
      const wsInfo = ensureWorkspaceLayout(ws);
      const oldDate = '2025-01-10';
      fs.writeFileSync(path.join(wsInfo.root, oldDate + '.md'), '# Daily Log ' + oldDate + '\\n- 结论: 旧网关端口固定为 8080。\\n', 'utf8');

      const transcriptFile = path.join(tempDir, 'llm-stop-transcript.jsonl');
      fs.writeFileSync(transcriptFile, [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', status: 'DONE', content: '请记住本地网关运行在 8080 端口，并且以后所有回复优先简洁中文。' }),
        JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: '已确认 local-gateway 默认监听 8080，模型为 local-model，且将在后续回复中保持简洁中文风格。' }),
      ].join('\\n') + '\\n', 'utf8');

      const mockFetch = async (_url, opts) => {
        const body = JSON.parse(opts.body);
        const prompt = body.messages?.[1]?.content || '';
        const text = prompt.includes('待蒸馏日志')
          ? '- 历史网关端口 | 本地网关在 2025-01-10 期间固定使用 8080 端口。'
          : [
              '[TOPIC] 本地网关 8080 与语言偏好',
              '[LOG] - 确认 local-gateway 运行在 127.0.0.1:8080 (local-model)',
              '[NOTE] - 本地网关端口 | local-gateway 默认监听 127.0.0.1:8080，提供 local-model。',
              '[USER] - 回复语言偏好 | 后续回复优先使用简洁中文。',
            ].join('\\n');
        return {
          ok: true,
          status: 200,
          async json() {
            return { choices: [{ message: { content: text } }] };
          },
        };
      };

      saveConfig({ llmConsolidateEnabled: true });
      const stopRes = await runStopWorker(
        { conversationId: 'conv-llm-mock', transcriptPath: transcriptFile, workspacePath: ws },
        { fetchImpl: mockFetch },
      );
      assert.equal(stopRes.ok, true);
      const wsNotes = listMemoryNotes({ workspacePath: ws, scope: 'workspace' });
      const globalNotesDefault = listMemoryNotes({ workspacePath: ws, scope: 'global' });
      assert.ok(wsNotes.some((n) => n.title.includes('本地网关端口')));
      assert.ok(wsNotes.some((n) => n.title.includes('历史网关端口')));
      assert.equal(globalNotesDefault.some((n) => n.title.includes('回复语言偏好')), false);

      // Explicitly enabling autoPromoteGlobalEnabled allows Stop worker global promotion
      saveConfig({ autoPromoteGlobalEnabled: true });
      const stopGlobalRes = await runStopWorker(
        { conversationId: 'conv-llm-mock-global', transcriptPath: transcriptFile, workspacePath: ws },
        { fetchImpl: mockFetch },
      );
      assert.equal(stopGlobalRes.ok, true);
      const globalNotesEnabled = listMemoryNotes({ workspacePath: ws, scope: 'global' });
      assert.ok(globalNotesEnabled.some((n) => n.title.includes('回复语言偏好')));
      saveConfig({ autoPromoteGlobalEnabled: false });

      assert.equal(fs.existsSync(path.join(wsInfo.root, oldDate + '.md')), false);
      assert.ok(fs.existsSync(path.join(wsInfo.archiveDir, 'distilled-logs', oldDate + '.md')));

      // Unreachable gateway -> clean deterministic fallback + bold/URL formatting + lastLlmStatus
      const fallbackTranscript = path.join(tempDir, 'llm-fallback-transcript.jsonl');
      fs.writeFileSync(fallbackTranscript, [
        JSON.stringify({ step_index: 1, type: 'USER_INPUT', status: 'DONE', content: '参考 https://github.com/Aik358/dsh-auto-memory/blob/main/README.md 网关离线必须降级摘要。' }),
        JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: '- **降级验证**：已确认当网关不可达时，[app.js](file:///C:/app.js) 不会丢失记录，已完成验证。' }),
      ].join('\\n') + '\\n', 'utf8');
      const fallbackFetch = async () => { throw new Error('ECONNREFUSED'); };
      const fbRes = await runStopWorker(
        { conversationId: 'conv-llm-fallback', transcriptPath: fallbackTranscript, workspacePath: ws },
        { fetchImpl: fallbackFetch },
      );
      assert.equal(fbRes.ok, true);
      const fbState = readStopState('conv-llm-fallback');
      assert.match(fbState.lastLlmStatus || '', /^fallback:/);
      const latestLogs = listRecentDailyLogs(ws, 1);
      assert.ok(latestLogs.length > 0);
      assert.ok(!latestLogs[0].content.includes('结论: 降级验证**：'));
      assert.ok(latestLogs[0].content.includes('**降级验证**：'));
      assert.ok(!latestLogs[0].content.includes('file:///C:/app.js'));

      // 12a. Write hygiene edge cases: single rare traditional char & markdown dividers must pass
      assert.equal(checkWriteHygiene('材料元素 铌 与 鈮 的合金实验结果正常通过。').ok, true);
      assert.equal(checkWriteHygiene('---\\n---\\n---\\n正常内容说明。').ok, true);

      // 12b. pruneOldArchives enforces retentionDays on old .jsonl
      const staleArch = path.join(wsInfo.archiveDir, 'very-old.jsonl');
      fs.writeFileSync(staleArch, '{"id":"old"}\\n', 'utf8');
      const oldTime = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
      fs.utimesSync(staleArch, oldTime, oldTime);
      const pruneRes = pruneOldArchives({ workspacePath: ws, retentionDays: 90, force: true });
      assert.equal(pruneRes.ok, true);
      assert.ok(pruneRes.prunedFiles >= 1);
      assert.equal(fs.existsSync(staleArch), false);

      // 12c. Sidecar workbench async API (getOverview, getMemories, searchArchive)
      const wb = createWorkbenchApi();
      const ov = await wb.getOverview({ workspacePath: ws });
      assert.equal(ov.ok, true);
      assert.ok(ov.engines && ov.engines.semantic !== undefined);
      const memRes = await wb.getMemories({ workspacePath: ws, scope: 'all', query: '本地网关' });
      assert.equal(memRes.ok, true);
      assert.ok(memRes.notes.length >= 1);
      const archRes = await wb.searchArchive({ workspacePath: ws, query: '本地网关', scope: 'all' });
      assert.equal(archRes.ok, true);
      assert.ok(archRes.engine);

      // 12d. Write-time near-duplicate merge
      const m1 = addMemoryNote({
        workspacePath: ws,
        scope: 'workspace',
        category: 'fact',
        title: '测试标题体例规范',
        content: '标题必须采用 Sentence case，且控制短页眉不超过 50 字符。',
      });
      const m2 = addMemoryNote({
        workspacePath: ws,
        scope: 'workspace',
        category: 'fact',
        title: '测试 标题体例规范',
        content: '标题必须采用 Sentence case，短页眉 Running head 不超过 50 字符，并保留关键词。',
      });
      assert.equal(m2.ok, true);
      assert.equal(m2.mergedInPlace, true);
      assert.equal(m2.id, m1.id);

      // 12e. Non-destructive idle memory retirement (protects pinned & recently recalled notes)
      const wsDecay = path.join(tempDir, 'ws-decay');
      fs.mkdirSync(wsDecay, { recursive: true });
      const wsDecayInfo = ensureWorkspaceLayout(wsDecay);
      const oldIdleId = createMemoryId();
      const oldRecalledId = createMemoryId();
      const oldPinnedId = createMemoryId();
      appendAnchoredRecord(wsDecayInfo.memoryFile, {
        id: oldIdleId,
        body: '## 长期未用旧事实\\n- 类型: fact | 记录时间: 2025-01-01 10:00\\n这是一条长期未被召回也没有被更新的旧事实。',
      });
      appendAnchoredRecord(wsDecayInfo.memoryFile, {
        id: oldRecalledId,
        body: '## 近期被召回旧事实\\n- 类型: fact | 记录时间: 2025-01-01 10:00\\n虽然写入很早，但最近在会话中被重新联想注入过。',
      });
      appendAnchoredRecord(wsDecayInfo.memoryFile, {
        id: oldPinnedId,
        body: '## 核心置顶约束 [PINNED]\\n- 类型: decision | 记录时间: 2025-01-01 10:00\\n置顶记录绝不可因闲置自动移出。',
      });
      bumpRecallStats(wsDecay, 1, [oldRecalledId]);
      const retireRes = retireIdleMemories({ workspacePath: wsDecay, force: true });
      assert.equal(retireRes.ok, true);
      assert.equal(retireRes.retiredCount, 1);
      assert.deepEqual(retireRes.retiredIds, [oldIdleId]);
      const decayNotesAfter = listMemoryNotes({ workspacePath: wsDecay, scope: 'workspace' });
      assert.equal(decayNotesAfter.some((n) => n.id === oldIdleId), false);
      assert.equal(decayNotesAfter.some((n) => n.id === oldRecalledId), true);
      assert.equal(decayNotesAfter.some((n) => n.id === oldPinnedId), true);
      const forgottenContent = fs.readFileSync(path.join(wsDecayInfo.archiveDir, 'forgotten-memories.md'), 'utf8');
      assert.ok(forgottenContent.includes('长期未用旧事实'));

      // 12f. Two-stage workspace MEMORY.md compaction + backup + compacted archive + Sidecar maintainMemories
      const dup1Id = createMemoryId();
      const dup2Id = createMemoryId();
      const semKeepId = createMemoryId();
      const semDropId = createMemoryId();
      appendAnchoredRecord(wsDecayInfo.memoryFile, {
        id: dup1Id,
        body: '## 图件字号基线\\n- 类型: fact | 记录时间: 2026-11-10 09:00\\n初版图内字号约定不少于 9pt。',
      });
      appendAnchoredRecord(wsDecayInfo.memoryFile, {
        id: dup2Id,
        body: '## 图件 字号基线\\n- 类型: fact | 记录时间: 2026-11-12 09:00\\n修订版图内字号约定不少于 10.3pt。',
      });
      appendAnchoredRecord(wsDecayInfo.memoryFile, {
        id: semKeepId,
        body: '## 终稿主标题定稿\\n- 类型: fact | 记录时间: 2026-11-13 22:07\\n主标题定稿与校验口径以 verify 脚本通过为准。',
      });
      appendAnchoredRecord(wsDecayInfo.memoryFile, {
        id: semDropId,
        body: '## 主标题临时备选讨论\\n- 类型: fact | 记录时间: 2026-11-13 21:00\\n早期提出过四个备选标题方案，尚未最终定稿。',
      });
      const parsedMerges = parseMemoryCompactionOutput(
        '[MERGE] keep=' + semKeepId + ' drop=' + semDropId + ' | 终稿主标题定稿 | 主标题已最终定稿，取代早期备选方案，校验以 verify 脚本为准。',
      );
      assert.equal(parsedMerges.length, 1);
      const compactRes = await compactWorkspaceMemory({
        workspacePath: wsDecay,
        threshold: 35,
        force: true,
        compactFn: async () => ({ ok: true, merges: parsedMerges }),
      });
      assert.equal(compactRes.ok, true);
      assert.equal(compactRes.deterministicMerged, 1);
      assert.equal(compactRes.llmMerged, 1);
      assert.equal(compactRes.mergedCount, 2);
      const compactNotesAfter = listMemoryNotes({ workspacePath: wsDecay, scope: 'workspace' });
      assert.equal(compactNotesAfter.some((n) => n.id === dup1Id), false);
      assert.equal(compactNotesAfter.some((n) => n.id === dup2Id), true);
      assert.equal(compactNotesAfter.some((n) => n.id === semDropId), false);
      assert.ok(fs.readFileSync(path.join(wsDecayInfo.archiveDir, 'compacted-memories.md'), 'utf8').includes('主标题临时备选讨论'));
      assert.ok(fs.readdirSync(path.join(wsDecayInfo.archiveDir, 'memory-backups')).length >= 1);

      const maintApiRes = await wb.maintainMemories({ workspacePath: wsDecay });
      assert.equal(maintApiRes.ok, true);
      assert.equal(maintApiRes.forgotten.ok, true);
      assert.equal(maintApiRes.compacted.ok, true);

      // 12g. Tier-0 log floor protection under flooded project & user layers
      const wsLogFloor = path.join(tempDir, 'ws-log-floor');
      fs.mkdirSync(wsLogFloor, { recursive: true });
      for (let i = 0; i < 16; i++) {
        addMemoryNote({
          workspacePath: wsLogFloor,
          scope: 'workspace',
          category: 'fact',
          title: '项目大条目-' + i,
          content: '用于填满 project 层配额的测试条目内容编号 ' + i + '，长度足够消耗较多估算 token 预算。',
        });
      }
      appendDailyLog({
        workspacePath: wsLogFloor,
        date: '2026-11-22',
        time: '01:30:00',
        topic: '验证 Tier-0 日志保底配额不被完全挤出',
        bullets: ['验证最近日志在 project 层满额时仍能获得保底配额进入 Tier-0 目录。'],
      });
      const floorCat = buildTier0Catalog({ workspacePath: wsLogFloor, maxTokens: 800, projectRatio: 0.6, floorRatio: 0.1 });
      assert.ok(floorCat.keptCountByLayer.log >= 1, 'log layer must receive floor protection');

      // 12h. Tighter [NOTE] gate (<= 1 per turn) + refreshWorkspacePlan (freshness throttle, unchanged, truncation guard, Sidecar API)
      const parsedTightNote = parseConsolidationOutput([
        '[TOPIC] 严格测试主题',
        '[LOG]',
        '- 当日进展记录 1',
        '[NOTE]',
        '- 长期约定 1 | 跨周固定端口 8080。',
        '- 长期约定 2 | 这条超额条目应被截断。',
      ].join('\\n'));
      assert.equal(parsedTightNote.noteItems.length, 1);

      const wsPlanTest = path.join(tempDir, 'ws-plan-refresh');
      fs.mkdirSync(wsPlanTest, { recursive: true });
      const wsPlanInfo = ensureWorkspaceLayout(wsPlanTest);
      const initialPlanBody = '# Workspace Active Whiteboard\\n' + '核心目录与约束信息占位。'.repeat(30) + '\\n- [ ] 待完成事项 A';
      writePlan({ workspacePath: wsPlanTest, content: initialPlanBody });
      const oldPlanTime = new Date(Date.now() - 6 * 3600 * 1000);
      fs.utimesSync(wsPlanInfo.planFile, oldPlanTime, oldPlanTime);

      appendDailyLog({
        workspacePath: wsPlanTest,
        date: '2026-11-25',
        time: '22:00:00',
        topic: 'Release v2.0 完成',
        bullets: ['已完成 Release v2.0 打包与集成测试核验。'],
      });

      const refUpdated = await refreshWorkspacePlan({
        workspacePath: wsPlanTest,
        intervalHours: 4,
        refreshFn: async () => ({
          ok: true,
          unchanged: false,
          content: '# Workspace Active Whiteboard — Updated 2026-11-25\\n- [x] 已完成 Release v2.0 打包与集成测试核验\\n- [ ] 完成发布说明与回归验证。',
        }),
      });
      assert.equal(refUpdated.ok, true);
      assert.equal(refUpdated.updated, true);
      assert.ok(readPlan({ workspacePath: wsPlanTest }).content.includes('已完成 Release v2.0 打包'));
      assert.ok(fs.readdirSync(wsPlanInfo.planArchiveDir).length >= 1);

      const refThrottled = await refreshWorkspacePlan({
        workspacePath: wsPlanTest,
        intervalHours: 4,
        refreshFn: async () => { throw new Error('must not run when plan is newer than log'); },
      });
      assert.equal(refThrottled.ok, true);
      assert.equal(refThrottled.throttled, true);
      assert.equal(refThrottled.reason, 'plan_newer_than_logs');

      const beforeUnchanged = readPlan({ workspacePath: wsPlanTest }).content;
      const refUnchanged = await refreshWorkspacePlan({
        workspacePath: wsPlanTest,
        force: true,
        refreshFn: async () => ({ ok: true, unchanged: true }),
      });
      assert.equal(refUnchanged.ok, true);
      assert.equal(refUnchanged.unchanged, true);
      assert.equal(readPlan({ workspacePath: wsPlanTest }).content, beforeUnchanged);

      writePlan({ workspacePath: wsPlanTest, content: initialPlanBody });
      const refTruncated = await refreshWorkspacePlan({
        workspacePath: wsPlanTest,
        force: true,
        refreshFn: async () => ({ ok: true, unchanged: false, content: '过短截断文本' }),
      });
      assert.equal(refTruncated.ok, false);
      assert.match(refTruncated.error, /truncated/i);

      const badSidecarPlan = await wb.refreshPlan({ workspacePath: '__global__' });
      assert.equal(badSidecarPlan.ok, false);

      // 12i. One-click handoff orchestration (list conversations -> trigger old conversation -> poll until LATEST updates -> launch new window)
      const wsHandoff = path.join(tempDir, 'ws-handoff-flow');
      fs.mkdirSync(wsHandoff, { recursive: true });
      ensureWorkspaceLayout(wsHandoff);
      let mockRunState = 'RUN_STATE_IDLE';
      let sentTarget = null;
      let createdNewConv = null;
      const wbWithHost = createWorkbenchApi({
        hostBridge: {
          async listConversations() {
            return {
              conversations: [
                {
                  id: 'conv-other-ws',
                  annotations: { title: 'Other Project Chat' },
                  state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-11-25T15:00:00Z' },
                  metadata: { projectId: 'proj-other' },
                },
                {
                  id: 'conv-target-old',
                  annotations: { title: 'Target Old Conversation' },
                  state: { runState: mockRunState, updateTime: '2026-11-25T14:55:00Z' },
                  metadata: { projectId: 'proj-target' },
                },
              ],
            };
          },
          async getConversation(cid) {
            return { id: cid, state: { runState: mockRunState }, metadata: { projectId: 'proj-target' } };
          },
          async getConversationMetadata(cid) {
            const wsUri = cid === 'conv-target-old'
              ? 'file:///' + wsHandoff.replace(/\\\\/g, '/')
              : 'file:///E:/other-workspace';
            return { response: { conversationMetadata: { metadata: { workspaceUris: [wsUri], projectId: cid === 'conv-target-old' ? 'proj-target' : 'proj-other' } } } };
          },
          async sendMessage(cid, prompt, opts) {
            sentTarget = { cid, prompt, opts };
            mockRunState = 'RUN_STATE_RUNNING';
          },
          async createConversation(payload) {
            createdNewConv = payload;
            return { conversation: { id: 'conv-new-launched' } };
          },
        },
      });

      const convList = await wbWithHost.listHandoffConversations({ workspacePath: wsHandoff, activeConversationId: 'conv-target-old' });
      assert.equal(convList.ok, true);
      assert.equal(convList.conversations.length, 1);
      assert.equal(convList.defaultConversationId, 'conv-target-old');

      // Refuses when target conversation is currently running
      mockRunState = 'RUN_STATE_RUNNING';
      const busyTrig = await wbWithHost.triggerOldHandoff({ workspacePath: wsHandoff, conversationId: 'conv-target-old' });
      assert.equal(busyTrig.ok, false);

      // Triggers when idle, polls waiting -> finished_without_write vs ready -> launches new window
      mockRunState = 'RUN_STATE_IDLE';
      const trigRes = await wbWithHost.triggerOldHandoff({ workspacePath: wsHandoff, conversationId: 'conv-target-old' });
      assert.equal(trigRes.ok, true);
      assert.equal(sentTarget.cid, 'conv-target-old');
      assert.ok(sentTarget.prompt.includes('memory_handoff'));

      const progRunning = await wbWithHost.checkHandoffProgress({
        workspacePath: wsHandoff,
        conversationId: 'conv-target-old',
        beforeLatestMtimeMs: trigRes.beforeLatestMtimeMs,
        beforeLatestFile: trigRes.beforeLatestFile,
        sawRunning: false,
      });
      assert.equal(progRunning.status, 'waiting');
      assert.equal(progRunning.sawRunning, true);

      // Simulate old conversation writing LATEST.md then going IDLE
      wbWithHost.createHandoff({
        workspacePath: wsHandoff,
        status: '旧对话已完成交接写入阶段验证任务。',
        goal: '验证旧对话写完最新交接后自动携带账本开启新会话。',
        failedAttempts: '初始未检测运行状态直接拉起旧版静态交接文件。',
        nextSteps: '在新窗口读取最新交接账本继续推进任务。',
      });
      mockRunState = 'RUN_STATE_IDLE';
      const progReady = await wbWithHost.checkHandoffProgress({
        workspacePath: wsHandoff,
        conversationId: 'conv-target-old',
        beforeLatestMtimeMs: trigRes.beforeLatestMtimeMs,
        beforeLatestFile: trigRes.beforeLatestFile,
        sawRunning: progRunning.sawRunning,
      });
      assert.equal(progReady.status, 'ready');
      assert.ok(progReady.latest.content.includes('旧对话已完成交接写入阶段验证任务'));

      const launchRes = await wbWithHost.launchHandoffConversation({
        workspacePath: wsHandoff,
        projectId: trigRes.projectId,
        model: 'pro',
        title: '续接测试会话',
      });
      assert.equal(launchRes.ok, true);
      assert.equal(launchRes.conversationId, 'conv-new-launched');
      assert.equal(createdNewConv.projectId, 'proj-target');
      assert.equal(createdNewConv.model, 'pro');
      assert.ok(createdNewConv.prompt[0].text.includes('旧对话已完成交接写入阶段验证任务'));

      // 12j. Global [PINNED] shadow guard, compactGlobalMemory, and moveGlobalNoteToWorkspace
      const pinnedGlobal = addMemoryNote({
        scope: 'global',
        category: 'rule',
        title: '技术表达必须克制与准确规范',
        content: '严禁使用空洞修饰词，所有结论必须给出真实文件或测试依据。',
        pinned: true,
        source: 'user_preference',
      });
      assert.equal(pinnedGlobal.ok, true);

      const shadowGlobal = addMemoryNote({
        scope: 'global',
        category: 'preference',
        title: '技术表达克制规范',
        content: '严禁使用空洞修饰词，所有结论必须给出真实文件路径或测试依据。',
        pinned: false,
        source: 'llm-stop',
      });
      assert.equal(shadowGlobal.ok, true);
      assert.equal(shadowGlobal.matchedPinned, true);
      assert.equal(shadowGlobal.id, pinnedGlobal.id);

      const dupG1 = addMemoryNote({
        scope: 'global',
        category: 'preference',
        title: '代码注释保持原样',
        content: '修改代码时保留原有无关注释与文档字符串。',
        pinned: false,
        source: 'llm-stop',
      });
      const dupG2 = addMemoryNote({
        scope: 'global',
        category: 'preference',
        title: '代码注释保留原则',
        content: '编辑代码文件时务必保留无关现有注释和 docstring。',
        pinned: false,
        source: 'llm-stop',
      });
      const moveCand = addMemoryNote({
        scope: 'global',
        category: 'preference',
        title: '静态资源压缩缓存规则',
        content: '构建产物输出前自动清理过期 hash 缓存文件。',
        pinned: false,
        source: 'llm-stop',
      });
      assert.equal(dupG1.ok && dupG2.ok && moveCand.ok, true);

      const globalCompactRes = await compactGlobalMemory({
        force: true,
        threshold: 2,
        compactFn: async ({ notes }) => {
          const hit = notes.filter((n) => n.title.includes('代码注释'));
          if (hit.length < 2) return { ok: true, merges: [] };
          return {
            ok: true,
            merges: [
              {
                keepId: hit[0].id,
                dropIds: hit.slice(1).map((x) => x.id),
                title: '代码注释与文档保留规范',
                content: '编辑代码时保留无关注释与 docstring，除非用户另有明确要求。',
              },
            ],
          };
        },
      });
      assert.equal(globalCompactRes.ok, true);
      assert.ok(globalCompactRes.mergedCount >= 1);
      const afterGlobalCompact = listMemoryNotes({ scope: 'global' });
      assert.ok(afterGlobalCompact.some((n) => n.id === pinnedGlobal.id && n.pinned));

      const wsMigrateTarget = path.join(tempDir, 'ws-migrate-target');
      fs.mkdirSync(wsMigrateTarget, { recursive: true });
      const moveRes = moveGlobalNoteToWorkspace({ id: moveCand.id, targetWorkspacePath: wsMigrateTarget });
      assert.equal(moveRes.ok, true);
      assert.equal(listMemoryNotes({ scope: 'global' }).some((n) => n.id === moveCand.id), false);
      assert.ok(listMemoryNotes({ workspacePath: wsMigrateTarget, scope: 'workspace' }).some((n) => n.title.includes('静态资源压缩缓存规则')));

      const maintGlobalRes = await wbWithHost.maintainMemories({ workspacePath: '__global__' });
      assert.equal(maintGlobalRes.ok, true);
      assert.equal(maintGlobalRes.scope, 'global');

      console.log('WAVE2_OK');
      `,
    ],
    { cwd: PLUGIN_ROOT, env: { ...TEST_ENV, AGY_LLM_TEST: '1' }, encoding: 'utf8' },
  );
  assert.ok(wave2Out.includes('WAVE2_OK'));

  console.log('ALL_SMOKE_TESTS_PASSED');
} catch (err) {
  const errLog = path.join(TEST_ENV.AGY_MEMORY_ROOT, 'hook-errors.log');
  if (fs.existsSync(errLog)) {
    console.error('HOOK_ERRORS:\n', fs.readFileSync(errLog, 'utf8'));
  }
  throw err;
} finally {
  fs.rmSync(TEMP_ROOT, { recursive: true, force: true });
}
