'use strict';
// tools/commands/flow.js — 核心流转命令精简入口（exec / validate / next / rollback）。

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, assertState, withStateLock } = require('../lib/state');
const registry = require('../lib/index-registry');
const { assemble, mergeConfig } = require('../lib/assemble');
const { openGates, renderGateOptions, isPresentationValid } = require('../lib/gate');
const { unspliceStages } = require('../lib/workflow');
const journal = require('../lib/journal');
const { executeValidate } = require('../lib/flow-validate');
const { executeNext } = require('../lib/flow-next');
const {
  nowIso, artifactPath, nextDelDir, moveToDel, tasksDirFor, overlayTasksDirFor,
  stageOutputFiles, stageOutputDirs, rollbackResetSet, phaseContext,
} = require('../lib/cli-helpers');

function runExec(f) {
  const statePath = f.state;
  const state = readState(statePath);
  assertState(state);

  const { taskName, phase, taskDir } = phaseContext(f, state, 'exec');
  const { cfg } = mergeConfig(taskDir, state, registry.ddoHome());
  if (cfg.phases) {
    const ids = cfg.phases.map((p) => String(p.id).padStart(2, '0'));
    if (!ids.includes(phase)) throw new Error(`相位未声明: ${phase}（已声明: ${ids.join(', ')}）`);
  } else if (phase !== '01') {
    throw new Error(`相位未声明: ${phase}（该任务为单相位）`);
  }
  return assemble({ taskDir, taskName, phase, state, statePath, ddoHome: registry.ddoHome() });
}

function runValidate(f) {
  return executeValidate(f);
}

function runRollback(f) {
  const statePath = f.state;
  const target = f.stage;
  return withStateLock(statePath, () => {
    const state = readState(statePath);
    assertState(state);
    if (!(target in state.stages)) {
      throw new Error(`stage 不存在: ${target}（现有: ${Object.keys(state.stages).join(', ')}）`);
    }
    if (state.stages[target].status === 'pending') {
      throw new Error(`stage ${target} 为 pending，无可回滚内容`);
    }
    const tasksDir = tasksDirFor(f, state);
    const overlayTasksDir = overlayTasksDirFor(f, state);
    const reset = rollbackResetSet(state.stages, target, state.currentStage);

    const targetGate = openGates(state, statePath, tasksDir, overlayTasksDir).find((g) => g.stage === target);
    if (targetGate && !isPresentationValid(state.stages[target].gate).valid) {
      process.stderr.write(
        `[呈现未更新] ${target}:${targetGate.phase} 的门选项未向用户呈现，或在上次相位内交互后未重新呈现\n` +
        `驳回类回滚同样需要用户先看到选项：跑 gate present --state ${statePath} 呈现后由用户选择\n${renderGateOptions([targetGate])}\n`
      );
      process.exitCode = 1;
      return { blocked: 'gate-unpresented', stage: target };
    }

    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const delDir = nextDelDir(runDir);
    // 先卸载并归档动态缝合节点（防止宿主锚点先将 draft-pack/ 移入 _del/ 导致 overlayTasksDir 消失）
    const unspliced = unspliceStages(state, reset, { runDir, delDir, tasksDir, overlayTasksDir });
    const archived = [...unspliced.archived];
    for (const s of reset) {
      for (const file of stageOutputFiles(tasksDir, s, overlayTasksDir)) {
        const src = artifactPath(runDir, file);
        if (moveToDel(src, file, delDir, s)) archived.push(file);
      }
      for (const dir of stageOutputDirs(tasksDir, s, overlayTasksDir)) {
        const src = artifactPath(runDir, dir);
        if (moveToDel(src, dir, delDir, s)) archived.push(`${dir}/`);
      }
    }

    const rolledBack = [];
    const pathReset = [];
    const clearedGates = [];
    const clearedArtifacts = [...unspliced.clearedArtifacts];
    for (const s of reset) {
      const from = state.stages[s].status;
      state.stages[s] = { ...state.stages[s], status: 'pending', at: nowIso() };
      if (state.stages[s].gate) {
        delete state.stages[s].gate;
        clearedGates.push(s);
      }
      if (state.artifacts && state.artifacts[s]) {
        delete state.artifacts[s];
        clearedArtifacts.push(s);
      }
      if (s === target) rolledBack.push({ stage: s, from, to: 'pending' });
      else pathReset.push(s);
    }
    if (state.artifacts && !Object.keys(state.artifacts).length) delete state.artifacts;
    state.currentStage = [`${target}:01`];
    assertState(state);
    writeState(statePath, state);
    const rbAt = nowIso();
    if (unspliced.removed.length) {
      journal.appendAudit(runDir, {
        event: 'stages-unspliced',
        command: 'rollback',
        stage: target,
        at: rbAt,
        detail: `removed=${unspliced.removed.join(',')}｜restored=${unspliced.restoredBefore.join(',')}`,
      });
    }
    journal.appendAudit(runDir, {
      event: 'rollback', command: 'rollback', stage: target, at: rbAt,
      ...(f.reason ? { note: f.reason } : {}),
    });
    if (f.reason) process.stderr.write(`[rollback] reason: ${f.reason}\n`);
    return {
      rolledBack, pathReset,
      ...(unspliced.removed.length ? { unspliced: unspliced.removed } : {}),
      ...(unspliced.restoredBefore.length ? { restoredBefore: unspliced.restoredBefore } : {}),
      ...(clearedGates.length ? { clearedGates } : {}),
      ...(clearedArtifacts.length ? { clearedArtifacts } : {}),
      ...(archived.length ? { archivedTo: `_del/${path.basename(delDir)}`, archived } : {}),
      currentStage: state.currentStage,
    };
  });
}

function runNext(f, meta) {
  return executeNext(f, meta);
}

const commands = [
  {
    name: 'rollback',
    summary: '回滚指定的一个阶段：DAG 路径重置 + currentStage 回退；重置阶段已声明的旧产物归档至 <runDir>/_del/rollback-<n>/',
    usage: 'rollback --state <path> --stage <stageId> [--reason <text>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--stage', desc: '回滚目标 stageId（每次一个阶段）', required: true },
      { flag: '--reason', desc: '回滚原因（记入 stderr 日志，不写 state）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；归档清单与门声明读取用）' },
    ],
    run: runRollback,
  },
  {
    name: 'exec',
    summary: '执行原子任务：组装「恰好必需」的 prompt（裸文本输出，渐进式加载）',
    usage: 'exec --state <path> --task <name> [--phase <id>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--task', desc: '原子任务名（atom-tasks/<name>/）', required: true },
      { flag: '--phase', desc: '相位 id（两位，缺省 01；须在 config.json phases 声明内）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试/扩展用）' },
    ],
    run: runExec,
    rawOutput: true,
  },
  {
    name: 'validate',
    summary: '产出规范化校验：按任务 output 声明硬校验产物（存在/必填 section/无占位）',
    usage: 'validate --state <path> --task <name> [--phase <id>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--task', desc: '原子任务名（atom-tasks/<name>/）', required: true },
      { flag: '--phase', desc: '相位 id（两位，缺省 01）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试/扩展用）' },
    ],
    run: runValidate,
  },
  {
    name: 'next',
    summary: '推进 currentStage：按任务 phases 声明纯状态推进（相位内 / 跨阶段 / DAG 就绪，06）',
    usage: 'next --state <path> [--decision <name>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--decision', desc: '确认门决议（推进型决议名；门开着时必填，非推进型决议走其声明的命令）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: runNext,
  },
];

module.exports = { commands, runExec, runValidate, runRollback, runNext };
