'use strict';
// requirement 的 ctx 引擎（松耦合：注入 workdir 与 state.title 兜底目标线索）。

const { resolveWorkdir } = require('../../tools/lib/workdir');

module.exports = {
  assemble({ state, statePath, sections }) {
    const ctxParts = [resolveWorkdir(state, statePath).ctx];
    if (state && state.title) {
      ctxParts.push(`## Context: 启动目标线索\n\n- Run Title：${state.title}`);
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
