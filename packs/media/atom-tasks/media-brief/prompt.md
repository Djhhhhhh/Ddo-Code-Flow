# 叙事骨架与人设对齐（Media Brief）

> 定位：负责将 `evidence-pack.json` 提炼为平台无关的结构化叙事骨架与风格配置（`content-brief.json`）并经人工确认门锁定；不撰写平台无关的完整大长母稿，不直接生成各平台成文与 HTML 排版。

<!-- @phase:01 -->
## 相位 01：生成叙事骨架 `content-brief.json`

1. **审读事实包**：通读上方注入的 `evidence-pack.json`，特别关注三级证据标签（`verified_local` / `verified_web` / `user_claim`）、结构化指标表（`metricsTables`）、视觉资产（`visualAssets`）、强制诚实边界声明（`disclaimers`）与缺口（`gaps`）。
2. **确立读者先懂的叙事策略（反自嗨、新老兼顾）**：
   - 默认读者中绝大多数此前未了解过该项目，**禁止按内部 Changelog 顺序堆砌维护者术语或重构数字开篇**；
   - 推荐遵循「**现状痛点与旧方案死胡同 → 一句话人话定义（装在哪、干嘛用）→ 真实使用步骤/画面 → 轻量化版本演进与真实案例实证（新老兼顾）→ 架构/上手与前提**」的递进逻辑；
   - 量化统计只安排在需要证明真实感与可信度的对照节拍中，不强塞进封面首屏。
3. **提出 2~3 个备选切入角度（`candidateAngles`）并选出推荐角度（`selectedAngle`）**：每个角度须写明标题方向、前 3 秒钩子与适配理由。
4. **编排 3~6 个结构化叙事节拍（`storyBeats`）**：每个节拍仅写清小标题、核心观点与绑定的 `factIds` / `metricIds` / `visualIds`，不展开长篇大论。
5. **明确风格与平台差异化指示**：
   - `voice` 与 `visualTheme` 优先沿用注入的默认配置（用户可在 Phase 02 确认门调整）；
   - `platformDirectives` 分别写清小红书（视觉节奏/首屏纯价值/卡片顺序）与微信公众号（痛点破冰/重点可扫读/论证层次）的差异化要求；
   - `redLines` 写明本次不可踩的口径红线（如不夸大小样本、不混淆观点与实测、首屏不放作者视角重构数据、不自编反问钩子）。
6. **落盘、校验并推进**：写入 `<runDir>/content-brief.json`，依次执行 `validate` 与 `next` 进入 `02:human` 确认门。
<!-- /phase:01 -->

<!-- @phase:02 -->
<!-- @interact:required -->
## 相位 02：叙事骨架人工确认门

1. 先运行 `gate present --state <statePath>` 获取结构化门选项。
2. 向用户简洁呈现核心待审内容：
   - 推荐角度 + 其余备选角度；
   - 一句话核心论点（`thesis`）与目标读者（`audience`）；
   - 叙事节拍与所绑定的事实/数据/资产摘要；
   - 当前选定的人设（`voice`）、视觉主题（`visualTheme`）、启用平台与 `evidence-pack` 中的缺口/强制声明提醒。
3. 按用户决议执行：
   - **同意**：执行 `next --state <statePath> --decision 同意` 放行并行平台原生创作；
   - **修改**：先执行 `gate interact --state <statePath> --option 修改 --note "<修改摘要>"`，更新 `<runDir>/content-brief.json` 后重新 `gate present`；
   - **提问**：只读答疑，记录 `gate interact` 后重新 `gate present`；
   - **驳回**：执行 `rollback --state <statePath> --stage media-brief`（如需补采素材可进一步回滚 `media-intake`）。
<!-- /phase:02 -->
