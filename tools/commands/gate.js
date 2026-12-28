'use strict';
// tools/commands/gate.js — 确认门命令（gate present / gate interact / gate auto）。

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, assertState, withStateLock } = require('../lib/state');
const { buildGate } = require('../lib/workflow');
const { openGates, presentPayload, applyPolicy } = require('../lib/gate');
const journal = require('../lib/journal');
const { UsageError, nowIso, tasksDirFor, overlayTasksDirFor } = require('../lib/cli-helpers');
const { runNext } = require('./flow');

function gatePresent(f) {
  const statePath = f.state;
  return withStateLock(statePath, () => {
    const state = readState(statePath);
    assertState(state);
    if (!state.currentStage.length) throw new Error('无待呈现的确认门（run 已结束或未启动）');
    const tasksDir = tasksDirFor(f, state);
    const overlayTasksDir = overlayTasksDirFor(f, state);
    const gates = openGates(state, statePath, tasksDir, overlayTasksDir);
    if (!gates.length) {
      process.stderr.write('[无开门] 当前位置没有等待决议的确认门（用 status 查看位置）\n');
      process.exitCode = 1;
      return { presented: 0 };
    }
    const now = nowIso();
    const presented = [];
    for (const g of gates) {
      const gate = state.stages[g.stage].gate || buildGate(state.stages, g.stage, g.phase, tasksDir, now, overlayTasksDir);
      state.stages[g.stage] = { ...state.stages[g.stage], gate: { ...gate, presentedAt: now } };
      presented.push(g.stage);
    }
    writeState(statePath, state);
    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
    for (const g of gates) {
      journal.appendAudit(runDir, {
        event: 'presented', command: 'gate present', stage: g.stage, phase: g.phase, at: now,
        ...(f.note ? { note: f.note } : {}),
      });
    }
    return { ...presentPayload(gates, statePath), presentedAt: now, presented };
  });
}

function gateInteract(f) {
  const statePath = f.state;
  return withStateLock(statePath, () => {
    const state = readState(statePath);
    assertState(state);
    if (!f.option) throw new UsageError('gate interact: 缺少必填参数 --option（in-phase 选项名，用 --help 查看用法）');
    const tasksDir = tasksDirFor(f, state);
    const overlayTasksDir = overlayTasksDirFor(f, state);
    const gates = openGates(state, statePath, tasksDir, overlayTasksDir);
    if (!gates.length) throw new Error('无开着的确认门可记录交互（用 status 查看位置）');
    const targets = f.stage ? gates.filter((g) => g.stage === f.stage) : gates;
    if (f.stage && !targets.length) {
      throw new UsageError(`--stage ${f.stage} 没有开着的确认门（开门: ${gates.map((g) => g.stage).join(', ')}）`);
    }
    if (targets.length > 1) {
      throw new UsageError(`存在多个开着的门（${targets.map((g) => g.stage).join(', ')}）——须 --stage 指定`);
    }
    const g = targets[0];
    const hit = g.options.find((t) => t.name === f.option);
    if (!hit) {
      const inPhase = g.options.filter((t) => t.action === 'in-phase').map((t) => t.name);
      throw new Error(`未知交互选项: ${f.option}（${g.stage}:${g.phase} 的 in-phase 选项: ${inPhase.join(', ') || '无'}；命令型决议走其声明命令，不记录交互）`);
    }
    if (hit.action !== 'in-phase') {
      throw new Error(`选项 ${f.option} 是命令型决议（${hit.action}）——agent 代跑该命令，不走 gate interact`);
    }
    const now = nowIso();
    const existingGate = state.stages[g.stage].gate;
    if (!existingGate) {
      throw new Error(`确认门尚未物化（${g.stage}:${g.phase}）——请先执行 gate present --state ${statePath} 呈现并物化确认门后再记录交互`);
    }
    state.stages[g.stage] = { ...state.stages[g.stage], gate: { ...existingGate, lastInteractedAt: now } };
    writeState(statePath, state);
    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
    journal.appendAudit(runDir, {
      event: 'interacted', command: 'gate interact', stage: g.stage, phase: g.phase,
      option: f.option, at: now, ...(f.note ? { note: f.note } : {}),
    });
    return { recorded: { stage: g.stage, phase: g.phase, option: f.option, at: now } };
  });
}

function gateAuto(f) {
  const statePath = f.state;
  return withStateLock(statePath, () => {
    const state = readState(statePath);
    assertState(state);
    if (!state.currentStage.length) throw new Error('无待处理的确认门（run 已结束或未启动）');
    const tasksDir = tasksDirFor(f, state);
    const overlayTasksDir = overlayTasksDirFor(f, state);
    const policyPath = f.policy || process.env.DDO_GATE_AUTO_POLICY;
    if (!policyPath) {
      throw new UsageError('gate auto: 缺少 --policy（或环境变量 DDO_GATE_AUTO_POLICY）——策略文件是自动决议的唯一应答来源');
    }
    let policy;
    try {
      policy = JSON.parse(fs.readFileSync(path.resolve(policyPath), 'utf8'));
    } catch (e) {
      throw new Error(`gate auto: 策略文件不可读或非法 JSON（${policyPath}）: ${e.message}`);
    }
    const gates = openGates(state, statePath, tasksDir, overlayTasksDir);
    if (!gates.length) {
      process.stderr.write('[无开门] 当前位置没有等待决议的确认门（用 status 查看位置）\n');
      process.exitCode = 1;
      return { auto: 0 };
    }
    const picks = gates.map((g) => ({ gate: g, pick: applyPolicy(g, policy) }));
    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);

    const nowP = nowIso();
    const presented = [];
    for (const { gate: g } of picks) {
      const gate = state.stages[g.stage].gate || buildGate(state.stages, g.stage, g.phase, tasksDir, nowP, overlayTasksDir);
      state.stages[g.stage] = { ...state.stages[g.stage], gate: { ...gate, presentedAt: nowP } };
      presented.push(g.stage);
    }
    writeState(statePath, state);
    for (const { gate: g, pick } of picks) {
      journal.appendAudit(runDir, {
        event: 'presented', command: 'gate auto', stage: g.stage, phase: g.phase, at: nowP,
        note: `auto:命中${pick.ruleId}（策略呈现，非人工）`,
      });
    }

    const inPhasePicks = picks.filter((p) => p.pick.kind === 'in-phase');
    if (inPhasePicks.length) {
      const nowI = nowIso();
      const contracts = [];
      for (const { gate: g, pick } of inPhasePicks) {
        const gate = state.stages[g.stage].gate;
        state.stages[g.stage] = { ...state.stages[g.stage], gate: { ...gate, lastInteractedAt: nowI } };
        const hit = g.options.find((t) => t.name === pick.option);
        contracts.push({
          stage: g.stage, phase: g.phase, option: pick.option,
          action: hit.action,
          应答文本: pick.answer,
          行为契约: `按 ${g.stage} 相位 prompt 中「${pick.option}」的行为定义处理：将应答文本写回受影响产物后，重新执行 gate auto --state ${statePath} --policy ${policyPath}`,
        });
      }
      writeState(statePath, state);
      for (const { gate: g, pick } of inPhasePicks) {
        journal.appendAudit(runDir, {
          event: 'interacted', command: 'gate auto', stage: g.stage, phase: g.phase,
          option: pick.option, at: nowI, note: `auto:命中${pick.ruleId}｜应答：${pick.answer}`,
        });
      }
      return {
        mode: 'in-phase', presented, inPhase: contracts,
        提示: '已记录相位内交互（auto 应答为策略既定文本回放）；完成写回后必须重新调用 gate auto（呈现已过期，I-G1）',
      };
    }

    const names = [...new Set(picks.map((p) => p.pick.option))];
    if (names.length > 1) {
      throw new Error(
        `gate auto: 多门并发且既定决议不一致（${picks.map((p) => `${p.gate.stage}→${p.pick.option}`).join('；')}）——单次自动决议要求一致；调整策略或先关闭其中一门`
      );
    }
    const decision = names[0];
    const ruleIds = picks.map((p) => p.pick.ruleId).join(',');
    const next = runNext(
      { state: statePath, decision, ...(f['tasks-dir'] ? { 'tasks-dir': f['tasks-dir'] } : {}) },
      { command: 'gate auto', note: `auto:命中${ruleIds}（策略既定决议，非人工）` }
    );
    return { mode: 'advance', presented, decision, ruleIds: picks.map((p) => p.pick.ruleId), next };
  });
}

const commands = [
  {
    name: 'gate present',
    summary: '统一交互呈现入口：开门集 payload（静态∪动态选项 + dispatch）+ 盖 presentedAt 留痕（交互协议结构闭环）',
    usage: 'gate present --state <path> [--note <text>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--note', desc: 'agent 执行摘要（可选，两段式：做了什么+结论——进 .usage.jsonl 的 presented 事件，不进 state，V-8）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: gatePresent,
  },
  {
    name: 'gate interact',
    summary: '相位内交互留痕：记录 in-phase 选项交互（提问/修改/回答BQ），使既有呈现过期——决议前须重新呈现',
    usage: 'gate interact --state <path> --option <name> [--note <text>] [--stage <stageId>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--option', desc: 'in-phase 选项名（payload 中的 name；命令型决议不走本命令）', required: true },
      { flag: '--note', desc: '交互反馈全文（可选——v2 只进 .usage.jsonl 的 interacted 事件，不进 state）' },
      { flag: '--stage', desc: '目标 stageId（多门并发时必填，缺省要求唯一开门）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: gateInteract,
  },
  {
    name: 'gate auto',
    summary: '策略驱动的自动门决议：present 语义 + 策略匹配 + 决议/交互（STATE-SPEC §4.3.6；评测/auto 场景，manual 路径零改动）',
    usage: 'gate auto --state <path> [--policy <file>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--policy', desc: '策略文件路径（缺省取环境变量 DDO_GATE_AUTO_POLICY）：{rules:[{id,match:{stage,phase?},prefer?:[],inPhase?:{名:应答}}],defaults:{prefer:[]}}——未命中硬错，引擎不回退、不生成应答' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: gateAuto,
  },
];

module.exports = { commands, gatePresent, gateInteract, gateAuto };
