<p align="center">
  <img src="assets/hero-zh.svg" alt="AGY Auto Memory — 让 Antigravity 记住你的习惯和项目" width="100%" />
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="docs/INSTALL_FOR_AGENTS.md">Agent 安装说明</a> · <a href="CHANGELOG.md">更新日志</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.1.0-2563EB?style=flat-square" />
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A520-111827?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-BSD--3--Clause-10B981?style=flat-square" />
  <img alt="Local" src="https://img.shields.io/badge/数据位置-仅存本机-334155?style=flat-square" />
</p>

---

换个新窗口，聊天就从零开始。上周刚定好的规矩、改过的端口、踩过的坑，新对话里又得从头交代一遍。

**AGY Auto Memory** 做的事很简单：把这些东西存成你电脑里的普通文档。下次新开窗口或提问时，它自己去翻出来，不用你一遍遍复述。

<p align="center">
  <img src="assets/before-after-zh.svg" alt="安装前后对比：新开窗口不用重复交代背景" width="100%" />
</p>

## 怎么安装（选一种就行）

### 方式一：让 AI 自己装（最省事）

直接把下面这段话复制发给 Antigravity（Claude Code、Codex、Cursor 也行）：

```text
帮我安装 https://github.com/BigFier/agy-auto-memory 这个 Antigravity 记忆插件：
克隆到临时目录，运行 `node scripts/install.mjs`，跑一遍 `node tests/smoke-test.mjs` 确认正常，
清理临时目录，最后提醒我重启 Antigravity。
```

### 方式二：贴一行命令

需要电脑上已安装 **Node.js 20+** 和 **Git**。

**Windows（PowerShell）**

```powershell
iwr -useb https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.ps1 | iex
```

**macOS / Linux（终端）**

```bash
curl -fsSL https://raw.githubusercontent.com/BigFier/agy-auto-memory/main/install.sh | bash
```

**装完重启一次 Antigravity**，右侧栏就会多出 **Auto Memory** 面板。

> 想先看清它会动哪些文件？先克隆仓库，运行 `node scripts/install.mjs --dry-run` 预览，确认没问题再去掉 `--dry-run`。

## 装完以后长这样

右侧直接打开 **Auto Memory** 面板，所有记下来的规则、进度、交接记录和日志都能像备忘录一样翻看和修改：

<p align="center">
  <img src="assets/panel-preview-zh.svg" alt="AGY Auto Memory 侧边栏工作台预览" width="100%" />
</p>

## 日常怎么用

大部分时候你不用管它，它会在后台自动记录和翻找。想主动交代时，直接说人话就行：

| 你说的话 | 它会怎么处理 |
| --- | --- |
| “记住，这个项目固定用 8080 端口” | 存进当前项目的笔记，别的项目不会串进来 |
| “记住，以后所有项目都按这个习惯来” | 存进全局规则，每个项目都会带上 |
| “我要开新窗口了，帮我写个交接” | 按「状态 / 目标 / 避坑 / 下一步」写好四段交接，新窗口直接接着干 |
| “刚才那条过时了，忘掉吧” | 把它从当前笔记移进归档，不再干扰回答 |

## 数据安全吗？

- **全在本机**：所有笔记和日志都在 `~/.agy-auto-memory` 文件夹里，就是普通的 Markdown 和 JSON，随时能用记事本打开、备份或删掉。
- **不联网、不建号**：没有云端服务器，不注册账号，不收集任何使用统计。
- **自动打码**：落盘前会自动把常见的 API Key、Token、Bearer、JWT 等敏感串替换成 `[REDACTED_SECRET]`。
- **卸载不丢数据**：运行 `node scripts/install.mjs --uninstall` 只移除插件本身，**不会删掉你的记忆文件夹**。

---

## 常见问题

<details>
<summary><strong>不同项目之间会不会串记忆？</strong></summary>

不会。每个项目文件夹都有独立的笔记目录，只有标成“全局”的规则才会跨项目生效。想翻其他项目的历史经验时，也支持跨项目搜索（可在面板设置里随时关掉）。

</details>

<details>
<summary><strong>能不能把记忆文件夹换到别的盘？</strong></summary>

可以。设置环境变量 `AGY_MEMORY_ROOT` 指向你想要的目录（比如 `D:\my-memory`），重启 Antigravity 即可。

</details>

<details>
<summary><strong>必须下载本地模型或接外部 API 吗？</strong></summary>

不需要。装完自带中英文关键词检索（BM25），不下载模型、不调外部接口就能直接用。想进一步加装本地语义模型或接入本地网关，看下面进阶说明。

</details>

---

## 进阶说明（原理、工具与配置）

### 单轮对话是怎么运转的

<p align="center">
  <img src="assets/architecture-zh.svg" alt="AGY Auto Memory 架构示意图" width="100%" />
</p>

| Hook | 触发时机 | 做的事情 |
| --- | --- | --- |
| `SessionStart` | 新建会话 | 注入紧凑的 Tier-0 目录索引（全局规则、项目记忆清单、`PLAN.md`、最新交接账本、已固化技能）。 |
| `PreInvocation` | 每次调用模型前 | 检索本地记忆（BM25 + 可选本地 `e5-small` q8），过滤陈述性重复回声，注入 Tier-1 摘要和 Tier-2 关键原文。 |
| `Stop` | 单轮对话结束 | 拉起独立后台子进程，归档本轮对话、追加每日日志、脱敏密钥、清理过期内容；如开启本地 LLM 网关，可顺便做摘要与旧日志提炼。 |

### 分层预算（不撑爆上下文）

不会把整份文件一股脑塞给模型，而是按三层固定预算按需带入：

<p align="center">
  <img src="assets/tiers-zh.svg" alt="Tier-0、Tier-1、Tier-2 注入预算" width="100%" />
</p>

<details>
<summary><strong>展开查看 9 个 MCP 工具与技术细节</strong></summary>

| 工具 | 用途 |
| --- | --- |
| `memory_search` | 在全局记忆、当前及跨工作区笔记、日志、白板、交接、技能与历史归档里做混合检索。 |
| `memory_read` | 按路径或快捷类型（`global`、`workspace`、`plan`、`handoff`）读取原文，路径严格限制在记忆目录内。 |
| `memory_note` | 写入 `decision`、`rule`、`pitfall`、`preference`、`fact`、`episode` 笔记，支持去重和 `pinned: true` 置顶。 |
| `memory_plan` | 读取或更新当前工作区 `handoff/PLAN.md`（旧版本自动归档到 `plan-archive/`）。 |
| `memory_handoff` | 生成四段式跨窗口交接账本（强制校验四段均不为空）。 |
| `memory_reflect` | 追加每日复盘（`achievements`、`lessons`、`nextSteps`）。 |
| `memory_skill` | 记录或自动晋升可复用排查/操作清单（`evidenceCount >= 2` 自动晋升）。 |
| `memory_forget` | 按 `mem_<32hex>` 锚点 ID 移除/归档过时记忆。 |
| `memory_status` | 查看当前存储路径、各层条目数、工作区映射键和本地语义引擎就绪状态。 |

其他细节：
- **回声抑制**：通过激活判定（`lib/semantic-decide.mjs`）区分真实的历史提问和重复陈述，减少无意义注入。
- **写入校验与 Windows 防锁**：拦截大段原始 JSON、base64 块和常见乱码；写入采用临时文件原子替换并带 `EPERM`/`EBUSY` 重试。
- **可选本地 LLM 网关**：默认关闭（`llmConsolidateEnabled: false`）。如有 Ollama、vLLM、llama.cpp 等 OpenAI 兼容 `/v1` 接口，可开启回合摘要、30 天旧日志提炼、重复条目合并和白板刷新；离线自动回退规则抽取。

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
| `semanticEnabled` | `true` | 当依赖包与本地 ONNX 模型都在时启用 `e5-small` q8 融合；否则自动用 BM25。 |
| `crossWorkspaceRecall` | `true` | 允许检索时跨工作区联想其他项目的记忆。 |
| `echoSuppressionEnabled` | `true` | 拦截陈述性重复回声，保留明确提问与报错召回。 |
| `handoffWatermarkEnabled` | `false` | 可选的上下文占用提醒开关，开启后超过 `handoffWatermark` 时提示交接。 |
| `tier0MaxTokens` | `800` | 启动目录预算上限。 |
| `maxInjectChars` | `4200` | 单次 hook 注入字符上限。 |
| `llmConsolidateEnabled` | `false` | 是否启用本地 OpenAI 兼容网关做后台总结与提炼。 |
| `llmBaseUrl` | `http://127.0.0.1:8080/v1` | OpenAI 兼容接口地址。 |
| `llmModel` | `local-model` | 传给本地网关的模型名称。 |
| `forgetAfterDays` | `14` | 非置顶、非规则类工作区记忆闲置超过该天数后移入归档。 |
| `archiveRetentionDays` | `90` | 原始 `.jsonl` 对话归档保留天数。 |

启用可选本地语义检索（`multilingual-e5-small` q8）：

1. 安装可选依赖：`node scripts/install.mjs --with-semantic`
2. 把 `multilingual-e5-small/onnx/model_quantized.onnx` 及分词器文件放到 `~/.agy-auto-memory/models/js-semantic/multilingual-e5-small/`（或用 `AGY_SEMANTIC_MODEL_DIR` 指定路径）。
3. 代码里已禁用远程下载（`env.allowRemoteModels = false`），全程本地 CPU 运行。

</details>

<details>
<summary><strong>开发者自检命令</strong></summary>

```bash
git clone --depth 1 https://github.com/BigFier/agy-auto-memory.git
cd agy-auto-memory
npm test                                 # 冒烟测试
npm run check:leaks                      # 扫描个人路径与敏感信息
node scripts/install.mjs --dry-run       # 预览安装操作
node scripts/install.mjs --uninstall     # 仅移除插件，保留记忆数据
```

更多说明见 [`docs/INSTALL_FOR_AGENTS.md`](docs/INSTALL_FOR_AGENTS.md)、[`SECURITY.md`](SECURITY.md) 与 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

</details>

## 致谢与协议

采用 [BSD 3-Clause License](LICENSE) 开源，完整署名见 [NOTICE](NOTICE)。

分层设计理念、工作区键编码、四段式交接校验以及激活判定组件（`lib/semantic-decide.mjs`、`lib/policies/*.json`）参考并改编自 [Aik358/dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory)（BSD 3-Clause）。
