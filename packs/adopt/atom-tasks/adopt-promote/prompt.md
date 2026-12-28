# 接管实践转正决策门（Adopt Promote）

> 定位：负责在接管实践全部动态阶段完成后汇总本次体验与 `<runDir>/draft-pack/` 清单，在人工确认门等待用户决定转正持久化（`pack install` 物理拷贝至 `~/.ddo/packs/<name>/`）或放弃收口（不安装 Pack，临时模式随 `run finish` 自动清空 tmp）；不修改外部目标，不擅自安装或删除 Pack。

---

<!-- @phase:01 -->
<!-- @interact:required -->
## 相位 01：done 前转正决策门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项，并在对话中简洁汇总：
   - 本次动态接管各阶段的实践结果与关键产出；
   - `<runDir>/draft-pack/` 当前包含的 `pack.json`、工作流与自定义原子任务清单（确认与 `<runDir>/sandbox/` 隔离）；
   - 当前运行存储模式（`ephemeral: true` 放弃后将随 `run finish` 自动清空 `~/.ddo/tmp/`；非临时模式放弃后将按普通 run 正常归档保留 `.ddo/runs/`，均不新增 `~/.ddo/packs/`）。
2. 等待用户明确选择后严格按选项执行：
   - **转正并收口**：
     1. 先执行安装命令将草稿包持久化至 `~/.ddo/packs/<name>/`（引擎在源位于 `~/.ddo/tmp/` 时亦会自动强制物理拷贝防死链）：
        ```bash
        node "<skillRoot>/tools/cli.js" pack install "<runDir>/draft-pack" --copy
        ```
     2. 确认安装成功后，依次关闭确认门并收口：
        ```bash
        node "<skillRoot>/tools/cli.js" next --state "<statePath>" --decision 转正并收口
        node "<skillRoot>/tools/cli.js" run finish --state "<statePath>" --status done
        ```
   - **放弃并清理**：不执行 `pack install`，直接推进并收口：
     ```bash
     node "<skillRoot>/tools/cli.js" next --state "<statePath>" --decision 放弃并清理
     node "<skillRoot>/tools/cli.js" run finish --state "<statePath>" --status done
     ```
   - **提问**：只读答疑，记录 `gate interact --state <statePath> --option 提问` 后重新 `gate present`；
   - **回滚重拆**：执行 `rollback --state <statePath> --stage adopt-analyze`（引擎自动卸载全部动态阶段并归档产物至 `_del/`，回到 `adopt-analyze:01`）。
<!-- /phase:01 -->
