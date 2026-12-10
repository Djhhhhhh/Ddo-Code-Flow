# 报告输入/产物契约（report-contract）

## `hybrid-v1` 页面题

核心 `card`、`summary` 只展示明确标注的自动子集或缺证状态，图按题目命名空间保存。

- **双臂轮次**（`round.arms` 缺省或含 `ddo`）：平台 `draft`、`sheet`、`wechat`、`xiaohongshu` 拒绝含混合题的轮次；不要忽略混合题后把平台输出当全量报告。请用 `bank/core/q_threejs-instruction-factory/acceptance/finalize.js <roundDir> <newOutputDir>` 做复核，再按所需媒介另做报告。传统题命令不变。
- **单臂轮次**（`round.arms = ["baseline"]`）：`run` 在核心集发布后自动执行 agent 复核（2 次独立会话）并调用 finalize 结算（产物见 §2 `<q>/review/`）；`draft` 与 `wechat` 放行渲染（消费 §5.2 的 hybrid 数据投影），`sheet`、`xiaohongshu` 维持拒绝。复核失败可 `cli.js review --round <轮次Id>` 兜底重入。

> 本文件是评测报告层输入与产物契约的**唯一事实源**（issue #94 DEC-7；#100 跟进定位重构）。报告任务
> （`eval/bench/ddo-pack/atom-tasks/report-align|draft|sheet|wechat|xiaohongshu`）与编排器文档一律**引用**本文件，不复制字段口径。
> 契约变更规则：输入字段或发布布局变更须先改本文件再改代码；与代码不一致时以本文件为准并修代码。
> 流程契约：平台物料渲染前必经 **report-align（对齐确认门）→ report-draft（审阅底稿门）**（工作流 dependOn 保证）。

## 1. 输入文件清单与字段口径

渲染输入全部来自轮次工作区（`<仓库根>/.ddo/eval/runs/<roundId>/`），与 ddo run 的 runDir 解耦：

| 输入 | 字段口径 |
|---|---|
| `runs/<roundId>/round.json` | `model`（展示标签，可空）/ `resolvedModel`（回执解析的真实模型，可空）/ `arms`（**缺省 = `["baseline","ddo"]` 双臂**；`["baseline"]` = 单臂——渲染列头、对照量与声明的臂模式依据）/ `questions[].qName`·`form`·`track`（旧轮次为 `trackHint`，兼容读取）/ `tasks[]`（题数来源）/ `dryRun` |
| `runs/<roundId>/report-brief.json` | 报告对齐稿（`brief` 子命令生成/人工修改）：`subject`（`model`=被测模型能力为主体，工作流=方法；`workflow`=工作流收益为主体）、`angle`/`audience`/`coreQuestion`/`tone`。渲染器消费定位文案；字段口径单源 = `src/report/brief.js` |
| `runs/<roundId>/<q>/metrics/result.json` | `baseline`·`ddo` 的 `ok/pass/total`（page 题达标率；`ok=false` 渲染「失败」）；`delta.结果层`（逐字保留）；`raw.<arm>.checks[]`（逐项探针：`id/pass/actual/expected`——draft 逐项表与分类小计来源）；`raw.<arm>.page`（交付页路径，GIF 录制输入） |
| `runs/<roundId>/<q>/metrics/process.json` | `signals[].signal`·`rows[].arm/binary/metrics/negative`（过程信号，draft 过程表与 F3 process 页来源） |
| `runs/<roundId>/<q>/metrics/token.json` | `groups[].key`（`baseline`/`ddo`；单臂轮次仅 `baseline` 组）· `total_tokens`（短格式 `fmtK` 呈现，同模型内对照）；`calls`/`input_tokens`/`output_tokens`/`cache_fields.total`（成本全景） |
| `runs/<roundId>/<q>/review/review-result.json` | hybrid 题复核结算（单臂轮次由 `run` 自动产出；`review` 子命令可重入）：`status`（fixture/pending/complete）· `arms.<arm>.counts/score/delivery/capture` · `comparison.status`（单臂恒 `single-arm-observation`）。wechat/draft 的 hybrid 数据投影来源；缺失时渲染如实标「复核未结算」 |
| `runs/<roundId>/<q>/report/<arm>/shots/*` | 页面题展示资产：`*.png`（initial/rotated/narrow 等）与 `demo.gif`（report 阶段录制，缓存复用；缺省回退 PNG） |
| 题包 `bank/**/qpack.json`（经 `sandboxLib.resolvePack`/`readQpack`） | `title`（展示标题与字数截断基准）、`meta.expectedBehaviors`（card 对照表行来源） |
| `eval-result.json`（ddo run 的 runDir 产物） | **任务侧定位与核对输入**：`round_id`/`publish_dir`/`questions`。`report` 子命令不依赖（签名保持 `--form --round`） |

## 2. 发布布局

`reports/<roundId>/`（`<仓库根>/.ddo/eval/reports/`）：

```
reports/<roundId>/
├── summary.md                     # 核心集（run 恒产）：平铺总览表 + 对称性 + 适用边界 + 声明
├── card-<q>.md                    # 核心集（run 恒产）：直观区 + 量化区 + token + 预期行为对照 + 声明
├── <arm>/shots/                   # 核心集截图资产（card 相对链接；单臂轮次仅 baseline/）
└── report-<form>/                 # 平台物料（report 子命令产出；历史轮次既有文件只读）
    ├── draft-<roundId>.md + shots/<q>/<arm>/*                                # F0 审阅底稿（完整数据/打分标准/附录A文案/附录B平台说明）
    ├── sheet.html / sheet.png / shots/<q>/<arm>/*                            # F1 快览大图（1080 宽，高自适应；每题含分类小计行）
    ├── cover-round.html/.png                                                  # F2 轮级封面（900×383，模型主题）
    ├── article-<q>.html（+ article-<q>.png 或 article-<q>-part<N>.png）       # F2 正文长图（内容宽 900；三层：传播结论/代表性证据/诚实边界，见 §5；>600 万像素分段）
    ├── xhs-<no>-<name>.html/.png（轮级 cover/rubric + 每题 compare/results/process，3:4 1080×1440）# F3 图组（<no> 为两位全局页序；results 页右卡带 Δ 标注、分类行带 ▲▼◆ 方向符；process 页 ✓ 青绿/✗ 品红语义色，token 含 input/output/total/倍率明细行）
    ├── note-<q>.md                                                            # F3 文字包（标题 ≤20 硬限）
    └── shots/<q>/<arm>/*（*.png 与 demo.gif）                                 # 平台物料自管截图/GIF
```

GIF 产物：`runs/<roundId>/<q>/report/<arm>/shots/demo.gif`（录制缓存，`wechat|xiaohongshu` 形式渲染时
按需生成；`BENCH_SKIP_GIF=1` 或 ffmpeg 缺失时跳过并回退 PNG，notes 如实记录）。

runs 侧另有两类复核产物（单臂 hybrid 轮次）：`runs/<roundId>/<q>/report/<arm>/manual-review.json`、
`visual-review.json`（agent 复核原始产物，finalize 的输入）与 `runs/<roundId>/<q>/review/`
（`review-result.json` + `review-summary.md`，finalize 结算输出）。

不变式：`run` 结束后 `summary.md` 与全部 `card-<q>.md` 必在（eval-run 送审链依赖，不可断）；
`report` 子命令对既有文件不修改不删除，新增仅落 `report-<form>/` 子目录（幂等：同数据重跑产物一致）；
平台文案唯一来源 = `src/report/forms.js` 的 `wechatCopyFor`/`noteBodyFor`（draft 附录A 为其逐字投影）。

## 3. 声明登记（不复制）

固定声明三段（小样本[n 题参数化] / 诚实边界 / token 口径）唯一事实源 =
`eval/bench/src/report/render.js` 的 `declarationsFor(n, { singleArm })`：双臂为对照口径
（token 仅同模型 A/B 对照、ddo 更高是预期代价），单臂（`singleArm: true`）为绝对消耗口径
（无对照倍率）；缓存与漏记两段两模式共用。模板（核心集与平台形式）、任务 prompt、
README 一律引用本条登记，不得内嵌副本；题数 `n` 一律取轮次实际题数，不写死。

## 4. report / brief 入口用法与 exit 码

```
node eval/bench/cli.js brief --round <轮次Id>                    # 对齐：生成/查看 report-brief.json（stdout=对齐五要素）
node eval/bench/cli.js report --form <draft|sheet|wechat|xiaohongshu> --round <轮次Id>
node eval/bench/cli.js review --round <轮次Id>                   # hybrid 复核兜底重入（单臂轮次；已存在复核文件跳过）
```

| 通道 | 行为 |
|---|---|
| stdout | JSON：`{ form, round_id, publish_dir, outputs[], skipped, notes[] }`（outputs = publish_dir 相对路径，均真实存在） |
| stderr | 人话产物清单与跳过说明 |
| exit 0 | 成功 |
| exit 1 | 失败：轮次不存在、metrics/模板缺失、渲染器声称产物不存在等（如实报错，不虚构） |
| exit 2 | 用法错误：缺 `--form`/`--round`、`--form` 未注册（注册表 = `src/report/forms.js` `FORMS`，含 `draft`） |

`brief` 子命令同表 exit 约定（stdout 为对齐五要素文本而非 JSON；`report-brief.json` 非法 → exit 1）。
`review` 子命令：轮次不存在 → exit 1；无 hybrid 题 → exit 1（如实说明）；复核会话失败 → exit 1 并逐臂列出失败原因（已写盘的复核文件保留，重入跳过）。

`skipped` 语义：该形式主产物（PNG）全部未产出时 `true`（wechat 的 HTML、xhs 的 note.md 仍如实列入
outputs）；部分跳过 → `skipped: false` + notes 逐项记录。字数硬限（xhs 标题 ≤20 等）由渲染器确定性
截断保证，截断事实记 notes。

## 5. F2 wechat 专项契约（issue #101，Plan Revision 2）

> 本节固化 F2（公众号）专属的输入前置、内容顺序、尺寸分段、HTML 安全、异常与留痕口径；
> 仅约束 F2，不改其他平台形式。本节与代码不一致时，以本节为准并修代码。

### 5.1 输入前置（VA-01）

- 渲染前必须已存在：① 合法的 `runs/<roundId>/report-brief.json`（对齐稿，`brief.js readBrief` 校验，
  缺失时由 `report` 入口先落默认稿）；② 同轮次审阅底稿 `reports/<roundId>/report-draft/draft-<roundId>.md`。
- 底稿缺失 → `report` 子命令 exit 1（stderr 注明缺失项与补救命令），不生成任何 F2 物料。
- 对齐/底稿的**人工确认**由工作流门链保证（`report-align` → `report-draft` → `report-wechat` 的 dependOn）；
  渲染入口只校验产物存在性，不重放门决议。

### 5.2 内容顺序（VA-03/04/05）

每题正文按固定三层顺序投影，层次不可调换、不缺失（无数据时以状态行占位，不推断）：

| 层 | 内容 | 结论可回查锚点 |
|---|---|---|
| ① 传播结论 | 能力主题 + 一句可证实的结果层发现（▲/▼/◆ 方向符）+ 对齐定位锚（coreQuestion） | 结果层数据（算术投影）+ `report-brief.json`；结果层关闭只写状态 |
| ② 代表性证据 | 固定顺序：结果层双臂对照（支撑结果）→ 分类小计（支撑结果）→ 过程信号（解释过程）→ 成本（展示交付差异）→ 视觉资产（展示交付差异）；每项标注来源用途 | 同题 metrics 与实际 shots/demo.gif 资产；逐项探针、期望值与评分依据不入正文，转底稿 |
| ③ 诚实边界 | 固定声明（`declarationsFor(n)`）+ 本次渲染的内容级动态边界（负增益/结果关闭/缺资产/缺 GIF） | 固定声明 + 本次渲染状态；无异常明确写「无」，不虚构 |

- 结论句为结果层读数的算术投影（含方向符），不新造跨题总分、不做模型排名、不从图片反推结论。
- 封面职责：轮级主题 + 模型/能力定位 + 阅读入口；多题轮次可附一条算术推导的首要发现
  （最大正向 Δ 题，可回查）；无正向增益题时不写，不粉饰。

### 5.3 尺寸与分段（VA-06/07）

- 封面：物理尺寸必须 `900×383px`（比例 2.35:1）。
- 正文：HTML/CSS 宽 `900px`，PNG 物理宽 `900px`；高度随完整内容，不固定高、不裁切；
  不以 1800px 高 DPI 图替代主产物。
- 单图像素预算 `6,000,000`（按 `900 × 渲染高度` 判断）；超预算按段高 `floor(6,000,000/900) = 6666px`
  连续分段（`article-<q>-part<N>.png`，末段取剩余高度），全部段列入 outputs，notes 记录尺寸与段数。
- 导出后读取 PNG 文件头（IHDR）核对实际宽高（`render.js pngSize`）；封面非 900×383、正文宽非 900
  → notes 如实记录（HTML 保留可用）。

### 5.4 HTML 粘贴安全（VA-08）

- 离线可打开：无脚本、无外部字体/样式表/远程图片/运行时请求；样式全内联。
- 粘贴结构：无 `<div>`/`class`/`<style>`/`@media`；文案叶节点用 `<span leaf>` 包裹；
  正文禁渐变（radial-gradient 点阵仅封面 PNG 用）。

### 5.5 异常与诚实口径（VA-09）

- **内容级异常**（负增益、结果层关闭、缺截图/缺 GIF）写入正文③诚实边界动态行；
  **导出级异常**（PNG 跳过、分段、尺寸偏差）写入 notes 与留痕——两层口径都来自本次真实状态，
  不隐藏、不粉饰、不把部分导出称为完整正文。
- PNG 导出失败/跳过：HTML 保留列入 outputs；`skipped=true` 仅当主产物 PNG 全部未产出，原因逐项记 notes。
- 相同输入重跑：命名、顺序、文案稳定（幂等）；只写当前轮次 `report-wechat/`，历史轮次只读。

### 5.6 执行留痕（VA-10）

任务侧留痕 `report-result-wechat.json`（写于 ddo runDir，字段规范 =
`eval/bench/ddo-pack/atom-tasks/report-wechat/report-wechat.output.schema.json`）：

| 字段 | 要求 |
|---|---|
| `version` / `form`（恒 `wechat`）/ `round_id` / `command` / `outputs` / `skipped` / `notes` | 与 §4 stdout 及实际文件一致（命令逐字、路径真实存在、异常全记 notes） |
| `inputs`（可选） | 来源摘要：`alignment`（对齐稿状态）/ `draft`（底稿文件名）/ `contractRevision`（本节 revision）/ `round`（与 round_id 一致） |

不记录秘密、不复制完整评测原始数据；不把「已生成」写成「已上传/已发布」。

### 5.7 单臂与 hybrid 变体（单臂评测支持）

仅适用 `round.arms = ["baseline"]` 的轮次；层次顺序、粘贴安全、尺寸分段（§5.3/§5.4）与异常口径（§5.5）不变，变体只改数据投影与措辞：

| 区块 | 单臂传统题 | 单臂 hybrid 题 |
|---|---|---|
| kicker/封面 | 「单臂能力画像」（封面单数区：baseline 读数 + 机器子集/复核标签位；首要发现整块不渲染） | 同左；读数 = 机器自动子集，标签注明「机器子集 · agent 复核」 |
| ① 传播结论 | baseline 结果层读数 + 定位锚；措辞「单臂观察」，无对照话术 | 机器自动子集读数 + 复核结算读数（`review-result` score；未结算写状态行，不推断） |
| ② 代表性证据 | 固定顺序不变：单臂读数卡 → 分类小计（单列）→ 过程信号（单列）→ 成本（单臂绝对值）→ 视觉资产（单臂） | 机器子集读数卡 → 复核结算摘要（counts + reviewer 身份 `agent:<model>`）→ hybrid 截图（题包 `evidence.json slots` 动态机位，标签单源题包）→ token → 过程信号 |
| ③ 诚实边界 | 固定声明（`declarationsFor(n,{singleArm:true})`）+ 动态行「单臂轮次：无 A/B 对照，不呈现方法增益」 | 另加「复核执行者 = agent（非人工），判定与证据链经 finalize 校验」；复核未结算如实列出 |

- 双臂对照衍生量（Δ 方向符 ▲▼◆、token 倍率 ×N、coverFinding）在单臂轮次一律不渲染，不以占位符凑格式。
- `wechatCopyFor` 单臂变体文案与渲染器同源（`forms.js` 单一来源，draft 附录A 自动投影）。
