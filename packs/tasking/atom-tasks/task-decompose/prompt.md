# 垂直能力切片任务拆解（Task Decompose）

> 定位：负责针对大型多模块功能将 `plan.md` 拆解为锁定全局共享契约的垂直能力切片清单 `tasks.md`；不按文件个数机械切碎，不写业务源码，不拆多文件碎片。

<!-- @phase:01 -->
## 相位 01：生成单文件垂直能力切片清单 `tasks.md`

1. **先锁定全局共享契约**：在 `## 全局共享契约（跨切片不可破坏）` 中固化跨切片共用的接口签名、数据结构/Schema、公共错误码与共享常量路径，防止后续切片互相推翻约定。
2. **按垂直能力切片（Vertical Slice）划分**：
   - 每个 `### Slice N：<切片名称>` 必须是一个**可独立编译、可独立运行验证**的端到端能力闭环；
   - **禁止按固定文件数量（如 ≤5 文件）或按纯技术分层（Controller/Service/DAO）机械切碎**；
   - 每片写清：前置依赖（如有）、目标、涉及文件、独立验收标准（可执行的测试或验证命令）。
3. **单文件落盘**：写入 `<runDir>/tasks.md`（不建 `tasks/task-01.md` 多文件碎片），保持纯净终版。完成后执行 `validate` 与 `next` 进入 `02:human`。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：切片清单确认门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项，在对话中展示全局共享契约与各 Slice 划分摘要。
2. 等待用户明确选择后按选项处理：
   - **同意**：执行 `next --state <statePath> --decision 同意` 放行 `coding`；
   - **修改**：先跑 `gate interact --state <statePath> --option 修改 --note "<修改说明>"`，覆盖更新单文件 `tasks.md` 并跑 `validate`，再重新 `gate present`；
   - **提问**：只读答疑，不修改文档与状态，记录 `gate interact` 后重新 `gate present`。
<!-- /phase:02 -->
