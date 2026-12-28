'use strict';
// tools/lib/workflow-validate.js — 工作流与任务配置纯校验基元（严格 DAG 共享层，零向上依赖）。

const fs = require('node:fs');
const path = require('node:path');
const { validate } = require('./jsonschema');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** output 声明防逃逸（11 §4 / STATE-SPEC §4.3.2 第三形态）：文件与目录均须为
 *  runDir 内相对路径，禁绝对路径与 .. 段。三形态：string / {updates} / {files,dirs}。 */
function safeOutputFiles(decl, where) {
  const files = typeof decl === 'string'
    ? [decl]
    : decl && Array.isArray(decl.updates) ? decl.updates
      : decl && Array.isArray(decl.files) ? [...decl.files, ...((Array.isArray(decl.dirs) && decl.dirs) || [])]
        : [];
  for (const f of files) {
    if (
      typeof f !== 'string' || !f ||
      path.isAbsolute(f) || path.win32.isAbsolute(f) ||
      f.split('/').includes('..') || f.split(path.sep).includes('..') ||
      f.replace(/\\/g, '/').split('/').includes('..')
    ) {
      throw new Error(`${where} 的 output 声明非法: ${JSON.stringify(f)}（须为 runDir 内相对路径，禁绝对路径与 ..）`);
    }
  }
  if (decl && typeof decl === 'object' && Array.isArray(decl.files) && !decl.files.length) {
    throw new Error(`${where} 的 output 声明非法: files 须为非空数组（第三形态 files 必填）`);
  }
}

/**
 * 任务 config 结构校验（07 v1.4）：`atom-tasks/_schema/task-config.schema.json` 驱动。
 * 增量兼容：additionalProperties 放行（新字段不炸旧内核），已知字段严格。
 * 语义级约束（action 与 name 一致性）由 buildGate 在门注册时校验。
 */
function validateTaskConfig(cfg, taskName) {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'atom-tasks', '_schema', 'task-config.schema.json'), 'utf8'));
  const { valid, errors } = validate(schema, cfg);
  if (!valid) throw new Error(`任务 ${taskName} 的 config.json 不符合标准格式: ${errors.join('；')}`);
  if (cfg.name !== taskName) throw new Error(`任务 ${taskName} 的 config.name 不一致: ${cfg.name}`);
  if (cfg.output !== undefined) safeOutputFiles(cfg.output, `任务 ${taskName}`);
  for (const ph of Array.isArray(cfg.phases) ? cfg.phases : []) {
    if (ph.output !== undefined) safeOutputFiles(ph.output, `任务 ${taskName} 相位 ${ph.id}`);
  }
  return true;
}

/** DAG 无环校验（Kahn）：loadWorkflow、pruneStages 与 spliceStages 共用。 */
function assertAcyclic(stages, where) {
  const indeg = new Map(stages.map((s) => [s.task, 0]));
  for (const s of stages) indeg.set(s.task, s.dependOn.length);
  const queue = [...indeg.entries()].filter(([, n]) => n === 0).map(([t]) => t);
  let popped = 0;
  while (queue.length) {
    const t = queue.shift();
    popped++;
    for (const s of stages) {
      if (!s.dependOn.includes(t)) continue;
      indeg.set(s.task, indeg.get(s.task) - 1);
      if (indeg.get(s.task) === 0) queue.push(s.task);
    }
  }
  if (popped !== stages.length) throw new Error(`${where} 的 DAG 存在环`);
}

module.exports = { NAME_RE, safeOutputFiles, validateTaskConfig, assertAcyclic };
