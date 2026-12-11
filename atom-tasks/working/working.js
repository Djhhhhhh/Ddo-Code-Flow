'use strict';
// working 的 ctx 引擎（松耦合回退）：
// 必注 resolveWorkdir(state, statePath) 与 runDir；
// 存在即注：plan.md → research.md → spec.md → requirement.md，全缺失时回退 state.title（零前置亦不报错）。

const fs = require('node:fs');
const path = require('node:path');
const { resolveWorkdir } = require('../../tools/lib/workdir');

module.exports = {
  assemble({ state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [
      `${wd.ctx}\n- Run 目录（过程产出归属）：${runDir}`,
    ];

    let injected = false;
    const candidates = [
      ['Plan', 'plan.md'],
      ['Research Report', 'research.md'],
      ['Alignment Spec', 'spec.md'],
      ['Requirement', 'requirement.md'],
    ];
    for (const [title, file] of candidates) {
      const p = path.join(runDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
        injected = true;
      }
    }
    if (!injected && state && state.title) {
      ctxParts.push(`## Context: 任务目标\n\n- Run Title：${state.title}\n- 请结合当前会话用户原始要求在目标目录完成非代码交付物。`);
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
