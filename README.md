<p align="center">
  <img src="assets/hero.jpg" alt="AGY Auto Memory" width="100%" />
</p>

<h1 align="center">AGY Auto Memory</h1>

<p align="center">
  <strong>给 Antigravity 配一个存在你电脑里的笔记本。</strong><br />
  换窗口不失忆，聊完自动记笔记，密码密钥自动打码。
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="docs/INSTALL_FOR_AGENTS.md">Agent 安装说明</a> · <a href="CHANGELOG.md">更新日志</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.0-111827?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-334155?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-BSD--3--Clause-475569?style=flat-square" />
  <img alt="Local" src="https://img.shields.io/badge/存储-仅本机_Markdown-64748B?style=flat-square" />
</p>

---

平时用 Antigravity，每开一个新窗口，它就把上周定好的端口、目录规矩和踩过的坑全忘了。

装上 **AGY Auto Memory** 之后，所有内容都以普通文档的形式留在你自己的硬盘里。下次开新窗口或直接提问时，它会自动翻出相关片段带给模型，不用你再一遍遍粘贴背景。

| 没装之前（新开窗口） | 装了之后（新开窗口） |
| :--- | :--- |
| 你得重新讲一遍：「这个项目用 8080 端口，别动 config.json，上次报错是因为……」 | 插件自动带上项目规则、交接进度和相关历史记录，你直接说「接着昨天继续」就行。 |
| 踩过的坑过两天又再踩一遍。 | 同一排查步骤出现两次，自动收成检查清单提醒。 |

## 安装（二选一）

### 方式一：让 AI 自己装（最省事）

复制下面这句话发给 Antigravity（Claude Code、Codex、Cursor 也可以）：

```text
帮我安装 https://github.com/BigFier/agy-auto-memory 这个 Antigravity 记忆插件：
克隆到临时目录，运行 `node scripts/install.mjs`，跑一遍 `node tests/smoke-test.mjs` 确认正常，
清理临时目录，最后提醒我重启 Antigravity。
```

### 方式二：贴一行命令

需要电脑上有 **Node.js 20+** 和 **Git**。

**Windows（PowerShell）**

```powershell
iwr -useb https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.ps1 | iex
```

**macOS / Linux（终端）**

```bash
curl -fsSL https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.sh | bash
```

**装完重启一次 Antigravity**，右侧栏就会出现 **Auto Memory** 面板。

> 想先看清会复制哪些文件，可以先克隆仓库，运行 `node scripts/install.mjs --dry-run` 预览。

## 真实面板长这样

装好后打开右侧 **Auto Memory** 面板，所有记忆、白板进度、交接记录和日志都能直接翻看和修改（以下为示例数据）：

<p align="center">
  <img src="assets/workbench-demo.png" alt="AGY Auto Memory 真实侧边栏面板截图" width="100%" />
</p>

## 三层存放，不乱也不串

<p align="center">
  <img src="assets/memory-layers.jpg" alt="全局规则、项目笔记、每日归档三层存放" width="100%" />
</p>

| 左 · 全局规则 (`MEMORY.md`) | 中 · 项目笔记 (`workspaces/`) | 右 · 日志与归档 (`YYYY-MM-DD.md`) |
| :--- | :--- | :--- |
| 你在所有项目里都通用的习惯和要求。 | 每个项目文件夹独立分开，彼此不串。 | 每天聊完自动记成流水和历史归档，随时能搜。 |

日常基本不用管它。想主动交代时，直接说人话就行：

- **“记住，这个项目固定用 8080 端口。”** → 只存当前项目。
- **“记住，以后所有项目都这样回复。”** → 存全局规则。
- **“我要开新窗口了，帮我写个交接。”** → 自动生成状态、目标、避坑、下一步四段交接。
- **“刚才那条过时了，忘掉吧。”** → 从笔记移入归档，不再干扰回答。

## 隐私与卸载

- **全在本机**：默认存在 `~/.agy-auto-memory`，就是普通 Markdown 和 JSON，随时能用记事本打开、备份或删掉。
- **不联网、无账号**：不注册账号，没有云端数据库，不收集任何遥测。
- **自动打码**：落盘前自动把常见的 API Key、Token、Bearer、JWT 等敏感串替换成 `[REDACTED_SECRET]`。
- **卸载不丢数据**：`node scripts/install.mjs --uninstall` 只删除插件本身，**不会删掉你的记忆目录**。

---

## 常见问题

<details>
<summary><strong>能不能把记忆文件夹换到别的盘？</strong></summary>

可以。设置环境变量 `AGY_MEMORY_ROOT` 指向新路径（例如 `D:\my-memory`），重启 Antigravity 即可。

</details>

<details>
<summary><strong>需要自己下载大模型或填 API Key 吗？</strong></summary>

不需要。开箱自带中英文关键词检索（BM25），不下载任何模型、不调任何外部接口就能用。想接本地向量模型或本地 LLM 网关，展开下面的进阶说明即可。

</details>

---

## 进阶说明（工作原理、工具与配置）

```mermaid
flowchart LR
    A["新开窗口<br/>SessionStart"] --> B["提问前翻笔记<br/>PreInvocation"]
    B --> C["聊完后台记日志<br/>Stop"]
    C --> D[("本地目录<br/>~/.agy-auto-memory")]
    D --> A
    D --> B
```

- **SessionStart**：注入紧凑的 Tier-0 目录索引（项目目录上限 60%，白板与全局置顶规则至少保留 10% 保底）。
- **PreInvocation**：运行中英文 BM25（可选加装本地 `multilingual-e5-small` q8 向量融合 `0.7 / 0.3`），并做回声抑制避免复读，按 Tier-1 摘要 + Tier-2 关键原文注入。
- **Stop**：拉起独立后台子进程，归档本轮记录、写每日日志、脱敏密钥、清理过期内容；开启本地 OpenAI 兼容网关时顺便做摘要和旧日志提炼。

<details>
<summary><strong>展开查看 9 个 MCP 工具</strong></summary>

| 工具 | 用途 |
| --- | --- |
| `memory_search` | 在全局记忆、当前及跨工作区笔记、日志、白板、交接、技能与归档中混合检索。 |
| `memory_read` | 按路径或快捷类型（`global`、`workspace`、`plan`、`handoff`）读取原文，限制在记忆目录内。 |
| `memory_note` | 写入 `decision`、`rule`、`pitfall`、`preference`、`fact`、`episode` 笔记，支持去重与置顶。 |
| `memory_plan` | 读取或更新 `handoff/PLAN.md`（旧版本自动归档）。 |
| `memory_handoff` | 生成四段式跨窗口交接账本（强制校验四段均不为空）。 |
| `memory_reflect` | 追加每日复盘（`achievements`、`lessons`、`nextSteps`）。 |
| `memory_skill` | 记录或自动晋升排查/操作清单（`evidenceCount >= 2` 自动晋升）。 |
| `memory_forget` | 按 `mem_<32hex>` 锚点 ID 移除/归档过时记忆。 |
| `memory_status` | 查看存储路径、条目统计、工作区映射键和语义引擎状态。 |

</details>

<details>
<summary><strong>展开查看目录结构、config.json 与本地语义模型</strong></summary>

```text
~/.agy-auto-memory/
├── config.json                  # 运行参数与开关
├── MEMORY.md                    # 全局跨项目规则与偏好
├── hub/procedures.json          # 全局固化技能
├── recall-stats.json            # 召回与注入统计
├── semantic-cache/              # 可选 e5-small q8 增量向量缓存
├── sessions/                    # hook 会话状态与后台队列
└── workspaces/
    └── --<标准化路径>--/
        ├── MEMORY.md            # 当前项目长期笔记
        ├── YYYY-MM-DD.md        # 每日工作日志
        ├── reflections/         # 结构化复盘
        ├── handoff/             # PLAN.md、plan-archive/、LATEST.md
        ├── hub/procedures.json  # 当前项目固化技能
        └── archive/             # 可检索的 .jsonl 对话归档与合并记录
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `semanticEnabled` | `true` | 依赖包与本地 ONNX 模型都在时启用 `e5-small` q8 融合；否则自动用 BM25。 |
| `crossWorkspaceRecall` | `true` | 允许检索时跨工作区查找其他项目记忆。 |
| `echoSuppressionEnabled` | `true` | 拦截陈述性重复回声，保留明确提问与报错召回。 |
| `handoffWatermarkEnabled` | `false` | 可选的上下文占用提醒开关。 |
| `tier0MaxTokens` | `800` | 启动目录预算上限。 |
| `maxInjectChars` | `4200` | 单次 hook 注入字符上限。 |
| `llmConsolidateEnabled` | `false` | 是否启用本地 OpenAI 兼容网关做后台总结与提炼。 |
| `llmBaseUrl` | `http://127.0.0.1:8080/v1` | OpenAI 兼容接口地址。 |
| `llmModel` | `local-model` | 传给本地网关的模型 ID。 |
| `forgetAfterDays` | `14` | 非置顶、非规则类工作区记忆闲置超期后归档。 |
| `archiveRetentionDays` | `90` | 原始 `.jsonl` 对话归档保留天数。 |

启用可选本地语义检索（`multilingual-e5-small` q8）：
1. `node scripts/install.mjs --with-semantic`
2. 将 `multilingual-e5-small/onnx/model_quantized.onnx` 及分词器文件放到 `~/.agy-auto-memory/models/js-semantic/multilingual-e5-small/`（或设置 `AGY_SEMANTIC_MODEL_DIR`）。
3. 代码已禁用远程下载（`env.allowRemoteModels = false`），全程纯本地运行。

</details>

<details>
<summary><strong>开发者命令</strong></summary>

```bash
git clone --depth 1 https://github.com/BigFier/agy-auto-memory.git
cd agy-auto-memory
npm test                                 # 冒烟测试
npm run check:leaks                      # 个人路径与敏感信息扫描
node scripts/install.mjs --dry-run       # 预览安装
node scripts/install.mjs --uninstall     # 仅移除插件，保留数据
```

更多说明：[`docs/INSTALL_FOR_AGENTS.md`](docs/INSTALL_FOR_AGENTS.md) · [`SECURITY.md`](SECURITY.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md)

</details>

## 致谢与协议

采用 [BSD 3-Clause License](LICENSE) 开源，完整署名见 [NOTICE](NOTICE)。

分层设计理念、工作区键编码、四段式交接校验以及激活判定组件（`lib/semantic-decide.mjs`、`lib/policies/*.json`）参考并改编自 [Aik358/dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory)（BSD 3-Clause）。
