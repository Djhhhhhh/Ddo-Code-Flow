# Workflow Pack 生态规范（WORKFLOW-PACK-SPEC）

Workflow Pack 是 Ddo-Code-Flow 用于分发领域特定工作流与原子任务（如评测体系、团队交付流程、垂直领域流水线）的标准扩展包格式。核心通用引擎保持纯净，领域扩展按需挂载到 `~/.ddo/packs/<name>/`。

## 1. 目录结构

```text
my-workflow-pack/
├── pack.json                # 必填：Pack 清单契约
├── workflows/               # 可选（默认 workflowsDir）：预设 JSON
│   └── my-flow.json
└── atom-tasks/              # 可选（默认 tasksDir）：自定义原子任务
    └── my-task/
        ├── config.json
        └── prompt.md
```

## 2. `pack.json` 契约

```json
{
  "name": "ddo-eval-pack",
  "version": "1.0.0",
  "description": "模型快速评测与多平台报告工作流包",
  "minEngineVersion": "2.2.0",
  "workflowsDir": "workflows",
  "tasksDir": "atom-tasks"
}
```

| 字段 | 必填 | 类型 | 说明 |
|---|---|---|---|
| `name` | 是 | string | Pack 唯一标识（`^[A-Za-z0-9][A-Za-z0-9._-]*$`） |
| `version` | 是 | string | 语义化版本号 |
| `description` | 否 | string | Pack 一句话说明 |
| `minEngineVersion` | 否 | string | 最低兼容引擎版本（如 `"2.2.0"`），低于要求时拒绝安装/加载 |
| `workflowsDir` | 否 | string | 预设目录（相对 Pack 根路径，禁路径穿越，默认 `"workflows"`） |
| `tasksDir` | 否 | string | 原子任务目录（相对 Pack 根路径，禁路径穿越，默认 `"atom-tasks"`） |
| `disabled` | 否 | boolean | 为 `true` 时在发现层自动跳过（等价于在 Pack 根目录放置 `.disabled` 文件） |

## 3. 发现顺序与冲突红线（Fail-Fast）

在未显式传入 `--workflows-dir` / `--tasks-dir` 时，引擎按统一多源模型发现资产：

1. **builtin**：仓库内置 `workflows/` 与 `atom-tasks/`
2. **user**：`$DDO_HOME/workflows/` 与 `$DDO_HOME/atom-tasks/`（既有用户零迁移完全兼容）
3. **packs**：`$DDO_HOME/packs/*/pack.json`（按目录名排序，跳过禁用项）

**严格规则**：
- **同名冲突即刻失败（fail-fast）**：`builtin ↔ user`、`builtin ↔ pack`、`user ↔ pack`、`packA ↔ packB` 任意两源出现同名 workflow 或同名 atom-task，均明确报错并列出双方路径，绝不静默遮蔽。
- **自然复用内置任务**：Pack 内 workflow 可直接引用内置 `atom-tasks/` 中的任务（例如 `ddo-eval-pack` 的 `model-quick-eval` 直接在链尾复用内置 `reporting`），无需复制任务文件。
- **密闭通道保持不变**：显式传入 `--workflows-dir` 或 `--tasks-dir` 仍为单源密闭通道（主要用于单测和临时自定义预设）。

## 4. CLI 管理命令

```bash
# 安装本地 Pack（默认软链/junction，加 --copy 拷贝，加 --force 覆盖同名）
node tools/cli.js pack install eval/bench/ddo-pack

# 查看已安装 Pack 及其提供的预设与原子任务
node tools/cli.js pack list

# 卸载 Pack
node tools/cli.js pack remove ddo-eval-pack
```

## 5. 原子任务生命周期分级（`category`）

`atom-tasks/_schema/task-config.schema.json` 声明可选字段 `category`，用于在 `list tasks` 中区分任务角色：

| `category` | 含义 | 代表任务 |
|---|---|---|
| `core` | 通用核心工程积木（主干工作流阶段） | `requirement`, `spec`, `plan`, `coding`, `reporting`, `deliver-pr`, `test-*` |
| `hook` | 启动前置与收尾钩子 | `git-worktree`, `cleanup-worktree`, `closeout-worktree` |
| `optional` | 可选扩展任务 | `delivery-doc`, `issue-fetch`, `remote-gate` |
| `deprecated` | 已弃用（保留兼容，建议迁移至替代任务） | `create-pr`（由 `deliver-pr` 替代） |
