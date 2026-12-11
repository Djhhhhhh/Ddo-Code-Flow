# 测试设计与用例方案（Test Design）

> 定位：负责结合测试范围与环境能力探测，确定启用层级并产出结构化可落地的 `test-design.md` 经人工确认；不负责执行测试或修改业务源码。

<!-- @phase:01 -->
## 相位 01：决策测试层级并编写 `test-design.md`

1. **能力探测与层级决策**：
   - 对照注入的 `capabilities` 与 `unitMode`（默认 `parallel`，**不要弹窗询问串行还是并行**）；
   - 若启用 `e2e`，先结合 `deps check --task test-e2e` 与宿主内置浏览器/MCP 能力判断：无自动化能力时在 `## 测试层级决策` 中明确标注 `e2e` 降级为「人工验证指南」或「跳过」及原因。
2. **编写结构化可落地 `<runDir>/test-design.md`**：
   - `## 测试层级决策`（必填）：表格列 `层级 | 启用状态 | 执行方式 / 理由`；
   - `## 测试用例设计`（必填）：按启用层级分节输出表格（`ID | 场景与前置/输入 | 预期断言 | 执行入口 / 目标文件`），杜绝空泛描述；
   - 文档只保留纯净终版，不写 `revision` 或确认菜单。
3. **校验与推进**：执行 `validate`，通过后执行 `next` 进入 `02:human` 确认门（本阶段为整个 `test` 链唯一人工确认门）。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：测试方案确认门（`test` 链唯一人工确认门）

1. 先运行 `gate present --state <statePath>` 获取结构化门选项，在对话中展示各测试层级决策、`unitMode` 与核心用例清单摘要。
2. 等待用户明确选择后按选项处理：
   - **同意**：执行 `next --state <statePath> --decision 同意` 放行后续测试执行阶段；
   - **修改**：先跑 `gate interact --state <statePath> --option 修改 --note "<调整要点>"`，覆盖更新纯净终版 `test-design.md`，跑 `validate` 后重新 `gate present`；
   - **提问**：只读答疑，不修改文档与状态，记录 `gate interact` 后重新 `gate present`。
<!-- /phase:02 -->
