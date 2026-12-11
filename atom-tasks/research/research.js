'use strict';
// research 的 ctx 引擎（松耦合：注入 workdir + 存在的 spec.md / requirement.md，兜底 state.title）。

const fs = require('node:fs');
const path = require('node:path');
const { resolveWorkdir } = require('../../tools/lib/workdir');

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = path.dirname(statePath);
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
