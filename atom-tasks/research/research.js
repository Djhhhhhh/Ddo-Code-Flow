'use strict';
// research 的 ctx 引擎（松耦合：注入 workdir + 存在的 spec.md / requirement.md，兜底 state.title；
// phase 02 轻量探测 <runDir>/research-visual.html 并提供预览线索，不注入 HTML 原文）。

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { resolveWorkdir } = require('../../tools/lib/workdir');

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const ctxParts = [resolveWorkdir(state, statePath).ctx];

    const pushOptional = (title, file) => {
      const p = path.join(runDir, file);
      if (fs.existsSync(p)) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
        return true;
      }
      return false;
    };

    const hasSpec = pushOptional('Alignment Spec', 'spec.md');
    const hasReq = pushOptional('Requirement', 'requirement.md');
    if (!hasSpec && !hasReq && state && state.title) {
      ctxParts.push(`## Context: 调研主题\n\n- Run Title：${state.title}`);
    }

    if (phase === '02') {
      const resPath = path.join(runDir, 'research.md');
      if (!fs.existsSync(resPath)) {
        throw new Error(`必需上下文缺失: ${resPath}`);
      }
      ctxParts.push(`## Context: Research Report（待审阅）\n\n${fs.readFileSync(resPath, 'utf8').trim()}`);

      const visualPath = path.join(runDir, 'research-visual.html');
      if (fs.existsSync(visualPath) && fs.statSync(visualPath).isFile()) {
        const size = fs.statSync(visualPath).size;
        const href = pathToFileURL(path.resolve(visualPath)).href;
        ctxParts.push([
          '## Context: Visual Diagram（已落盘）',
          `- 文件：\`research-visual.html\`（${size} bytes）`,
          `- 路径：\`${visualPath}\``,
          `- 预览链接：${href}`,
        ].join('\n'));
      } else {
        ctxParts.push([
          '## Context: Visual Diagram（预览线索）',
          '- `<runDir>/research-visual.html` 未落盘：若为 Antigravity 宿主，请在审阅门同步提供已写入当前会话 Artifact 目录（`UserFacing=true`、`RequestFeedback=false`）的可点击 `file:///` 预览链接；若为非 Antigravity 宿主，请确认已落盘至 `<runDir>/research-visual.html`。',
        ].join('\n'));
      }
    }

    const parts = [];
    if (sections.preamble) parts.push(sections.preamble);
    if (sections.instruction) parts.push(sections.instruction);
    if (ctxParts.length) parts.push(ctxParts.join('\n\n'));
    if (sections.extraCtx) parts.push(`## Extra Context\n\n${sections.extraCtx}`);
    if (sections.rules.length) parts.push(`## Rules\n\n${sections.rules.map((r) => `- ${r}`).join('\n')}`);
    return parts.join('\n\n---\n\n');
  },
};
