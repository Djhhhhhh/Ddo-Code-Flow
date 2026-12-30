# Changelog

按版本记录用户与维护者可感知的重要能力、破坏性变更与关键修复（仅记版本级要点，实现细节见 Git 历史与 PR）。格式遵循 [Semantic Versioning](https://semver.org/spec/v2.0.0.html)。

## [2.3.1] - 2026-12-31

- **新增**：支持外部项目 / 外部 Skill / 外部 SOP 快速接管机制——核心引擎新增主流程动态 DAG 缝合命令 `stage splice`、运行级加性任务源 `dirs.overlayTasksDir`（支持 `--overlay-tasks-dir` 与工作流声明式预绑定，全链路透传且保持全源同名 fail-fast）、`rollback` 命中注入锚点自动卸载 `unspliceStages`（守恒 `I-E3` 并新增 `stages-spliced`/`stages-unspliced` 审计事件）以及 `pack install` 临时目录源强制物理拷贝防死链（`forcedCopy: true`）；同步在孵化层新增 `packs/adopt/` 标准 Workflow Pack（`adopt` 引导流 + `adopt-analyze` + `adopt-promote`），维持内置 4 工作流 + 14 核心任务基线不变。
- **新增**：内置 `research` 原子任务新增额外独立可预览交互式图解 HTML 产物能力（Antigravity 宿主遵循 `generative_ui` 写入会话 Artifact 目录并在 `research:02` 审阅门提供 `file:///` 预览链接；非 Antigravity 宿主落盘至 `<runDir>/research-visual.html`），完整内置 8 项图解硬约束与「补充调研」同步更新闭环，并新增双宿主兼容的分层校验钩子（`atom-tasks/research/validate.js`）。
- **修复**：加固 `research` 交互式图解 HTML 的独立浏览器明暗主题兜底契约（`atom-tasks/research/prompt.md`、`config.json` 与 `validate.js`）——明确禁止裸用无兜底语义 CSS 变量，独立落盘须内嵌 `:root` + `@media (prefers-color-scheme: dark)` 高对比度变量定义，Antigravity Artifact 须提供 `var(--token, fallback)` 或无宿主检测动态兜底，并在 `validate.js` 中对未定义裸语义 CSS 变量输出非阻断校验提示，防止脱离宿主在浏览器中直接打开时退化为纯白背景且 SVG/文字不可见。

## [2.3.0] - 2026-12-12

- **破坏性变更**：内置工作流收口为 4 条正交预设（`basic`、`general`、`test`、`delivery`），内置原子任务精简重构为 14 个 GA 核心任务；实验孵化能力迁入 `packs/`（如 `packs/tasking/`）。
- **新增**：引擎原生 worktree 生命周期（`run start --worktree` / `run finish --cleanup-worktree`）、Workflow Pack 扩展生态（`pack` 命令与规范）、环境诊断与回收（`doctor` / `gc`）及用户级启动与任务偏好配置。
- **变更**：`tools/cli.js` 按域拆分模块化并解除循环依赖；观测插件收口为 `plugins/core` 单源复用 + `plugins/vscode` 适配器；`eval/bench` 评测工作流独立为可挂载 Pack 并沙箱隔离。
- **变更**：仓库根目录精简——`CHANGELOG.md` 迁入 `docs/CHANGELOG.md` 并改用扁平版本要点格式；重构精简 `README.md` / `docs/README.en.md` 与 `docs/index.html`（Three.js 3D DAG 背景与移动端 `100svh` 原生交互体验）并更新 `docs/architecture.png`。
- **修复**：加固跨平台（macOS / Windows）文件锁、原子写入、严格态写入白名单、Pack 容错发现与发行包构建边界问题，补充双平台 CI 与 `.gitattributes` LF 锁定。

## [2.2.1] - 2026-12-04

- **新增**：支持本地源发现（`~/.ddo/{workflows,atom-tasks}`）与同名冲突 fail-fast 守卫；`eval/bench` 支持单臂评测与多平台报告能力。
- **变更**：清理 Git 历史中的 `.ddo/` 过程产物并收紧 `.gitignore`。

## [2.2.0] - 2026-11-15

- **新增**：`.state.json` schema v2 规范化（A~F 分区、`.usage.jsonl` 追加日志与 `DDO_STATE_STRICT=1` 严格态写入守卫）及 `gate auto` 策略驱动自动确认门。
- **新增**：VS Code 只读流水观测插件（三源聚合数据面与历史查询）、交互降级支持及介绍页移动端适配。

## [2.1.0] - 2026-10-31

- **新增**：嵌套子流程（`subflow start/close`）、交互式审核门闭环（`gate present/interact`）、依赖检查（`deps check`）、内置 `test` 分层测试工作流与多仓库 worktree 隔离。
- **变更**：轻量化 `SKILL.md` 并建立 `SKILL.md` 与 CLI 命令面一致性测试。

## [2.0.3] - 2026-09-30

- **新增**：`guide` 统一启动检查、`run finish` 纯 Node ZIP 历史归档（`~/.ddo/history/`）及 `--ephemeral` 临时运行模式。

## [2.0.0] - 2026-09-24

- **新增**：Ddo-Code-Flow v2 确定性执行内核（`tools/cli.js`），支持 DAG 阶段编排、原子任务渐进式组装（`exec`）、输出契约校验（`validate`）与阶段回滚（`rollback`）。
