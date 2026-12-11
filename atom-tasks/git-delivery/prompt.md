# Git 推送、PR/MR 交付与 Worktree 收尾（Git Delivery）

> 定位：负责对单仓库或多仓库执行干净提交校验、`git push`、按仓库自有模板创建 PR/MR 及确认后的可选 worktree 清理，并记录 `delivery-info.md`；不负责业务逻辑修改、不负责代码评审，严禁提交 `.ddo/` 运行产物入库。

<!-- @phase:01 -->
## 相位 01：安全推送、创建 PR/MR 并落盘 `delivery-info.md`

1. **严禁 `.ddo/` 污染入库**：
   - 执行推送前，必须在每个目标仓库检查 `git status --porcelain` 与待推送提交（`git diff --name-only <base>..HEAD`）；
   - 若暂存区或待提交列表包含任何 `.ddo/` 路径，立即中止并从暂存区移除（`git reset HEAD -- .ddo`），**绝不把 `.ddo/` 提交进业务仓库**。
2. **区分单仓库与多仓库（`state.git.multiRepo`）逐仓处理**：
   - **单仓库模式**：直接操作生效 `workdir`；
   - **多仓库模式**：逐仓库核查是否有真实新增提交——**无改动的仓库标 `skipped`，不产生空 PR**；若某仓库推送或建 PR 失败，保留已成功仓库的记录，后续可单仓重试而不重复创建已成功 PR。
3. **按 6 个旋钮执行推送与创建 PR/MR**：
   - **推送**：若 `pushCommand` 非空则按模板执行；否则默认 `git push -u origin <branch>`；
   - **创建 PR/MR**（仅 `mode === "pr"` 时执行；`mode === "push-only"` 跳过建 PR）：
     - **优先尊重目标仓库自有模板**：若上方探测到 `.github/pull_request_template.md` / `.gitlab/merge_request_templates/*` / 仓库约定，**严格按仓库模板字段填写 PR 正文**，仅从 `execution-report.md` 提取真实事实填入对应栏目；无仓库模板时回退简洁 3 段式（变更背景 / 核心改动 / 验证结果）；
     - 若 `prCommand` 非空则按模板执行；否则优先用 `gh pr create --base <baseBranch>`（`draft: true` 时附加 `--draft`），无法使用 CLI 时给出预填链接与正文；
     - 若关联 GitHub Issue，在正文写 `Refs #<N>` 或 `Closes #<N>` 即可自动关联。
4. **落盘 `<runDir>/delivery-info.md`** 并执行 `validate` 与 `next` 进入 `02:human`（**此时绝不提前清理 worktree**）。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：交付确认与收尾门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项，在对话中逐仓库展示推送结果、PR/MR 链接与是否启用 `cleanupWorktree`。
2. 等待用户明确选择后处理：
   - **已完成**：
     - 更新 `delivery-info.md` 的 `## 收尾状态`（记录人工确认已完成）；
     - 执行 `next --state <statePath> --decision 已完成`；
     - 若 `cleanupWorktree === true`（且当前 run 使用了隔离 worktree），提醒或随 `run finish --state <statePath> --status done --cleanup-worktree` 调用引擎 `tools/lib/worktree.js` 的 `cleanupWorktree()` 安全移除隔离 worktree（保留本地分支，不删未合并或远程分支）；
   - **未完成**：先跑 `gate interact --state <statePath> --option 未完成 --note "<说明>"`，按用户要求单仓重试或补充处理并更新 `delivery-info.md`，重新 `gate present`。
<!-- /phase:02 -->
