'use strict';
// tools/commands/flow.js — 核心流转命令（exec / validate / next / rollback）。

const fs = require('node:fs');
const path = require('node:path');
const { readState, writeState, assertState } = require('../lib/state');
const registry = require('../lib/index-registry');
const { assemble, mergeConfig } = require('../lib/assemble');
const { loadTaskSchema, validateArtifact, loadTaskValidator, runTaskValidator } = require('../lib/output-schema');
const { phaseType, nextPhase, readyStages, statusForPhase, buildGate, isAdvancing } = require('../lib/workflow');
const { activeSubflows } = require('../lib/subflow');
const { openGates, renderGateOptions, isPresentationValid } = require('../lib/gate');
const journal = require('../lib/journal');
const {
  UsageError, nowIso, stageIdOf, phaseOf, artifactPath, nextDelDir, tasksDirFor,
  stageOutputFiles, stageOutputDirs, phaseOutputDecl, snapshotArtifacts, rollbackResetSet, phaseContext,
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
      && fs.readdirSync(abs).some((n) => fs.statSync(path.join(abs, n)).isFile());
    if (!okDir) missing.push(abs);
  }

  const errors = [];
  const warnings = [];
  const isCreatePhase = typeof decl === 'string' || Array.isArray(decl.files);
  if (isCreatePhase && schema && !missing.length) {
    errors.push(...validateArtifact(schema, fs.readFileSync(resolved[0], 'utf8')));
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

function runRollback(f) {
  const statePath = f.state;
  const target = f.stage;
  const state = readState(statePath);
  assertState(state);
  if (!(target in state.stages)) {
    throw new Error(`stage 不存在: ${target}（现有: ${Object.keys(state.stages).join(', ')}）`);
  }
  if (state.stages[target].status === 'pending') {
    throw new Error(`stage ${target} 为 pending，无可回滚内容`);
  }
  const tasksDir = tasksDirFor(f, state);
  const reset = rollbackResetSet(state.stages, target, state.currentStage);

  const targetGate = openGates(state, statePath, tasksDir).find((g) => g.stage === target);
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
  const archived = [];
  for (const s of reset) {
    for (const file of stageOutputFiles(tasksDir, s)) {
      const src = artifactPath(runDir, file);
      if (fs.existsSync(src)) {
        fs.mkdirSync(delDir, { recursive: true });
        fs.renameSync(src, path.join(delDir, path.basename(file)));
        archived.push(file);
      }
    }
    for (const dir of stageOutputDirs(tasksDir, s)) {
      const src = artifactPath(runDir, dir);
      if (fs.existsSync(src)) {
        fs.mkdirSync(delDir, { recursive: true });
        fs.renameSync(src, path.join(delDir, path.basename(dir)));
        archived.push(`${dir}/`);
      }
    }
  }

  const rolledBack = [];
  const pathReset = [];
  const clearedGates = [];
  const clearedArtifacts = [];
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
  writeState(statePath, state);
  journal.appendAudit(runDir, {
    event: 'rollback', command: 'rollback', stage: target, at: nowIso(),
    ...(f.reason ? { note: f.reason } : {}),
  });
  if (f.reason) process.stderr.write(`[rollback] reason: ${f.reason}\n`);
  return {
    rolledBack, pathReset,
    ...(clearedGates.length ? { clearedGates } : {}),
    ...(clearedArtifacts.length ? { clearedArtifacts } : {}),
    ...(archived.length ? { archivedTo: `_del/${path.basename(delDir)}`, archived } : {}),
    currentStage: state.currentStage,
  };
}

function runNext(f, meta) {
  const state = readState(f.state);
  assertState(state);
  if (!state.currentStage.length) throw new Error('无待推进阶段（run 已结束或未启动）');
  const statePath = f.state;
  const tasksDir = tasksDirFor(f, state);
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

  const gates = openGates(state, statePath, tasksDir);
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
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(f.state);
  const artifactsRecorded = [];
  for (const entry of state.currentStage) {
    const stageId = stageIdOf(entry);
    const phase = phaseOf(entry);
    const decl = phaseOutputDecl(tasksDir, stageId, phase);
    if (!decl) continue;
    const isHuman = phaseType(tasksDir, stageId, phase) === 'human';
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
    const np = nextPhase(tasksDir, stageId, phase);
    if (np) {
      state.stages[stageId] = { ...state.stages[stageId], status: statusForPhase(phaseType(tasksDir, stageId, np)), at: now };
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
    state.stages[id] = { ...state.stages[id], status: statusForPhase(phaseType(tasksDir, id, '01')), at: now };
    nextEntries.push(`${id}:01`);
    activated.push(id);
  }
  const tryOpen = (stageId, phase) => {
    if (phaseType(tasksDir, stageId, phase) !== 'human') return;
    const gate = buildGate(state.stages, stageId, phase, tasksDir, now);
    if (gate) {
      state.stages[stageId] = { ...state.stages[stageId], gate };
      openedGates.push({ stage: stageId, phase, options: gate.options });
    }
  };
  for (const a of advanced) tryOpen(a.stage, a.to.split(':')[1]);
  for (const id of activated) tryOpen(id, '01');

  state.currentStage = nextEntries;
  writeState(f.state, state);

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
