# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- 跨平台三系统 CI 矩阵（Ubuntu / Windows / macOS × Node 18 / 20 / 22）与 `.gitattributes` LF 锁定（#105 WS-2）。
- 根目录工程四件套：`package.json`（零运行时依赖 + 跨平台测试脚本）、`AGENTS.md`、`CHANGELOG.md`（#105 WS-5）。
- `plugins/core/` 唯一真相源门面、`tools/scripts/sync-plugin-core.js` 单向同步与校验脚本、`tools/tests/plugin-adapters.test.js` 架构红线守卫（#105 WS-3）。
- `eval/bench/ddo-pack/` 独立评测工作流包与一键挂载脚本 `eval/bench/scripts/link-ddo-pack.js`（#105 WS-4）。
- `tools/tests/skill-consistency.test.js` 新增 README 命令参考表与相对路径链接完整性守卫（#105 WS-5）。
- `doctor` 只读环境诊断命令、`gc` 安全垃圾回收命令（默认 `--dry-run`）、根 `package.json` 精简 `files` 白名单与 `tools/scripts/build-skill-bundle.js` 构建脚本（#105 WS-7）。
- Workflow Pack 生态规范（`docs/WORKFLOW-PACK-SPEC.md`）、`pack list/install/remove` 命令、首个官方样板 `eval/bench/ddo-pack/pack.json`，以及全部内置原子任务 `category` 生命周期分级（#105 WS-8）。
- 用户级启动偏好 `tools/lib/preferences.js`（`~/.ddo/preferences.json` → `guide` 快选提示）与 `validate` 可插拔语义校验钩子（`atom-tasks/plan/validate.js`、`atom-tasks/spec/validate.js`，#105 WS-9）。

### Changed
- 将 1,792 行 `tools/cli.js` 拆分为入口 + `tools/commands/{run,flow,gate,subflow,inspect,doctor,gc,pack}.js` + `tools/lib/{cli-helpers,status-view}.js`，彻底解除 `sources.js` ↔ `workflow.js` 循环依赖并新增架构 DAG 守卫测试（#105 WS-6）。
- `plugin/` 重构收口为 `plugins/core/` + `plugins/vscode/`，消除 1,055 行双份拷贝并移除历史 `.vsix` 二进制产物（#105 WS-3）。
- 将 `model-quick-eval` 与 7 个评测/自媒体原子任务从核心内置源迁出至 `eval/bench/ddo-pack/`，根 `workflows/` 仅保留 5 条通用工程预设（#105 WS-4）。
- `eval/bench` 测试改用 `DDO_EVAL_HOME` 临时目录完全隔离，不再污染工作区 `.ddo/`（#105 WS-2）。
- 同步修复 `README.md`、`docs/README.en.md` 与 `eval/README.md` 断链、命令表与目录结构漂移（#105 WS-5）。

### Fixed
- 修复 `withLock` FD 泄漏、`atomicWrite` Windows 瞬态锁重试、`writeState` 并发锁、`deps check` 跨平台 `.js` 支持与无 remote 仓库 `inferMainBranch` 污染（#106 / #105 WS-1）。
- 修复 `WRITER_ALLOWLIST` 补齐 `gate auto` 使 `DDO_STATE_STRICT=1` 全量测试通过，并消除全部 Windows 路径正则、CRLF 与外部 `unzip` 依赖测试失败（#105 WS-2）。

## [2.2.1] - 2026-12-04

### Added
- `eval/bench` 单臂评测支持（`--arms baseline`）与混合取证题复核链路（#104）。
- `report-wechat` 三层内容模型与 F2 格式契约优化（#103）。
- 报告视觉标准 DNA 与多平台报告原子任务体系（#97, #100）。
- 本地源发现支持（`~/.ddo/{workflows,atom-tasks}`）与同名冲突 fail-fast 守卫（#90）。

### Changed
- 从 Git 历史清理 `.ddo/` 过程性产物并收紧 `.gitignore`（#91）。

## [2.2.0] - 2026-11-15

### Added
- `.state.json` schema v2 规范化（A~F 分区、`.usage.jsonl` 追加日志、`WRITER_ALLOWLIST` 与 `DDO_STATE_STRICT=1` 守卫，#87）。
- `gate auto` 策略驱动自动确认门（`STATE-SPEC.md` §4.3.6）。
- VS Code 只读流水观测插件 v1.0 ~ v1.1（三源聚合数据面与历史查询）。
- 交互降级能力与项目介绍页（`docs/index.html`）移动端适配。

## [2.1.0] - 2026-10-31

### Added
- 流水线引擎升级：`subflow start` / `subflow close` 嵌套子流程、`gate present` / `gate interact` 交互闭环、`deps check` 依赖检查（#81）。
- 内置 `test` 测试工作流预设与测试系列原子任务（#77）。
- 多仓库 worktree 隔离支持（`--multi-repos`，#74）。
- `pr-delivery` / `pr-delivery-issue` 交付收尾链与统一 PR 标题/正文协议（#72）。

### Changed
- 轻量化 `SKILL.md` 并建立 `SKILL.md` ↔ CLI 命令面一致性测试（#83）。

## [2.0.3] - 2026-09-30

### Added
- `guide` 启动检查唯一数据源与启动稳定性加固（#67, #71）。
- `run finish` 纯 Node ZIP 归档至 `~/.ddo/history/<runId>.zip` 与 `--no-archive` / `--ephemeral` 支持（#65）。

## [2.0.0] - 2026-09-24

### Added
- Ddo-Code-Flow v2 确定性执行内核（`tools/cli.js`）、DAG 阶段编排、原子任务渐进式组装（`exec`）、输出契约校验（`validate`）与阶段回滚（`rollback`）。
