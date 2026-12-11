'use strict';
// spec 的 ctx 引擎（松耦合回退）：
// 注入 workdir；01 优先读 requirement.md，缺失则回退 state.title + 会话需求原文；
// 02 要求 spec.md 存在，可选注入 requirement.md。
// present 钩子扫描 ## 需要用户确认 中 `- **BQ-N**` 生成动态 `回答BQ-N` 门选项。

const fs = require('node:fs');
const path = require('node:path');
const { resolveWorkdir } = require('../../tools/lib/workdir');

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = path.dirname(statePath);
    const ctxParts = [resolveWorkdir(state, statePath).ctx];
    const reqPath = path.join(runDir, 'requirement.md');

    if (phase === '02') {
      if (fs.existsSync(reqPath)) {
        ctxParts.push(`## Context: Requirement\n\n${fs.readFileSync(reqPath, 'utf8').trim()}`);
      }
      const specPath = path.join(runDir, 'spec.md');
      if (!fs.existsSync(specPath)) {
        throw new Error(`必需上下文缺失: ${specPath}`);
      }
      ctxParts.push(`## Context: Alignment Spec（待确认）\n\n${fs.readFileSync(specPath, 'utf8').trim()}`);
    } else {
      if (fs.existsSync(reqPath)) {
        ctxParts.push(`## Context: Requirement\n\n${fs.readFileSync(reqPath, 'utf8').trim()}`);
      } else if (state && state.title) {
        ctxParts.push(`## Context: 启动目标线索（未配置 requirement 阶段，自动回退）\n\n- Run Title：${state.title}\n- 请结合当前会话用户原始需求文本开展对齐。`);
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

  present({ phase, statePath }) {
    if (phase !== '02') return { options: [] };
    const specFile = path.join(path.dirname(statePath), 'spec.md');
    if (!fs.existsSync(specFile)) return { options: [] };
    const lines = fs.readFileSync(specFile, 'utf8').split(/\r?\n/);
    let inSection = false;
    const bqs = [];
    for (const line of lines) {
      if (/^##\s/.test(line)) {
        inSection = /^##\s*需要用户确认/.test(line);
        continue;
      }
      if (!inSection) continue;
      const m = line.match(/^\s*-\s+\*\*(BQ-\d+)\*\*\s*[：:]?\s*(.*)$/);
      if (m) bqs.push({ id: m[1], text: m[2].trim() });
    }
    return {
      options: bqs.map((b) => ({
        name: `回答${b.id}`,
        desc: b.text ? `${b.id}：${b.text}` : `${b.id}（见 spec.md 需要用户确认）`,
        action: 'in-phase',
      })),
    };
  },
};
