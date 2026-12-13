### 采集 Profile：`repo-release`（代码仓库 / 大版本变更 / 特性亮点）
- **采集动作**：阅读目标仓库的 `CHANGELOG.md`、`README.md`、目标特性目录源码、`git log` / `git diff --stat` 与测试结果。
- **结构化要点**：
  - 每条功能亮点、架构边界与限制均标 `evidenceType: "verified_local"`，并在 `sourceRef` 写入精确文件路径或 commit 锚点；
  - 将架构图或运行截图复制到 `<runDir>/assets/` 并登记到 `visualAssets[]`；
  - 如实记录适用前提与已知限制，避免把实验性能力写成全量生产就绪。
