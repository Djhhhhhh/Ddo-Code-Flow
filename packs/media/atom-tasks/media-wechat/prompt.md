# 微信公众号原生创作与内联排版（Media WeChat）

> 定位：负责基于 `evidence-pack.json` 与 `content-brief.json` 按微信公众号阅读节奏产出长文 Markdown、结构化内容数据与全内联样式 HTML/封面并经平台确认门定稿；不修改事实包，不直接调用微信公众平台发布或素材上传接口。

<!-- @phase:01 -->
## 相位 01：深度长文创作、内联排版渲染与校验

1. **按微信公众号深度阅读节奏创作**：
   - 遵循上方注入的**反 AI 味基线**（含反作者自嗨、量化归位、零自编反问）与**生效人设**，围绕 `content-brief.json` 的核心论点与叙事节拍展开；
   - **以清爽开放式正文为主轴、克制点缀异化组件**：每篇长文按叙事节奏自然穿插贴切的结构块（`compare` 左右对照、`flow` 无框步骤轴、`bento` 便当盒、`metric_table` 含可选 `kpis[]` + `metricId`、`visual_proof`）点睛即可，避免逐节套重边框盒子压迫阅读呼吸感（暗黑主题下由渲染器自动叠加与小红书同源的暗空网格/星云/DAG 背景）；小节标题与 `noteTitle` 用自然人话表达（如「先说前提」「使用前先看清这两条边界」），不要生硬照搬「诚实边界」「互动钩子」等流程元词；
   - **内联重点高亮提升长文扫读性**：`digest`、正文 `paragraphs[]`、`steps[].detail` 与 `items[]` 均支持渲染器安全解析轻量内联强调：
     - 用 `**关键结论**` 标记每段 1~2 处核心重点（渲染为亮白加粗配细青底线，克制使用，切忌整段全标）；
     - 用 `` `命令/文件名/工具名` `` 标记工程词（渲染为克制的深灰蓝无框等宽胶囊，不抢正文视觉焦点）；
   - 提供主标题、`≥ 3` 个备选标题、`digest` 摘要与 `cover` 封面文案（封面同样聚焦读者痛点与价值，不堆作者视角重构统计）；若 `evidence-pack.json` 含 `mandatory: true` 声明，必须全部写入 `includedDisclaimerIds` 并在 `boundary_cta` 小节与 `article.md` 中完整呈现。
2. **落盘结构化内容与长文 Markdown**：
   - 写入 `<runDir>/wechat-content.json`（严格符合下方注入的字段契约）；
   - 写入 `<runDir>/article.md`（完整可读 Markdown 长文，附备选标题、摘要与配图说明）。
3. **执行确定性渲染脚本**：运行下方注入的 `node "<packDir>/scripts/render.js" --platform wechat --run-dir "<runDir>" ...` 命令，生成全内联样式 `wechat/article.html`、`wechat/cover-235x100.html`（可选导出精确高度正文预览图 `wechat/article-preview.png` 与封面 `wechat/cover-235x100.png`）与 `render-meta-wechat.json`。
4. **校验与推进**：运行 `validate`（注意检查 stderr 的 `[校验提示]`），通过后推进至 `02:human` 确认门。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：微信公众号成品人工确认门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项。
2. 向用户呈现简明送审摘要：
   - 主标题 + 备选标题 + 摘要；
   - 小节结构与字数概览；
   - 生成产物路径（`article.md`、`wechat/article.html`、`wechat/cover-235x100.html/.png`、`wechat/article-preview.png`）以及需手动补传微信素材库的本地配图清单；
   - 审阅直接复用渲染脚本按真实 `scrollHeight` 自动导出的单张完整 `wechat/article-preview.png`（零黑边、零截断，严禁手工乱猜高度或强行切片）；
   - 本次校验产生的全部 `[校验提示]`（如 AI 腔预警、过长纯文本段、PNG 跳过说明等）。
3. 按用户选择执行：
   - **同意**：待全部并行平台校验通过后执行 `next --state <statePath> --decision 同意`；
   - **修改**：先执行 `gate interact --state <statePath> --option 修改 --note "<修改摘要>"`，修订 `wechat-content.json` / `article.md`，**重新运行 `render.js` 确定性重渲染并复查校验**，再重新 `gate present`；
   - **提问**：只读答疑，记录 `gate interact` 后重新 `gate present`。
<!-- /phase:02 -->
