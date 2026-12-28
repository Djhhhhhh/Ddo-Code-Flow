<h1 align="center">Ddo-Code-Flow</h1>

<p align="center">
  <img src="docs/header.svg" alt="Ddo-Code-Flow —— 显式调用的分阶段任务执行 skill" width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A518-blue" alt="Node ≥ 18">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="零依赖">
</p>

<p align="center">简体中文 · <a href="docs/README.en.md">English</a></p>

> **Ddo-Code-Flow** 是一个**显式调用的分阶段任务执行 skill + 零依赖确定性工作流内核**（轻量内核 · 原子任务 · 开放生态）：把任务放进选定工作流，由代理按阶段执行并校验产物，在人工确认门等待你的决议，全程状态落盘、支持断点恢复与原生 worktree 隔离。
>
> 想先直观了解？打开 **[项目介绍页](https://ddoai.cn)**（源文件 [docs/index.html](docs/index.html)）—— 查看交互式工作流裁剪、三层执行架构与完整终端 SOP 实演。

---

## 为什么用它

直接让 AI 一口气完成研发任务，往往面临需求未对齐就动手、方案无审核、上下文塞满指令、返工产物混杂以及中断后无法接续的问题。Ddo-Code-Flow 不替代理写代码，而是用确定性流水线清晰划定三方分工：

- **CLI 内核**：渐进式组装当前相位指令、校验产出契约、管理 `.state.json` 与隔离 worktree；
- **宿主代理**：完成调研、文档、编码与自测，按指令校验并呈现待审内容；
- **用户**：显式调用、确认配置、在关键确认门拍板决议。

核心机制：
- **人工确认门把关**：关键节点强制暂停，呈现与决议全程留痕，不批准不推进；
- **渐进式按相位组装**：只注入当前步骤必需的指令、上下文与输出契约；
- **分层校验与干净回滚**：机器拦截缺失/越界/契约错误，启发式建议不阻断；回滚旧产物归入 `_del/`；
- **断点恢复与原生 Worktree**：`.state.json` 持久化进度，`resume` 随时接续；内置单分支、发布基线与多仓库 worktree 隔离。

## 安装与快速开始

**前置要求**：任意可加载 skill 指令并执行命令的 AI coding agent（Claude Code、Codex、OpenCode、Pi、Antigravity 等）+ Node.js ≥ 18（零运行时依赖，无需 `npm install`）。

```bash
# 克隆到宿主 skills 目录（以 Claude Code 为例，其他宿主按其规范放置）
git clone https://github.com/Djhhhhhh/Ddo-Code-Flow.git ~/.claude/skills/ddo-code-flow
```

**显式调用示例**（普通对话绝不自动触发；一旦显式调用，无论任务大小均按流程推进）：

```text
你      /ddo-code-flow
agent   希望恢复已有 run，还是新开 run？
你      新开 run
agent   （依次询问目标、worktree、工作流、类型与存储居所）
你      修复导出函数空输入边界 · basic · fix · worktree: single
agent   （创建隔离工作树并固化需求 → 生成 spec → 在确认门呈现待审内容）
你      同意
agent   （依次推进 plan、coding、reporting，确认后归档并安全清理 worktree）
```

也可带任务描述直接新开 run（如 `/ddo-code-flow 修复导出函数空输入边界`），跳过恢复询问并继续确认其余启动配置。

## 内置工作流与扩展

内置 **4 条工作流**（由 **14 个核心原子任务**装配，启动时支持按 `when` 裁剪可选阶段）：

- **`basic`**（代码研发主链）：`requirement → spec → [可选 research] → plan → coding → [可选 review] → reporting → [可选 git-delivery]`
- **`general`**（非代码通用链）：`requirement → [可选 research / plan] → working → reporting`（文档、调研、架构审计、配置处理）
- **`test`**（独立分层测试链）：`test-scope → test-design → [unit / api / e2e 按需并行] → reporting`（可单跑或作为 `coding` 子流程下沉）
- **`delivery`**（独立 Git 交付链）：`git-delivery`（按仓库模板推送、建 PR/MR 与可选清理 worktree）

**生态扩展**：无需修改只读 `skillRoot`，即可通过 `pack install` 挂载孵化/领域包（如大型任务拆解包 `packs/tasking/`、外部项目/Skill 快速接管包 `packs/adopt/`、通用自媒体多平台内容生产包 `packs/media/`），或在 `~/.ddo/{workflows,atom-tasks}` 放置个人流程与任务（同名冲突 fail-fast）；启动快选偏好可保存在 `~/.ddo/preferences.json`。

## 执行架构

<p align="center">
  <img src="docs/architecture.png" alt="一次 run 的执行架构" width="880" />
</p>

三层边界：**定义与扩展层**（`SKILL.md` / 模块化 CLI / 4 工作流 / 14 核心任务 / `packs/` & `~/.ddo/`）→ **运行时**（`.state.json` schema v2 驱动的 ①–⑧ 闭环、原生 worktree 与确认门）→ **产物与只读观测层**（`.ddo/runs/` 纯净终版产物、`~/.ddo/history/` ZIP 归档与 `plugins/` 单向只读视图）。交互版见[项目介绍页](https://ddoai.cn)。

## 命令参考

日常使用由 [SKILL.md](SKILL.md) 驱动，无需手记命令；以下为调试与维护速查（完整参数运行 `node "<skillRoot>/tools/cli.js" --help`）。

<details>
<summary>展开查看完整 CLI 命令清单（23 个命令）</summary>

| 命令 | 作用 |
|---|---|
| `guide` | 返回运行清单、完整启动问题、选项和参数映射 |
| `run start` | 按预设创建 state 并注册运行；支持 `--worktree` 原生隔离、`--ephemeral` 临时存储与 `--overlay-tasks-dir` 运行级任务源 |
| `exec` | 返回当前相位的组装指令（裸文本，渐进式加载） |
| `validate` | 按任务产出契约执行硬校验与启发式提醒 |
| `next` | 推进全部当前位置并按 DAG 激活后继阶段 |
| `stage splice` | 将草稿 Pack 工作流动态缝合进主流程指定锚点间（回滚命中注入锚点自动卸载） |
| `subflow start` / `subflow close` | 创建 / 收口嵌套子流程（最多三层） |
| `gate present` / `gate interact` / `gate auto` | 呈现审核选项 / 记录相位内交互 / 策略驱动自动门决议 |
| `rollback` | 重置指定阶段，旧产物归档至 `_del/rollback-<n>/` |
| `run finish` | 结束运行、ZIP 归档并移出索引；支持 `--cleanup-worktree` 安全清理 |
| `status` / `resume` | 查看当前位置与可用命令 / 恢复中断的运行 |
| `list tasks` / `list workflows` | 列出任务与相位 / 预设与阶段链 |
| `deps check` | 枚举任务依赖并本机探测支持情况 |
| `pack list` / `pack install` / `pack remove` | 管理本地 Workflow Pack（`~/.ddo/packs/`） |
| `doctor` | 只读环境诊断（Node/Git、DDO_HOME、僵尸索引、源冲突、宿主探测） |
| `gc` | 安全垃圾回收（默认 `--dry-run` 预览，`--apply` 清理失效残留） |

</details>

stdout 默认为 JSON（`exec` 为裸文本），退出码 `0` 成功、`1` 失败或拦截、`2` 用法错误。

## 延伸文档与开发

| 文档 | 内容 |
|---|---|
| [SKILL.md](SKILL.md) | 代理执行入口：显式调用契约、启动分流、执行循环与安全红线 |
| [AGENTS.md](AGENTS.md) | 仓库目录地图、能力分层治理与架构红线规范 |
| [tools/STATE-SPEC.md](tools/STATE-SPEC.md) | `.state.json` schema v2、`.usage.jsonl` 与写权限白名单权威契约 |
| [docs/WORKFLOW-PACK-SPEC.md](docs/WORKFLOW-PACK-SPEC.md) | Workflow Pack 打包、校验与分发规范 |
| [plugins/README.md](plugins/README.md) | 只读观测插件层（`plugins/core` 单源复用 + `plugins/vscode` 适配器） |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | 版本演进要点记录 |
| [eval/showcases/](eval/showcases/) | Dogfooding 归档示例与验证记录 |

**本地开发与全量验证**（沙箱隔离，零污染）：

```bash
git clone https://github.com/Djhhhhhh/Ddo-Code-Flow.git
cd Ddo-Code-Flow
npm run test:all
```

欢迎通过 `.github/` 模板提交 Issue 与 PR；涉及命令面或流程语义的改动请同步更新文档并通过 `npm run test:all`。

## 许可证

[MIT](LICENSE) © 2026 Djhhhhhh
