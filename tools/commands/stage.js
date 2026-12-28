'use strict';
// tools/commands/stage.js — 主流程动态 DAG 阶段操作命令（stage splice）。

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, assertState, withStateLock } = require('../lib/state');
const sources = require('../lib/sources');
const { loadWorkflow, spliceStages } = require('../lib/workflow');
const journal = require('../lib/journal');
const {
  NAME_RE, UsageError, nowIso, tasksDirFor, overlayTasksDirFor,
} = require('../lib/cli-helpers');

function canonicalPath(p) {
  const abs = path.resolve(p);
  try {
    return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function listCustomTasks(tasksDir) {
  if (!fs.existsSync(tasksDir) || !fs.statSync(tasksDir).isDirectory()) return [];
  return fs.readdirSync(tasksDir, { withFileTypes: true })
    .filter((d) => !d.name.startsWith('_') && !d.name.startsWith('.') && sources.hasTask(tasksDir, d.name))
    .map((d) => d.name)
    .sort();
}

function listDraftWorkflows(workflowsDir) {
  if (!fs.existsSync(workflowsDir) || !fs.statSync(workflowsDir).isDirectory()) return [];
  return fs.readdirSync(workflowsDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5))
    .sort();
}

function stageSplice(f) {
  const statePath = path.resolve(f.state);
  const after = f.after;
  const before = f.before;
  if (!NAME_RE.test(after)) throw new UsageError(`stage splice: --after 非法: ${after}`);
  if (!NAME_RE.test(before)) throw new UsageError(`stage splice: --before 非法: ${before}`);
  if (f.workflow !== undefined && !NAME_RE.test(f.workflow)) {
    throw new UsageError(`stage splice: --workflow 非法: ${f.workflow}`);
  }

  const fromDir = path.resolve(f.from);
  if (!fs.existsSync(fromDir) || !fs.statSync(fromDir).isDirectory()) {
    throw new Error(`stage splice: 草稿 Pack 目录不存在: ${fromDir}`);
  }
  const manifestPath = path.join(fromDir, 'pack.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`stage splice: 缺少 pack.json: ${manifestPath}`);
  }
  let rawManifest;
  try {
    rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    throw new Error(`stage splice: pack.json 解析失败: ${e.message}`);
  }
  const packInfo = sources.validatePackManifest(rawManifest, fromDir);

  let workflowName = f.workflow;
  if (!workflowName) {
    const available = listDraftWorkflows(packInfo.workflowsDir);
    if (available.length === 1) {
      workflowName = available[0];
    } else if (available.length === 0) {
      throw new Error(`stage splice: 草稿 Pack 不含任何 workflow 预设（查找: ${packInfo.workflowsDir}）`);
    } else {
      throw new Error(
        `stage splice: 草稿 Pack 含多个 workflow 预设（${available.join(', ')}），请显式传 --workflow <name>`
      );
    }
  }
  const draftPreset = loadWorkflow(packInfo.workflowsDir, workflowName);

  return withStateLock(statePath, () => {
    const state = readState(statePath);
    assertState(state);
    const tasksDir = tasksDirFor(f, state);
    const overlayTasksDir = overlayTasksDirFor(f, state);
    const customTasks = listCustomTasks(packInfo.tasksDir);
    if (customTasks.length) {
      if (!overlayTasksDir) {
        throw new Error(
          `stage splice: 草稿包包含自定义原子任务（${customTasks.join(', ')}），但当前 run 未绑定 dirs.overlayTasksDir（请确认启动时通过预设 overlayTasksDir 或 --overlay-tasks-dir 预绑定 ${packInfo.tasksDir}）`
        );
      }
      if (canonicalPath(packInfo.tasksDir) !== canonicalPath(overlayTasksDir)) {
        throw new Error(
          `stage splice: 草稿包 tasksDir（${packInfo.tasksDir}）与当前 run 冻结的 dirs.overlayTasksDir（${overlayTasksDir}）不一致——请调整 pack.json 的 tasksDir 或将草稿包放回约定位置`
        );
      }
    }
    const now = nowIso();
    const { inserted, beforeDependOn } = spliceStages(state, {
      after,
      before,
      draftPreset,
      tasksDir,
      overlayTasksDir,
      now,
    });
    assertState(state);
    writeState(statePath, state);
    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
    journal.appendAudit(runDir, {
      event: 'stages-spliced',
      command: 'stage splice',
      stage: after,
      at: now,
      detail: `before=${before}｜workflow=${draftPreset.name}｜inserted=${inserted.join(',')}`,
    });
    return {
      spliced: true,
      after,
      before,
      workflow: draftPreset.name,
      inserted,
      beforeDependOn,
      overlayTasksDir,
    };
  });
}

const commands = [
  {
    name: 'stage splice',
    summary: '动态 DAG 缝合：校验草稿 Pack 后将其 workflow 阶段原子插入主流程 after→before 锚点间，并补填默认可配置项',
    usage: 'stage splice --state <path> --after <stageId> --before <stageId> --from <draftPackDir> [--workflow <name>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--after', desc: '上游锚点 stageId（须在 state.stages 内）', required: true },
      { flag: '--before', desc: '下游锚点 stageId（须为 pending、依赖 --after 且未被缝合）', required: true },
      { flag: '--from', desc: '草稿 Pack 根目录路径（含 pack.json 与 workflows/）', required: true },
      { flag: '--workflow', desc: '草稿预设名（省略且草稿包仅含 1 个预设时自动选中）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省沿用 state.dirs.tasksDir > 仓库 atom-tasks/）' },
    ],
    run: stageSplice,
  },
];

module.exports = { commands, stageSplice };
