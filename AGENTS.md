# AGENTS.md — Ddo-Code-Flow 仓库开发规范

本文件供在本仓库内协作的 AI Coding Agent 与人类维护者阅读。

## 项目定位与目录地图

Ddo-Code-Flow 是**显式调用的分阶段任务执行 Skill + 零依赖确定性工作流内核**。

| 目录 / 文件 | 职责 |
|---|---|
| `SKILL.md` | Agent 执行入口（显式调用契约、启动分流、执行循环与红线） |
| `tools/cli.js` | 确定性执行引擎唯一 CLI 入口（≤ 300 行） |
| `tools/commands/` | 分域命令模块（单文件 ≤ 400 行） |
| `tools/lib/` | 状态读写、锁、索引、归档、DAG 推进、组装与 schema 校验（严格 DAG 零循环依赖） |
| `tools/scripts/` | 工程辅助脚本（插件单源同步、严格测试执行等） |
| `tools/STATE-SPEC.md` | `.state.json` schema v2、`.usage.jsonl` 与写入白名单权威契约 |
| `tools/tests/` | 核心单测与架构红线守卫测试（沙箱隔离，零污染） |
| `workflows/` | 通用软件工程内置工作流预设（`basic`、`standard`、`test`、`pr-delivery`、`pr-delivery-issue`） |
| `atom-tasks/` | 通用原子任务（`prompt.md`、`config.json`、可选钩子与输出 schema） |
| `plugins/` | 只读观测插件层（`plugins/core/` 唯一真相源，`plugins/vscode/` 扩展适配器） |
| `eval/` | Dogfooding 归档、验证手册与 `eval/bench/` 模型评测编排器及 `ddo-pack/` |
| `docs/` | 英文 README、项目介绍页与架构图 |

## 不可越界架构红线

1. **内核与插件零第三方运行时依赖**：`tools/` 与 `plugins/` 运行时只能使用 Node.js 内建模块（与宿主 API 如 `vscode`）。根 `package.json` 不得添加 `dependencies`。
2. **CLI 独占写权限与插件单向只读边界**：只有 `tools/cli.js` 可写 `.state.json`、`.usage.jsonl` 与 `~/.ddo/index.json`；`plugins/*` 严禁写任何状态文件；`SKILL.md` 严禁反向引用 `plugins/` 或插件命令名。
3. **plugins/core 单源复用**：禁止手工编辑 `plugins/vscode/src/_core/`；修改 `plugins/core/` 后必须运行 `node tools/scripts/sync-plugin-core.js` 并通过 `--check` 守卫。
4. **Schema v2 零迁移向后兼容**：不得破坏 `tools/STATE-SPEC.md` 定义的 A~F 分区契约与 v1 存量 state 兼容；任何状态写入路径改动必须在 `DDO_STATE_STRICT=1` 下全绿。
5. **四通道 CLI 契约**：stdout 仅输出 JSON（`exec` 为裸文本），stderr 输出人类可读信息，退出码严格遵守 `0`（成功）/ `1`（硬失败或拦截）/ `2`（用法错误），状态文件现读不缓存。
6. **核心资产净化**：评测/宣传等非通用工程任务归属独立工作流包（如 `eval/bench/ddo-pack/`），不得混入根 `workflows/` 或 `atom-tasks/`。

## 提交前必跑验证

```bash
npm run test:all
```

等价于依次执行：
- `npm run test:strict`（`DDO_STATE_STRICT=1` 全量核心测试）
- `npm run test:bench`（评测编排器与包隔离测试，不得污染工作区 `.ddo/`）
- `npm run check:plugins`（`plugins/core/` 单源同步一致性校验）

## 契约与文档同步

- 修改 CLI 命令面、参数或输出结构时，必须在同一 PR 同步更新 `README.md`、`docs/README.en.md`、必要时更新 `SKILL.md` 与 `tools/STATE-SPEC.md`。
- `tools/tests/skill-consistency.test.js` 自动守卫 CLI 命令面、README 命令参考表与相对路径链接完整性；`tools/tests/plugin-adapters.test.js` 自动守卫插件只读边界、单源一致性与无 `.vsix` 产物。
- 禁止在仓库中提交 `.vsix`、`.ddo/` 运行产物或临时夹具。
