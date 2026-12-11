# 端到端浏览器验证（Test E2E）

> 定位：负责在真实浏览器或人工引导下验证端到端交互路径并产出 `e2e-test-report.md`；严禁私改业务源码，测完必须停止临时 dev server。

## 执行步骤

1. **选择浏览器执行器（多形态兼容）**：
   - 优先使用自动化执行器，以下三者任一可用均视为具备自动化能力：
     1. 本地浏览器自动化 CLI（Playwright / Cypress / Puppeteer，可通过 `deps check --task test-e2e` 探测）；
     2. **宿主内置浏览器能力**（如 Antigravity browser subagent）；
     3. **已连接的浏览器 MCP**（如 Chrome DevTools / Playwright MCP）。
   - 仅当三者均不可用时，降级输出可一步步照做的人工验证指南（状态记为 `MANUAL_PENDING`）。
2. **执行验证与环境清理**：
   - 在生效 `workdir` 内按 `test-design.md`（或回退 `test-scope.md` / `plan.md`）验证关键用户交互链路；
   - **严禁私自修改业务源码**；
   - 若本阶段临时启动了 dev server / preview server，**测试结束后必须立即停止进程**，避免端口残留。
3. **落盘 `<runDir>/e2e-test-report.md`**：
   - **形态 A（自动化）**：`## E2E 场景与结果` 列 `ID | 端到端场景 | 状态 | 证据 / 备注`，`## 结论` 记 `PASS` / `FAIL` 并确认 dev server 已停；
   - **形态 B（人工降级）**：`## E2E 场景与结果` 列 `ID | 操作步骤 | 预期结果 | 人工核验`（`[ ] 待核验`），`## 结论` 记 `MANUAL_PENDING`。
4. **校验与推进**：执行 `validate`，通过后执行 `next`。
