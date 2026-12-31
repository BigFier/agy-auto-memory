(() => {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    tab: 'overview',
    themeMode: localStorage.getItem('agy-mem-theme') || 'auto', // auto | light | dark
    workspacePath: '',
    workspaces: [],
    overview: null,
    memScope: 'all',
    memQuery: '',
    memCategory: '',
    memories: [],
    selectedMemId: null,
    creatingMemory: false,
    planContent: '',
    planSavedContent: '',
    planHistory: [],
    handoffs: { latest: null, items: [], conversations: [], defaultConversationId: '' },
    handoffPollingCancel: null,
    logs: { dailyLogs: [], reflections: [] },
    skillScope: 'all',
    skills: [],
    configData: null,
    configDraft: null,
    configDefaults: null,
  };

  async function apiFetch(path, options = {}) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    const init = {
      method: options.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    };
    if (options.body !== undefined) {
      init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    }
    const res = await f(path, init);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function qs(params) {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
    }
    const str = u.toString();
    return str ? `?${str}` : '';
  }

  function toast(msg, kind = 'ok') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $('#toast-container').appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  async function copyTextSafe(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below when webview restricts navigator.clipboard
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px';
    document.body.appendChild(ta);
    ta.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    ta.remove();
    return copied;
  }

  function confirmDialog(title, message) {
    return new Promise((resolve) => {
      const modal = $('#confirm-modal');
      $('#confirm-title').textContent = title;
      $('#confirm-msg').textContent = message;
      modal.classList.remove('hidden');
      const cleanup = (ans) => {
        modal.classList.add('hidden');
        $('#confirm-ok').onclick = null;
        $('#confirm-cancel').onclick = null;
        resolve(ans);
      };
      $('#confirm-ok').onclick = () => cleanup(true);
      $('#confirm-cancel').onclick = () => cleanup(false);
    });
  }

  // ---------- Theme Sync ----------
  function detectHostDark() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f6f7f9)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return false;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5;
  }

  function applyTheme() {
    let dark = false;
    if (state.themeMode === 'dark') dark = true;
    else if (state.themeMode === 'light') dark = false;
    else dark = detectHostDark();
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const labels = { auto: '跟随', light: '浅色', dark: '深色' };
    $('#theme-label').textContent = labels[state.themeMode] || '跟随';
  }

  new MutationObserver(() => {
    if (state.themeMode === 'auto') applyTheme();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

  $('#btn-theme').addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    state.themeMode = order[(order.indexOf(state.themeMode) + 1) % order.length];
    localStorage.setItem('agy-mem-theme', state.themeMode);
    applyTheme();
  });

  // ---------- Navigation ----------
  function switchTab(tabName) {
    state.tab = tabName;
    $$('.nav-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
    $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
    refreshActiveTab().catch((err) => toast(err.message, 'err'));
  }

  $$('.nav-tab').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $$('[data-jump]').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.jump)));

  // ---------- Workspace Sync ----------
  function renderWorkspaceSelect() {
    const sel = $('#ws-select');
    const items = state.workspaces || [];
    const options = items.map((w) => {
      const p = w.workspacePath || w.key;
      const selected = p === state.workspacePath ? ' selected' : '';
      return `<option value="${esc(p)}"${selected}>${esc(p)}</option>`;
    });
    if (state.workspacePath && !items.some((w) => (w.workspacePath || w.key) === state.workspacePath)) {
      options.unshift(`<option value="${esc(state.workspacePath)}" selected>${esc(state.workspacePath)}</option>`);
    }
    options.push(`<option value="__global__"${state.workspacePath === '__global__' ? ' selected' : ''}>仅全局视图 (Global)</option>`);
    sel.innerHTML = options.join('');
  }

  $('#ws-select').addEventListener('change', (e) => {
    state.workspacePath = e.target.value;
    state.selectedMemId = null;
    refreshAll().catch((err) => toast(err.message, 'err'));
  });

  // ---------- Tab Loaders ----------
  async function loadOverview() {
    const data = await apiFetch(`/api/overview${qs({ workspacePath: state.workspacePath })}`);
    state.overview = data;
    state.workspaces = data.workspaces || [];
    if (!state.workspacePath && data.selectedWorkspace) state.workspacePath = data.selectedWorkspace;
    $('#memory-root-label').textContent = `存储目录: ${data.memoryRoot}`;
    renderWorkspaceSelect();

    const snap = data.snapshot || {};
    const ws = snap.workspace || {};
    const recalls = snap.recallStats || { totalRecalls: 0, totalInjections: 0, byWorkspace: {} };
    const wsHits = ws.key ? recalls.byWorkspace?.[ws.key] || 0 : 0;
    const eng = data.engines || {};
    const semPill = eng.semantic?.ready
      ? `<span class="badge ok">C2 e5-small: ${eng.semantic.enabled ? '开启' : '已关闭'}</span>`
      : '<span class="badge">C1 BM25</span>';
    const gwPill = !eng.gateway?.enabled
      ? '<span class="badge">Stop 沉淀: 规则模式</span>'
      : eng.gateway?.online
        ? `<span class="badge ok">本地网关: 在线 (${esc(eng.gateway.model)})</span>`
        : `<span class="badge warn">本地网关: 离线(降级规则)</span>`;
    const wmPill = `<span class="badge">${eng.handoffWatermarkEnabled ? '水位提醒: 开' : '水位提醒: 关'}</span>`;
    const engBox = $('#overview-engine-badges');
    if (engBox) engBox.innerHTML = `<span class="row-gap wrap">${semPill}${gwPill}${wmPill}</span>`;

    $('#overview-stats').innerHTML = `
      <div class="stat-card"><div class="stat-label">全局记忆</div><div class="stat-val">${snap.globalRecords ?? 0}</div><div class="stat-sub">技能 ${snap.globalSkills ?? 0} 个</div></div>
      <div class="stat-card"><div class="stat-label">工作区记忆</div><div class="stat-val">${ws.memoryNotes ?? 0}</div><div class="stat-sub">技能 ${ws.skills ?? 0} · 白板 ${ws.hasPlan ? '已建立' : '未建'}</div></div>
      <div class="stat-card"><div class="stat-label">日志与复盘</div><div class="stat-val">${ws.dailyLogs ?? 0}</div><div class="stat-sub">复盘 ${ws.reflections ?? 0} 篇 · 交接 ${ws.handoffs ?? 0} 份</div></div>
      <div class="stat-card"><div class="stat-label">联想召回</div><div class="stat-val">${recalls.totalInjections ?? 0}</div><div class="stat-sub">累计 ${recalls.totalRecalls ?? 0} 轮 · 当前命中 ${wsHits}</div></div>
      <div class="stat-card"><div class="stat-label">历史归档</div><div class="stat-val">${ws.archivedSessions ?? 0}</div><div class="stat-sub">已记录工作区 ${snap.knownWorkspaces ?? 0} 个</div></div>
    `;

    const handoffEl = $('#overview-handoff');
    if (snap.latestHandoff?.content) {
      handoffEl.classList.remove('muted');
      handoffEl.innerHTML = `<pre class="pre-box">${esc(snap.latestHandoff.content.slice(0, 700))}</pre>`;
    } else {
      handoffEl.classList.add('muted');
      handoffEl.textContent = '当前工作区暂无交接账本。';
    }

    const logsEl = $('#overview-logs');
    const logs = snap.recentLogs || [];
    if (logs.length) {
      logsEl.classList.remove('muted');
      logsEl.innerHTML = logs
        .map((l) => `<div class="sub-card"><strong>${esc(l.date)}</strong><div class="muted-xs" style="margin-top:4px;white-space:pre-wrap">${esc(l.content.slice(0, 320))}</div></div>`)
        .join('');
    } else {
      logsEl.classList.add('muted');
      logsEl.textContent = '暂无每日工作日志。';
    }
  }

  async function loadMemories() {
    const data = await apiFetch(
      `/api/memories${qs({
        workspacePath: state.workspacePath,
        scope: state.memScope,
        query: state.memQuery,
        category: state.memCategory,
      })}`,
    );
    state.memories = data.notes || [];
    renderMemoryList();
    renderMemoryDetail();
  }

  function renderMemoryList() {
    const box = $('#mem-list');
    if (!state.memories.length) {
      box.innerHTML = `<div class="card empty-hint">没有匹配的记忆条目，可以换个关键词或点“+ 新建”。</div>`;
      return;
    }
    box.innerHTML = state.memories
      .map((m) => {
        const active = m.id === state.selectedMemId && !state.creatingMemory ? ' active' : '';
        return `
          <button type="button" class="mem-item${active}" data-id="${esc(m.id)}">
            <div class="mem-item-top">
              ${m.pinned ? '<span class="badge pin">置顶</span>' : ''}
              <span class="badge ${m.scope === 'global' ? 'global' : ''}">${m.scope === 'global' ? '全局' : '工作区'}</span>
              <span class="badge">${esc(m.category)}</span>
              <span class="mem-title">${esc(m.title)}</span>
            </div>
            <div class="mem-preview">${esc(m.content)}</div>
          </button>`;
      })
      .join('');

    box.querySelectorAll('.mem-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.creatingMemory = false;
        state.selectedMemId = btn.dataset.id;
        renderMemoryList();
        renderMemoryDetail();
      });
    });
  }

  function renderMemoryDetail() {
    const pane = $('#mem-detail');
    if (state.creatingMemory) {
      const isGlobalOnly = !state.workspacePath || state.workspacePath === '__global__';
      pane.innerHTML = `
        <div class="card-head"><h2>新建持久化记忆</h2><button type="button" id="cancel-create-mem" class="link-btn">取消</button></div>
        <form id="mem-create-form" class="form-stack">
          <div class="row-gap wrap">
            <label class="field grow"><span>作用域</span>
              <select name="scope" class="input">
                <option value="workspace"${!isGlobalOnly ? ' selected' : ' disabled'}>当前工作区${isGlobalOnly ? '（请先选择具体工作区）' : ''}</option>
                <option value="global"${isGlobalOnly ? ' selected' : ''}>全局偏好（跨工作区）</option>
              </select>
            </label>
            <label class="field grow"><span>分类</span>
              <select name="category" class="input">
                <option value="decision">decision · 决策</option>
                <option value="preference">preference · 偏好</option>
                <option value="pitfall">pitfall · 避坑</option>
                <option value="fact">fact · 事实</option>
                <option value="episode">episode · 事件</option>
              </select>
            </label>
          </div>
          <label class="field"><span>标题</span><input name="title" class="input" required placeholder="简明扼要概括一条记忆"></label>
          <label class="field"><span>正文内容</span><textarea name="content" rows="6" required placeholder="写具体结论、路径、规范或参数（密钥会自动脱敏）"></textarea></label>
          <label class="check-row"><input type="checkbox" name="pinned"> 置顶常驻（每次对话优先注入）</label>
          <button type="submit" class="btn primary">保存写入 MEMORY.md</button>
        </form>
      `;
      $('#cancel-create-mem').onclick = () => {
        state.creatingMemory = false;
        renderMemoryDetail();
      };
      $('#mem-create-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const fd = new FormData(e.target);
          const res = await apiFetch('/api/memories/create', {
            method: 'POST',
            body: {
              workspacePath: state.workspacePath,
              scope: fd.get('scope'),
              category: fd.get('category'),
              title: fd.get('title'),
              content: fd.get('content'),
              pinned: fd.get('pinned') === 'on',
            },
          });
          if (!res.ok) return toast(res.error || '写入失败', 'err');
          state.creatingMemory = false;
          state.selectedMemId = res.id;
          toast(res.deduplicated ? '已存在完全相同的记忆，已自动去重' : '已写入记忆');
          await loadMemories();
        } catch (err) {
          toast(err.message, 'err');
        }
      };
      return;
    }

    const item = state.memories.find((m) => m.id === state.selectedMemId) || state.memories[0];
    if (!item) {
      pane.innerHTML = `<div class="empty-hint">从左侧选择一条记忆查看或编辑，或点击“+ 新建”。</div>`;
      return;
    }
    state.selectedMemId = item.id;
    pane.innerHTML = `
      <div class="card-head wrap-head">
        <div class="row-gap wrap">
          <span class="badge ${item.scope === 'global' ? 'global' : ''}">${item.scope === 'global' ? '全局' : '工作区'}</span>
          <span class="muted-xs">${esc(item.id)}</span>
        </div>
        <div class="row-gap">
          <button id="btn-toggle-pin" type="button" class="btn sm">${item.pinned ? '取消置顶' : '设为置顶'}</button>
          <button id="btn-forget-mem" type="button" class="btn sm danger-ghost">遗忘删除</button>
        </div>
      </div>
      <form id="mem-edit-form" class="form-stack">
        <div class="row-gap wrap">
          <label class="field grow"><span>标题</span><input name="title" class="input" required value="${esc(item.title)}"></label>
          <label class="field"><span>分类</span>
            <select name="category" class="input">
              ${['preference', 'decision', 'pitfall', 'fact', 'episode']
                .map((c) => `<option value="${c}"${item.category === c ? ' selected' : ''}>${c}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <label class="field"><span>正文内容</span><textarea name="content" rows="7" required>${esc(item.content)}</textarea></label>
        <div class="card-foot">
          <span class="muted-xs">${esc(item.recordedAt || '')}</span>
          <button type="submit" class="btn primary">保存更新</button>
        </div>
      </form>
    `;

    $('#btn-toggle-pin').onclick = async () => {
      try {
        const res = await apiFetch('/api/memories/update', {
          method: 'POST',
          body: { workspacePath: state.workspacePath, id: item.id, pinned: !item.pinned },
        });
        if (!res.ok) return toast(res.error || '操作失败', 'err');
        toast(item.pinned ? '已取消置顶' : '已置顶');
        await loadMemories();
      } catch (err) {
        toast(err.message, 'err');
      }
    };

    $('#btn-forget-mem').onclick = async () => {
      try {
        if (!(await confirmDialog('确认遗忘这条记忆？', `删除后将从 Markdown 与索引库中移除：\n${item.title}`))) return;
        const res = await apiFetch('/api/memories/forget', {
          method: 'POST',
          body: { workspacePath: state.workspacePath, id: item.id },
        });
        if (!res.ok) return toast(res.error || '删除失败', 'err');
        state.selectedMemId = null;
        toast('已遗忘该记忆');
        await loadMemories();
      } catch (err) {
        toast(err.message, 'err');
      }
    };

    $('#mem-edit-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const fd = new FormData(e.target);
        const res = await apiFetch('/api/memories/update', {
          method: 'POST',
          body: {
            workspacePath: state.workspacePath,
            id: item.id,
            title: fd.get('title'),
            category: fd.get('category'),
            content: fd.get('content'),
          },
        });
        if (!res.ok) return toast(res.error || '保存失败', 'err');
        toast('记忆已更新');
        await loadMemories();
      } catch (err) {
        toast(err.message, 'err');
      }
    };
  }

  $('#btn-new-mem').onclick = () => {
    state.creatingMemory = true;
    renderMemoryList();
    renderMemoryDetail();
  };

  if ($('#btn-maintain-mem')) {
    $('#btn-maintain-mem').onclick = async () => {
      try {
        $('#btn-maintain-mem').disabled = true;
        const res = await apiFetch('/api/memories/maintain', {
          method: 'POST',
          body: { workspacePath: state.workspacePath },
        });
        if (!res.ok) return toast(res.error || '整理失败', 'err');
        const retired = res.forgotten?.retiredCount || 0;
        const merged = res.compacted?.mergedCount || 0;
        const globalMerged = res.scope === 'global' ? 0 : (res.globalCompacted?.mergedCount || 0);
        const globalSuffix = globalMerged > 0 ? `，全局合并重复 ${globalMerged} 条` : '';
        toast(`整理完成：移出超期未用 ${retired} 条，合并重复 ${merged} 条${globalSuffix}`);
        await loadMemories();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        $('#btn-maintain-mem').disabled = false;
      }
    };
  }

  $('#mem-scope-seg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.memScope = btn.dataset.scope;
    $$('#mem-scope-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    loadMemories().catch((err) => toast(err.message, 'err'));
  });

  $('#mem-cat-filter').addEventListener('change', (e) => {
    state.memCategory = e.target.value;
    loadMemories().catch((err) => toast(err.message, 'err'));
  });

  let searchTimer = null;
  $('#mem-search').addEventListener('input', (e) => {
    state.memQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadMemories().catch((err) => toast(err.message, 'err')), 180);
  });

  // ---------- PLAN.md ----------
  async function loadPlan() {
    const data = await apiFetch(`/api/plan${qs({ workspacePath: state.workspacePath })}`);
    const content = data.plan?.content || '';
    state.planContent = content;
    state.planSavedContent = content;
    state.planHistory = data.history || [];
    $('#plan-path-sub').textContent = data.plan?.filePath || '仅全局模式无法编辑工作区 PLAN.md';
    $('#plan-editor').value = content;
    $('#plan-dirty-badge').classList.add('hidden');
    $('#plan-history-select').innerHTML =
      '<option value="">当前实时白板</option>' +
      state.planHistory.map((h) => `<option value="${esc(h.name)}">${esc(h.name)}</option>`).join('');
  }

  $('#plan-editor').addEventListener('input', () => {
    const dirty = $('#plan-editor').value !== state.planSavedContent;
    $('#plan-dirty-badge').classList.toggle('hidden', !dirty);
  });

  $('#plan-history-select').addEventListener('change', (e) => {
    const name = e.target.value;
    if (!name) {
      $('#plan-editor').value = state.planSavedContent;
    } else {
      const hit = state.planHistory.find((h) => h.name === name);
      if (hit) $('#plan-editor').value = hit.content;
    }
    $('#plan-dirty-badge').classList.toggle('hidden', $('#plan-editor').value === state.planSavedContent);
  });

  $('#btn-save-plan').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/plan/save', {
        method: 'POST',
        body: { workspacePath: state.workspacePath, content: $('#plan-editor').value },
      });
      if (!res.ok) return toast(res.error || '保存白板失败', 'err');
      toast('PLAN.md 白板已保存并归档历史版本');
      await loadPlan();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  if ($('#btn-refresh-plan')) {
    $('#btn-refresh-plan').addEventListener('click', async () => {
      const btn = $('#btn-refresh-plan');
      try {
        btn.disabled = true;
        const res = await apiFetch('/api/plan/refresh', {
          method: 'POST',
          body: { workspacePath: state.workspacePath },
        });
        if (!res.ok) return toast(res.error || '刷新白板失败', 'err');
        if (res.updated) {
          toast('已按近期日志刷新 PLAN.md 白板（旧版已归档）');
        } else if (res.unchanged) {
          toast('近期日志无新增阶段进展，白板保持不变');
        } else {
          toast('白板检查完成');
        }
        await loadPlan();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ---------- Handoffs ----------
  function setHandoffBusy(busy, statusText = '') {
    const btnAuto = $('#btn-handoff-auto');
    const btnTrig = $('#btn-handoff-trigger-only');
    const btnLaunch = $('#btn-launch-handoff');
    const btnCancel = $('#btn-handoff-cancel');
    const box = $('#handoff-flow-status');
    if (btnAuto) btnAuto.disabled = busy;
    if (btnTrig) btnTrig.disabled = busy;
    if (btnLaunch) btnLaunch.disabled = busy;
    if (btnCancel) btnCancel.classList.toggle('hidden', !busy);
    if (box) {
      box.textContent = statusText;
      box.classList.toggle('hidden', !statusText);
    }
  }

  function renderHandoffConversationSelect() {
    const sel = $('#handoff-conv-select');
    if (!sel) return;
    const convs = state.handoffs.conversations || [];
    if (!convs.length) {
      sel.innerHTML = '<option value="">未发现当前工作区的历史对话</option>';
      return;
    }
    const prev = sel.value;
    const preferred =
      convs.some((c) => c.id === prev)
        ? prev
        : state.handoffs.defaultConversationId || convs[0].id;
    sel.innerHTML = convs
      .map((c) => {
        const stateTag = c.runState === 'RUN_STATE_RUNNING' ? '运行中' : '空闲';
        const curTag = c.isCurrent ? '当前 · ' : '';
        return `<option value="${esc(c.id)}">[${curTag}${stateTag}] ${esc(c.title || c.id.slice(0, 8))}</option>`;
      })
      .join('');
    sel.value = preferred;
  }

  async function loadHandoffs() {
    const activeConvId = window.sidecar?.conversationId || '';
    const [data, convData] = await Promise.all([
      apiFetch(`/api/handoffs${qs({ workspacePath: state.workspacePath })}`),
      apiFetch(`/api/handoffs/conversations${qs({ workspacePath: state.workspacePath, activeConversationId: activeConvId })}`).catch(() => ({
        ok: false,
        conversations: [],
      })),
    ]);
    state.handoffs = {
      ...data,
      conversations: convData?.conversations || [],
      defaultConversationId: convData?.defaultConversationId || '',
    };
    renderHandoffConversationSelect();
    $('#handoff-latest-pre').textContent = data.latest?.content || '当前工作区尚无四段式交接账本。';
    const list = $('#handoff-history-list');
    const items = data.items || [];
    if (!items.length) {
      list.innerHTML = '<div class="empty-hint">暂无历史交接文件。</div>';
      return;
    }
    list.innerHTML = items
      .map(
        (h) => `
      <details class="sub-card">
        <summary style="cursor:pointer;font-weight:600">${esc(h.name)}</summary>
        <pre class="pre-box" style="margin-top:8px">${esc(h.content)}</pre>
      </details>`,
      )
      .join('');
  }

  async function launchWithCurrentHandoff() {
    const text = state.handoffs.latest?.content;
    if (!text) return toast('当前没有交接账本可续接', 'err');
    const selectedConvId = $('#handoff-conv-select')?.value || '';
    const selectedConv = (state.handoffs.conversations || []).find((c) => c.id === selectedConvId);
    const model = $('#handoff-model-select')?.value || 'flash';

    try {
      const launched = await apiFetch('/api/handoffs/launch', {
        method: 'POST',
        body: {
          workspacePath: state.workspacePath,
          projectId: selectedConv?.projectId || '',
          model,
          title: selectedConv?.title ? `续接：${selectedConv.title.slice(0, 24)}` : '记忆续接会话',
        },
      });
      if (launched.ok && launched.conversationId) {
        if (window.sidecar?.ui?.toggleConversation) {
          window.sidecar.ui.toggleConversation(launched.conversationId);
        }
        toast('已携带最新交接账本开启新会话');
        return true;
      }
    } catch {
      // Fallback to sidecar_sdk client bridge below
    }

    const prompt = `请先阅读以下四段式交接账本并接续任务：\n\n${text}`;
    if (window.sidecar?.agent?.startConversation) {
      try {
        await window.sidecar.agent.startConversation(prompt, '记忆续接会话');
        toast('已携交接账本发起新会话');
        return true;
      } catch (err) {
        toast(`新会话拉起失败，已尝试复制到剪贴板：${err.message}`, 'err');
      }
    }
    const copied = await copyTextSafe(prompt);
    toast(copied ? '已复制续接提示词到剪贴板，可粘贴到新窗口' : '请手动复制上方交接账本到新窗口', copied ? 'ok' : 'err');
    return false;
  }

  async function runOldConversationHandoff({ autoLaunch = false } = {}) {
    const convId = $('#handoff-conv-select')?.value;
    if (!convId) {
      return toast('未找到可用旧对话，请检查工作区或切回原对话后点刷新', 'err');
    }
    if (state.handoffPollingCancel) state.handoffPollingCancel();

    let cancelled = false;
    state.handoffPollingCancel = () => {
      cancelled = true;
      setHandoffBusy(false, '');
    };

    try {
      setHandoffBusy(true, '正在通知选定的旧对话总结上下文并写入四段式交接账本…');
      const trig = await apiFetch('/api/handoffs/trigger', {
        method: 'POST',
        body: { workspacePath: state.workspacePath, conversationId: convId },
      });
      if (!trig.ok) {
        setHandoffBusy(false, '');
        return toast(trig.error || '唤醒旧对话失败', 'err');
      }

      let sawRunning = false;
      const startedAt = Date.now();
      const timeoutMs = 120000;
      while (!cancelled && Date.now() - startedAt < timeoutMs) {
        await new Promise((r) => setTimeout(r, 1200));
        if (cancelled) return;
        const sec = Math.round((Date.now() - startedAt) / 1000);
        const prog = await apiFetch(
          `/api/handoffs/progress${qs({
            workspacePath: state.workspacePath,
            conversationId: convId,
            beforeLatestMtimeMs: trig.beforeLatestMtimeMs,
            beforeLatestFile: trig.beforeLatestFile,
            sawRunning,
          })}`,
        );
        sawRunning = Boolean(prog.sawRunning);

        if (prog.status === 'ready') {
          setHandoffBusy(false, autoLaunch ? '旧对话已写完最新账本，正在携账本开新窗口…' : '');
          await loadHandoffs();
          if (autoLaunch) {
            await launchWithCurrentHandoff();
          } else {
            toast('旧对话已写好最新四段式交接账本');
          }
          setHandoffBusy(false, '');
          return;
        }
        if (prog.status === 'finished_without_write') {
          setHandoffBusy(false, '');
          await loadHandoffs();
          return toast('旧对话本轮已结束，但未检测到 LATEST.md 更新，请查看左侧旧对话回复', 'err');
        }
        setHandoffBusy(
          true,
          prog.status === 'settling'
            ? `检测到 LATEST.md 已写入，正在等待旧对话收尾 (${sec}s)…`
            : `旧对话正在整理上下文并写入四段式交接账本 (${sec}s)…`,
        );
      }

      if (!cancelled) {
        setHandoffBusy(false, '');
        toast('等待旧对话写入交接超时（120 秒），可稍后点右上角「刷新」查看', 'err');
      }
    } catch (err) {
      if (!cancelled) {
        setHandoffBusy(false, '');
        toast(err.message || '交接流程异常', 'err');
      }
    } finally {
      state.handoffPollingCancel = null;
    }
  }

  $('#btn-handoff-auto')?.addEventListener('click', () => runOldConversationHandoff({ autoLaunch: true }));
  $('#btn-handoff-trigger-only')?.addEventListener('click', () => runOldConversationHandoff({ autoLaunch: false }));
  $('#btn-handoff-cancel')?.addEventListener('click', () => {
    if (state.handoffPollingCancel) state.handoffPollingCancel();
    toast('已取消等待，可稍后点右上角「刷新」确认');
  });

  $('#btn-copy-handoff').addEventListener('click', async () => {
    const text = state.handoffs.latest?.content;
    if (!text) return toast('当前没有可复制的交接账本', 'err');
    const copied = await copyTextSafe(text);
    toast(copied ? '已复制最新交接账本到剪贴板' : '复制受限，请手动全选下方文本框复制', copied ? 'ok' : 'err');
  });

  $('#btn-launch-handoff').addEventListener('click', () => {
    launchWithCurrentHandoff().catch((err) => toast(err.message, 'err'));
  });

  $('#handoff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const fd = new FormData(e.target);
      const res = await apiFetch('/api/handoffs/create', {
        method: 'POST',
        body: {
          workspacePath: state.workspacePath,
          status: fd.get('status'),
          goal: fd.get('goal'),
          failedAttempts: fd.get('failedAttempts'),
          nextSteps: fd.get('nextSteps'),
        },
      });
      if (!res.ok) return toast(res.error || '生成交接账本失败', 'err');
      e.target.reset();
      toast('已生成最新四段式交接账本');
      await loadHandoffs();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // ---------- Logs & Reflections ----------
  async function loadLogs() {
    const data = await apiFetch(`/api/logs${qs({ workspacePath: state.workspacePath })}`);
    state.logs = data;

    const renderDayList = (containerSel, files, emptyText) => {
      const box = $(containerSel);
      if (!files.length) {
        box.innerHTML = `<div class="empty-hint">${emptyText}</div>`;
        return;
      }
      box.innerHTML = files
        .map(
          (f, idx) => `
          <details class="sub-card"${idx === 0 ? ' open' : ''}>
            <summary style="cursor:pointer;font-weight:600">${esc(f.date)} <span class="muted-xs">(${f.entries.length} 条)</span></summary>
            <div style="margin-top:8px">
              ${f.entries
                .map(
                  (en) => `
                <div class="log-entry">
                  <div class="row-gap">
                    <strong style="font-size:12px">${esc(en.title)}</strong>
                    <span class="spacer"></span>
                    <button type="button" class="link-btn" data-del-log="${esc(en.id)}" style="color:var(--danger)">删除</button>
                  </div>
                  <div class="muted-xs" style="white-space:pre-wrap;margin-top:3px">${esc(en.body)}</div>
                </div>`,
                )
                .join('')}
            </div>
          </details>`,
        )
        .join('');

      box.querySelectorAll('[data-del-log]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            if (!(await confirmDialog('确认删除该日志条？', '删除后不可恢复。'))) return;
            const res = await apiFetch('/api/logs/forget', {
              method: 'POST',
              body: { workspacePath: state.workspacePath, id: btn.dataset.delLog },
            });
            if (!res.ok) return toast(res.error || '删除失败', 'err');
            toast('已移除日志条');
            await loadLogs();
          } catch (err) {
            toast(err.message, 'err');
          }
        });
      });
    };

    renderDayList('#daily-logs-list', data.dailyLogs || [], '暂无每日工作日志。');
    renderDayList('#reflections-list', data.reflections || [], '暂无每日复盘记录。');
  }

  $('#reflect-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const fd = new FormData(e.target);
      const res = await apiFetch('/api/logs/reflect', {
        method: 'POST',
        body: {
          workspacePath: state.workspacePath,
          achievements: fd.get('achievements'),
          lessons: fd.get('lessons'),
          nextSteps: fd.get('nextSteps'),
        },
      });
      if (!res.ok) return toast(res.error || '写入复盘失败', 'err');
      e.target.reset();
      toast('已记录今日复盘');
      await loadLogs();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // ---------- Skills ----------
  async function loadSkills() {
    const data = await apiFetch(
      `/api/skills${qs({ workspacePath: state.workspacePath, scope: state.skillScope })}`,
    );
    state.skills = data.skills || [];
    const list = $('#skills-list');
    if (!state.skills.length) {
      list.innerHTML = '<div class="card empty-hint">暂无技能记录。工作流重复 2 次以上会自动固化。</div>';
      return;
    }
    list.innerHTML = state.skills
      .map(
        (s) => `
      <div class="card">
        <div class="card-head wrap-head">
          <div class="row-gap wrap">
            <span class="badge ${s.promoted ? 'ok' : ''}">${s.promoted ? '已固化' : '候选中'}</span>
            <span class="badge">证据 ${s.evidenceCount || 1}</span>
            <span class="badge ${s.scope === 'global' ? 'global' : ''}">${s.scope === 'global' ? '全局' : '工作区'}</span>
            <strong>${esc(s.name)}</strong>
          </div>
          <div class="row-gap">
            <button type="button" class="btn sm" data-pin-skill="${esc(s.id)}" data-next="${!s.pinned}">${s.pinned ? '取消置顶' : '置顶'}</button>
            <button type="button" class="btn sm danger-ghost" data-del-skill="${esc(s.id)}">遗忘</button>
          </div>
        </div>
        <div class="muted-xs">触发条件: ${esc(s.trigger || '相关任务')}</div>
        <pre class="pre-box" style="margin-top:6px">${esc(s.checklist)}</pre>
      </div>`,
      )
      .join('');

    list.querySelectorAll('[data-pin-skill]').forEach((b) => {
      b.onclick = async () => {
        try {
          await apiFetch('/api/skills/toggle-pin', {
            method: 'POST',
            body: { workspacePath: state.workspacePath, id: b.dataset.pinSkill, pinned: b.dataset.next === 'true' },
          });
          toast('技能置顶状态已更新');
          await loadSkills();
        } catch (err) {
          toast(err.message, 'err');
        }
      };
    });

    list.querySelectorAll('[data-del-skill]').forEach((b) => {
      b.onclick = async () => {
        try {
          if (!(await confirmDialog('确认遗忘该技能？', '该技能将被归档停用。'))) return;
          await apiFetch('/api/skills/forget', {
            method: 'POST',
            body: { workspacePath: state.workspacePath, id: b.dataset.delSkill },
          });
          toast('技能已移除');
          await loadSkills();
        } catch (err) {
          toast(err.message, 'err');
        }
      };
    });
  }

  $('#skill-scope-seg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.skillScope = btn.dataset.scope;
    $$('#skill-scope-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    loadSkills().catch((err) => toast(err.message, 'err'));
  });

  $('#btn-new-skill').onclick = () => $('#skill-create-box').classList.remove('hidden');
  $('#btn-cancel-skill').onclick = () => $('#skill-create-box').classList.add('hidden');
  $('#skill-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const fd = new FormData(e.target);
      const res = await apiFetch('/api/skills/create', {
        method: 'POST',
        body: {
          workspacePath: state.workspacePath,
          scope: fd.get('scope'),
          name: fd.get('name'),
          trigger: fd.get('trigger'),
          checklist: fd.get('checklist'),
        },
      });
      if (!res.ok) return toast(res.error || '保存技能失败', 'err');
      e.target.reset();
      $('#skill-create-box').classList.add('hidden');
      toast(res.promoted ? '技能证据 >= 2，已自动固化！' : '已记录技能草案');
      await loadSkills();
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  // ---------- Archive Search + Settings ----------
  async function loadArchiveResults(query = '') {
    const data = await apiFetch(`/api/archive/search${qs({ workspacePath: state.workspacePath, query })}`);
    const box = $('#archive-results');
    const rows = data.results || [];
    if (!rows.length) {
      box.innerHTML = '<div class="empty-hint">未找到匹配的归档记录。</div>';
      return;
    }
    const engineBanner = data.engine
      ? `<div class="muted-xs" style="margin-bottom:4px">检索引擎: <strong>${esc(data.engine)}</strong> · 命中 ${rows.length} 条</div>`
      : '';
    box.innerHTML =
      engineBanner +
      rows
        .map(
          (r) => `
      <div class="sub-card">
        <div class="row-gap wrap" style="margin-bottom:4px">
          <span class="badge">${esc(r.layer)}</span>
          <span class="badge">${esc(r.scope)}</span>
          ${r.crossWorkspace && r.workspaceLabel ? `<span class="badge global">跨区: ${esc(r.workspaceLabel)}</span>` : ''}
          ${r.matchMode ? `<span class="badge ok">${esc(r.matchMode)}</span>` : ''}
          <span class="muted-xs">score ${esc(r.score)}</span>
        </div>
        <div style="white-space:pre-wrap;font-size:12px">${esc(String(r.text || '').slice(0, 600))}</div>
      </div>`,
        )
        .join('');
  }

  $('#archive-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    loadArchiveResults($('#archive-query').value).catch((err) => toast(err.message, 'err'));
  });

  const CONFIG_SCHEMA = [
    { key: 'defaultModel', type: 'text', label: '记录默认模型标识', desc: '仅作参考配置标签（主记忆读写仍零云端强制依赖）' },
    { key: 'llmConsolidateEnabled', type: 'bool', label: '本地网关智能沉淀 (Stop + 30天提炼)', desc: '回合结束时调用 OpenAI 兼容本地网关筛选摘要、提炼旧日志（默认关闭；离线自动降级为规则抽取）' },
    { key: 'autoPromoteGlobalEnabled', type: 'bool', label: 'Stop 后台自动写入全局记忆 (不建议开启)', desc: '关闭后后台汇总不会自动向全局 MEMORY.md 追加偏好，避免单项目习惯串味与重复；全局规则请由对话显式调用 memory_note(global) 或手动添加' },
    { key: 'autoRefreshPlanEnabled', type: 'bool', label: '自动刷新工作区进度白板 (PLAN.md)', desc: '后台按间隔比对近期日志与现有白板，有阶段进展时自动更新并归档旧版' },
    { key: 'planRefreshIntervalHours', type: 'number', step: 1, min: 1, max: 168, label: '白板自动刷新最小间隔 (小时)', desc: '仅当近期日志比 PLAN.md 新且距上次刷新满该小时数时才触发（默认 4 小时）' },
    { key: 'llmBaseUrl', type: 'text', label: '网关 API Base URL', desc: 'OpenAI 兼容接口地址，默认 http://127.0.0.1:8080/v1' },
    { key: 'llmModel', type: 'text', label: '智能沉淀模型 ID', desc: '例如 qwen2.5:7b-instruct 或 local-model' },
    { key: 'llmTimeoutMs', type: 'number', step: 1000, min: 2000, max: 60000, label: '网关超时上限 (ms)', desc: '单次调用本地网关的最大等待毫秒数（默认 20000）' },
    { key: 'distillAfterDays', type: 'number', step: 1, min: 7, max: 365, label: '日志自动提炼归档天数', desc: '超过该天数的 YYYY-MM-DD.md 每日流水由网关模型提炼核心事实后归档（默认 30 天）' },
    { key: 'forgetAfterDays', type: 'number', step: 1, min: 3, max: 365, label: '闲置记忆自动遗忘天数', desc: '非置顶且非偏好/规则的工作区记忆超过该天数未被召回或更新时，移入 archive/forgotten-memories.md（默认 14 天，每次被召回自动延长 10 天，最多延长 45 天）' },
    { key: 'compactNoteThreshold', type: 'number', step: 5, min: 10, max: 500, label: '工作区记忆自动整理阈值 (条)', desc: '工作区非置顶记忆达到该条数后，每日自动备份并合并重复条目（默认 35 条）' },
    { key: 'semanticEnabled', type: 'bool', label: 'C2 语义检索 (e5-small q8)', desc: '开启后在本地通过 transformers.js 融合语义与 BM25 检索（零云端外发）' },
    { key: 'crossWorkspaceRecall', type: 'bool', label: '跨工作区联想检索', desc: '允许 PreInvocation 与 memory_search 跨越工作区检索其他项目的历史记忆' },
    { key: 'echoSuppressionEnabled', type: 'bool', label: '回声陷阱抑制 (Echo Veto)', desc: '在陈述/复述场景拦截冗余回声注入，保留显式提问与报错召回' },
    { key: 'handoffWatermarkEnabled', type: 'bool', label: '启用上下文水位提醒', desc: '关闭后不弹出催促交接水印，仅手动交接' },
    { key: 'handoffWatermark', type: 'number', step: '0.05', min: 0.3, max: 0.95, label: '交接水位比例', desc: '启用提醒后触发提示的占用比 (0.3–0.95)' },
    { key: 'tier0MaxTokens', type: 'number', step: 100, min: 200, max: 4000, label: 'Tier-0 目录预算 (tokens)', desc: 'OpenViking 指引层常驻目录上限（project≤60%，whiteboard/user≥10%保底）' },
    { key: 'tier1SnippetChars', type: 'number', step: 20, min: 60, max: 400, label: 'Tier-1 摘要单条长度', desc: '候选层每条摘要的截断字符数（默认 140）' },
    { key: 'tier2MaxChars', type: 'number', step: 200, min: 400, max: 8000, label: 'Tier-2 原文块总预算', desc: '按需下探原文证据块的总字符上限（默认 2400）' },
    { key: 'welcomeBackGapMs', type: 'number', step: 60000, min: 60000, max: 604800000, label: '暂离回流欢迎阈值 (ms)', desc: '默认 3600000（1 小时），超时回归自动简报' },
    { key: 'maxInjectChars', type: 'number', step: 200, min: 500, max: 20000, label: '每轮联想注入上限 (字符)', desc: 'PreInvocation 注入给主窗口的最大字符数' },
    { key: 'maxRecallResults', type: 'number', step: 1, min: 1, max: 20, label: '单轮最多召回条数', desc: '每次主动联想附带的命中条目上限' },
    { key: 'archiveRetentionDays', type: 'number', step: 1, min: 1, max: 3650, label: '全量归档保留天数', desc: '本地 sessions/archive 归档留存天数' },
  ];

  function updateConfigDirtyUI() {
    if (!state.configData || !state.configDraft) return;
    let dirtyCount = 0;
    CONFIG_SCHEMA.forEach((f) => {
      const changed = String(state.configDraft[f.key]) !== String(state.configData[f.key]);
      if (changed) dirtyCount++;
      const card = document.querySelector(`.setting-item[data-key="${f.key}"]`);
      if (card) card.classList.toggle('dirty', changed);
    });
    const dirty = dirtyCount > 0;
    $('#dirty-dot').classList.toggle('hidden', !dirty);
    $('#cfg-dirty-badge').classList.toggle('hidden', !dirty);
    $('#btn-cfg-save').disabled = !dirty;
    $('#btn-cfg-discard').disabled = !dirty;
  }

  function renderConfigForm() {
    const form = $('#config-form');
    const d = state.configDraft || {};
    form.innerHTML = CONFIG_SCHEMA.map((f) => {
      let control = '';
      if (f.type === 'bool') {
        control = `<label class="check-row"><input type="checkbox" data-cfg="${f.key}"${d[f.key] ? ' checked' : ''}> <span>${d[f.key] ? '已开启' : '已关闭'}</span></label>`;
      } else {
        control = `<input class="input" type="${f.type === 'number' ? 'number' : 'text'}" data-cfg="${f.key}" value="${esc(d[f.key])}"${f.step ? ` step="${f.step}"` : ''}${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}>`;
      }
      return `
        <div class="setting-item" data-key="${f.key}">
          <div class="setting-title">${esc(f.label)}</div>
          <div class="setting-desc">${esc(f.desc)}</div>
          ${control}
        </div>`;
    }).join('');

    form.querySelectorAll('[data-cfg]').forEach((el) => {
      el.addEventListener('input', () => {
        const key = el.dataset.cfg;
        if (el.type === 'checkbox') {
          state.configDraft[key] = el.checked;
          el.nextElementSibling.textContent = el.checked ? '已开启' : '已关闭';
        } else if (el.type === 'number') {
          if (el.value === '') return;
          const num = Number(el.value);
          if (Number.isFinite(num)) state.configDraft[key] = num;
        } else {
          state.configDraft[key] = el.value;
        }
        updateConfigDirtyUI();
      });
    });
    updateConfigDirtyUI();
  }

  async function loadSettings() {
    const res = await apiFetch('/api/config');
    state.configData = { ...res.config };
    state.configDraft = { ...res.config };
    state.configDefaults = { ...res.defaults };
    renderConfigForm();
    await loadArchiveResults($('#archive-query').value);
  }

  $('#btn-cfg-discard').onclick = () => {
    state.configDraft = { ...state.configData };
    renderConfigForm();
  };

  $('#btn-cfg-save').onclick = async () => {
    try {
      const patch = {};
      for (const f of CONFIG_SCHEMA) {
        if (String(state.configDraft[f.key]) !== String(state.configData[f.key])) {
          patch[f.key] = state.configDraft[f.key];
        }
      }
      const res = await apiFetch('/api/config/save', { method: 'POST', body: { patch } });
      if (!res.ok) return toast(res.error || '配置保存失败', 'err');
      state.configData = { ...res.config };
      state.configDraft = { ...res.config };
      renderConfigForm();
      toast('设置已保存到 config.json');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('#btn-cfg-reset').onclick = async () => {
    try {
      if (!(await confirmDialog('恢复全部默认设置？', '将把 config.json 重置为插件初始默认值。'))) return;
      const res = await apiFetch('/api/config/reset', { method: 'POST', body: {} });
      if (!res.ok) return toast('重置失败', 'err');
      state.configData = { ...res.config };
      state.configDraft = { ...res.config };
      renderConfigForm();
      toast('已恢复默认设置');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  // ---------- Quick Actions ----------
  $('#qa-new-memory').onclick = () => {
    state.creatingMemory = true;
    switchTab('memories');
  };
  $('#qa-open-plan').onclick = () => switchTab('plan');
  $('#qa-new-handoff').onclick = () => switchTab('handoffs');
  $('#qa-search-archive').onclick = () => switchTab('settings');
  $('#btn-refresh').onclick = () => refreshAll().then(() => toast('已刷新最新记忆数据'));

  async function refreshActiveTab() {
    if (state.tab === 'overview') return loadOverview();
    if (state.tab === 'memories') return loadMemories();
    if (state.tab === 'plan') return loadPlan();
    if (state.tab === 'handoffs') return loadHandoffs();
    if (state.tab === 'logs') return loadLogs();
    if (state.tab === 'skills') return loadSkills();
    if (state.tab === 'settings') return loadSettings();
  }

  async function refreshAll() {
    await loadOverview();
    if (state.tab !== 'overview') await refreshActiveTab();
  }

  function decodeFileUriToPath(uri) {
    if (!uri) return '';
    if (!uri.startsWith('file://')) return uri;
    try {
      let p = decodeURIComponent(new URL(uri).pathname);
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
      return p;
    } catch {
      return uri;
    }
  }

  async function boot() {
    applyTheme();
    if (window.sidecar?.getWorkspaceUris) {
      try {
        const uris = await Promise.race([
          window.sidecar.getWorkspaceUris(),
          new Promise((resolve) => setTimeout(() => resolve([]), 800)),
        ]);
        if (uris?.length) state.workspacePath = decodeFileUriToPath(uris[0]);
      } catch {
        // Standalone mode
      }
      window.sidecar.onWorkspaceChange?.((uris) => {
        if (uris?.length) {
          const next = decodeFileUriToPath(uris[0]);
          if (next && next !== state.workspacePath) {
            state.workspacePath = next;
            refreshAll().catch(() => {});
          }
        }
      });
    }
    await refreshAll();
  }

  boot().catch((err) => {
    $('#ws-sync-pill').textContent = '加载异常';
    toast(err.message, 'err');
  });
})();
