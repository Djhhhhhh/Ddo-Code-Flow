'use strict';
// review 的 ctx 引擎：
// - 注入 resolveWorkdir(state, statePath)、git diff --stat 与变更文件清单；
// - 存在即注：plan.md / spec.md / requirement.md；
// - 三级审阅清单优先级（仅注入命中的最高优先级一份）：
//   1) <workdir>/.ddo/review-checklist.md
//   2) $DDO_HOME/review-checklist.md
//   3) 内置 atom-tasks/review/check-list.md
// - 注入可选多模型列表 state.atomTasks.review.models。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveWorkdir } = require('../../tools/lib/workdir');
const { ddoHome } = require('../../tools/lib/index-registry');

function collectGitDiffSummary(dir) {
  try {
    const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8' });
    if (inside.status !== 0 || String(inside.stdout).trim() !== 'true') return null;
    const status = spawnSync('git', ['status', '--short'], { cwd: dir, encoding: 'utf8' });
    const diffStat = spawnSync('git', ['diff', '--stat', 'HEAD'], { cwd: dir, encoding: 'utf8' });
    const stText = status.status === 0 ? String(status.stdout).trim() : '';
    const diffText = diffStat.status === 0 ? String(diffStat.stdout).trim() : '';
    if (!stText && !diffText) return '工作区当前无未提交差异（若已提交请结合基线分支 `git diff <base>..HEAD` 审阅）。';
    const blocks = [];
    if (stText) blocks.push(`### git status --short\n\`\`\`text\n${stText}\n\`\`\``);
    if (diffText) blocks.push(`### git diff --stat HEAD\n\`\`\`text\n${diffText}\n\`\`\``);
    return blocks.join('\n\n');
  } catch {
    return null;
  }
}

function loadChecklist(workdir) {
  const candidates = [
    { source: 'project', file: path.join(workdir, '.ddo', 'review-checklist.md') },
    { source: 'user', file: path.join(ddoHome(), 'review-checklist.md') },
    { source: 'builtin', file: path.join(__dirname, 'check-list.md') },
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.file) && fs.statSync(c.file).isFile()) {
      return { source: c.source, file: c.file, content: fs.readFileSync(c.file, 'utf8').trim() };
    }
  }
  return null;
}

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [wd.ctx];

    const diffSummary = collectGitDiffSummary(wd.dir);
    if (diffSummary) {
      ctxParts.push(`## Context: 当前变更摘要\n\n${diffSummary}`);
    }

    const models = state && state.atomTasks && state.atomTasks.review && Array.isArray(state.atomTasks.review.models)
      ? state.atomTasks.review.models.filter(Boolean)
      : [];
    if (models.length) {
      ctxParts.push(`## Context: 多模型评审配置\n\n- 参与模型：${models.join('、')}\n- 合并规则：多模型独立指出的同一问题标注 \`[高置信度]\`，单一模型指出标注 \`[待确认]\`，文末注明参与模型列表。`);
    }

    for (const [title, file] of [['Plan', 'plan.md'], ['Alignment Spec', 'spec.md'], ['Requirement', 'requirement.md']]) {
      const p = path.join(runDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
      }
    }

    if (phase === '02') {
      const repPath = path.join(runDir, 'review-report.md');
      if (!fs.existsSync(repPath)) {
        throw new Error(`必需上下文缺失: ${repPath}`);
      }
      ctxParts.push(`## Context: Review Report（待审阅确认）\n\n${fs.readFileSync(repPath, 'utf8').trim()}`);
    } else {
      const cl = loadChecklist(wd.dir);
      if (cl) {
        ctxParts.push(`## Context: 审阅维度清单（来源：${cl.source} · ${cl.file}）\n\n${cl.content}`);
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
