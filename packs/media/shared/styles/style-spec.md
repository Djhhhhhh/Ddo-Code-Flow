# `packs/media` 视觉样式规范（style-spec）

> 本文件是 `packs/media` 多平台渲染样式的**声明式规范源**（与 `docs/index.html` v2.3 介绍页保持同一视觉设计语言）。
> 后续持续迭代视觉样式时，优先调整 `presets/*.json` 或在用户目录 `~/.ddo/media-styles/<name>.json` 创建增量覆盖配置，不硬改业务代码。

## 1. 默认风格 DNA（`terminal-dark` — 对齐 `docs/index.html` v2.3 开放式编辑级暗黑终端美学）

- **核心哲学：外框锁定 × 中部异化组件库 × 双平台同源 DNA**：
  - **锁定背景零抖动**：深空画布 `#050810` + 三向柔和环境光 + 52px 微网格 + 几何坐标完全锁定的纯 SVG 贝塞尔 DAG 管线（青色节点 `●` / 品红确认门 `◆`）与底部 ASCII 字符波浪场，同画幅全套卡片背景 100% 稳定无漂移；
  - **8 种标准异化内容版式（`blockType`）**：按信息意图切换结构，告别千篇一律的竖排清单：
    - `cover`（**Hero Hook**）：大主标 + 人话导语 + 紧凑流程标签带（`flowNodes`）+ 下半屏用户价值贴片（`bento[]`），可选 `stats[]`（仅放读者可感知的强外部收益，禁止塞作者视角重构数据）；
    - `compare`（**Split Comparison**）：左红/右青双列超轻发丝玻璃贴片对照（`compare.left / right`）；
    - `flow`（**Step Flow / Timeline**）：纵向青色轴线串联编号节点与超轻玻璃贴片步骤卡（`steps[]`）；
    - `bento`（**Bento Grid**）：便当盒非对称 / 2×2 网格贴片（`tiles[]`，支持 `span: 2` 宽主格 + 2×2 功能格）；
    - `metric_table`（**KPI Card + Matrix**）：上方原子 KPI 贴片带（`kpis[]`）+ 下方无框虚线指标表（`metricId`）；
    - `insight`（**Pull-Quote**）：超大焦点观点句 + 简短论据；
    - `checklist`（开放式虚线双层清单）、`visual_proof`（完整截图/架构窗 + 简短导读）、`boundary_cta`（上手指引 + 品红 `◆` 前提行与自然收尾，严禁自行编造反问句）；
  - **模块边界质感**：多列与节点模块统一用**超轻发丝玻璃贴片**（`rgba(12,20,36,0.54)` + `1px` 极细发丝边，无红黄绿窗栏、无厚重阴影），仅真实截图 `visual_proof` 保留窗体，普通列表与正文保持开放无框；
  - **小红书与公众号同源暗空背景与扫读重点**：公众号正文 `article.html` 保持开放式清爽阅读，通过纯内联 Base64 SVG 背景图（`background-image:url(data:image/svg+xml;base64,...)`，零 `<style>`、零 `<svg>` HTML 标签、零 CSS `gradient()`、保留纯色 `background-color` 兜底与 `<span leaf="">`）完整复刻与小红书同源的 **52px 深空蓝图网格 + 首屏/中段循环/底部地平线青洋红光晕与 DAG 弧线**；同时支持正文 `**关键结论**`（亮白加粗 + 细青底线）与 `` `命令/工具` ``（克制深灰蓝无框等宽胶囊 `#142034` / `#DCE9FA`）安全内联高亮；需要浅色时可随时切换 `--theme clean-paper`。
- **色彩系统**：
  - 深空画布 `#050810`（小红书 3:4 与公众号封面叠三向环境光 + 52px 微网格 + 纯 SVG 贝塞尔 DAG 与 ASCII 字符场；公众号正文通过内联 Base64 SVG 纵向循环砖块与首尾装饰带实现同源暗空背景并保证微信粘贴安全）；
  - 文本阶梯：冰白主字 `#EDF3FF` → 冷灰蓝正文 `#A6BBD6` → 弱信息 `#768DAF` → 页脚 `#586E8C`；
  - 强调色：电光青 `#2EE6C5`（眉标 `eyebrow`、要点 `◆`、核心指标、正向提示）、电光洋红 `#F455B8`（前提/口径细光条、负向警示）、琥珀 `#F5B942`、通过绿 `#34D399`、告警红 `#F87171`；
  - 发丝线：`rgba(148, 179, 224, 0.14)`（微信内联安全用 `#1B283D`）与两端透明消隐的渐变分隔线。
- **字体系统**：标题与正文使用 `Space Grotesk` + 系统无衬线（标题紧字距 `-0.025em`），眉标/编号/数据/页脚使用 `IBM Plex Mono`（眉标宽字距 `0.16em`）。
- **克制文案原则**：模板层**禁止硬编码**「诚实边界与口径说明」「互动钩子」「BOUNDARY_CTA」等 AI 流程腔标题，所有可见眉标与小节标题一律由内容数据驱动。

## 2. 风格包 JSON 契约（`presets/*.json` 与 `~/.ddo/media-styles/*.json`）

```json
{
  "name": "my-style",
  "extends": "terminal-dark",
  "label": "个人微调样式",
  "brand": "你的署名 · 你的站点",
  "colors": {
    "bg": "#050810",
    "surface": "#0B1220",
    "surfaceDeep": "#070C16",
    "line": "#1B283D",
    "ink": "#EDF3FF",
    "body": "#A6BBD6",
    "dim": "#768DAF",
    "faint": "#586E8C",
    "accent": "#2EE6C5",
    "accentTint": "#092123",
    "accentLine": "#195B55",
    "state": "#F455B8",
    "stateTint": "#220F21",
    "stateLine": "#662350",
    "positive": "#34D399",
    "negative": "#F87171",
    "neutral": "#768DAF"
  },
  "decorations": {
    "ambientGlow": true,
    "gridOverlay": true,
    "dagBackdrop": true,
    "asciiField": true,
    "terminalPanel": false,
    "hairlineGradient": true,
    "bulletGlyph": "◆",
    "showMacWindowChrome": true,
    "showBrandGlyph": true,
    "showProgressDots": false
  },
  "layout": {
    "mode": "open-editorial",
    "xhsWidth": 1080,
    "xhsHeight": 1440,
    "xhsPadding": "92px 82px 76px",
    "wechatWidth": 900,
    "wechatPadding": "48px 40px 44px",
    "wechatCoverWidth": 900,
    "wechatCoverHeight": 383,
    "wechatUseLeafSpan": true
  }
}
```

## 3. 自定义样式迭代方式

在 `~/.ddo/media-styles/<样式名>.json` 中写 `"extends": "terminal-dark"` 加想调整的局部字段，启动或渲染时指定 `--theme <样式名>`（或在 `content-brief.json` 写 `"visualTheme": "<样式名>"`）即可深度合并生效，无需改动 Pack 源码。
