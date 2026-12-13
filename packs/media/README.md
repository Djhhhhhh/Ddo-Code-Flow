# `packs/media` — 通用自媒体多平台内容生产 Workflow Pack

`packs/media` 是 Ddo-Code-Flow 的实验孵化 Workflow Pack，用于承接开放式异质输入（代码仓库/大版本变更、评测数据集、Web 热点汇总、个人观点或已有长文改写），经统一事实归一与轻中段叙事骨架对齐门后，并行产出小红书与微信公众号原生内容及组件化确定性 HTML/可选 PNG 排版物料。

## 快速安装与触发

```bash
# 1. 安装到本地 Pack 目录（默认软链到 ~/.ddo/packs/media）
node tools/cli.js pack install packs/media

# 2. 查看已安装状态
node tools/cli.js pack list

# 3. 方式 A：对话中直接调用 /ddo-code-flow <选题描述>，在工作流列表中选择 media-publish
#    方式 B：CLI 直起
node tools/cli.js run start --workflow media-publish --title "你的选题标题" \
  --config 'media-brief.platforms=["xiaohongshu","wechat"]' \
  --config 'media-brief.voice="tech-builder"' \
  --config 'media-brief.visualTheme="terminal-dark"'
```

## 声明式视觉样式体系（可持续迭代）

全部视觉规范与令牌抽离在 `shared/styles/`（规范源见 `shared/styles/style-spec.md`，内置预设位于 `shared/styles/presets/`）：
- **`terminal-dark`**（默认，兼容别名 `tech-dark`）：对齐新版 `docs/index.html` 的开放式编辑级暗黑终端美学（`#050810` 深空画布 + 52px 蓝图网格与青/洋红 DAG 光晕背景 + 去框套框发丝分隔线 + 电光青 `#2EE6C5` / 洋红 `#F455B8` + 公众号 900px Base64 SVG 同源背景、`**重点**`/`` `代码` `` 内联高亮与 `<span leaf="">` 粘贴加固）；
- **`clean-paper`**：素雅浅色纸感，适合通用长文；
- **`editorial-warm`**：暖调刊物，适合故事复盘。

如需持续微调个人视觉样式，只需在 `~/.ddo/media-styles/<样式名>.json` 放置增量配置（支持 `"extends": "terminal-dark"` 只覆写配色、字号、点阵或 `brand` 页脚），启动或渲染时指定 `--theme <样式名>` 即可生效，无需修改 Pack 源码。

## 工作流结构（`media-publish`）

1. **`media-intake`**（多源采集与事实归一）：按 `sourceMode` 加载对应采集指引（`repo-release` / `eval-dataset` / `web-hotspot` / `idea-or-doc`），将所有事实（含 `verified_local` / `verified_web` / `user_claim` 分级）、结构化指标表、本地视觉资产与强制诚实边界声明归一为 `<runDir>/evidence-pack.json`。
2. **`media-brief`**（叙事骨架与人设对齐门）：基于 `evidence-pack.json` 提出备选切入角度与 3~6 个结构化节拍，经人工确认门锁定核心论点、人设与视觉主题（不写平台无关大长母稿）。
3. **并行平台原生创作（按 `media-brief.platforms` 裁剪）**：
   - **`media-xiaohongshu`**：产出 `xhs-content.json`、`note.md` 与 `xiaohongshu-cards/01-cover-3x4.html` 等组件化 3:4（1080×1440）图文卡片（可选导出 PNG），内嵌分层校验与确认门。
   - **`media-wechat`**：产出 `wechat-content.json`、`article.md`、可直接复制到微信编辑器的全内联样式 `wechat/article.html` 与 `wechat/cover-235x100.html`（900×383，可选导出 PNG），内嵌分层校验与确认门。
4. **`reporting`**（复用内置任务）：自动汇总 `runDir` 全部交付产物与审计统计。

## 自定义人设与标杆范文（Voice Kit）

内置 4 套通用人设：`tech-builder`（硬核工程实战派）、`data-analyst`（理性评测数据派）、`trend-observer`（热点速评观察派）、`story-retro`（踩坑复盘故事派），均自动叠加统一反 AI 味写法基线。

如需沉淀个人账号风格，可在 `~/.ddo/media-voices/<账号名>.md` 新建人设档案（写清账号定位、偏好句式、个人禁用词与 1~2 段过往标杆范文），启动或在 `media-brief` 中将 `voice` 设为 `<账号名>` 即可自动生效。

## 可选 PNG 导出与零依赖说明

- 全包仅使用 Node.js 内建模块，零第三方运行时依赖；
- `scripts/render.js` 在导出 PNG 时按「动态探测环境内已有 `playwright` → 回退本机 Chrome/Edge `--headless=new` CLI → 优雅跳过保留 HTML」三层执行，支持 `--skip-png` 或环境变量 `MEDIA_SKIP_PNG=1` 跳过截图。
