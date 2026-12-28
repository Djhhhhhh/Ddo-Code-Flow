'use strict';
/**
 * packs/adopt/atom-tasks/adopt-analyze/validate.js
 * 硬校验 <runDir>/draft-pack/ 纯净性与可缝合性：
 * 1. pack.json 存在且通过 sources.validatePackManifest；
 * 2. workflows/ 至少 1 个合法无环预设；
 * 3. atom-tasks/ 内自定义草稿任务结构完整、符合 task-config schema 且不与 builtin/user/packs 重名；
 * 4. 草稿预设引用的每个任务均可通过 overlayTasksDir 正常解析（允许复用内置 core 任务）；
 * 5. draft-pack/ 目录树不含 .venv / venv / node_modules / __pycache__ 及悬空或逃逸软链。
 */

const fs = require('node:fs');
const path = require('node:path');

const FORBIDDEN_DIRS = new Set(['.venv', 'venv', 'node_modules', '__pycache__']);

function resolveToolsLibDir() {
  const candidates = [];
  if (require.main && require.main.filename) {
    candidates.push(path.join(path.dirname(require.main.filename), 'lib'));
  }
  candidates.push(path.resolve(__dirname, '..', '..', '..', '..', 'tools', 'lib'));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'sources.js')) && fs.existsSync(path.join(dir, 'workflow.js'))) {
      return dir;
    }
  }
  throw new Error('adopt-analyze/validate.js 无法定位引擎 tools/lib 目录');
}

function scanDraftPackTree(rootDir, errors) {
  const resolvedRoot = path.resolve(rootDir);
  let realRoot = resolvedRoot;
  try { realRoot = fs.realpathSync(resolvedRoot); } catch { /* fallback */ }

  const stack = [resolvedRoot];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      const rel = path.relative(resolvedRoot, full);
      if (FORBIDDEN_DIRS.has(ent.name)) {
        errors.push(`draft-pack 不允许包含运行依赖目录 "${rel}"（请将依赖隔离到 <runDir>/sandbox/）`);
        continue;
      }
      let lst;
      try { lst = fs.lstatSync(full); } catch { continue; }
      if (lst.isSymbolicLink()) {
        try {
          const realTarget = fs.realpathSync(full);
          const diff = path.relative(realRoot, realTarget);
          if (diff.startsWith('..') || path.isAbsolute(diff)) {
            errors.push(`draft-pack 包含越界符号链接 "${rel}" -> ${realTarget}（禁止指向草稿包外部）`);
          }
        } catch {
          errors.push(`draft-pack 包含悬空符号链接 "${rel}"`);
        }
        continue;
      }
      if (lst.isDirectory()) stack.push(full);
    }
  }
}

function canonicalPath(p) {
  const abs = path.resolve(p);
  try {
    return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

module.exports = function validateAdoptAnalyze({ runDir, state }) {
  const errors = [];
  const warnings = [];
  const draftPackDir = path.join(runDir, 'draft-pack');
  if (!fs.existsSync(draftPackDir) || !fs.statSync(draftPackDir).isDirectory()) {
    return { ok: false, errors: ['缺少草稿包目录 <runDir>/draft-pack/'], warnings };
  }

  scanDraftPackTree(draftPackDir, errors);

  const manifestPath = path.join(draftPackDir, 'pack.json');
  if (!fs.existsSync(manifestPath)) {
    errors.push('draft-pack/ 缺少必填 pack.json');
    return { ok: false, errors, warnings };
  }

  const libDir = resolveToolsLibDir();
  const sources = require(path.join(libDir, 'sources'));
  const { loadWorkflow, validateTaskConfig } = require(path.join(libDir, 'workflow'));

  let rawManifest;
  try {
    rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    errors.push(`draft-pack/pack.json 解析失败: ${e.message}`);
    return { ok: false, errors, warnings };
  }

  let packInfo;
  try {
    packInfo = sources.validatePackManifest(rawManifest, draftPackDir);
  } catch (e) {
    errors.push(`draft-pack/pack.json 校验失败: ${e.message}`);
    return { ok: false, errors, warnings };
  }

  // 校验草稿自定义任务（结构合法、与冻结 overlayTasksDir 对齐且不与 builtin/user/packs 重名）
  const baseSources = sources.taskSources(null);
  const frozenOverlay = state && state.dirs && state.dirs.overlayTasksDir;
  if (fs.existsSync(packInfo.tasksDir) && fs.statSync(packInfo.tasksDir).isDirectory()) {
    const taskDirs = fs.readdirSync(packInfo.tasksDir, { withFileTypes: true })
      .filter((d) => !d.name.startsWith('_') && !d.name.startsWith('.') && d.isDirectory());
    if (taskDirs.length && frozenOverlay && canonicalPath(packInfo.tasksDir) !== canonicalPath(frozenOverlay)) {
      errors.push(
        `draft-pack/pack.json 的 tasksDir（${packInfo.tasksDir}）与当前 run 冻结的 dirs.overlayTasksDir（${frozenOverlay}）不一致，请将 tasksDir 设为 "atom-tasks"`
      );
    }
    for (const d of taskDirs) {
      const taskName = d.name;
      const tDir = path.join(packInfo.tasksDir, taskName);
      const cfgFile = path.join(tDir, 'config.json');
      const promptFile = path.join(tDir, 'prompt.md');
      if (!fs.existsSync(cfgFile) || !fs.existsSync(promptFile)) {
        errors.push(`草稿任务 ${taskName} 结构不完整（需同时包含 config.json 与 prompt.md）`);
        continue;
      }
      for (const src of baseSources) {
        if (sources.hasTask(src.dir, taskName)) {
          errors.push(`草稿任务同名冲突: ${taskName} 与现有源 ${src.kind} (${path.join(src.dir, taskName)}) 重名，请重命名草稿任务`);
        }
      }
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
        validateTaskConfig(cfg, taskName);
      } catch (e) {
        errors.push(`草稿任务 ${taskName} config.json 非法: ${e.message}`);
      }
    }
  }

  // 校验草稿工作流（至少 1 个合法无环预设，且所有阶段任务可经 overlay 解析）
  if (!fs.existsSync(packInfo.workflowsDir) || !fs.statSync(packInfo.workflowsDir).isDirectory()) {
    errors.push(`draft-pack 缺少工作流目录: ${path.relative(draftPackDir, packInfo.workflowsDir)}`);
  } else {
    const wfFiles = fs.readdirSync(packInfo.workflowsDir).filter((f) => f.endsWith('.json')).sort();
    if (!wfFiles.length) {
      errors.push('draft-pack/workflows/ 至少需要包含 1 个工作流预设 JSON');
    }
    for (const file of wfFiles) {
      const wfName = file.slice(0, -5);
      let preset;
      try {
        preset = loadWorkflow(packInfo.workflowsDir, wfName);
      } catch (e) {
        errors.push(`草稿工作流 ${wfName} 非法: ${e.message}`);
        continue;
      }
      for (const st of preset.stages) {
        if (st.when !== undefined) {
          errors.push(`草稿工作流 ${wfName} 任务 ${st.task} 不支持 when 条件裁剪，请直接产出确定拓扑`);
        }
        if (state && state.stages && (st.task in state.stages)) {
          errors.push(`草稿工作流 ${wfName} 的阶段 ${st.task} 与当前主流程已有阶段重名，请重命名草稿阶段`);
        }
        try {
          const found = sources.findTaskDir(null, st.task, packInfo.tasksDir);
          if (!found) {
            errors.push(`草稿工作流 ${wfName} 引用了不存在的任务: ${st.task}`);
          }
        } catch (e) {
          errors.push(`草稿工作流 ${wfName} 任务 ${st.task} 解析冲突: ${e.message}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
};
