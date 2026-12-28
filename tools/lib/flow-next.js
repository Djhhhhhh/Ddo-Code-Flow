'use strict';
// tools/lib/flow-next.js — next 核心状态推进逻辑（全 RMW 临界区由 withStateLock 保护）。

const path = require('node:path');
const { readState, writeState, assertState, withStateLock } = require('./state');
const { phaseType, nextPhase, readyStages, statusForPhase, buildGate, isAdvancing } = require('./workflow');
const { activeSubflows } = require('./subflow');
const { openGates, renderGateOptions, isPresentationValid } = require('./gate');
const journal = require('./journal');
const {
  UsageError, nowIso, stageIdOf, phaseOf, tasksDirFor, overlayTasksDirFor, phaseOutputDecl, snapshotArtifacts,
} = require('./cli-helpers');

function executeNext(f, meta) {
  const statePath = f.state;
  return withStateLock(statePath, () => {
    const state = readState(statePath);
    assertState(state);
    if (!state.currentStage.length) throw new Error('无待推进阶段（run 已结束或未启动）');
    const tasksDir = tasksDirFor(f, state);
    const overlayTasksDir = overlayTasksDirFor(f, state);
    const now = nowIso();

    const activeSf = activeSubflows(state);
    if (activeSf.length) {
      process.stderr.write(
        `[子流程未收口] ${activeSf.map((s) => `${s.id}（挂靠 ${s.atStage}）active`).join('；')}——父流程暂停推进\n` +
        `先以子 statePath 驱动子流程循环至完成（currentStage 空），再收口：\n` +
        activeSf.map((s) => `  subflow close --state ${statePath} --id ${s.id}（放弃加 --abandon）｜子 state: ${s.statePath}`).join('\n') +
        '\n'
      );
      process.exitCode = 1;
      return { blocked: 'subflow-active', subflows: activeSf };
    }

    const gates = openGates(state, statePath, tasksDir, overlayTasksDir);
    const gateJson = () => gates.map(({ stage, phase, options }) => ({ stage, phase, options }));
    const decision = f.decision;
    if (gates.length) {
      if (decision === undefined) {
        process.stderr.write(
          `[确认门未关闭] ${gates.map((g) => `${g.stage}:${g.phase} 需用户决议`).join('；')}\n` +
          `先跑 gate present --state ${statePath} 取统一交互 payload 并呈现给用户，用户选择后按 dispatch 处理：\n${renderGateOptions(gates)}\n`
        );
        process.exitCode = 1;
        return { blocked: 'gate-open', gates: gateJson() };
      }
      for (const g of gates) {
        const hit = g.options.find((t) => t.name === decision);
        if (!hit) {
          throw new UsageError(`未知决议: ${decision}（${g.stage}:${g.phase} 声明: ${g.options.map((t) => t.name).join(', ')}）`);
        }
        if (hit.action === 'in-phase') {
          throw new Error(`决议 ${decision} 是相位内交互（${hit.desc}）——按该相位 prompt 的行为定义处理，不走 next`);
        }
        if (!isAdvancing(hit.action)) {
          throw new Error(`决议 ${decision} 的动作不是推进（${hit.action}）——请执行该声明的命令`);
        }
      }
      const invalid = gates.filter((g) => !isPresentationValid(state.stages[g.stage].gate).valid);
      if (invalid.length) {
        process.stderr.write(
          `[呈现未更新] ${invalid.map((g) => `${g.stage}:${g.phase}`).join('；')} 的门选项未向用户呈现，或在上次相位内交互后未重新呈现\n` +
          `先跑 gate present --state ${statePath} 把选项呈现给用户，获得用户明确选择后再决议：\n${renderGateOptions(gates)}\n`
        );
        process.exitCode = 1;
        return { blocked: 'gate-unpresented', gates: gateJson() };
      }
    } else if (decision !== undefined) {
      throw new UsageError('--decision 仅在存在未关闭确认门时使用');
    }

    const advanced = [];
    const finished = [];
    const closedGates = [];
    const nextEntries = [];
    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const artifactsRecorded = [];
    for (const entry of state.currentStage) {
      const stageId = stageIdOf(entry);
      const phase = phaseOf(entry);
      const decl = phaseOutputDecl(tasksDir, stageId, phase, overlayTasksDir);
      if (!decl) continue;
      const isHuman = phaseType(tasksDir, stageId, phase, overlayTasksDir) === 'human';
      const updatesDecl = decl && typeof decl === 'object' && Array.isArray(decl.updates);
      if (isHuman && (!updatesDecl || decision === undefined)) continue;
      const { files: regFiles, missing } = snapshotArtifacts(runDir, decl);
      state.artifacts = state.artifacts || {};
      state.artifacts[stageId] = [...(state.artifacts[stageId] || []), { phase, recordedAt: now, trigger: 'next', files: regFiles }];
      artifactsRecorded.push({ stage: stageId, phase, files: regFiles.length, ...(missing.length ? { missing } : {}) });
    }
    for (const entry of state.currentStage) {
      const stageId = stageIdOf(entry);
      if (!(stageId in state.stages)) throw new Error(`stage 不存在: ${stageId}（现有: ${Object.keys(state.stages).join(', ')}）`);
      const phase = phaseOf(entry);
      if (decision !== undefined && state.stages[stageId].gate && !state.stages[stageId].gate.decision) {
        state.stages[stageId].gate = { ...state.stages[stageId].gate, decision, closedAt: now };
        closedGates.push({ stage: stageId, decision });
      }
      const np = nextPhase(tasksDir, stageId, phase, overlayTasksDir);
      if (np) {
        state.stages[stageId] = { ...state.stages[stageId], status: statusForPhase(phaseType(tasksDir, stageId, np, overlayTasksDir)), at: now };
        nextEntries.push(`${stageId}:${np}`);
        advanced.push({ stage: stageId, from: entry, to: `${stageId}:${np}` });
      } else {
        state.stages[stageId] = { ...state.stages[stageId], status: 'done', at: now };
        finished.push(stageId);
      }
    }

    const activated = [];
    const openedGates = [];
    for (const id of readyStages(state.stages)) {
      state.stages[id] = { ...state.stages[id], status: statusForPhase(phaseType(tasksDir, id, '01', overlayTasksDir)), at: now };
      nextEntries.push(`${id}:01`);
      activated.push(id);
    }
    const tryOpen = (stageId, phase) => {
      if (phaseType(tasksDir, stageId, phase, overlayTasksDir) !== 'human') return;
      const gate = buildGate(state.stages, stageId, phase, tasksDir, now, overlayTasksDir);
      if (gate) {
        state.stages[stageId] = { ...state.stages[stageId], gate };
        openedGates.push({ stage: stageId, phase, options: gate.options });
      }
    };
    for (const a of advanced) tryOpen(a.stage, a.to.split(':')[1]);
    for (const id of activated) tryOpen(id, '01');

    state.currentStage = nextEntries;
    writeState(statePath, state);

    const evtCmd = (meta && meta.command) || 'next';
    for (const c of closedGates) {
      journal.appendAudit(runDir, {
        event: 'decision', command: evtCmd, stage: c.stage, option: c.decision, at: now,
        ...((meta && meta.note) ? { note: meta.note } : {}),
      });
    }
    for (const a of advanced) {
      journal.appendAudit(runDir, { event: 'advanced', command: evtCmd, stage: a.stage, detail: `${a.from} → ${a.to}`, at: now });
    }
    for (const id of activated) {
      journal.appendAudit(runDir, { event: 'activated', command: evtCmd, stage: id, at: now });
    }
    for (const ra of artifactsRecorded) {
      journal.appendAudit(runDir, {
        event: 'artifacts-recorded', command: 'next', stage: ra.stage, phase: ra.phase, at: now,
        detail: ra.missing ? `${ra.files} 文件（缺失: ${ra.missing.join('；')}——空登记）` : `${ra.files} 文件`,
      });
    }
    return {
      advanced, finished, activated, openedGates, closedGates, currentStage: state.currentStage,
      ...(artifactsRecorded.length ? { artifactsRecorded } : {}),
      completed: nextEntries.length === 0,
    };
  });
}

module.exports = { executeNext };
