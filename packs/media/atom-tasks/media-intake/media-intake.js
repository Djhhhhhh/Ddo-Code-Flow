'use strict';
// media-intake.js — 注入生效工作目录、启动主题与按 sourceMode 选定的采集 Profile。

const fs = require('node:fs');
const path = require('node:path');
const { VALID_SOURCE_MODES } = require('../../shared/validate-common');

const PROFILES_DIR = path.join(__dirname, 'profiles');

function loadProfiles(sourceMode) {
  const mode = typeof sourceMode === 'string' && sourceMode.trim() ? sourceMode.trim() : 'auto';
  const targets = VALID_SOURCE_MODES.includes(mode) ? [mode] : VALID_SOURCE_MODES;
  return targets
    .map((name) => {
      const p = path.join(PROFILES_DIR, `${name}.md`);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : null;
    })
    .filter(Boolean)
    .join('\n\n---\n\n');
}

module.exports = {
  assemble({ state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const workdir = (state && state.git && state.git.worktreePath)
      || (state && state.dirs && state.dirs.projectRoot)
      || path.dirname(statePath);
    const taskCfg = (state && state.atomTasks && state.atomTasks['media-intake']) || {};
    const sourceMode = taskCfg.sourceMode || 'auto';

    const ctxParts = [
      `## Context: 工作目录与产物目录\n\n- 生效工作目录：${workdir}\n- 本次 Run 产物目录（runDir）：${runDir}\n- 启动主题（Run Title）：${(state && state.title) || ''}\n- 采集模式（sourceMode）：\`${sourceMode}\``,
      `## Context: 采集场景指引（Profiles）\n\n${loadProfiles(sourceMode)}`,
    ];

    const parts = [];
    if (sections.preamble) parts.push(sections.preamble);
    if (sections.instruction) parts.push(sections.instruction);
    parts.push(ctxParts.join('\n\n'));
    if (sections.extraCtx) parts.push(`## Extra Context\n\n${sections.extraCtx}`);
    if (sections.rules.length) parts.push(`## Rules\n\n${sections.rules.map((r) => `- ${r}`).join('\n')}`);
    return parts.join('\n\n---\n\n');
  },
};
