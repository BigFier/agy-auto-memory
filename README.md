<p align="center">
  <img src="assets/hero-zh.png" alt="AGY Auto Memory — 自动记忆，换窗口不失忆" width="100%" />
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="docs/INSTALL_FOR_AGENTS.md">Agent 安装说明</a> · <a href="CHANGELOG.md">更新日志</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.0-2563EB?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-0F172A?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-BSD--3--Clause-059669?style=flat-square" />
  <img alt="Local" src="https://img.shields.io/badge/数据位置-仅存本机-475569?style=flat-square" />
</p>

---

用 Antigravity 最消耗精力的事之一，就是**每次换新窗口都得从头交代一遍**：写作要求是什么、引文用哪种格式、旅行预算有多少、项目端口改到了哪个、上次改到第几节。

**AGY Auto Memory 最大的特点是全程自动记忆**——不需要你专门写备忘录，也不用每次手动把旧记录复制粘贴回来：

- **聊完自动记**：每结束一轮对话，后台会悄悄把关键内容整理成本地日志与笔记，重点决定和避坑经验自动留下来。
- **问前自动翻**：下次新开窗口或接着提问时，它会在模型回答之前把相关片段带回来，你直接说重点就行。
- **分类不串味**：不同工作区、不同课题各有各的文件夹，全局习惯单独存放，敏感密码和密钥落盘前自动打码。

无论你拿它写报告、做文社科研究、安排日常事务，还是写代码做项目，都能省掉大量重复解释的时间。

<p align="center">
  <img src="assets/compare-zh.png" alt="安装前后对比：自动记住格式、语气和上次进度" width="100%" />
</p>

## 怎么安装（选一种就行）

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

装好后打开右侧 **Auto Memory** 面板，所有自动记下来的笔记、白板进度、交接记录和日志都能直接翻看和修改（以下为示例数据）：

<p align="center">
  <img src="assets/workbench-demo.png" alt="AGY Auto Memory 真实侧边栏面板截图" width="100%" />
</p>

## 常见使用场景

平时你只管正常聊天，它会在后台自动记录和翻找；也可以直接开口吩咐：

| 场景 | 你平时可以这样说 | 插件会做什么 |
| :--- | :--- | :--- |
| **日常习惯** | “记住，以后先给结论再给理由，别写客套话。” | 存成全局规则，不管开什么话题都会照做。 |
| **文社科与写作** | “这篇综述的引文统一用 APA，避免空泛形容词，术语前后一致。” | 只存在当前课题文件夹里，写初稿、改结构、润色时自动带上。 |
| **生活与办公** | “下个月去京都五天，预算一万，不想赶特种兵行程，也不吃生冷。” | 聊完自动记下来，过几天接着问路线和餐厅不用重新交代。 |
| **读书与整理** | “这几本书的笔记都按「核心观点 / 可引用句 / 我的疑问」整理。” | 固化成常用模板，以后每次整理材料直接按同样格式输出。 |
| **代码与项目** | “这个项目固定用 8080 端口，静态产物在 dist，别手改。” | 只对当前项目生效，换到别的项目不会串进来。 |
| **换新窗口** | “我要开新窗口了，帮我写个交接。” | 自动整理状态、目标、已试过没成的方案和下一步，新窗口直接续接。 |

## 隐私与卸载

- **全在本机**：默认存在 `~/.agy-auto-memory`，就是普通 Markdown 和 JSON，随时能用记事本打开、备份或删掉。
- **不联网、无账号**：不注册账号，没有云端数据库，不收集任何遥测。
- **自动打码**：落盘前自动把常见的 API Key、Token、Bearer、JWT 等敏感串替换成 `[REDACTED_SECRET]`。
- **卸载不丢数据**：`node scripts/install.mjs --uninstall` 只删除插件本身，**不会删掉你的记忆目录**。

---

## 常见问题

<details>
<summary><strong>不同课题、不同项目之间会不会串记忆？</strong></summary>

不会。每个文件夹都有独立的记忆目录，只有标成“全局”的习惯才会跨文件夹生效。想翻其他文件夹的历史经验时，也支持跨区搜索（可在面板设置里随时关掉）。

</details>

<details>
<summary><strong>能不能把记忆文件夹换到别的盘？</strong></summary>

可以。设置环境变量 `AGY_MEMORY_ROOT` 指向新路径（例如 `D:\my-memory`），重启 Antigravity 即可。

</details>

<details>
<summary><strong>需要自己下载大模型或填 API Key 吗？</strong></summary>

不需要。开箱自带中英文关键词检索（BM25），不下载任何模型、不调任何外部接口就能用。

</details>

---

## 进阶说明（原理、工具与配置）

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
