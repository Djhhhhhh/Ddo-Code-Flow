# model-quick-eval — 模型能力快速评测编排器

输入一个 `model_id` + 题单（任意 1–n 题、形态自由）+ 两个 session ID，自动跑 A/B 双分支（纯 prompt vs prompt + Ddo-Code-Flow auto 模式），
提取结果层 / 过程层 / 成本层数据，输出对比卡片与汇总报告。混合形态（BQ-1 决议 c）：编排在本地，引擎只提供通用 `gate auto` 能力。
题组策略由使用者经 profile 预设（`--profile`/`--tasks`）自行定义，编排器不对数量/顺序/形态做硬校验。

## 数据流

```
profile 装配 ─→ 题库取题 ─→ 双臂沙箱 ─→ headless 执行 ─→ 三层采集 ─→ 报告渲染 ─→ 发布
 (src/profile)   (bank/)    (src/sandbox)  (src/driver     (src/collect)   (src/report)   (.ddo/eval/reports/<轮次>)
                                            + src/policy)
```

## 目录语义

| 目录 | 语义 | 提交 |
|---|---|---|
| `cli.js` | 唯一入口（`run` / `report` / `clean`），preflight 硬校验 | ✅ |
| `src/` | 代码，按流水线阶段：`profile`（装配，维度/题单）→ `sandbox`（沙箱）→ `policy`（对等澄清策略）→ `driver`（双臂驱动）→ `collect/`（trajectory·process·token·result 四采集器）→ `report/`（`render.js` 核心集渲染 + 声明单源；`forms.js` 平台形式注册表与 F1–F3 渲染器；`templates/` 仅核心集模板——平台模板随 `eval/bench/ddo-pack/atom-tasks/report-<form>/templates/`） | ✅ |
| `ddo-pack/` | 评测与自媒体工作流包（迁出根内置源）：`workflows/model-quick-eval.json` + `atom-tasks/{eval-prepare,eval-run,report-*}`，经 `scripts/link-ddo-pack.js` 或 `pack install` 挂载 | ✅ |
| `bank/` | 题库（输入资产）：`core/` 冻结核心集。每题（`q_<slug>/`，目录名 = 题名）= `qpack.json`（唯一机器契约：title/form/track/changeWhitelist/meta）+ `prompt.md`（唯一题面）+ `clarify.json`（同源澄清清单）+ `fixture/`（code 题被测基线，进沙箱）+ `acceptance/`（**不进沙箱**的隐藏验收：`CHECKS.md` 计分总纲；code 题另有 `verify.js`，页面题另有 `probe.js` + `testdata/` 黄金样例与可选 `stub.js` dry-run 桩） | ✅ |
| `docs/` | 人读规则：`rubric.md`（判定口径）、`prompt-rules.md`（出题层修正规则）、`model-quick-eval.subflow`（流水线机器可读声明） | ✅ |
| `tests/` | bench 单测 | ✅ |
| `.ddo/eval/runs/<轮次Id>/` | 运行产物（仓库级 `.ddo/` 下，不落 bench 源码树）：沙箱、stream 轨迹、`metrics/*.json`、`round.json`（清理：`cli.js clean --run <id>`） | ❌ 不提交 |
| `.ddo/eval/reports/<轮次Id>/` | 对外发布物：卡片集、汇总页、平台物料（含 PNG） | ❌ 不提交 |
| `node_modules/` | playwright devDependency 安装产物 | ❌ 不提交 |

## 常用命令

```bash
# 真实轮（需 cc-switch 日志库可读 + 两个真实 session ID）
node eval/bench/cli.js run --model <model_id> --tasks q_threejs-orbit-scene,q_regression-trap \
  --baseline-sid <sid-b> --ddo-sid <sid-d>

# 单臂轮（仅 baseline：不运行 ddo 臂、不要求 ddo sid；hybrid 题评测后自动 agent 复核 + finalize 结算）
node eval/bench/cli.js run --tasks q_threejs-instruction-factory --arms baseline \
  --baseline-sid <sid-b> --arm-timeout 60
# hybrid 复核兜底重入（复核会话失败后免重评测）
node eval/bench/cli.js review --round <轮次Id>

# 链路自验（stub 会话 + 黄金样例页，token 为模拟值）
node eval/bench/cli.js run --model test-model --tasks … --baseline-sid s1 --ddo-sid s2 --dry-run

# 运行装配（issue #94 后收缩）：维度 / 题单（--profile 不再承载报告形式——run 恒产 card+summary）
#   --profile <profile.json>，缺省全维度

# 平台物料渲染（report-* 原子任务的唯一渲染入口；契约见 docs/report-contract.md）
node eval/bench/cli.js report --form <sheet|wechat|xiaohongshu> --round <轮次Id>

# 探针自检（reference 应 33/33，flawed 部分失败）
node bank/core/q_threejs-orbit-scene/acceptance/probe.js \
  bank/core/q_threejs-orbit-scene/acceptance/testdata/reference/index.html /tmp/probe-out

# 单测 / 清理轮次
npm test            # eval/bench 下
node eval/bench/cli.js clean --run <轮次Id>
```

## 触发契约（硬校验唯一事实源 = 编排器）

以下硬校验在编排器启动时执行（`cli.js` `preflight` + `src/profile.js` `assembleProfile`），
**以代码为唯一事实源**，本节仅转述；preflight 变更时以代码为准同步本节。剧本层
（`eval/bench/ddo-pack/atom-tasks/eval-prepare`）只保留问询期防呆（双臂时双 sid 不等、非 dry_run 无占位 ID），
其余规则引用本节、不在剧本层复制：

| 校验 | 执行点 | 失败行为 |
|---|---|---|
| `--baseline-sid` 必填；双臂另要求 `--ddo-sid` 且不相等（token 会混合，A/B 控变量硬约束）；`--arms` 合法（baseline 或 baseline,ddo；仅 ddo 拒绝） | preflight / parseArms | exit 1 / 2 |
| 题包须存在于 `bank/core/` | preflight | exit 1 |
| page 题题面 three@版本 = 平台锁 `THREE_LOCK`（唯一声明源 `cli.js`） | preflight | exit 1 |
| 非 dry_run 且 cost 维度：cc-switch 日志库可读 | preflight | exit 1 |
| 题单非空；`profile.tasks` 与 `--tasks` 一致 | assembleProfile | exit 2 |
| `report --form` 须属于形式注册表（单一声明源 `src/report/forms.js` `FORMS`：draft/sheet/wechat/xiaohongshu） | report 子命令 | exit 2 |
| `report --round` 轮次须存在（round.json）；双臂轮次含 hybrid 题拒绝（单臂轮次放行 draft/wechat） | report 子命令 | exit 1 |
| `review --round` 轮次须存在且含 hybrid 题；dry-run 轮次不执行 agent 复核 | review 子命令 | exit 1 |

> `--profile` 的 `reports` 键已随语义收缩移除（旧 profile 文件含该键：静默忽略）；
> 报告形式装配改经 run start 的 `eval-prepare.reports` 旋钮（见下节）。

题组数量 / 顺序 / 形态**不做硬校验**（issue #92 DEC-9 自由化）：单题、任意组合开箱即用。
评测时长经 `--arm-timeout`（分钟，缺省 30）配置；执行进度双通道 = stderr 人话
（`[轮次开始]`/`[心跳]`/`[预警]`/`[轮次结束]`）+ `<roundDir>/progress.jsonl` 事件流。

## 用 Ddo-Code-Flow 工作流触发（推荐入口）

评测可以作为一个受管理的 run 直接触发（状态、人工确认门、reporting 收口归档全走引擎）。
所需预设已独立收口为评测包：`eval/bench/ddo-pack/workflows/model-quick-eval.json`（v1.2.0）+ `eval/bench/ddo-pack/atom-tasks/{eval-prepare,eval-run,report-align,report-draft,report-sheet,report-wechat,report-xiaohongshu}`，不再混入核心通用内置源。

```bash
# 1. 一键安装为 Workflow Pack（推荐，天然复用内置 reporting 任务，详见 docs/WORKFLOW-PACK-SPEC.md）：
node tools/cli.js pack install eval/bench/ddo-pack
# （或使用轻量软链脚本：node eval/bench/scripts/link-ddo-pack.js install；注意：请勿对同一个 Pack 混用 link-ddo-pack.js 与 pack install，否则会在 ~/.ddo/ 触发同名冲突拦截）

# 2. 启动评测工作流（注册后 guide / list workflows 自动可见）：
node tools/cli.js run start \
  --title "评测 <model_id>" \
  --workflow model-quick-eval \
  --config eval-prepare.model='"<model_id>"' \
  --config eval-prepare.reports='["wechat"]'   # 可选：装配平台报告任务（缺省 [] 全裁剪）

# 卸载注册：
node tools/cli.js pack remove ddo-eval-pack
```

链路：`eval-prepare`（问询收集 model / 双 sid / 题单；`reports` 装配旋钮只回显 → `eval-config.json`）
→ `eval-run:01`（自动执行本编排器，恒产核心集 card+summary → `eval-result.json`）
→ `eval-run:02`（确认门送审报告）
→ `report-*`（按 `eval-prepare.reports` 装配时裁剪；执行 `cli.js report` 渲染平台物料并留痕送审）
→ `reporting`（收口归档）。装配发生在 run start（引擎 when 裁剪，零引擎改动）。

> 注：`~/.claude/skills/Ddo-Code-Flow` 是仓库快照（软链到 `~/.cc-switch/skills/`）。
> 快照同步包含新任务后，可省略 `--tasks-dir`/`--workflows-dir` 直接 `--workflow model-quick-eval`。

## 判定总纲（详见 docs/rubric.md）

结果层不做加权总分；过程层只呈现「有/无 + 数字 + 负面计数」；增益按题呈现；负增益/无差异如实写入；
不合成单一性价比分数。一切报告形式固定携带小样本声明 + 诚实边界 + token 口径声明。
# 高复杂度页面题：指令工厂

用 `--tasks q_threejs-instruction-factory` 单独选题。双臂：两臂同题、同冻结澄清，先固定实际模型、参数、权限、镜像与预算，再比较纯 Prompt 与同模型加 DDO；单臂（`--arms baseline`）：仅 baseline 直跑，评测后编排器自动起 2 次独立 agent 复核会话（按题包既有证据契约写 manual/visual review，身份如实标注）并 `finalize` 结算。不同模型横评固定执行臂。仓库默认题单不变。

此题有独立的自动和人工取证流程，见 [题包检查与复核操作](bank/core/q_threejs-instruction-factory/acceptance/CHECKS.md)。在 `eval/bench` 用 lockfile 安装 Playwright 和对应 Chromium，预先配置 `BENCH_THREE_R160_FILE`。`--dry-run` 是试桩流程，既不是参考作品也不是模型成绩。完整规格用题包 `finalize.js` 汇总（单臂轮次由 `run` 自动执行；`review --round` 可兜底重入）；双臂轮次平台渲染不支持混合题，单臂轮次支持 draft/wechat（消费复核结算读数）。

