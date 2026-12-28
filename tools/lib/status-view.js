'use strict';
// tools/lib/status-view.js — 只读状态视图与 resume 元数据投影（status / resume / guide 共用）。

const fs = require('node:fs');
const path = require('node:path');
const { readState, assertState } = require('./state');
const { phaseType } = require('./workflow');
const { openGates, fillState } = require('./gate');
const { stageIdOf, phaseOf, tasksDirFor, overlayTasksDirFor } = require('./cli-helpers');

/** 状态细节视图（status 与 resume --run-id 共用）：位置 + gateOptions + availableCommands。 */
function statusView(state, statePath, tasksDir, overlayTasksDir) {
  const positions = state.currentStage.map((entry) => {
    const stage = stageIdOf(entry);
    const phase = phaseOf(entry);
    const gate = state.stages[stage] && state.stages[stage].gate;
    return {
      stage, phase,
      phaseType: phaseType(tasksDir, stage, phase, overlayTasksDir),
      status: state.stages[stage].status,
      ...(gate ? { gate } : {}),
    };
  });

  const gateOptions = [];
  const availableCommands = [];
  if (!state.currentStage.length) {
    availableCommands.push({ cmd: `run finish --state ${statePath} --status done`, desc: '全部阶段完成，收束本次 run' });
  } else {
    const openList = openGates(state, statePath, tasksDir, overlayTasksDir);
    for (const p of positions) {
      const openGate = openList.find((g) => g.stage === p.stage && g.phase === p.phase);
      if (openGate) {
        for (const t of openGate.options) {
          gateOptions.push({ name: t.name, desc: t.desc, action: t.action });
          if (t.action !== 'in-phase') {
            availableCommands.push({ name: t.name, cmd: fillState(t.action, statePath), desc: t.desc });
          }
        }
      } else {
        availableCommands.push({ cmd: `exec --state ${statePath} --task ${p.stage} --phase ${p.phase}`, desc: `执行 ${p.stage}:${p.phase}（组装恰好必需的 prompt）` });
        availableCommands.push({ cmd: `validate --state ${statePath} --task ${p.stage} --phase ${p.phase}`, desc: `校验 ${p.stage}:${p.phase} 产物` });
        availableCommands.push({ cmd: `next --state ${statePath}`, desc: '推进（相位内 / 跨阶段 / DAG 就绪）' });
      }
    }
    for (const id of Object.keys(state.stages)) {
      if (state.stages[id].status !== 'pending') {
        availableCommands.push({ cmd: `rollback --state ${statePath} --stage ${id}`, desc: `回滚 ${id} 阶段（重置为 pending 重做）` });
      }
    }
    availableCommands.push({ cmd: `run finish --state ${statePath} --status aborted`, desc: '中止本次 run' });
  }

  const subflowViews = (state.subflows || []).map((s) => ({
    id: s.id, title: s.title, workflow: s.workflow, status: s.status, atStage: s.atStage,
    statePath: s.statePath, startedAt: s.startedAt,
    ...(s.closedAt ? { closedAt: s.closedAt } : {}),
    ...(s.abandoned ? { abandoned: true } : {}),
  }));
  for (const s of subflowViews.filter((x) => x.status === 'active')) {
    availableCommands.push({ cmd: `status --state ${s.statePath}`, desc: `查看 active 子流程 ${s.id} 当前相位（父流程阻塞中）` });
  }

  const artifactsSummary = state.artifacts
    ? Object.fromEntries(Object.entries(state.artifacts).map(([k, v]) => [
        k, { entries: v.length, files: v.reduce((n, e) => n + (e.files ? e.files.length : 0), 0) },
      ]))
    : undefined;
  return {
    runId: state.runId, title: state.title, currentStage: positions, gateOptions, availableCommands,
    ...(artifactsSummary ? { artifacts: artifactsSummary } : {}),
    ...(subflowViews.length ? { subflows: subflowViews } : {}),
    ...(state.subflow ? { subflowOf: { parentRunId: state.subflow.parentRunId, parentStatePath: state.subflow.parentStatePath, depth: state.subflow.depth } } : {}),
  };
}

/** run 元数据（列清单用）：优先 state.dirs，statePath 结构推导仅作 dirs 缺失的历史回落。 */
function runMeta(state, statePath) {
  if (state.dirs && state.dirs.projectRoot && state.dirs.runDir) {
    return { projectRoot: state.dirs.projectRoot, type: path.basename(path.dirname(state.dirs.runDir)) };
  }
  const parts = statePath.split(path.sep);
  if (parts.length < 5 || parts[parts.length - 5] !== '.ddo' || parts[parts.length - 4] !== 'runs') return {};
  return { projectRoot: parts.slice(0, parts.length - 5).join(path.sep), type: parts[parts.length - 3] };
}

/** 惰性加载：statePath 缺失/结构非法 → null（stale）；合法 → state。 */
function tryLoadState(statePath) {
  try {
    if (!fs.existsSync(statePath)) return null;
    const state = readState(statePath);
    assertState(state);
    return state;
  } catch {
    return null;
  }
}

/** 概要位置（列清单用）：相位类型读取失败时省略，不阻断发现。 */
function summaryPosition(state, tasksDir, entry, overlayTasksDir) {
  const stage = stageIdOf(entry);
  const phase = phaseOf(entry);
  const gate = state.stages[stage] && state.stages[stage].gate;
  let type;
  try {
    type = phaseType(tasksDir, stage, phase, overlayTasksDir);
  } catch {
    type = null;
  }
  return { stage, phase, ...(type ? { phaseType: type } : {}), ...(gate && !gate.decision ? { gateOpen: true } : {}) };
}

/** 概要行（列清单用）：元数据 + 标题 + 位置概要 + 待收束提示。 */
function resumeRow(f, runId, entry, state) {
  const meta = runMeta(state, entry.statePath);
  const tasksDir = tasksDirFor(f, state);
  const overlayTasksDir = overlayTasksDirFor(f, state);
  return {
    runId,
    title: state.title,
    ...(meta.projectRoot ? { projectRoot: meta.projectRoot, type: meta.type } : {}),
    startedAt: state.startedAt,
    currentStage: state.currentStage.map((e) => summaryPosition(state, tasksDir, e, overlayTasksDir)),
    ...(state.currentStage.length ? {} : { completable: true, note: '全部相位完成，待收束（run finish --status done）' }),
  };
}

module.exports = { statusView, runMeta, tryLoadState, summaryPosition, resumeRow };
