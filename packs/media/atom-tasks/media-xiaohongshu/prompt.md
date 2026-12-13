# 小红书原生创作与卡片渲染（Media Xiaohongshu）

> 定位：负责基于 `evidence-pack.json` 与 `content-brief.json` 按小红书原生语法产出文字包与结构化卡片内容，调用确定性渲染脚本生成 3:4（1080×1440）图文卡片并经平台确认门定稿；不修改事实包，不直接调用外部平台发布接口。

<!-- @phase:01 -->
## 相位 01：原生创作、确定性渲染与校验

1. **按小红书原生节奏创作**：
   - 遵循上方注入的**反 AI 味基线**（含反作者自嗨、量化归位、零自编反问）与**生效人设**，围绕 `content-brief.json` 的核心论点与叙事节拍展开；
   - **视觉先导、外框稳、内芯活、杜绝半屏空洞**：不要照搬长文段落，也不要每页都堆同一种竖排清单！将核心内容拆解为 `2~12` 张 3:4 卡片（推荐 5~7 张），按每页表达意图切换异化版式（产品/开源分享推荐节奏：`cover → flow → visual_proof → metric_table → bento → boundary_cta`，避免连续 3 页重复同一版式）：
     - `cover`（**痛点与纯价值首屏**）：大号主标 + 人话导语 + 紧凑中文 `flowNodes[]` 流程带 + 下半屏 `bento[]`（推荐 `1` 宽主格 `span: 2` + `2` 并列用户价值贴片，拉满首屏信息密度并让陌生人 2 秒看懂）。**严禁把作者视角的重构统计（如净删代码行、提交数）放进封面 `stats[]`**；仅当数字是读者一眼可感知的强外部收益（如耗时对比、评测通过率）时才使用 `stats[]`；
     - `flow`（**Step Flow 纵向管线**）：填 `steps: [{ num, title, badge?, accent?, detail }]`，专治「输入命令后真实怎么跑」的 3~4 步具象体验拆解，比干瘪的双列口号更有代入感；
     - `visual_proof`（**完整架构/成果大图**）：填 `visualId` 完整呈现架构图或界面截图（不裁剪），下方配 2~3 行简短 `body` 白话导读，帮助读者一眼看懂结构并保持画幅饱满；
     - `metric_table`（**KPI + Matrix 量化演进**）：填 `kpis?: [{ value, delta?, label }]` + `metricId`，把真实量化数据放在这里提供可信度（正向瘦身/优化用 `✓` 绿标，避免误触发红色负向视觉）；
     - `bento`（**Bento Grid 便当盒网格**）：填 `tiles: [{ tag?, title, stat?, detail, span?: 1|2, accent? }]`，专治多维亮点、生态玩法与真实案例实证（可配简短 `takeaway`）；
     - `compare`（Split Comparison 左右对照，适合场景明确、条目具象的强对照）、`insight`（Pull-Quote 金句卡）、`checklist`（无框虚线清单）；
     - `boundary_cta`（**上手与前提收尾**）：搭配简短 `body`（1 分钟上手指引）+ `disclaimerIds` + `items` 收口贴片（控制 `body + items` 总字数 ≤ 140 字以避开拥挤告警），既充实又克制，**严禁自行编造反问句**。
   - **去 AI 味标题与收尾纪律**：`kicker` / `heading` / `noteTitle` 使用自然克制的真实表达（如 `QUICK START`、`1 分钟上手，顺便说清适用边界`），**禁止把「诚实边界」「互动」「痛点」等内部流程术语硬塞成给读者看的标题**；**严禁自行设计反问句或评论区互动钩子**，仅当用户显式提供时才写入 `ctaQuestion`。
   - 主标题硬限 **≤ 20 字符**；准备 `≥ 3` 个备选标题与 `tags[]` 标签；若 `evidence-pack.json` 含 `mandatory: true` 声明，必须全部写入 `includedDisclaimerIds` 并在末卡 `boundary_cta` 与 `note.md` 中完整呈现。
2. **落盘结构化内容与文字包**：
   - 写入 `<runDir>/xhs-content.json`（严格符合下方注入的字段契约）；
   - 写入 `<runDir>/note.md`（人读文字包：主标题、备选标题、小红书正文、强制前提说明与话题标签，不自编评论区反问）。
3. **执行确定性渲染脚本**：运行下方注入的 `node "<packDir>/scripts/render.js" --platform xiaohongshu --run-dir "<runDir>" ...` 命令，生成 `xiaohongshu-cards/*-3x4.html`（可选 `.png`）与 `render-meta-xiaohongshu.json`。
4. **视觉自检、校验与推进**：若已导出 PNG，送审前须逐张查看渲染图（排查下半屏空洞、英文参数断行、溢出或架构图不完整）；运行 `validate`（注意检查 stderr 的 `[校验提示]` 并在送审时如实呈现），通过后推进至 `02:human` 确认门。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：小红书成品人工确认门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项。
2. 向用户呈现简明送审摘要：
   - 主标题（含字数）+ 备选标题；
   - 卡片清单（逐页路径、组件类型、是否已导出 PNG 或跳过原因）；
   - `note.md` 正文与标签预览；
   - 本次校验产生的全部 `[校验提示]`（如 AI 腔预警、单卡字数偏密、PNG 跳过说明等）。
3. 按用户选择执行：
   - **同意**：待全部并行平台校验通过后执行 `next --state <statePath> --decision 同意`；
   - **修改**：先执行 `gate interact --state <statePath> --option 修改 --note "<修改摘要>"`，修订 `xhs-content.json` / `note.md`，**重新运行 `render.js` 确定性重渲染并复查校验**，再重新 `gate present`；
   - **提问**：只读答疑，记录 `gate interact` 后重新 `gate present`。
<!-- /phase:02 -->
