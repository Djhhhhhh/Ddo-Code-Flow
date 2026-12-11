# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- 跨平台双平台精简 CI（`macos-latest` + `windows-latest` / Node 22，带 `concurrency` 自动取消过时运行）与 `.gitattributes` LF 锁定（#105）。
- 引擎原生 worktree 生命周期 `tools/lib/worktree.js`：`run start --worktree <none|single|release-dev|multi>` 与 `run finish --cleanup-worktree`（拒绝删除脏工作区、永不自动删除本地/远程分支）。
- 新增 2 个核心 GA 原子任务：`research`（融合 Technical Spike 与 Deep Research 四步闭环调研）与 `working`（与 `coding` 对偶的非代码类实质交付），并新增 `workflows/general.json` 与 `workflows/delivery.json`。
- 实验孵化包 `packs/tasking/`（`pack.json` + 垂直能力切片单文件 `task-decompose` + `basic-tasked` 预设），按需经 `pack install packs/tasking` 挂载。
- 根目录工程四件套：`package.json`（零运行时依赖 + 跨平台测试脚本）、`AGENTS.md`（含能力分层与三问准入门槛）、`CHANGELOG.md`（#105 WS-5）。
- `plugins/core/` 唯一真相源门面、`tools/scripts/sync-plugin-core.js` 单向同步与校验脚本、`tools/tests/plugin-adapters.test.js` 架构红线守卫（#105 WS-3）。
- `eval/bench/ddo-pack/` 独立评测工作流包与一键挂载脚本 `eval/bench/scripts/link-ddo-pack.js`（#105 WS-4）。
- `tools/tests/skill-consistency.test.js` 新增 README 命令参考表与相对路径链接完整性守卫（#105 WS-5）。
- `doctor` 只读环境诊断命令、`gc` 安全垃圾回收命令（默认 `--dry-run`）、根 `package.json` 精简 `files` 白名单与 `tools/scripts/build-skill-bundle.js` 构建脚本（含根 `package.json` 打包，#105 WS-7）。
- Workflow Pack 生态规范（`docs/WORKFLOW-PACK-SPEC.md`）、`pack list/install/remove` 命令、首个官方样板 `eval/bench/ddo-pack/pack.json`，以及全部核心原子任务 `category: "core"` 与 `positioning` 显式定位声明（#105 WS-8）。
- 用户级启动与任务旋钮偏好 `tools/lib/preferences.js`（`~/.ddo/preferences.json` 支持 `worktree`/`workflow`/`type`/`home` 与 `atomTasks`）与分层语义校验钩子（`errors` 硬拦 / `warnings` 非阻断 `[校验提示]`，#105 WS-9）。

### Changed
- **Atom-Tasks / Workflows v3 架构收口（破坏性精简）**：
  - 内置工作流收口为精确 4 条正交预设：`basic`（支持 `research`/`review`/`git-delivery` 按需勾选）、`general`、`test`、`delivery`；移除 `standard.json`、`pr-delivery.json`、`pr-delivery-issue.json`。
  - 内置原子任务从 26 个精简重构为精确 14 个 GA 核心任务（零 `hook`、零 `deprecated`、零孤儿任务）：全部重构为纯净终版文档（取消 `revision`/`修订摘要`/`确认记录`/按钮菜单模板）、松耦合上下文回退与统一 `resolveWorkdir()` 注入；`plan` 瘦身为 4 大骨架 + `feature`/`bugfix`/`refactor` 3 纯工程 Profile；`coding`/`working` 移除多轮自检循环并强制 5 项防越界送审摘要；`review` 内置 6 大审阅维度清单（含反逻辑特化与反过度校验）；`reporting` 修复 v1 残留并禁读长文全文；`test-scope` 缩单相位并支持 `subflow` 自动继承父 run；`test-design` 新增 `unitMode: "parallel"` 旋钮免弹窗。
  - 迁移映射：`deliver-pr` → `git-delivery`（6 旋钮 + 尊重仓库 PR 模板 + 严禁 `.ddo/` 入库）；`git-worktree` / `cleanup-worktree` → 引擎 `run start --worktree` / `run finish --cleanup-worktree`；`tasking` → `packs/tasking/`（`task-decompose`）；`test-reporting` / `delivery-doc` → 合并进 `reporting`；直接移除 11 个废弃任务（`test-plan`、`verification`、`reflection`、`link-issue`、`closeout-worktree`、`test-reporting`、`context`、`create-pr`、`delivery-doc`、`issue-fetch`、`remote-gate`）。
- 将 1,792 行 `tools/cli.js` 拆分为入口 + `tools/commands/{run,flow,gate,subflow,inspect,doctor,gc,pack}.js` + `tools/lib/{cli-helpers,status-view}.js`，彻底解除 `sources.js` ↔ `workflow.js` 循环依赖并新增架构 DAG 守卫测试（#105 WS-6）。
- `plugin/` 重构收口为 `plugins/core/` + `plugins/vscode/`，消除 1,055 行双份拷贝并移除历史 `.vsix` 二进制产物（#105 WS-3）。
- 将 `model-quick-eval` 与 7 个评测/自媒体原子任务从核心内置源迁出至 `eval/bench/ddo-pack/`（#105 WS-4）。
- `eval/bench` 测试改用 `DDO_EVAL_HOME` 临时目录完全隔离，不再污染工作区 `.ddo/`（#105 WS-2）。
- 同步修复 `README.md`、`docs/README.en.md` 与 `eval/README.md` 断链、命令表与目录结构漂移（#105 WS-5）。

### Fixed
- 修复 PR #107 检出的 6 项边界缺陷：① `sources.js` `discoverPacks()` `.disabled` 前置短路与 `tolerant` 容错模式（坏包/禁用高版本包不再连坐 `doctor`/`pack list`/`list workflows`/`run start`）；② `pack install --force` 同路径/父子嵌套自删防护；③ `build-skill-bundle.js` 纳入根 `package.json` 修复发行包 `engineVersion()` 回退；④ `doctor` symlink/junction 任务冲突检出、`staleRuns` 与 `corruptedRuns` 口径拆分与 `gc.scanTmpRuns` `activeIndexDirs` 保护；⑤ `output-schema.js` `validator` 单段 `.js` 校验、`flow.js` warnings 输出 `stderr` `[校验提示]`、`link-ddo-pack.js` 卸载软链归属校验与插件只读守卫补强；⑥ `spec`/`plan` `validate.js` 围栏与行内反引号剥离防误报。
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
