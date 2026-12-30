# 技术调研与选型评估（Research）

> 定位：负责针对未知技术选型、业界实践或系统现状做系统化多源取证、产出报告与独立可视化图解并提出条件式建议；不替用户拍板最终方案，不做详细工程设计与文件变更清单。

<!-- @phase:01 -->
## 相位 01：多轮交叉取证并生成 `research.md` 与交互式可视化图解

严格按以下五步闭环执行，将终版纯净报告写入 `<runDir>/research.md`，并同步产出一份独立可预览的交互式图解 HTML：

1. **问题拆解与标尺前置（Scoping & Criteria）**：
   - 先拆解 3~5 个具体可验证的子问题，明确非调研范围与本项目既定红线；
   - 在动手检索前先确立评估维度与权重，禁止先定结论再凑证据。
2. **多轮交叉取证（Iterative Deep Research & Triangulation）**：
   - **Pass 1**：内部仓库源码/实测取证与外部一手权威源并行检索（官方文档、GitHub 仓库活跃度/Issue/Release Notes，过滤二手 SEO 搬运站），每个候选路线必须同时检索正方优势与反面踩坑/局限/License 风险；
   - **Pass 2**：针对首轮发现的矛盾点、版本时效或关键瓶颈发起二次定向求证（三角验证）；临时 PoC 脚本默认一次性丢弃，严禁混入生产代码。
3. **事实与建议分离 + 风险评估**：
   - `## 二、多源实证发现` 只陈述客观数据、源码锚点与一手引用（`[来源-N]`）；
   - `## 三、按标尺横向对比`（多方案时输出）按标尺逐维打分，末行/末列只写「建议」，不代用户拍板；
   - `## 四、风险评估、证据缺口与待决策项` 给出风险矩阵（可能性 × 影响 × 缓解）、信息缺口与待决策点，信息不足绝不脑补。
4. **可审计来源溯源**：
   - 文末必填 `## 五、信息来源与置信度清单`，逐条记录编号、来源路径/链接、类型/获取方式、时效与置信度（高/中/低）。
5. **额外可视化图解产物（与 `research.md` 同步交付）**：
   - **双宿主落盘契约**：
     - **Antigravity 宿主**：遵循 `generative_ui` 规范将独立可预览的交互式图解 HTML 写入当前会话 Artifact 目录，并设置 `UserFacing=true`、`RequestFeedback=false`；保留该文件的绝对路径，供 `research:02` 审阅门提供可直接在 App 内点击打开预览的 `file:///` 链接；
     - **非 Antigravity 宿主**：直接落盘至 `<runDir>/research-visual.html`。
   - **八项图解硬约束**：
     - ① **单页非 Tab 纵览布局**：禁止使用分页 Tab 折叠内容，整页自上而下按叙事动线自然展开、一滚通览；
     - ② **免点击直出优先**：尽量改造成不需要点击即可看完核心信息的模式（多曲线/多规则对比用同步平铺小多重图直出、核心结论/盲区/待拍板权衡直接明文排版展示，不再强制点击切换场景或点击打开详情）；
     - ③ **极简去框化排版**：文字非必要绝对不要用方框/灰底盒子/重边框卡片套住，优先采用开放式留白、极细水平分割线、左侧彩色细竖线与圆点引导组织层级；主架构/链路图采用无框线圆形图标节点 + 动态流动连线 + 极简短标签；
     - ④ **以图代文主视觉**：禁止在页面主视觉堆砌大段文字，能用图讲清的用图（如全景动态流向图、同步平铺曲线对比、红绿灯状态列表、方案视觉对比条）；
     - ⑤ **纯悬停轻量浮标替代弹窗**：如需补充底层源码锚点等次要细节，禁止使用居中模态弹窗（Modal）与全屏遮罩，仅允许使用免点击的纯悬停轻量浮标（Floating Tooltip，就近浮出、自动避让视口边界、不遮挡全局视图）；
     - ⑥ **主题与依赖基线（防脱离宿主白屏）**：正文字号 `>= 12px`，仅使用允许的 Tailwind 依赖；**严禁裸用无兜底的语义 CSS 变量**（否则在普通浏览器直接打开落盘 HTML 时，所有 `var(--background)` / `var(--foreground)` / `var(--primary)` 均会失效，导致纯白背景、SVG 线条与文字透明不可见）：
       - 非 Antigravity 宿主落盘 `<runDir>/research-visual.html` 或导出归档至仓库目录时，必须在 `<style>` 中内嵌完整的高对比度明暗两套语义 CSS 变量（`:root` 浅色默认 + `@media (prefers-color-scheme: dark)` 暗色自动适配，覆盖页面用到的全部 `--background`/`--foreground`/`--muted-foreground`/`--card`/`--card-border`/`--border`/`--primary`/`--primary-foreground`/`--link`/`--success`/`--warning`/`--error`/`--chart-*`/`--code-foreground`），显式设置 `html, body` 背景与前景色，并推荐附轻量深/浅色切换按钮；
       - Antigravity 宿主 Artifact 保持遵循 `generative_ui` 不在静态 `:root` 覆盖宿主变量，但须通过 `var(--token, <高对比度回退色>)` 或运行时无宿主检测脚本（仅当 `getComputedStyle(document.documentElement).getPropertyValue('--background').trim()` 为空时动态挂载独立明暗变量与切换按钮），保证日后拷出独立预览同样清晰；
     - ⑦ **叙事与可读性**：涉及新概念或架构扫盲时，按「从用户已知概念出发 → 循序渐进展开」组织，每个环境/方案须用大白话交代「为什么要这么做 + 为什么要这么设计」及组织横向对比，禁止首屏直接堆砌生僻术语；
     - ⑧ **交互稳定性**：SVG 圆形节点使用静止透明命中热区 + 原地光晕高亮（严禁对无 `transform-box: fill-box` 的节点做 `scale` 缩放造成位移闪动），浮标采用防抖延迟关闭（`~200ms`）且不先重置坐标到 `(0,0)`，杜绝悬停抖动。

文档只保留纯净终版（不写 `revision`、不写 `## 修订摘要` / `## 确认记录` / 确认菜单模板）。写完后执行 `validate`，通过后执行 `next` 进入 `02:human` 确认门。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：调研审阅与方向决策门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项，在对话中简要呈现核心发现、推荐建议、待用户拍板事项，并**同步提供交互式可视化图解的预览入口**（Antigravity 宿主提供可直接在 App 内点击打开预览的 `file:///` Artifact 链接；非 Antigravity 宿主指向 `<runDir>/research-visual.html`）。
2. 等待用户明确选择后按选项处理：
   - **同意**：确认选定方向，执行 `next --state <statePath> --decision 同意` 放行下一阶段；
   - **补充调研**：先跑 `gate interact --state <statePath> --option 补充调研 --note "<补充范围>"`，按用户指定盲区追加定向取证并覆盖更新 `<runDir>/research.md` 为纯净终版，同时**同步更新对应的交互式可视化图解 HTML**（覆盖原 Artifact 或 `<runDir>/research-visual.html`；在对话中汇报本次补充摘要并给出最新预览链接，不写文档内修订史），再重新 `gate present` 确认；
   - **提问**：只读答疑，不修改文档与状态，记录 `gate interact` 后重新 `gate present`；
   - **驳回**：执行 `rollback --state <statePath> --stage research` 回滚重做。
<!-- /phase:02 -->
