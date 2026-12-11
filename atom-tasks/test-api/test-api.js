'use strict';
// test-api 的 ctx 引擎（松耦合回退）：
// 补注 resolveWorkdir(state, statePath)；回退链：test-design.md → test-scope.md → plan.md。

const fs = require('node:fs');
const path = require('node:path');
const { resolveWorkdir } = require('../../tools/lib/workdir');

module.exports = {
  assemble({ state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [wd.ctx];

    for (const [title, file] of [['Test Design', 'test-design.md'], ['Test Scope', 'test-scope.md'], ['Plan', 'plan.md']]) {
      const p = path.join(runDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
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
