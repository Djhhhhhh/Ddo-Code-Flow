# Ddo-Code-Flow Plugins

本目录承载 Ddo-Code-Flow 的宿主观测插件层。所有插件严格遵守以下架构边界：

1. **零第三方运行时依赖**：`plugins/core/` 与各宿主适配器运行时仅使用 Node.js 内建模块（与宿主提供的 API，如 `vscode`）。
2. **单向只读边界**：只有内核 `tools/cli.js` 可写 `.state.json`、`.usage.jsonl` 与 `~/.ddo/index.json`；插件层只做只读发现、展示与搜索，严禁写入任何状态文件。
3. **单向依赖方向**：插件读取内核产出的状态契约；`SKILL.md` 与核心引擎绝不反向引用 `plugins/`。
4. **单源复用（Single Source of Truth）**：
   - `plugins/core/` 是全部共享数据面逻辑（`runDiscovery.js`、`stateView.js`、`artifactView.js`、`historySearch.js`、`index.js`）的唯一真相源；
   - `plugins/vscode/src/_core/` 由 `node tools/scripts/sync-plugin-core.js` 单向生成，严禁手工编辑；CI 通过 `node tools/scripts/sync-plugin-core.js --check` 拦截漂移；
   - `.vsix` 编译产物不入 Git 仓库（已在 `.gitignore` 忽略），按需通过 `vsce package` 本地生成或由 Release 流水线构建。

## 目录结构

- `plugins/core/`：跨宿主共享只读数据面（三源发现、状态视图模型、产物浏览器、历史索引检索）
- `plugins/vscode/`：VS Code 扩展适配器（TreeView + Webview + 历史查询）
