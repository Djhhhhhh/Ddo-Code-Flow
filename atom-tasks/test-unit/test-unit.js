'use strict';
// test-unit 的 ctx 引擎（松耦合回退）：
// 补注 resolveWorkdir(state, statePath)；回退链：test-design.md → test-scope.md → plan.md → 项目现有测试命令。

const fs = require('node:fs');
const path = require('node:path');
const { resolveWorkdir } = require('../../tools/lib/workdir');

module.exports = {
  assemble({ state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [wd.ctx];

    const unitMode = (state && state.atomTasks && state.atomTasks['test-design'] && state.atomTasks['test-design'].unitMode) || 'parallel';
    ctxParts.push(`## Context: 单测执行模式\n\n- \`unitMode\`：\`${unitMode}\``);

    for (const [title, file] of [['Test Design', 'test-design.md'], ['Test Scope', 'test-scope.md'], ['Plan', 'plan.md']]) {
      const p = path.join(runDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
      }
    }

    const pkgPath = path.join(wd.dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg && pkg.scripts && Object.keys(pkg.scripts).length) {
          const testLines = Object.entries(pkg.scripts)
            .filter(([k]) => /test|unit|spec/i.test(k))
            .map(([k, v]) => `- \`${k}\`: \`${v}\``);
          if (testLines.length) {
            ctxParts.push(`## Context: 仓库测试命令（package.json）\n\n${testLines.join('\n')}`);
          }
        }
      } catch { /* ignore */ }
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
