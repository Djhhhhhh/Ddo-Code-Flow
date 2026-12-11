'use strict';
// task-decompose 的 ctx 引擎（packs/tasking 实验孵化包）：
// 注入生效 workdir 与存在的 plan.md（含 plans/*.md 索引）、spec.md、requirement.md；02 要求 tasks.md 存在。

const fs = require('node:fs');
const path = require('node:path');

function fallbackWorkdirCtx(state, statePath) {
  const g = state && state.git;
  const dir = (g && g.worktreePath) || (state && state.dirs && state.dirs.projectRoot) || path.dirname(statePath);
  return `## Context: 工作目录\n\n- 生效工作目录：${dir}`;
}

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const ctxParts = [fallbackWorkdirCtx(state, statePath)];

    for (const [title, file] of [['Plan', 'plan.md'], ['Alignment Spec', 'spec.md'], ['Requirement', 'requirement.md']]) {
      const p = path.join(runDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
      }
    }

    const plansDir = path.join(runDir, 'plans');
    if (fs.existsSync(plansDir) && fs.statSync(plansDir).isDirectory()) {
      const partsList = fs.readdirSync(plansDir).filter((f) => f.endsWith('.md')).sort();
      if (partsList.length) {
        ctxParts.push(`## Context: Plan 分册清单\n\n${partsList.map((f) => `- ${path.join(plansDir, f)}`).join('\n')}`);
      }
    }

    if (phase === '02') {
      const tasksPath = path.join(runDir, 'tasks.md');
      if (!fs.existsSync(tasksPath)) {
        throw new Error(`必需上下文缺失: ${tasksPath}`);
      }
      ctxParts.push(`## Context: Tasks（待确认）\n\n${fs.readFileSync(tasksPath, 'utf8').trim()}`);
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
