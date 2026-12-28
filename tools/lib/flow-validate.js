'use strict';
// tools/lib/flow-validate.js — validate 核心校验逻辑（含复合产物 { files, dirs } Schema 闭环）。

const fs = require('node:fs');
const path = require('node:path');
const { readState, assertState } = require('./state');
const { loadTaskSchema, validateArtifact, loadTaskValidator, runTaskValidator, selectPrimaryOutput } = require('./output-schema');
const { artifactPath, phaseContext } = require('./cli-helpers');

/** 从 output 声明（string 或复合 { files }）按与 assemble.js 同源规则选取契约校验主目标文件。 */
function selectSchemaTargets(decl, files, resolved, schema) {
  const primary = selectPrimaryOutput(decl, schema);
  if (!primary) return [];
  const idx = files.indexOf(primary);
  return idx >= 0 ? [{ rel: files[idx], abs: resolved[idx] }] : [{ rel: files[0], abs: resolved[0] }];
}

function executeValidate(f) {
  const statePath = f.state;
  const state = readState(statePath);
  assertState(state);

  const { taskName, phase, taskDir } = phaseContext(f, state, '校验');
  const cfg = JSON.parse(fs.readFileSync(path.join(taskDir, 'config.json'), 'utf8'));

  let decl = null;
  if (Array.isArray(cfg.phases)) {
    const entry = cfg.phases.find((p) => String(p.id).padStart(2, '0') === phase);
    if (!entry) throw new Error(`相位未声明: ${phase}（已声明: ${cfg.phases.map((p) => p.id).join(', ')}）`);
    decl = entry.output || null;
  } else {
    if (phase !== '01') throw new Error(`相位未声明: ${phase}（该任务为单相位）`);
    decl = cfg.output || null;
  }
  if (!decl) return { validated: null, reason: '任务未声明产出' };

  const schema = loadTaskSchema(taskDir, taskName);
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
  const files = typeof decl === 'string'
    ? [decl]
    : (decl.updates || (Array.isArray(decl.files) ? decl.files : []));
  const dirs = decl && Array.isArray(decl.dirs) ? decl.dirs : [];
  const resolved = files.map((file) => artifactPath(runDir, file));
  const missing = resolved.filter((abs) => !fs.existsSync(abs));
  for (const d of dirs) {
    const abs = artifactPath(runDir, d);
    const okDir = fs.existsSync(abs) && fs.statSync(abs).isDirectory()
      && fs.readdirSync(abs).some((n) => {
        try { return fs.statSync(path.join(abs, n)).isFile(); } catch { return false; }
      });
    if (!okDir) missing.push(abs);
  }

  const errors = [];
  const warnings = [];
  const isCreatePhase = typeof decl === 'string' || Array.isArray(decl.files);
  if (isCreatePhase && schema && !missing.length && resolved.length) {
    const targets = selectSchemaTargets(decl, files, resolved, schema);
    for (const target of targets) {
      const errs = validateArtifact(schema, fs.readFileSync(target.abs, 'utf8'));
      if (targets.length > 1) errors.push(...errs.map((e) => `[${target.rel}] ${e}`));
      else errors.push(...errs);
    }
  }
  // 可插拔语义校验钩子（WS-9）：结构校验通过后追加执行，不改变 updates 弱校验语义
  if (isCreatePhase && !missing.length && !errors.length) {
    const validator = loadTaskValidator(taskDir, cfg);
    if (validator) {
      const hookRes = runTaskValidator(validator, {
        runDir,
        projectRoot: (state.dirs && state.dirs.projectRoot) || null,
        state,
        phase,
        files: resolved,
      });
      if (hookRes.warnings.length) warnings.push(...hookRes.warnings);
      if (!hookRes.ok) errors.push(...hookRes.errors);
    }
  }

  if (missing.length || errors.length) {
    const detail = [];
    if (missing.length) detail.push(`缺失: ${missing.join('；')}`);
    if (errors.length) detail.push(`结构: ${errors.join('；')}`);
    process.stderr.write(`[校验不通过] ${detail.join('，')}\n`);
    process.exitCode = 1;
    return { validated: false, missing, errors, ...(warnings.length ? { warnings } : {}) };
  }
  if (warnings.length) {
    process.stderr.write(`[校验提示] ${warnings.join('；')}\n`);
    return { validated: true, warnings };
  }
  return { validated: true };
}

module.exports = { executeValidate, selectSchemaTargets };
