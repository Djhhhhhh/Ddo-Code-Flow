# 外部目标只读探测与草稿拆分（Adopt Analyze）

> 定位：负责以 100% 只读方式探测外部接管目标，在 `<runDir>/draft-pack/` 生成可复用的草稿工作流与自定义原子任务，并在人工确认通过后通过 `stage splice` 缝合进主流程；不修改外部目标或 `skillRoot`，不直接执行业务实践步骤，不在 `draft-pack` 内写入 `.venv`/`node_modules` 等运行依赖。

---

<!-- @phase:01 -->
## 相位 01：只读探测并生成 `adopt-analysis.md` 与 `<runDir>/draft-pack/`

1. **只读探测外部目标**：结合用户目标描述与 `adopt-analyze.targetType`（`skill` / `project` / `sop`），以 100% 只读方式阅读外部目标入口文档（如 `SKILL.md`、`README.md`、目录结构、核心脚本或 SOP 文档），识别其输入输出、外部依赖、高成本风险点与必经阶段。严禁写入或修改外部目标目录及 `skillRoot`。
2. **设计合理拆分粒度**：
   - 将目标实践过程拆分为 2~6 个职责清晰的顺序或并行阶段，按需在关键产出或高成本执行前加入 `human` 确认门；
   - **优先复用内置核心原子任务**（如收尾报告复用 `reporting`、代码审查复用 `review`），避免在草稿包中重复造轮子；
   - 自定义草稿任务名必须加领域前缀且绝不与内置、用户或已安装 Pack 任务重名。
3. **落盘草稿 Pack（`<runDir>/draft-pack/`）**：
   - `<runDir>/draft-pack/pack.json`：包含合法 `name`、`version`、`description`、`minEngineVersion`、`workflowsDir: "workflows"`、`tasksDir: "atom-tasks"`；
   - `<runDir>/draft-pack/workflows/<name>.json`：声明合法无环 `stages`（可混合引用草稿自定义任务与内置核心任务）；
   - `<runDir>/draft-pack/atom-tasks/<task>/`：每个自定义任务包含合规的 `config.json`（含 `category: "optional"` 与 `positioning`）与 `prompt.md`（明确外部目标只读，任何 `.venv`/`node_modules`/临时脚本均隔离在 `<runDir>/sandbox/`）；
   - 严禁在 `<runDir>/draft-pack/` 内放入 `.venv`、`venv`、`node_modules`、`__pycache__` 或指向外部的软链接。
4. **落盘分析文档**：编写纯净终版 `<runDir>/adopt-analysis.md`（满足下方 Output Contract）。
5. **校验与推进**：执行 `validate --state <statePath> --task adopt-analyze --phase 01`，通过后执行 `next --state <statePath>` 进入 `02:human` 确认门。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：人工确认拆分清单并缝合主流程

1. 先运行 `gate present --state <statePath>` 获取结构化门选项，并在对话中清晰呈现：
   - 外部目标探测结论与只读/沙盒隔离边界；
   - `<runDir>/draft-pack/` 的阶段拓扑、自定义任务清单与复用的内置核心任务；
   - 告知用户同意后将把上述阶段直接缝合进当前主流程推进。
2. 等待用户明确选择后严格按选项执行：
   - **同意**：
     1. 先执行动态缝合命令将草稿阶段缝合进主流程（不可颠倒顺序）：
        ```bash
        node "<skillRoot>/tools/cli.js" stage splice --state "<statePath>" --after adopt-analyze --before adopt-promote --from "<runDir>/draft-pack"
        ```
     2. 确认返回 `spliced: true` 后，立即执行推进激活首个动态实践阶段：
        ```bash
        node "<skillRoot>/tools/cli.js" next --state "<statePath>" --decision 同意
        ```
   - **调整拆分**：先执行 `gate interact --state <statePath> --option 调整拆分 --note "<调整要点>"`，按用户反馈更新 `<runDir>/adopt-analysis.md` 与 `<runDir>/draft-pack/`，执行 `validate --state <statePath> --task adopt-analyze --phase 02`（草稿包结构与冲突将在「同意」后的 `stage splice` 再次由引擎硬校验；如需触发完整的 `01` 校验钩子可先回滚重做）后重新 `gate present` 送审；
   - **提问**：只读答疑，不修改文档与草稿包，记录 `gate interact` 后重新 `gate present`；
   - **驳回**：执行 `rollback --state <statePath> --stage adopt-analyze` 回滚重做。
<!-- /phase:02 -->
