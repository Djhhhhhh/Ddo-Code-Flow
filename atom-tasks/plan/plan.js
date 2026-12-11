'use strict';
// plan 的 ctx 与 Profile 路由引擎：
// - 注入 workdir + 存在的 spec.md（缺失回退 requirement.md，均缺回退 state.title）+ 可选 research.md；
// - phase 01 按优先级路由并加载 Scenario Profile：
//   配置优先级：state.atomTasks.plan.profile（非 auto）> state.type（fix→bugfix / refactor→refactor / 其余→feature）
//   查找优先级：<project>/.ddo/profiles/plan/<name>.md > $DDO_HOME/profiles/plan/<name>.md > 内置 profiles/<name>.md

const fs = require('node:fs');
const path = require('node:path');
const { resolveWorkdir } = require('../../tools/lib/workdir');
const { ddoHome } = require('../../tools/lib/index-registry');

const SAFE_PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function resolveProfileName(state) {
  const configured = state && state.atomTasks && state.atomTasks.plan && state.atomTasks.plan.profile;
  if (typeof configured === 'string' && configured.trim() && configured.trim() !== 'auto') {
    const clean = configured.trim();
    if (!SAFE_PROFILE_RE.test(clean)) throw new Error(`plan.profile 名称非法: ${clean}`);
    return clean;
  }
  const runType = (state && state.type) || '';
  if (!runType && state && state.dirs && state.dirs.runDir) {
    const seg = path.basename(path.dirname(state.dirs.runDir));
    if (seg === 'fix' || seg === 'bugfix') return 'bugfix';
    if (seg === 'refactor') return 'refactor';
  }
  if (runType === 'fix' || runType === 'bugfix') return 'bugfix';
  if (runType === 'refactor') return 'refactor';
  return 'feature';
}

function loadProfile(profileName, projectRoot) {
  const candidates = [];
  if (projectRoot) {
    candidates.push({ source: 'project', file: path.join(projectRoot, '.ddo', 'profiles', 'plan', `${profileName}.md`) });
  }
  candidates.push({ source: 'user', file: path.join(ddoHome(), 'profiles', 'plan', `${profileName}.md`) });
  candidates.push({ source: 'builtin', file: path.join(__dirname, 'profiles', `${profileName}.md`) });

  for (const c of candidates) {
    if (fs.existsSync(c.file) && fs.statSync(c.file).isFile()) {
      return { name: profileName, source: c.source, file: c.file, content: fs.readFileSync(c.file, 'utf8').trim() };
    }
  }
  // 自定义名称不存在时回退内置 feature
  const fallback = path.join(__dirname, 'profiles', 'feature.md');
  if (fs.existsSync(fallback)) {
    return { name: 'feature', source: 'builtin-fallback', file: fallback, content: fs.readFileSync(fallback, 'utf8').trim() };
  }
  return null;
}

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [wd.ctx];

    const specPath = path.join(runDir, 'spec.md');
    const reqPath = path.join(runDir, 'requirement.md');
    const researchPath = path.join(runDir, 'research.md');

    if (fs.existsSync(specPath)) {
      ctxParts.push(`## Context: Alignment Spec\n\n${fs.readFileSync(specPath, 'utf8').trim()}`);
    } else if (fs.existsSync(reqPath)) {
      ctxParts.push(`## Context: Requirement（未配置 spec 阶段，自动回退）\n\n${fs.readFileSync(reqPath, 'utf8').trim()}`);
    } else if (state && state.title) {
      ctxParts.push(`## Context: 启动目标线索\n\n- Run Title：${state.title}`);
    }

    if (fs.existsSync(researchPath)) {
      ctxParts.push(`## Context: Research Report\n\n${fs.readFileSync(researchPath, 'utf8').trim()}`);
    }

    if (phase === '02') {
      const planPath = path.join(runDir, 'plan.md');
      if (!fs.existsSync(planPath)) {
        throw new Error(`必需上下文缺失: ${planPath}`);
      }
      ctxParts.push(`## Context: Plan（待确认）\n\n${fs.readFileSync(planPath, 'utf8').trim()}`);
    } else {
      const projectRoot = (state && state.dirs && state.dirs.projectRoot) || wd.dir;
      const profileName = resolveProfileName(state);
      const prof = loadProfile(profileName, projectRoot);
      if (prof) {
        ctxParts.push(`## Scenario Profile\n\n> 当前工程 Profile：\`${prof.name}\`（来源：${prof.source}）\n\n${prof.content}`);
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
