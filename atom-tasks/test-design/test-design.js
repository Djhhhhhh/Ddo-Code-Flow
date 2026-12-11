'use strict';
// test-design 的 ctx 引擎（松耦合回退）：
// - 注入 resolveWorkdir(state, statePath)、项目现有测试脚本（package.json scripts）、capabilities 与 unitMode 配置；
// - 优先读 test-scope.md，缺失回退 plan.md / spec.md / requirement.md（存在即注，不报错）；
// - 02 要求 test-design.md 存在。

const fs = require('node:fs');
const path = require('node:path');
const { resolveWorkdir } = require('../../tools/lib/workdir');

function readTestScripts(workdir) {
  const pkgPath = path.join(workdir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const scripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : null;
    if (!scripts || !Object.keys(scripts).length) return null;
    return Object.entries(scripts)
      .filter(([k]) => /test|spec|e2e|check|lint/i.test(k))
      .map(([k, v]) => `- \`${k}\`: \`${v}\``)
      .join('\n') || null;
  } catch {
    return null;
  }
}

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [wd.ctx];

    const tdCfg = (state && state.atomTasks && state.atomTasks['test-design']) || {};
    const capabilities = Array.isArray(tdCfg.capabilities) ? tdCfg.capabilities : ['unit', 'api', 'e2e'];
    const unitMode = tdCfg.unitMode || 'parallel';
    ctxParts.push([
      '## Context: 测试配置旋钮',
      `- \`capabilities\`：\`${JSON.stringify(capabilities)}\``,
      `- \`unitMode\`：\`${unitMode}\`（默认并行，免弹窗询问）`,
      `- 若启用 \`e2e\`，建议先跑 \`deps check --state ${statePath} --task test-e2e\` 并综合宿主内置浏览器/MCP 能力判定自动执行或人工降级。`,
    ].join('\n'));

    const scripts = readTestScripts(wd.dir);
    if (scripts) {
      ctxParts.push(`## Context: 项目现有测试脚本（package.json）\n\n${scripts}`);
    }

    for (const [title, file] of [
      ['Test Scope', 'test-scope.md'],
      ['Plan', 'plan.md'],
      ['Alignment Spec', 'spec.md'],
      ['Requirement', 'requirement.md'],
    ]) {
      const p = path.join(runDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
      }
    }

    if (phase === '02') {
      const designPath = path.join(runDir, 'test-design.md');
      if (!fs.existsSync(designPath)) {
        throw new Error(`必需上下文缺失: ${designPath}`);
      }
      ctxParts.push(`## Context: Test Design（待确认）\n\n${fs.readFileSync(designPath, 'utf8').trim()}`);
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
