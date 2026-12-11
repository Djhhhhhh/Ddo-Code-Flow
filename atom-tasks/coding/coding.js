'use strict';
// coding 的 ctx 引擎（松耦合回退）：
// 必注 resolveWorkdir(state, statePath) 与当前 git 分支；
// 按存在即注回退链注入：tasks.md（或 tasks/tasks.md / tasks/task-*.md）→ plan.md（含 plans/*.md 索引）→ spec.md → requirement.md；
// 任意一项存在即可启动，全缺失时提示结合用户原始目标与仓库现状推进（绝不因缺 plan.md 崩溃）。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveWorkdir } = require('../../tools/lib/workdir');

function currentBranch(dir) {
  try {
    const r = spawnSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8' });
    if (r.status === 0 && String(r.stdout).trim()) return String(r.stdout).trim();
  } catch { /* non-git */ }
  return null;
}

module.exports = {
  assemble({ state, statePath, sections }) {
    const runDir = path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const br = currentBranch(wd.dir) || (state && state.git && state.git.branch) || null;
    const ctxParts = [
      wd.ctx + (br ? `\n- 当前 Git 分支：${br}` : ''),
    ];

    let injectedAnyUpstream = false;
    const pushIfExists = (title, rel) => {
      const p = path.join(runDir, rel);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
        injectedAnyUpstream = true;
        return true;
      }
      return false;
    };

    // 1. 可选任务切片（packs/tasking 产物：优先 tasks.md，兼容 tasks/tasks.md 与旧 tasks/task-*.md）
    if (!pushIfExists('Tasks（垂直切片清单）', 'tasks.md')) {
      if (!pushIfExists('Tasks（垂直切片清单）', path.join('tasks', 'tasks.md'))) {
        const legacyTasksDir = path.join(runDir, 'tasks');
        if (fs.existsSync(legacyTasksDir) && fs.statSync(legacyTasksDir).isDirectory()) {
          const files = fs.readdirSync(legacyTasksDir).filter((f) => /^task-.*\.md$/.test(f)).sort();
          if (files.length) {
            const body = files.map((f) => `### ${f}\n\n${fs.readFileSync(path.join(legacyTasksDir, f), 'utf8').trim()}`).join('\n\n');
            ctxParts.push(`## Context: Tasks\n\n${body}`);
            injectedAnyUpstream = true;
          }
        }
      }
    }

    // 2. Plan（含可选 plans/*.md 索引清单）
    if (pushIfExists('Plan', 'plan.md')) {
      const plansDir = path.join(runDir, 'plans');
      if (fs.existsSync(plansDir) && fs.statSync(plansDir).isDirectory()) {
        const partsList = fs.readdirSync(plansDir).filter((f) => f.endsWith('.md')).sort();
        if (partsList.length) {
          ctxParts.push(`## Context: Plan 分册索引（按需阅读）\n\n${partsList.map((f) => `- ${path.join(plansDir, f)}`).join('\n')}`);
        }
      }
    }

    // 3. Spec 与 Requirement（存在即注）
    pushIfExists('Alignment Spec', 'spec.md');
    pushIfExists('Requirement', 'requirement.md');

    if (!injectedAnyUpstream) {
      const titleLine = state && state.title ? `- Run Title：${state.title}\n` : '';
      ctxParts.push(`## Context: 裸跑兜底提示\n\n${titleLine}- 未检测到上游 plan.md / spec.md / requirement.md，请依据当前会话用户原始目标与工作区代码现状直接实施。`);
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
