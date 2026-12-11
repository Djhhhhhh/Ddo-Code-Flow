# 工程详细技术方案（Plan）

> 定位：负责在方向明确后，结合本地仓库真实代码输出可直接指导开发与 Tech Review 的高密度工程技术方案并经人类确认门定稿；不承担探索性调研（归 `research`），不写具体业务代码，不编造未做过的方案对比。

<!-- @phase:01 -->
## 相位 01：编写高密度工程技术方案 `plan.md`

1. **先读真实代码再设计**：在生效 `workdir` 内核对涉及的源码、接口、数据结构、错误处理与测试结构；绝不凭记忆编造文件路径、符号名或现有行为。
2. **遵循注入的 `Scenario Profile` 编写 `<runDir>/plan.md`**：
   - 必须具备 4 个一级工程大骨架（H2）：`## 一、背景与设计目标`、`## 二、整体架构与核心流程`、`## 三、详细设计`、`## 四、文件变更与验证锚点`；
   - 子节严格按当前 Profile（`feature` / `bugfix` / `refactor` 或自定义模板）适用性展开，**不适用直接省略**，绝不为凑版面填废话；
   - 涉及接口新增或变更时，完整落实 `feature` Profile 的高权重接口标准（路由/鉴权/业务码约定、6 列请求表、4 列响应表、完整 `http`/`json` 示例）；
   - 所有正式图使用 Mermaid，不编写业务实现代码，不虚构未做过的方案对比。
3. **可选分册约定**：
   - 默认单文件 `plan.md` 即可，无强制字数门槛；
   - 仅当方案过长影响阅读时，可自愿拆分子文档至 `<runDir>/plans/NN-<语义名>.md` 并在 `plan.md` 中用 Markdown 链接或表格引用；已废弃旧分册在表格行标 `stale`。
4. **纯净终版与校验推进**：不写 `revision`、不写 `## 修订摘要` / `## 确认记录` / 确认菜单模板。写完后执行 `validate`（注意 `stderr` 可能出现的 `[校验提示]` warning），通过后执行 `next` 进入 `02:human` 确认门。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：技术方案人工确认门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项，在对话中向用户提炼核心架构决策、关键接口/数据变更与文件变更摘要。
2. 等待用户明确选择后按选项执行：
   - **同意**：方案定稿，执行 `next --state <statePath> --decision 同意` 放行下一阶段；
   - **修改**：先跑 `gate interact --state <statePath> --option 修改 --note "<修改要点>"`，将修订结果直接覆盖更新 `<runDir>/plan.md`（及自愿分册）为纯净终版（在对话中汇报本次改动摘要，不写文档内修订史），跑 `validate` 后重新 `gate present`；
   - **提问**：只读答疑，不修改方案与状态，记录 `gate interact` 后重新 `gate present`；
   - **驳回**：执行 `rollback --state <statePath> --stage plan` 回滚重做。
<!-- /phase:02 -->
