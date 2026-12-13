# 多源素材采集与事实归一（Media Intake）

> 定位：负责根据输入题材采集并核验客观事实、结构化指标表、本地视觉资产与强制诚实边界声明，产出统一中间事实包 `evidence-pack.json`；不负责选题拍板与叙事骨架设计（交由 `media-brief`），不负责平台正文写作与排版。

## 执行步骤

1. **识别输入来源组合**：结合 `Run Title`、用户会话输入与下方注入的采集 Profile，确定本次涉及的一种或多种来源模式（`repo-release`、`eval-dataset`、`web-hotspot`、`idea-or-doc`）。
2. **按来源执行真实取证**：
   - 本地代码/版本：读取真实文件、`CHANGELOG`、`git log`/`git diff` 等并记录精确文件锚点；
   - 评测数据集（如 `eval/bench`）：读取 `summary.md`、`card-*.md`、`round.json`、`metrics/*.json` 与截图资产，**完整提取单/双臂指标表与三段强制诚实边界声明（标 `mandatory: true`）**；
   - Web 热点：执行检索并交叉核验一手来源，记录 URL 与检索日期（`retrievedAt`）；
   - 个人观点/已有文档：忠实提炼核心观点与论证素材，明确区分 `user_claim` 与有佐证事实。
3. **沉淀视觉资产**：若需在下游图文卡片或公众号正文展示本地图片/GIF，将文件复制到 `<runDir>/assets/` 下，并在 `visualAssets[].path` 登记相对 `<runDir>` 的路径（如 `assets/compare.png`）。
4. **落盘 `evidence-pack.json`**：将归一结果写入 `<runDir>/evidence-pack.json`，事实条目按 `F01`、`F02`... 编号，指标表按 `M01`...，视觉资产按 `V01`...，边界声明按 `D01`...；信息缺口如实写入 `gaps[]`。
5. **校验与推进**：执行 `validate`，通过后执行 `next` 进入 `media-brief`。
