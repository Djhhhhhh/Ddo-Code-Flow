# AGENTS.md — Ddo-Code-Flow 仓库开发规范

本文件供在本仓库内协作的 AI Coding Agent 与人类维护者阅读。

## 项目定位与目录地图

Ddo-Code-Flow 是**显式调用的分阶段任务执行 Skill + 零依赖确定性工作流内核**（窄内核 · 深积木 · 宽生态）。

| 目录 / 文件 | 职责 |
|---|---|
| `SKILL.md` | Agent 执行入口（显式调用契约、启动分流、执行循环与红线） |
| `tools/cli.js` | 确定性执行引擎唯一 CLI 入口（≤ 300 行） |
| `tools/commands/` | 分域命令模块（单文件 ≤ 400 行） |
| `tools/lib/` | 状态读写、锁、索引、worktree、归档、DAG 推进、组装与 schema 校验（严格 DAG 零循环依赖） |
| `tools/scripts/` | 工程辅助脚本（插件单源同步、发行包构建、严格测试执行） |
| `tools/STATE-SPEC.md` | `.state.json` schema v2、`.usage.jsonl` 与写入白名单权威契约 |
| `tools/tests/` | 核心单测与架构红线守卫测试（沙箱隔离，零污染） |
| `workflows/` | 4 条正交内置工作流（`basic`、`general`、`test`、`delivery`） |
| `atom-tasks/` | 14 个 GA 核心原子任务（全部 `category: "core"` 且必含 `positioning`，零 `hook`/孤儿/废弃残留） |
| `packs/` | 实验孵化 Workflow Pack 层（如 `packs/tasking/`，按需通过 `pack install` 挂载试用） |
| `plugins/` | 只读观测插件层（`plugins/core/` 唯一真相源，`plugins/vscode/` 扩展适配器） |
| `eval/` | Dogfooding 归档、验证手册与 `eval/bench/` 模型评测编排器及 `ddo-pack/` |
| `docs/` | 英文 README、版本演进记录（`CHANGELOG.md`）、Workflow Pack 规范、项目介绍页与架构图 |

## 能力分层治理与准入门槛

1. **三层能力漏斗**：核心内置源（`atom-tasks/` + `workflows/` · GA）只保留高频通用的正式积木；实验/垂直能力进 `packs/`（Incubating）以 Workflow Pack 试用；重叠或过时资产直接移除。
2. **新增 `atom-task` 三问**：① 是否必须拥有独立状态节点 / 上下文边界 / 确认门（场景差异用 `profiles/*.md`，行为开关用 `configurable`）？② 是否适用于 ≥80% 通用软件工程（平台/垂直专属进 `packs/`）？③ 是否有至少 1 条内置 workflow 消费（禁孤儿任务）？
3. **新增 `workflow` 三问**：① 拓扑主干是否与现有 4 条正交（增删可选阶段用 `when` 裁剪）？② 是否高频通用？③ 是否会稀释 `guide` 启动直观性？
4. **原子任务必填规范**：全部核心任务 `config.json` 必须声明 `category: "core"` 与 `positioning`（负责什么 + 明确不做什么），与 `prompt.md` 顶部引言同源；文档产物只保留纯净终版（取消 `revision`/`修订摘要`/`确认记录` 与按钮菜单模板）；所有任务 `.js` 钩子使用 `resolveWorkdir()` 且松耦合回退。
5. **校验分层（机管事实，人审语义）**：`errors`（exit 1）仅拦截物理缺失/为空、路径逃逸、机器 JSON 契约、极简公共骨架与显式引用分册存在性；人读 Markdown 启发式提醒仅走 `warnings`（exit 0 + `stderr` `[校验提示]`），严禁字符数误差硬拦截。

## 不可越界架构红线

1. **零第三方运行时依赖**：`tools/` 与 `plugins/` 仅允许 Node.js 内建模块（与宿主 API 如 `vscode`）；根 `package.json` 不得声明 `dependencies`。
2. **CLI 独占写权限与插件单向只读边界**：只有 `tools/cli.js` 可写 `.state.json` / `.usage.jsonl` / `~/.ddo/index.json`；`plugins/*` 严格只读；`SKILL.md` 严禁反向引用 `plugins/` 或插件命令名。
3. **plugins/core 单源复用**：禁止手改 `plugins/vscode/src/_core/`；改完 `plugins/core/` 必须运行 `node tools/scripts/sync-plugin-core.js` 并通过 `--check`。
4. **Schema v2 向后兼容与四通道契约**：保持 A~F 分区与 v1 存量兼容；stdout 仅 JSON（`exec` 裸文本）、stderr 人话、exit `0/1/2`；全量测试须在 `DDO_STATE_STRICT=1` 下 100% 通过。

## 提交前必跑验证

```bash
npm run test:all
```

等价于依次执行 `npm run test:strict`（`DDO_STATE_STRICT=1`）、`npm run test:bench` 与 `npm run check:plugins`。修改 CLI 命令面或核心资产须同步更新 `README.md`、`docs/README.en.md`、`SKILL.md`、`tools/STATE-SPEC.md` 与 `docs/CHANGELOG.md`（仅记版本级要点），禁止提交 `.vsix` 或 `.ddo/` 运行产物。
