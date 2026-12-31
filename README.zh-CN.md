<p align="center">
  <img src="assets/hero-zh.svg" alt="AGY Auto Memory — 面向 Antigravity 的本地持久记忆插件" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="docs/INSTALL_FOR_AGENTS.md">Agent 安装说明</a> · <a href="CHANGELOG.md">更新日志</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.0-2563EB?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-111827?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-BSD--3--Clause-10B981?style=flat-square" />
  <img alt="Storage" src="https://img.shields.io/badge/storage-local_Markdown_%2B_JSON-334155?style=flat-square" />
</p>

---

每次开新对话窗口，上下文都从零开始。上周定好的端口、目录规范、踩过的坑，新窗口全得重新讲一遍。

**AGY Auto Memory** 把这些信息存成你本地磁盘上的普通 Markdown 和 JSON 文件，按工作区分目录隔离，另有一层全局文件放跨项目规则。打开会话或提问时，hook 会在模型回答之前把相关片段按需带回。

不用注册云端账号，不用起向量数据库，不收集任何遥测数据。

## 快速安装

### 直接交给 Agent 装

把下面这段话发给 Antigravity、Claude Code、Codex 或 Cursor：

```text
帮我把 https://github.com/BigFier/agy-auto-memory 装成 Antigravity 记忆插件：
克隆到临时目录，运行 `node scripts/install.mjs`，跑一遍 `node tests/smoke-test.mjs` 确认通过，
清理临时目录，完成后提醒我重启 Antigravity。
```

面向 Agent 的完整步骤见 [`docs/INSTALL_FOR_AGENTS.md`](docs/INSTALL_FOR_AGENTS.md)。

### 一行命令安装

**Windows (PowerShell)**

```powershell
iwr -useb https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.ps1 | iex
```

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.sh | bash
```

**手动克隆安装**

```bash
git clone --depth 1 https://github.com/BigFier/agy-auto-memory.git
cd agy-auto-memory
node scripts/install.mjs
node tests/smoke-test.mjs
```

如果还想启用本地语义向量检索（`multilingual-e5-small` q8），安装时加上 `--with-semantic`（会安装约 370 MB 的 `@huggingface/transformers`）。不加也能完整运行内置的中英文 BM25 检索。

装完后重启或重载 Antigravity，插件会自动加载 hooks、MCP 工具和右侧 **Auto Memory** 工作台。

## 工作方式

<p align="center">
  <img src="assets/architecture-zh.svg" alt="AGY Auto Memory 架构示意图" width="100%" />
</p>

整个流程由三个 hook 自动驱动：

| Hook | 触发时机 | 做的事情 |
| --- | --- | --- |
| `SessionStart` | 新建会话 | 注入紧凑的 Tier-0 目录索引，包含全局规则、工作区记忆清单、`PLAN.md`、最新交接账本和已固化技能。 |
| `PreInvocation` | 每次调用模型前 | 检索本地记忆（BM25 + 可选本地 `e5-small` q8），用回声抑制过滤重复陈述，注入 Tier-1 候选摘要和 Tier-2 关键原文。 |
| `Stop` | 单轮对话结束 | 拉起独立后台子进程，归档本轮记录、追加每日日志、脱敏密钥、清理超期数据；如启用本地 LLM 网关，也会顺便做摘要和旧日志提炼。 |

### 分层预算控制

不会一股脑把整份文件塞进上下文，而是分三层按预算投放：

<p align="center">
  <img src="assets/tiers.svg" alt="Tier-0、Tier-1、Tier-2 注入预算" width="100%" />
</p>

- **Tier-0** 限制项目目录最多占 60%，给进度白板和全局置顶规则留出至少 10% 的保底配额。
- **Tier-1** 只放单行摘要、作用域、匹配方式、分数和锚点 ID（`mem_<32hex>`）。
- **Tier-2** 只展开排在前面的命中条目，其余留在磁盘上，模型需要时再调 `memory_read`。

## 主要特性

| 模块 | 说明 |
| --- | --- |
| **工作区隔离** | 每个项目映射到 `~/.agy-auto-memory/workspaces/<key>/` 下独立目录，跨项目通用规则写在 `~/.agy-auto-memory/MEMORY.md`。 |
| **混合检索** | 开箱即用支持中英文 BM25。装上 `@huggingface/transformers` 和本地 `multilingual-e5-small` q8 模型后，自动切换为向量与词法融合（`0.7 / 0.3`）。 |
| **回声抑制** | 内置激活判定（`lib/semantic-decide.mjs`），区分真正的历史提问和陈述性复述，减少无意义的重复注入。 |
| **四段式交接账本** | `memory_handoff` 强制要求填写 `status`、`goal`、`failedAttempts`、`nextSteps` 四段有效内容，换窗口续接时不丢关键上下文。 |
| **技能固化** | 通过 `memory_skill` 记录的操作清单或排查步骤，在 `evidenceCount >= 2` 后自动晋升到启动上下文。 |
| **密钥脱敏与写入校验** | 落盘前自动替换常见 API Key、Token、Bearer 和 JWT；拦截大段原始 JSON、base64 块和常见乱码。 |
| **Windows 安全写入** | 采用临时文件原子替换并带重试退避，避免 Windows 下偶发的 `EPERM` / `EBUSY` 文件锁报错。 |
| **内置侧边栏工作台** | Antigravity 右侧直接打开 **Auto Memory**：查看统计、增删改记忆、编辑 `PLAN.md`、翻交接账本、查日志、管技能、搜归档和改配置。 |
| **可选本地 LLM 网关** | 默认关闭（`llmConsolidateEnabled: false`）。如有 Ollama、vLLM、llama.cpp 等任意 OpenAI 兼容 `/v1` 接口，可开启回合摘要、30 天旧日志提炼、重复条目合并和白板刷新；离线自动回退规则抽取。 |

## MCP 工具一览（9 个）

| 工具 | 用途 |
| --- | --- |
| `memory_search` | 在全局记忆、当前及跨工作区笔记、日志、白板、交接、技能与历史归档里做混合检索。 |
| `memory_read` | 按路径或快捷类型（`global`、`workspace`、`plan`、`handoff`）读取原文，路径严格限制在记忆目录内。 |
| `memory_note` | 写入 `decision`、`rule`、`pitfall`、`preference`、`fact`、`episode` 笔记，支持去重和 `pinned: true` 置顶。 |
| `memory_plan` | 读取或更新当前工作区 `handoff/PLAN.md`（旧版本自动归档到 `plan-archive/`）。 |
| `memory_handoff` | 生成四段式跨窗口交接账本。 |
| `memory_reflect` | 追加每日复盘（`achievements`、`lessons`、`nextSteps`）。 |
| `memory_skill` | 记录或自动晋升可复用排查/操作清单（`hub/procedures.json`）。 |
| `memory_forget` | 按 `mem_<32hex>` 锚点 ID 移除/归档过时记忆。 |
| `memory_status` | 查看当前存储路径、各层条目数、工作区映射键和本地语义引擎就绪状态。 |

## 目录结构与配置

默认存储路径为 `~/.agy-auto-memory`（可通过环境变量 `AGY_MEMORY_ROOT` 改到任意磁盘或目录）。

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

### 常用 `config.json` 字段

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `semanticEnabled` | `true` | 当依赖包与本地 ONNX 模型都在时启用 `e5-small` q8 融合；否则自动用 BM25。 |
| `crossWorkspaceRecall` | `true` | 允许检索时跨工作区联想其他项目的记忆。 |
| `echoSuppressionEnabled` | `true` | 拦截陈述性重复回声，保留明确提问与报错召回。 |
| `handoffWatermarkEnabled` | `false` | 可选的上下文占用提醒开关，开启后在超过 `handoffWatermark` 时提示交接。 |
| `tier0MaxTokens` | `800` | 启动目录预算上限。 |
| `maxInjectChars` | `4200` | 单次 hook 注入字符上限。 |
| `llmConsolidateEnabled` | `false` | 是否启用本地 OpenAI 兼容网关做后台总结与提炼。 |
| `llmBaseUrl` | `http://127.0.0.1:8080/v1` | OpenAI 兼容接口地址。 |
| `llmModel` | `local-model` | 传给本地网关的模型名称。 |
| `forgetAfterDays` | `14` | 非置顶、非规则类工作区记忆闲置超过该天数后移入归档。 |
| `archiveRetentionDays` | `90` | 原始 `.jsonl` 对话归档保留天数。 |

### 可选本地语义模型（`multilingual-e5-small` q8）

1. 安装可选依赖：`node scripts/install.mjs --with-semantic`
2. 把 `multilingual-e5-small/onnx/model_quantized.onnx` 及分词器文件放到：
   `~/.agy-auto-memory/models/js-semantic/multilingual-e5-small/`
   （或者设置环境变量 `AGY_SEMANTIC_MODEL_DIR` 指向已有目录）。
3. 代码里已显式禁用远程下载（`env.allowRemoteModels = false`），全程纯本地 CPU 推理。

## 隐私与安全

- 所有记忆、日志、索引和向量缓存都只留在本地磁盘。
- `memory_read` 会校验路径，拒绝读取记忆目录之外的任何文件。
- 落盘前自动把常见密钥格式（`sk-...`、`AIza...`、`ghp_...`、`Bearer ...`、JWT、`api_key=...`）替换为 `[REDACTED_SECRET]`。
- 二次开发提交前可运行 `npm run check:leaks` 扫描个人路径和密钥。更多说明见 [`SECURITY.md`](SECURITY.md)。

## 自检与卸载

```bash
npm test                                 # 运行冒烟测试
npm run check:leaks                      # 扫描个人路径与敏感信息
node scripts/install.mjs --dry-run       # 预览安装操作，不写磁盘
node scripts/install.mjs --uninstall     # 仅移除插件目录，不删除记忆数据
```

## 致谢与协议

采用 [BSD 3-Clause License](LICENSE) 开源，完整归属说明见 [NOTICE](NOTICE)。

分层设计理念、工作区键编码、四段式交接校验以及激活判定组件（`lib/semantic-decide.mjs`、`lib/policies/*.json`）参考并改编自 [Aik358/dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory)（BSD 3-Clause）。
