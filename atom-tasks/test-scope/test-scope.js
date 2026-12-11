'use strict';
// test-scope 的 ctx 引擎：
// - subflow 模式（state.subflow.parentStatePath 存在）：自动读取父 run .state.json，
//   继承父 run title、resolveWorkdir(parentState)、父工作区 git diff --name-only 与父 runDir 的 requirement/spec/plan 目标摘要；
// - 独立运行模式：注入当前 resolveWorkdir(state, statePath)、state.title 与当前 git diff --name-only。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveWorkdir } = require('../../tools/lib/workdir');

function collectChangedFiles(dir, mainBranch) {
  try {
    const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8' });
    if (inside.status !== 0 || String(inside.stdout).trim() !== 'true') return [];
    const files = new Set();
    const addLines = (r) => {
      if (r.status !== 0) return;
      for (const l of String(r.stdout || '').split(/\r?\n/)) {
        const t = l.trim();
        if (t && !t.startsWith('.ddo/')) files.add(t);
      }
    };
    addLines(spawnSync('git', ['diff', '--name-only'], { cwd: dir, encoding: 'utf8' }));
    addLines(spawnSync('git', ['diff', '--name-only', '--cached'], { cwd: dir, encoding: 'utf8' }));
    if (mainBranch) {
      addLines(spawnSync('git', ['diff', '--name-only', `${mainBranch}...HEAD`], { cwd: dir, encoding: 'utf8' }));
    }
    return [...files].sort();
  } catch {
    return [];
  }
}

function summarizeDoc(filePath, maxLines = 40) {
  const lines = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n…（已截断，完整文档见 ${filePath}）`;
}

module.exports = {
  assemble({ state, statePath, sections }) {
    const ctxParts = [];
    const parentStatePath = state && state.subflow && state.subflow.parentStatePath;
    let effectiveWorkdir;
    let mainBranch = (state && state.git && state.git.mainBranch) || '';
    let docSearchDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);

    if (parentStatePath && fs.existsSync(parentStatePath)) {
      const parentState = JSON.parse(fs.readFileSync(parentStatePath, 'utf8'));
      const parentWd = resolveWorkdir(parentState, parentStatePath);
      effectiveWorkdir = parentWd.dir;
      mainBranch = (parentState.git && parentState.git.mainBranch) || mainBranch;
      docSearchDir = (parentState.dirs && parentState.dirs.runDir) || path.dirname(parentStatePath);

      ctxParts.push(parentWd.ctx);
      ctxParts.push([
        '## Context: Subflow 父 Run 继承信息',
        `- 触发模式：\`subflow\`（父 Run ID：\`${parentState.runId || state.subflow.parentRunId || ''}\`）`,
        `- 父 Run Title：${parentState.title || ''}`,
        `- 父 Run 目录：\`${docSearchDir}\``,
      ].join('\n'));
    } else {
      const wd = resolveWorkdir(state, statePath);
      effectiveWorkdir = wd.dir;
      ctxParts.push(wd.ctx);
      if (state && state.title) {
        ctxParts.push(`## Context: 独立测试目标\n\n- 触发模式：独立运行\n- Run Title：${state.title}`);
      }
    }

    const changed = collectChangedFiles(effectiveWorkdir, mainBranch);
    ctxParts.push(
      '## Context: 工作区变更文件清单（git diff --name-only）\n\n' +
      (changed.length ? changed.map((f) => `- \`${f}\``).join('\n') : '- （未检测到 git 变更文件，请结合用户输入与代码现状界定范围）'),
    );

    for (const [title, file] of [['Plan 摘要', 'plan.md'], ['Spec 摘要', 'spec.md'], ['Requirement 摘要', 'requirement.md']]) {
      const p = path.join(docSearchDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}（${file}）\n\n${summarizeDoc(p)}`);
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
