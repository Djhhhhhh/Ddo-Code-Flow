#!/usr/bin/env node
'use strict';
// ddo-tools — v2 确定性执行内核。
// 契约：命令注册表即文档源（--help 纯渲染）；四通道输出
// （stdout=JSON / stderr=人话 / exit 0·1·2 / 状态文件现读不缓存）。
// 命令在归属的设计轮次登记（03 plan §3.4 命名空间政策）；
// 当前登记：run start（06）、run finish、rollback（04）、exec、validate（05）、next（06）、status（07）、resume（08）、list tasks / list workflows（10）、
// gate present / gate interact、guide（交互协议结构闭环）、subflow start / close（子流程编排）、gate auto（策略驱动自动门决议，STATE-SPEC §4.3.6）、
// im listen（Lark IM 桥接，issue #89 plan R2：配置 <DDO_HOME>/im/config.json，mailbox/runDir 输入输出，不改 state/gate）。
// （工具链精简 run：subflow list 并入 status 的 subflows 视图——重叠观测面合并，见 runDir evaluation.md CS-1）

const path = require('path');
const fs = require('fs');
const { readState, writeState, assertState, WRITER_ALLOWLIST, strictViolations } = require('./lib/state');
const registry = require('./lib/index-registry');
const history = require('./lib/history');
const { assemble, mergeConfig, applyConfigOverrides } = require('./lib/assemble');
const { loadTaskSchema, validateArtifact } = require('./lib/output-schema');
const { expandStages, phaseType, nextPhase, readyStages, statusForPhase, standardOptions, buildGate, isAdvancing, pruneStages, activateStarts } = require('./lib/workflow');
const sources = require('./lib/sources');
const { subflowStart, subflowClose, activeSubflows } = require('./lib/subflow');
const { openGates, presentPayload, renderGateOptions, fillState, isPresentationValid, applyPolicy } = require('./lib/gate');
const journal = require('./lib/journal');
const { gitInfo, inferMainBranch } = require('./lib/git-info');
const { readDependencies, checkDependencies } = require('./lib/deps');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const ATOM_TASKS_DIR = path.join(__dirname, '..', 'atom-tasks');
const WORKFLOWS_DIR = path.join(__dirname, '..', 'workflows');
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

class UsageError extends Error {}

// 本地时间 ISO 8601 带时区偏移（02 §5.2.1：便于人工扫读，与 runId 的本地日期一致；
// eval dogfooding 内审修复——原 toISOString() 输出 UTC，导致 runId「0924」与 startedAt「09-23T17:xxZ」日期对不上）
const nowIso = () => {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n, l = 2) => String(Math.abs(n)).padStart(l, '0');
  const [hh, mm] = [Math.floor(Math.abs(off) / 60), Math.abs(off) % 60];
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(hh)}:${pad(mm)}`;
};
const stageIdOf = (entry) => String(entry).split(':')[0];
const phaseOf = (entry) => String(entry).split(':')[1] || '01';

/**
 * 执行位置（07 plan §4.1 节律结构锁）：task 在 currentStage 中的当前相位；不在 → null。
 * exec/validate 以此校验位置一致并取相位缺省。
 */
function currentPosition(state, taskName) {
  for (const entry of state.currentStage) {
    if (stageIdOf(entry) === taskName) return phaseOf(entry);
  }
  return null;
}

/** 产物路径防逃逸（11 §4）：file 须为 runDir 内相对路径，返回拼接后的绝对路径。 */
function artifactPath(runDir, file) {
  if (typeof file !== 'string' || !file || path.isAbsolute(file) || file.split('/').includes('..')) {
    throw new Error(`产物声明非法: ${JSON.stringify(file)}（须为 runDir 内相对路径，禁绝对路径与 ..）`);
  }
  const joined = path.join(runDir, file);
  const rel = path.relative(runDir, joined);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`产物声明越界: ${file}`);
  return joined;
}

/** _del 归档子目录（11 §3）：<runDir>/_del/rollback-<n>，n = 现有最大编号 + 1（扫描推导，不加 state 字段）。 */
function nextDelDir(runDir) {
  const del = path.join(runDir, '_del');
  let max = 0;
  if (fs.existsSync(del)) {
    for (const e of fs.readdirSync(del)) {
      const m = e.match(/^rollback-(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return path.join(del, `rollback-${max + 1}`);
}

/** 任务目录三级取值（12 D1）：--tasks-dir flag > state.dirs.tasksDir（run 既定）> skillRoot 缺省。 */
function tasksDirFor(f, state) {
  if (f['tasks-dir']) return path.resolve(f['tasks-dir']);
  return (state.dirs && state.dirs.tasksDir) || ATOM_TASKS_DIR;
}

/** 阶段的 output 声明文件全集（去重）：相位级 + 顶层。三形态（STATE-SPEC §4.3.2）：
 *  string / {updates} / {files,dirs}——files 与 updates 同为文件清单；dirs 另由 stageOutputDirs 归档。 */
function outputDecls(tasksDir, stageId) {
  const cfg = sources.readTaskConfig(tasksDir, stageId); // 经 sources 合并解析（run 20261125-221045-c6ec FC-2）
  const decls = [];
  for (const ph of Array.isArray(cfg.phases) ? cfg.phases : []) {
    if (ph.output !== undefined) decls.push(ph.output);
  }
  if (cfg.output !== undefined) decls.push(cfg.output);
  return decls;
}

function stageOutputFiles(tasksDir, stageId) {
  return [...new Set(outputDecls(tasksDir, stageId).flatMap((d) => (
    typeof d === 'string' ? [d] : (d && d.updates) || (d && d.files) || []
  )))];
}

/** 阶段声明的产物目录集（第三形态 dirs）：回滚时整目录移入 _del/rollback-<n>/（V-6）。 */
function stageOutputDirs(tasksDir, stageId) {
  return [...new Set(outputDecls(tasksDir, stageId).flatMap((d) => (d && Array.isArray(d.dirs) ? d.dirs : [])))];
}

/** 相位级 output 声明（E 区登记取声明用；无声明返回 null）。 */
function phaseOutputDecl(tasksDir, stageId, phase) {
  const cfg = sources.readTaskConfig(tasksDir, stageId); // 经 sources 合并解析（run 20261125-221045-c6ec FC-2）
  if (Array.isArray(cfg.phases)) {
    const entry = cfg.phases.find((p) => String(p.id).padStart(2, '0') === phase);
    return (entry && entry.output) || null;
  }
  return phase === '01' ? (cfg.output || null) : null;
}

/**
 * E 区登记快照（STATE-SPEC §5.1/A1）：解析声明→文件集 F+目录集 D→artifactPath 防逃逸→
 * D 逐目录列举现存文件（仅一层）并入→对全集计算 {path,bytes,sha256}（I-E1：登记时刻真实存在）。
 * 任何声明文件缺失或目录缺失/为空 → files=[]（空登记；missing 返回调用方呈现，不阻断推进）。
 */
function snapshotArtifacts(runDir, decl) {
  const declared = typeof decl === 'string'
    ? [decl]
    : decl && Array.isArray(decl.files) ? decl.files
      : decl && Array.isArray(decl.updates) ? decl.updates
        : [];
  const dirs = decl && Array.isArray(decl.dirs) ? decl.dirs : [];
  const rel = [];
  const seen = new Set();
  const push = (p) => { if (!seen.has(p)) { seen.add(p); rel.push(p); } };
  for (const f of declared) push(f);
  const missing = [];
  for (const d of dirs) {
    const dirAbs = artifactPath(runDir, d);
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) { missing.push(`${d}/`); continue; }
    const names = fs.readdirSync(dirAbs).filter((n) => fs.statSync(path.join(dirAbs, n)).isFile());
    if (!names.length) { missing.push(`${d}/（空目录）`); continue; }
    for (const n of names.sort()) push(`${d}/${n}`);
  }
  const files = [];
  for (const r of rel) {
    const abs = artifactPath(runDir, r);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) { missing.push(r); continue; }
    const buf = fs.readFileSync(abs);
    files.push({ path: r, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') });
  }
  return missing.length ? { files: [], missing } : { files, missing: [] };
}

// ---------------------------------------------------------------- DAG 工具

/** ancestors(x)：x 的全部传递依赖（不含 x 自身）。 */
function ancestors(stages, x) {
  const seen = new Set();
  const queue = [...(stages[x].dependOn || [])];
  while (queue.length) {
    const s = queue.shift();
    if (seen.has(s) || !(s in stages)) continue;
    seen.add(s);
    queue.push(...(stages[s].dependOn || []));
  }
  return seen;
}

/** descendants(x)：传递依赖于 x 的全部节点（不含 x 自身）。 */
function descendants(stages, x) {
  const seen = new Set();
  const queue = Object.keys(stages).filter((s) => (stages[s].dependOn || []).includes(x));
  while (queue.length) {
    const s = queue.shift();
    if (seen.has(s)) continue;
    seen.add(s);
    queue.push(...Object.keys(stages).filter((t) => (stages[t].dependOn || []).includes(s)));
  }
  return seen;
}

/**
 * rollback 重置集合（04 plan §2.2）：目标 ∪「目标 → currentStage 各项」的全部 DAG 路径节点。
 * 即：目标自身 + 目标的子孙中，位于通往当前执行位置路径上的那些（含当前执行位置自身——路径终点）。
 */
function rollbackResetSet(stages, target, currentStage) {
  const desc = descendants(stages, target);
  const reset = new Set([target]);
  for (const entry of currentStage) {
    const c = stageIdOf(entry);
    if (desc.has(c)) reset.add(c); // 当前执行位置是路径终点，必须重置
    for (const a of ancestors(stages, c)) {
      if (a === target || desc.has(a)) reset.add(a);
    }
  }
  return reset;
}

// ---------------------------------------------------------------- 命令实现

function runFinish(f) {
  // statePath 统一绝对化（eval dogfooding 内审修复 D-4）：history 的 statePath 是跨 cwd 的
  // 追溯入口，命令行传相对路径时原样记录会导致归档指针不可解析、与 index 注册形态不一致
  const statePath = path.resolve(f.state);
  const finalStatus = f.status;
  if (!['done', 'aborted', 'failed'].includes(finalStatus)) {
    throw new UsageError('--status 必须是 done | aborted | failed');
  }
  const state = readState(statePath);
  assertState(state);
  // 子流程收口边界（DEC-5）：子 state 不单独 run finish（用 subflow close 随父收口）；
  // 父 state 须无 active 子流程——收口完整性，先 close / --abandon 再 finish
  if (state.subflow) {
    throw new Error(
      `这是子流程 state（depth=${state.subflow.depth}，父 run ${state.subflow.parentRunId}）——` +
      `用 subflow close --state ${state.subflow.parentStatePath} --id <sf-n> 收口，不走 run finish`
    );
  }
  const activeSf = activeSubflows(state);
  if (activeSf.length) {
    process.stderr.write(
      `[子流程未收口] ${activeSf.map((s) => `${s.id}（挂靠 ${s.atStage}）active`).join('；')}——finish 前须全部收口\n` +
      activeSf.map((s) => `  subflow close --state ${statePath} --id ${s.id}（放弃加 --abandon）`).join('\n') +
      '\n'
    );
    process.exitCode = 1;
    return { blocked: 'subflow-active', subflows: activeSf };
  }
  // 免归档开关（--no-archive）：流程型 run（如交付链）不入用户级 history——跳过下方 ①②；
  // ③ index 移除与 ④ currentStage 清空照旧，state 原文件仍随项目版控走（追溯适用，不落 state）
  const noArchive = f['no-archive'] === true;
  // 临时模式分支（runId 目录创建可配，DEC-3/4）：蕴含免归档（zip 与 runs.jsonl 均不落）→ 删 runDir → index 移除。
  // 顺序不变量：删除成功前不动 index——失败时 state 与指针双完好，重跑 finish 即恢复收口；
  // rmSync force 幂等（目录已删的重跑直接走完剩余步）；不写回 state（材料即将/已经消亡，清空无意义）
  if (state.ephemeral === true) {
    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
    try {
      fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      // 空骨架修剪：runId 目录删除后向上 rmdir 空父目录直至 tmp 根（含 ~/.ddo/tmp 本身）——
      // rmdir 仅删空叶，非空（他 run 在跑）即抛错止步；终态目录级零残留（AC-4）
      const tmpRoot = registry.tmpRunsHome();
      for (let dir = path.dirname(runDir); dir === tmpRoot || dir.startsWith(tmpRoot + path.sep); dir = path.dirname(dir)) {
        try { fs.rmdirSync(dir); } catch { break; }
      }
    } catch (e) {
      process.stderr.write(`[finish] 临时 run 材料删除失败: ${runDir}（可手动清理后重跑 run finish）\n${e.message}\n`);
      throw e;
    }
    registry.unregister(state.runId);
    return { finished: state.runId, finalStatus, ephemeral: true, deleted: true };
  }
  // 迁移顺序（11 §2，02 §7 修订；#51 起 ① 为整目录 zip；STATE-SPEC §4.3.3 增 finished 日志）：
  // ⓪ finished 日志（先于 zip：随 runDir 进归档；--no-archive 也留本地审计）→ ① runDir zip 归档
  // （含 .state.json 与 .usage.jsonl，保留收束前最后位置，幂等覆盖）② history 追加 ③ index 移除
  // ④ currentStage 清空——①② 幂等，崩溃残留被惰性校验兜住（ephemeral 分支在上方已 return，
  // 日志随目录删除无意义、跳过）
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath); // 历史 state 缺 dirs 回落
  journal.appendAudit(runDir, { event: 'finished', command: 'run finish', detail: finalStatus, at: nowIso() });
  if (!noArchive) {
    history.archiveRunZip(state.runId, runDir);
    history.append({
      runId: state.runId,
      title: state.title,
      git: state.git,
      startedAt: state.startedAt,
      endedAt: nowIso(),
      finalStatus,
      statePath,
    });
  }
  registry.unregister(state.runId);
  if (state.currentStage.length > 0) {
    state.currentStage = [];
    writeState(statePath, state);
  }
  return { finished: state.runId, finalStatus, archived: !noArchive };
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

  // 呈现前置校验（交互协议结构闭环）：rollback 是门声明的转移型决议载体（如 驳回）——
  // 目标 stage 自身开门且呈现无效（从未呈现/交互后未重新呈现）时拦截；
  // 非门用途的回滚（上游重置、门关闭后的常规回滚）不受此约束
  const targetGate = openGates(state, statePath, tasksDir).find((g) => g.stage === target);
  if (targetGate && !isPresentationValid(state.stages[target].gate).valid) {
    process.stderr.write(
      `[呈现未更新] ${target}:${targetGate.phase} 的门选项未向用户呈现，或在上次相位内交互后未重新呈现\n` +
      `驳回类回滚同样需要用户先看到选项：跑 gate present --state ${statePath} 呈现后由用户选择\n${renderGateOptions([targetGate])}\n`
    );
    process.exitCode = 1;
    return { blocked: 'gate-unpresented', stage: target };
  }

  // 失效产物归档（11 §3，激活 04 §2.2 契约）：重置集合各阶段声明的 output 文件，
  // 存在则移动到 <runDir>/_del/rollback-<n>/（移动语义，重做产新文件；缺失跳过）
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
  const delDir = nextDelDir(runDir);
  const archived = [];
  for (const s of reset) {
    for (const file of stageOutputFiles(tasksDir, s)) {
      const src = artifactPath(runDir, file); // 防逃逸双保险
      if (fs.existsSync(src)) {
        fs.mkdirSync(delDir, { recursive: true });
        fs.renameSync(src, path.join(delDir, path.basename(file)));
        archived.push(file);
      }
    }
    // 第三形态 dirs（STATE-SPEC §4.3.2/V-6）：声明的产物目录整目录移入 _del/rollback-<n>/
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
      delete state.stages[s].gate; // 阶段重置 = 干净重做（07 §3.2：转移型决议/上游回滚清门）
      clearedGates.push(s);
    }
    // E 区当前有效集语义（STATE-SPEC §3.5）：重置阶段删除登记条目（历史轨迹在 F 区日志）
    if (state.artifacts && state.artifacts[s]) {
      delete state.artifacts[s];
      clearedArtifacts.push(s);
    }
    if (s === target) rolledBack.push({ stage: s, from, to: 'pending' });
    else pathReset.push(s);
  }
  if (state.artifacts && !Object.keys(state.artifacts).length) delete state.artifacts; // 空段不残留
  state.currentStage = [`${target}:01`];
  writeState(statePath, state);
  // F 区：rollback 事件（note = reason；使用史不随回滚销毁，V-4）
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

/**
 * exec/validate 共享前置（07 §4.1 位置协议，工具链精简 CS-2 去重）：--task 合法性、
 * 位置校验（--task 须 ∈ currentStage）、--phase 缺省=当前相位（显式须一致）、任务目录存在性。
 * 两命令同一协议单一实现，防双份漂移；verb 仅用于相位不一致时的错误文案（exec / 校验）。
 */
function phaseContext(f, state, verb) {
  const taskName = f.task;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(taskName)) {
    throw new UsageError(`--task 非法: ${taskName}`);
  }
  const cur = currentPosition(state, taskName);
  if (!cur) {
    throw new Error(
      `执行位置不符：${taskName} 不在 currentStage [${state.currentStage.join(', ')}]（run 已结束、未启动或位置未对齐；用 status 查看）`
    );
  }
  let phase;
  if (f.phase === undefined) phase = cur;
  else {
    phase = String(f.phase).padStart(2, '0');
    if (phase !== cur) throw new Error(`执行位置不符：当前位置 ${taskName}:${cur}，不能${verb} ${taskName}:${phase}`);
  }

  // 任务目录经 sources 合并解析（run 20261125-221045-c6ec FC-2）：primary→user fallback，同名冲突拦截
  const primary = tasksDirFor(f, state);
  const taskDir = sources.findTaskDir(primary, taskName);
  if (!taskDir) {
    const extra = path.resolve(primary) === sources.BUILTIN_TASKS_DIR ? ` 与 ${sources.userTasksDir()}` : '';
    throw new Error(`原子任务不存在或结构不完整: ${taskName}（查找: ${primary}${extra}；可用任务见 list tasks）`);
  }
  if (!fs.existsSync(path.join(taskDir, 'prompt.md')) || !fs.existsSync(path.join(taskDir, 'config.json'))) {
    throw new Error(`原子任务不存在或结构不完整: ${taskDir}（需含 prompt.md + config.json；可用任务见 list tasks）`);
  }
  return { taskName, phase, taskDir };
}

function runExec(f) {
  const statePath = f.state;
  const state = readState(statePath);
  assertState(state);

  const { taskName, phase, taskDir } = phaseContext(f, state, 'exec');
  const { cfg } = mergeConfig(taskDir, state, registry.ddoHome());
  if (cfg.phases) {
    const ids = cfg.phases.map((p) => String(p.id).padStart(2, '0'));
    if (!ids.includes(phase)) {
      throw new Error(`相位未声明: ${phase}（已声明: ${ids.join(', ')}）`);
    }
  } else if (phase !== '01') {
    throw new Error(`相位未声明: ${phase}（该任务为单相位）`);
  }

  return assemble({ taskDir, taskName, phase, state, statePath, ddoHome: registry.ddoHome() });
}

function runValidate(f) {
  const statePath = f.state;
  const state = readState(statePath);
  assertState(state);

  // 前置与 exec 同一协议（07 §4.1，共享 phaseContext——CS-2；缺省 = 当前相位，显式须一致）
  const { taskName, phase, taskDir } = phaseContext(f, state, '校验');
  const cfgFile = path.join(taskDir, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));

  // 定位 output 声明：多相位挂 phases[]，单相位挂顶层；字符串 = 产出文件，{updates} = 只写回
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

  // schema 加载 + meta 校验先于产物检查——schema 写坏是设计时错误，不依赖产物存在
  const schema = loadTaskSchema(taskDir, taskName);

  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
  const files = typeof decl === 'string'
    ? [decl]
    : (decl.updates || (Array.isArray(decl.files) ? decl.files : []));
  const dirs = decl && Array.isArray(decl.dirs) ? decl.dirs : []; // 第三形态（STATE-SPEC §4.3.2）
  const resolved = files.map((file) => artifactPath(runDir, file)); // 防逃逸（11 §4）
  const missing = resolved.filter((abs) => !fs.existsSync(abs));
  // dirs 声明：目录存在且非空（保持纯读；split 分册可见性检查）
  for (const d of dirs) {
    const abs = artifactPath(runDir, d);
    const okDir = fs.existsSync(abs) && fs.statSync(abs).isDirectory()
      && fs.readdirSync(abs).some((n) => fs.statSync(path.join(abs, n)).isFile());
    if (!okDir) missing.push(abs);
  }

  const errors = [];
  if ((typeof decl === 'string' || Array.isArray(decl.files)) && schema && !missing.length) {
    errors.push(...validateArtifact(schema, fs.readFileSync(resolved[0], 'utf8')));
  }

  if (missing.length || errors.length) {
    const detail = [];
    if (missing.length) detail.push(`缺失: ${missing.join('；')}`);
    if (errors.length) detail.push(`结构: ${errors.join('；')}`);
    process.stderr.write(`[校验不通过] ${detail.join('，')}\n`);
    process.exitCode = 1;
    return { validated: false, missing, errors };
  }
  return { validated: true };
}

/** deps check：枚举原子任务 dependencies 声明并逐项本机执行（测试工作流 DEC-E）。
 *  目标集：--task 指定单任务（可为链外任务，启用前预检）；缺省 = 当前链全部任务。
 *  结果型命令：检查失败计 supported:false，不设命令 exitCode；state/任务级错误才 exit 1。 */
function depsCheck(f) {
  const state = readState(f.state);
  assertState(state);
  const tasksDir = tasksDirFor(f, state);
  let taskNames;
  if (f.task !== undefined) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.task)) throw new UsageError(`--task 非法: ${f.task}`);
    if (!sources.findTaskDir(tasksDir, f.task)) { // 经 sources 合并解析（run 20261125-221045-c6ec）
      throw new Error(`原子任务不存在: ${f.task}（目录 ${tasksDir}/${f.task}；可用任务见 list tasks）`);
    }
    taskNames = [f.task];
  } else {
    taskNames = Object.keys(state.stages); // 当前链全部（被裁剪任务不在 state.stages，天然排除）
  }
  const checks = [];
  for (const t of taskNames) {
    const deps = readDependencies(tasksDir, t);
    if (deps === null) continue;
    checks.push(...checkDependencies(tasksDir, t, deps));
  }
  const missing = checks.filter((c) => !c.supported);
  return {
    checks,
    summary: {
      total: checks.length,
      supported: checks.length - missing.length,
      missing: missing.length,
      missingRequired: missing.filter((c) => c.required).length,
    },
    hint: missing.length
      ? '存在不支持项：required 缺失 → 经宿主提问工具（检测不到该工具能力时降级为文本一问一答）询问用户是否按 install 指引安装三方依赖后启用该能力；非强制缺失 → 提示用户可不安装、使用基础能力（或降级形态）'
      : '全部依赖检查通过',
  };
}

/** 多仓库注册（--multi-repos，DEC-3）：创建动作归 git-worktree 前置任务（WTT 同构），
 *  本命令只校验并组装 state.git 多仓库形态。成员目录名 = basename(repoPath)，冲突 -2 递增
 *  （与前置动作同规则）；逐仓库校验全或无：主检出为 git 工作树、容器内 worktree 存在且
 *  归属该仓库（common-dir 一致）、分支非空。任一失败整体报错，不写 state。 */
function buildMultiGit(list, container) {
  const repoPaths = String(list).split(',').map((s) => s.trim()).filter(Boolean);
  if (!repoPaths.length) throw new UsageError('--multi-repos 至少需要一个主检出路径（首位=主仓库）');
  const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const norm = (r) => String((r && r.stdout) || '').trim().replace(/\/+$/, '');
  const taken = new Set();
  const entries = repoPaths.map((repoPath, i) => {
    const base = path.basename(repoPath);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    return {
      role: i === 0 ? 'primary' : 'member',
      name,
      repoPath: path.resolve(repoPath),
      worktreePath: path.join(container, name),
    };
  });
  const errors = [];
  const enriched = entries.map((e) => {
    const inside = git(['rev-parse', '--is-inside-work-tree'], e.repoPath);
    if (inside.status !== 0 || String(inside.stdout).trim() !== 'true') {
      errors.push(`${e.repoPath}: 不是 git 工作树（rev-parse 失败）`);
      return e;
    }
    if (!fs.existsSync(e.worktreePath) || !fs.statSync(e.worktreePath).isDirectory()) {
      errors.push(`${e.worktreePath}: 容器内 worktree 不存在（先按 git-worktree multi 前置创建）`);
      return e;
    }
    const cdRepo = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], e.repoPath);
    const cdWt = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], e.worktreePath);
    if (cdRepo.status !== 0 || cdWt.status !== 0 || norm(cdRepo) !== norm(cdWt)) {
      errors.push(`${e.worktreePath}: 不属于仓库 ${e.repoPath}（git-common-dir 不一致）`);
      return e;
    }
    const br = git(['branch', '--show-current'], e.worktreePath);
    const branch = br.status === 0 ? String(br.stdout).trim() : '';
    if (!branch) {
      errors.push(`${e.worktreePath}: 分支为空（detached HEAD？）`);
      return e;
    }
    return { ...e, branch, mainBranch: inferMainBranch((args) => git(args, e.repoPath)) };
  });
  if (errors.length) {
    throw new Error(`多仓库校验失败（--multi-repos，全或无，未写 state）:\n  ${errors.join('\n  ')}`);
  }
  return {
    multiRepo: true,
    container,
    repos: enriched,
    mainBranch: enriched[0].mainBranch,
    branch: enriched[0].branch,
    worktreePath: enriched[0].worktreePath,
  };
}

function runStart(f) {
  const workflowName = f.workflow === undefined ? 'basic' : f.workflow;
  const type = f.type === undefined ? 'feat' : f.type;
  const project = f.project ? path.resolve(f.project) : process.cwd();
  const workflowsDir = f['workflows-dir'] ? path.resolve(f['workflows-dir']) : WORKFLOWS_DIR;
  const tasksDir = f['tasks-dir'] ? path.resolve(f['tasks-dir']) : ATOM_TASKS_DIR;
  if (!NAME_RE.test(type)) throw new UsageError(`--type 非法: ${type}`);
  if (f['dir-name'] !== undefined && !NAME_RE.test(f['dir-name'])) {
    throw new UsageError(`--dir-name 非法: ${f['dir-name']}（仅限单段安全字符）`);
  }
  // 临时模式（DEC-1）：运行材料整体移居 ~/.ddo/tmp（项目内零创建），finish 后直接删除。
  // --dir-name 互斥——语义目录名对即删材料无意义，fail fast 防歧义
  const ephemeral = f.ephemeral === true;
  if (ephemeral && f['dir-name'] !== undefined) {
    throw new UsageError('--dir-name 与 --ephemeral 互斥：临时模式运行材料即删，语义目录名无意义');
  }
  // 多仓库隔离（DEC-3）：--project 即容器根；注册校验见 buildMultiGit（fail fast 于 state 之前）
  let multiGit = null;
  if (f['multi-repos'] !== undefined) {
    if (!f.project) throw new UsageError('--multi-repos 需与 --project <容器绝对路径> 同用（容器即 projectRoot）');
    multiGit = buildMultiGit(f['multi-repos'], project);
  }

  // 预设经 sources 合并解析（run 20261125-221045-c6ec DEC-1/DEC-2）：显式 --workflows-dir 为密闭单源通道，
  // 缺省合并 ddoHome()/workflows 用户本地注册源；同名冲突 fail-fast，不遮蔽内置
  const preset = sources.loadWorkflowMerged(f['workflows-dir'] ? workflowsDir : null, workflowName); // fail fast（06 §2.2），不产生半截 run
  const startedAt = nowIso();
  const runId = registry.freshRunId();

  // configurable 预填（10 D3）：workflow 内任务声明的可配置项，带 default 的预填进
  // state.atomTasks——用户打开 state 即知本次 run 可改哪些旋钮（无 default 的仅在 list tasks 呈现）
  const atomTasks = {};
  for (const s of preset.stages) {
    try {
      const cfg = sources.readTaskConfig(tasksDir, s.task); // 经 sources 合并解析（run 20261125-221045-c6ec FC-2）
      for (const c of Array.isArray(cfg.configurable) ? cfg.configurable : []) {
        if (c && c.key && c.default !== undefined) {
          atomTasks[s.task] = { ...(atomTasks[s.task] || {}), [c.key]: c.default };
        }
      }
    } catch {
      // 任务 config 已在 expandStages 校验过，此处容错不阻断
    }
  }
  // --config 运行级覆盖（测试工作流 DEC-C）：defaults 预填后应用（同键后者胜）
  if (f.config !== undefined) applyConfigOverrides(f.config, preset, tasksDir, atomTasks);

  // 条件裁剪（测试工作流 DEC-B）：预设含 when 声明时按生效旋钮值裁剪并重接依赖；
  // 物化前执行，state.stages 依旧自包含（D11 不变量保持）
  let effectivePreset = preset;
  let prunedStages;
  if (preset.stages.some((s) => s.when)) {
    effectivePreset = pruneStages(preset, atomTasks);
    prunedStages = effectivePreset.prunedStages;
  }

  const stages = expandStages(effectivePreset, tasksDir, startedAt);

  // 起点：dependOn 为空的阶段全部点亮，status 按各自首相位类型（P2 数据先行）；
  // 首相位为 human → 开门（07 §4.3，机制对称支持）——点亮逻辑与 subflow start 共用（activateStarts）
  const { currentStage, openedGates } = activateStarts(stages, tasksDir, startedAt);

  // 居所分叉（DEC-2）：ephemeral → ~/.ddo/tmp/<type>/<runId>（与项目内布局同构）；正常 → 现状不动。
  // 两分支共用下方「statePath 已存在则抛错」防重检查（runId 唯一性由 freshRunId 保证）
  const dirName = f['dir-name'] || runId;
  const runDir = ephemeral
    ? path.join(registry.tmpRunsHome(), type, runId)
    : path.join(project, '.ddo', 'runs', type, dirName);
  const statePath = path.join(runDir, '.state.json');
  if (fs.existsSync(statePath)) throw new Error(`运行目录已存在: ${runDir}`);
  fs.mkdirSync(runDir, { recursive: true });

  const state = {
    runId,
    title: f.title,
    startedAt,
    schemaVersion: 2, // v2 结构代际标记（STATE-SPEC §3.1）：只在创建时写入、只增不改（I-6）
    ...(ephemeral ? { ephemeral: true } : {}), // 临时模式标记（DEC-5）：finish 据此走删除分支
    workflow: preset.name, // v2：物化预设名入 state（返回值早已携带，补齐 state 缺口）
    git: multiGit || gitInfo(project), // D5 推断链：单仓库=仓库推断或置空；multi=逐仓库注册（DEC-3）
    dirs: {
      projectRoot: project,
      runDir,
      tasksDir,
      ...(multiGit ? { projects: multiGit.repos.map((r) => r.worktreePath) } : {}), // 多仓库工作目录清单（I2 同序）
    },
    currentStage,
    stages,
    atomTasks,
  };
  assertState(state);
  writeState(statePath, state);
  registry.register(runId, { statePath, startedAt });
  // F 区首事件（STATE-SPEC §4.2）：创建日志文件 + run-started；state 成功后追加，失败仅警告
  journal.appendAudit(runDir, {
    event: 'run-started', command: 'run start', at: startedAt,
    ...(currentStage.length ? { stage: stageIdOf(currentStage[0]), phase: phaseOf(currentStage[0]) } : {}),
  });
  return {
    runId, title: state.title, statePath, workflow: preset.name, currentStage, openedGates,
    atomTasks, // 生效旋钮（defaults 预填 + --config 覆盖后的最终值）
    ...(prunedStages && prunedStages.length ? { prunedStages } : {}), // when 裁剪掉的阶段（可观察性）
  };
}

function runNext(f, meta) {
  const state = readState(f.state);
  assertState(state);
  if (!state.currentStage.length) throw new Error('无待推进阶段（run 已结束或未启动）');
  const statePath = f.state;
  const tasksDir = tasksDirFor(f, state);
  const now = nowIso();

  // 子流程阻塞（FR-5 阻塞式，DEC-3）：active 子流程存在时父流程暂停推进——
  // 拦截先于门检查（active 子流程优先于一切推进；错误信息自含收口指引）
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

  // 门检查（07 §4.2 + 交互协议结构闭环）：human 相位必须经用户决议才能推进——
  // 开门集自 lib/gate 同源派生（静态声明 ∪ present 钩子动态选项）；
  // 无 gate 视同开门（严格语义：手工/legacy state 不放行，提示用标准兜底操作）
  const gates = openGates(state, statePath, tasksDir);
  const gateJson = () => gates.map(({ stage, phase, options }) => ({ stage, phase, options }));
  const decision = f.decision;
  if (gates.length) {
    if (decision === undefined) {
      // 错误信息本身就是提示：stderr 人话 + stdout JSON 含门全量（07 D3）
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
    // 呈现前置校验（交互协议结构闭环）：决议合法后、推进前——
    // 必须存在晚于「门开启时间与最后一条交互记录较晚者」的呈现记录（gate present 留痕）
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
  // E 区登记（STATE-SPEC §4.3.1：仅发生在 next，登记时机=相位推进）：action 相位推进/收尾时
  // 登记其声明 output；{updates} 声明的 human 相位在 --decision 关门时登记。先于推进计算。
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(f.state);
  const artifactsRecorded = [];
  for (const entry of state.currentStage) {
    const stageId = stageIdOf(entry);
    const phase = phaseOf(entry);
    const decl = phaseOutputDecl(tasksDir, stageId, phase);
    if (!decl) continue;
    const isHuman = phaseType(tasksDir, stageId, phase) === 'human';
    const updatesDecl = decl && typeof decl === 'object' && Array.isArray(decl.updates);
    if (isHuman && (!updatesDecl || decision === undefined)) continue; // human 相位仅在决议关门时登记 updates
    const { files: regFiles, missing } = snapshotArtifacts(runDir, decl);
    state.artifacts = state.artifacts || {};
    state.artifacts[stageId] = [...(state.artifacts[stageId] || []), { phase, recordedAt: now, trigger: 'next', files: regFiles }];
    artifactsRecorded.push({ stage: stageId, phase, files: regFiles.length, ...(missing.length ? { missing } : {}) });
  }
  for (const entry of state.currentStage) {
    const stageId = stageIdOf(entry);
    if (!(stageId in state.stages)) throw new Error(`stage 不存在: ${stageId}（现有: ${Object.keys(state.stages).join(', ')}）`);
    const phase = phaseOf(entry);
    // 推进型决议留痕：本轮被决议的门落 decision/closedAt（gate 对象不存在则跳过——不伪造）
    if (decision !== undefined && state.stages[stageId].gate && !state.stages[stageId].gate.decision) {
      state.stages[stageId].gate = { ...state.stages[stageId].gate, decision, closedAt: now };
      closedGates.push({ stage: stageId, decision });
    }
    const np = nextPhase(tasksDir, stageId, phase);
    if (np) {
      // 相位内推进：status 按新相位类型（action→running / human→waiting-human + 开门）
      state.stages[stageId] = { ...state.stages[stageId], status: statusForPhase(phaseType(tasksDir, stageId, np)), at: now };
      nextEntries.push(`${stageId}:${np}`);
      advanced.push({ stage: stageId, from: entry, to: `${stageId}:${np}` });
    } else {
      // 相位耗尽：阶段收尾
      state.stages[stageId] = { ...state.stages[stageId], status: 'done', at: now };
      finished.push(stageId);
    }
  }

  // DAG 推进：收尾后新就绪的 pending 阶段全部激活（基础线性链恒为一个）；首相位 human → 开门
  const activated = [];
  const openedGates = [];
  for (const id of readyStages(state.stages)) {
    state.stages[id] = { ...state.stages[id], status: statusForPhase(phaseType(tasksDir, id, '01')), at: now };
    nextEntries.push(`${id}:01`);
    activated.push(id);
  }
  // 开门统一后置处理：进入 human 相位（相位内推进 + DAG 点亮）时写门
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
  // F 区事件（STATE-SPEC §4.2，state 成功后追加；顺序 = decision → advanced → activated → artifacts-recorded）
  // meta（gate auto 内部调用注入）：command 溯源标 + decision note（命中规则 id）；缺省（人工 next）行为不变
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
  // 终点不自动 run finish（04 D6：生命周期唯一入口保持 run finish）
  return {
    advanced, finished, activated, openedGates, closedGates, currentStage: state.currentStage,
    ...(artifactsRecorded.length ? { artifactsRecorded } : {}),
    completed: nextEntries.length === 0,
  };
}

// ---------------------------------------------------------------- status（07 §4.4）

function runStatus(f) {
  const statePath = f.state;
  const state = readState(statePath);
  assertState(state);
  return statusView(state, statePath, tasksDirFor(f, state));
}

// ---------------------------------------------------------------- statusView / resume（07/08）

/** 状态细节视图（07 status 与 08 resume --run-id 共用）：位置 + gateOptions + availableCommands。 */
function statusView(state, statePath, tasksDir) {
  const positions = state.currentStage.map((entry) => {
    const stage = stageIdOf(entry);
    const phase = phaseOf(entry);
    const gate = state.stages[stage] && state.stages[stage].gate;
    return {
      stage, phase,
      phaseType: phaseType(tasksDir, stage, phase),
      status: state.stages[stage].status,
      ...(gate ? { gate } : {}),
    };
  });

  // gateOptions（呈现集）/ availableCommands（可执行集）派生（不存储，单一事实源）：
  // human 开门位 → gateOptions = openGates 同源派生（静态 ∪ present 钩子动态选项，
  //                含 in-phase 相位内交互，与 gate present payload 一致——交互形态不分叉），
  //                availableCommands 仅命令型选项（--state 补全）；
  // action 位 → exec/validate/next；全局 → rollback/finish
  const gateOptions = [];
  const availableCommands = [];
  if (!state.currentStage.length) {
    availableCommands.push({ cmd: `run finish --state ${statePath} --status done`, desc: '全部阶段完成，收束本次 run' });
  } else {
    const openList = openGates(state, statePath, tasksDir); // 同源派生（含动态选项）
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
  // 子流程视图（子流程编排，DEC-5）：active 子流程给定位提示（阻塞中，父 next/finish 均拦截）；
  // 本 state 为子流程时给出溯源信息（断点恢复双向可寻）。
  // 视图=注册条目全字段（id/title/workflow/status/atStage/statePath/startedAt/closedAt/abandoned）——
  // 原 subflow list 只读清单并入此处（信息超集，工具链精简 CS-1）
  const subflowViews = (state.subflows || []).map((s) => ({
    id: s.id, title: s.title, workflow: s.workflow, status: s.status, atStage: s.atStage,
    statePath: s.statePath, startedAt: s.startedAt,
    ...(s.closedAt ? { closedAt: s.closedAt } : {}),
    ...(s.abandoned ? { abandoned: true } : {}),
  }));
  for (const s of subflowViews.filter((x) => x.status === 'active')) {
    availableCommands.push({ cmd: `status --state ${s.statePath}`, desc: `查看 active 子流程 ${s.id} 当前相位（父流程阻塞中）` });
  }
  // E 区产物登记摘要（STATE-SPEC §4.2 status 行：只读派生，不存储）：
  // 各阶段登记条目数与文件数（当前有效集；split 分册逐文件计入）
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


// ---------------------------------------------------------------- subflow 域（子流程编排，DEC-2/3）

/** subflow start：运行期创建子流程。tasksDir 沿 tasksDirFor 三级取值（flag > 父 state.dirs.tasksDir > 缺省）。 */
function subflowStartCmd(f) {
  const statePath = path.resolve(f.state);
  const parent = readState(statePath);
  assertState(parent);
  return subflowStart({
    parentStatePath: statePath,
    atStage: f.at,
    title: f.title,
    workflow: f.workflow === undefined ? 'basic' : f.workflow,
    config: f.config,
    at: nowIso(),
    tasksDir: tasksDirFor(f, parent),
    workflowsDir: f['workflows-dir'] ? path.resolve(f['workflows-dir']) : null, // null → sources 合并解析（DEC-6）
  });
}

/** subflow close：终态校验收口；--abandon 放弃留痕。 */
function subflowCloseCmd(f) {
  return subflowClose({ parentStatePath: path.resolve(f.state), id: f.id, abandon: f.abandon === true, at: nowIso() });
}

// ---------------------------------------------------------------- gate 域 / guide（交互协议结构闭环）

/**
 * gate present：统一交互呈现入口。物化隐式门 → 组装静态∪动态选项 → 盖 presentedAt（同一时刻）
 * → 输出 payload。payload 是 agent 向用户呈现的唯一数据源（dispatch 含执行指引）。
 */
function gatePresent(f) {
  const state = readState(f.state);
  assertState(state);
  if (!state.currentStage.length) throw new Error('无待呈现的确认门（run 已结束或未启动）');
  const statePath = f.state;
  const tasksDir = tasksDirFor(f, state);
  const gates = openGates(state, statePath, tasksDir);
  if (!gates.length) {
    process.stderr.write('[无开门] 当前位置没有等待决议的确认门（用 status 查看位置）\n');
    process.exitCode = 1;
    return { presented: 0 };
  }
  const now = nowIso();
  const presented = [];
  for (const g of gates) {
    // 隐式门物化（注册源仍是相位声明，present 是实例的补全时机——不伪造）
    const gate = state.stages[g.stage].gate || buildGate(state.stages, g.stage, g.phase, tasksDir, now);
    state.stages[g.stage] = { ...state.stages[g.stage], gate: { ...gate, presentedAt: now } };
    presented.push(g.stage);
  }
  writeState(statePath, state);
  // F 区：presented 事件（STATE-SPEC §4.3.5）——--note = agent 执行摘要，只进日志不进 state（V-8）
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
  for (const g of gates) {
    journal.appendAudit(runDir, {
      event: 'presented', command: 'gate present', stage: g.stage, phase: g.phase, at: now,
      ...(f.note ? { note: f.note } : {}),
    });
  }
  return { ...presentPayload(gates, statePath), presentedAt: now, presented };
}

/** gate interact：in-phase 交互留痕（使既有呈现过期）。选项合法性按同源开门集校验（静态∪动态）。 */
function gateInteract(f) {
  const state = readState(f.state);
  assertState(state);
  if (!f.option) throw new UsageError('gate interact: 缺少必填参数 --option（in-phase 选项名，用 --help 查看用法）');
  const statePath = f.state;
  const tasksDir = tasksDirFor(f, state);
  const gates = openGates(state, statePath, tasksDir);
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
  const gate = state.stages[g.stage].gate || buildGate(state.stages, g.stage, g.phase, tasksDir, now);
  // v2 有界化（STATE-SPEC §3.3/I-5）：停写 interactions[]，改写覆盖式标量 lastInteractedAt
  state.stages[g.stage] = { ...state.stages[g.stage], gate: { ...gate, lastInteractedAt: now } };
  writeState(statePath, state);
  // 顺序规则（STATE-SPEC §3.7）：interacted 先写 state 标量成功，再追加日志（崩溃→保守拦截方向）
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
  journal.appendAudit(runDir, {
    event: 'interacted', command: 'gate interact', stage: g.stage, phase: g.phase,
    option: f.option, at: now, ...(f.note ? { note: f.note } : {}),
  });
  return { recorded: { stage: g.stage, phase: g.phase, option: f.option, at: now } };
}

/**
 * gate auto（STATE-SPEC §4.3.6）：策略驱动的自动门决议——对当前开门位完成
 * 「呈现（present 语义）+ 策略匹配 + 决议/交互」。策略未命中硬错，不做回退选择、
 * 不生成应答文本（红线：不替用户/模型决策）。manual 路径零改动（不调用本命令即关闭）。
 * 写序：①presentedAt（一次 state 写）→ presented 日志；②in-phase：lastInteractedAt →
 * interacted 日志（应答为策略既定文本回放），返回行为契约（调用方写回后重调）；
 * ③推进：内部走 runNext 决议路径（meta 溯源 command=gate auto + 命中规则 id note）。
 */
function gateAuto(f) {
  const state = readState(f.state);
  assertState(state);
  if (!state.currentStage.length) throw new Error('无待处理的确认门（run 已结束或未启动）');
  const statePath = f.state;
  const tasksDir = tasksDirFor(f, state);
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
  const gates = openGates(state, statePath, tasksDir);
  if (!gates.length) {
    process.stderr.write('[无开门] 当前位置没有等待决议的确认门（用 status 查看位置）\n');
    process.exitCode = 1;
    return { auto: 0 };
  }
  // 策略匹配（纯函数，全部命中才继续——任一未命中即硬错，不做部分自动）
  const picks = gates.map((g) => ({ gate: g, pick: applyPolicy(g, policy) }));
  const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);

  // ① present 语义：物化隐式门 + 盖 presentedAt（与 gate present 同一写法，满足 I-G1）
  const nowP = nowIso();
  const presented = [];
  for (const { gate: g } of picks) {
    const gate = state.stages[g.stage].gate || buildGate(state.stages, g.stage, g.phase, tasksDir, nowP);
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

  // ② in-phase 分支：存在既定 in-phase 应答时，本调用只做交互留痕并返回行为契约（不推进）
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

  // ③ 推进分支：全部开门位须为同一决议名（一次 next 决议作用于所有门；不一致即硬错）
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
}

/** guide 的 worktree 场景问（WTT 旋钮）：选项 name 固定四场景（机制名稳定），缺省值与机制
 * 权威说明源自 git-worktree 任务 configurable 现算——--tasks-dir 定制传导至本问；config
 * 缺失/损坏时退化为固定文案，不阻断引导。条件追问以 followUps 数组声明（release-dev→基线
 * 分支；multi→仓库清单，agent 依需求提候选、用户确认/修订）；followUp 字段保留旧单值形态
 * （release-dev 首条）供既有消费方，二者同源不冲突。 */
function guideWorktreeQuestion(tasksDir) {
  let modeNote = '';
  let def = 'none';
  try {
    const cfg = sources.readTaskConfig(tasksDir, 'git-worktree'); // 经 sources 合并解析（run 20261125-221045-c6ec FC-2）
    const mode = (cfg.configurable || []).find((c) => c.key === 'mode');
    if (mode) {
      if (typeof mode.desc === 'string') modeNote = mode.desc;
      if (mode.default) def = mode.default;
    }
  } catch { /* 任务 config 不可读 → 固定文案兜底（启动引导不得因此阻断） */ }
  const mark = (name) => (name === def ? '（缺省）' : '');
  const releaseDevFollowUp = { whenOption: 'release-dev', question: '基线（发布）分支名？（对应 base_branch 旋钮）', freeText: true };
  const multiFollowUp = {
    whenOption: 'multi',
    question: '涉及哪些仓库？（主检出绝对路径，逗号分隔，首位=主仓库；agent 依需求分析提出候选清单，经用户确认/修订后生效）',
    freeText: true,
  };
  return {
    id: 'worktree',
    question: 'worktree 场景？（决定启动形态与分支基线）',
    ...(modeNote ? { note: modeNote } : {}),
    options: [
      { name: 'none', desc: `不使用：主检出/当前目录直接 run start${mark('none')}` },
      { name: 'single', desc: `单分支：前置建分支与工作树（基线=仓库主分支）→ run start --project <工作树>${mark('single')}` },
      { name: 'release-dev', desc: `发布+开发：同 single，基线=发布分支（追问基线名）${mark('release-dev')}` },
      { name: 'multi', desc: `多仓库隔离：前置建隔离容器目录（根含 .ddo，内并列各仓库 worktree）→ run start --project <容器> --multi-repos <主检出列表>${mark('multi')}` },
    ],
    followUp: releaseDevFollowUp,
    followUps: [releaseDevFollowUp, multiFollowUp],
  };
}

/** guide：启动检查唯一数据源（无 state、无副作用）——startupCheck（运行中 run 发现，复用 resume
 * 发现层的惰性校验语义）+ 五问引导（goal → worktree → mode → type → home，顺序定版即问询协议，
 * agent 不得重排增删）。问题序列与 resume 优先分支的全部呈现数据均出自本 payload，SKILL.md 只引用不自述。 */
function runGuide(f) {
  const wf = listWorkflows(f);
  const tasksDir = f['tasks-dir'] ? path.resolve(f['tasks-dir']) : ATOM_TASKS_DIR;
  // 预设 startup 启动追问（测试工作流 DEC-D）：声明了 startup 的预设，mode 问附条件追问
  // （数据驱动，同 worktree 问 followUps 先例）；答案集合由 agent 按 mapToConfig 组装
  // --config <task>.<key>='<JSON 数组>' 传入 run start（见 hint）
  const startupFollowUps = wf.workflows.filter((w) => w.startup).map((w) => ({
    whenOption: w.name,
    question: w.startup.question,
    multiSelect: w.startup.multiSelect !== false,
    options: w.startup.options.map((o) => ({ name: o.name, desc: o.desc })),
    mapToConfig: w.startup.mapToConfig,
  }));
  const discovered = runResume(f); // 只读发现层（无 --run-id 即清单分支；guide 无 --project flag → 全局清单）
  const running = discovered.runs.map((r) => ({ ...r, resumeCommand: `resume --run-id ${r.runId}` }));
  return {
    startupCheck: {
      running,
      staleCount: discovered.staleCount,
      hint: running.length
        ? '存在运行中的 run：先向用户呈现「继续（各行 resumeCommand）/ 新开（按 questions 引导）」，选定后代跑对应命令；继续则跑 resumeCommand 后按其 availableCommands 接续'
        : '无运行中的 run：直接按 questions 逐问引导',
    },
    questions: [
      { id: 'goal', question: '本次要做什么？一句话即为 --title（worktree 场景下同时是分支名的语义来源）', freeText: true },
      guideWorktreeQuestion(tasksDir),
      {
        id: 'mode',
        question: '用哪个工作流模式？',
        options: [
          ...wf.workflows.map((w) => ({ name: w.name, desc: `${w.description}（阶段链: ${w.stages.join(' → ')}）` })),
          { name: '自定义', desc: '与用户商定阶段链：先跑 list tasks 看任务清单，写临时预设 JSON 后 run start --workflows-dir <临时目录> --workflow <名>' },
        ],
        ...(startupFollowUps.length ? { followUps: startupFollowUps } : {}),
      },
      {
        id: 'type',
        question: 'run 类型？（runDir 第一段）',
        options: [
          { name: 'feat', desc: '新能力（缺省）' },
          { name: 'fix', desc: '缺陷修复' },
          { name: 'docs', desc: '文档' },
          { name: 'chore', desc: '杂务' },
        ],
        freeText: '其他单段安全字符亦可（字母/数字/._-，如 refactor）',
      },
      {
        id: 'home',
        question: '运行材料居所？',
        options: [
          { name: '正常', desc: '缺省：项目内 .ddo/runs/<type>/<runId>/ 创建 runId 目录，产物与 state 同址随项目版控' },
          { name: '临时', desc: '项目内不创建 runId 目录，运行材料落 ~/.ddo/tmp/<type>/<runId>/，run finish 后直接删除（--ephemeral；适合过程信息无需保留的流程型 run，如 PR 交付链；与 worktree 组合时产物不入分支）' },
        ],
      },
    ],
    hint: '逐问呈现给用户（优先宿主提问工具；检测不到该工具能力时降级为文本一问一答，答复同等效力），答案依次对应：--title / worktree 前置动作（single·release-dev 先建分支与工作树，分支名取自 goal 答案，再 run start --project <工作树绝对路径>）/ --workflow（或自定义流程）/ --type；居所选「临时」时附加 --ephemeral；mode 问带 followUps[].mapToConfig 时，所选答案集合以 --config <task>.<key>=\'<JSON 数组>\' 传入 run start',
  };
}


// ---------------------------------------------------------------- resume（08：断点重续发现层）

/** run 元数据（列清单用）：优先 state.dirs（11 显式化——临时模式 runDir 在项目外，statePath 结构推导失效；
 *  type 取 runDir 倒数第二段，项目内/临时两种布局同构）。statePath 结构推导仅作 dirs 缺失的历史回落。 */
function runMeta(state, statePath) {
  if (state.dirs && state.dirs.projectRoot && state.dirs.runDir) {
    return { projectRoot: state.dirs.projectRoot, type: path.basename(path.dirname(state.dirs.runDir)) };
  }
  const parts = statePath.split(path.sep);
  if (parts.length < 5 || parts[parts.length - 5] !== '.ddo' || parts[parts.length - 4] !== 'runs') return {};
  return { projectRoot: parts.slice(0, parts.length - 5).join(path.sep), type: parts[parts.length - 3] };
}

/** 惰性加载（02 §7）：statePath 缺失/结构非法 → null（stale）；合法 → state。 */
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

/** 概要位置（列清单用）：相位类型读取失败（任务目录变动）时省略，不阻断发现。 */
function summaryPosition(state, tasksDir, entry) {
  const stage = stageIdOf(entry);
  const phase = phaseOf(entry);
  const gate = state.stages[stage] && state.stages[stage].gate;
  let type;
  try {
    type = phaseType(tasksDir, stage, phase);
  } catch {
    type = null;
  }
  return { stage, phase, ...(type ? { phaseType: type } : {}), ...(gate && !gate.decision ? { gateOpen: true } : {}) };
}

function runResume(f) {
  const index = registry.readAll();
  const proj = f.project ? path.resolve(f.project) : null;

  // 选定加载（D3 第二步）：--run-id → 完整状态视图（与 status 同构）+ run 元数据
  if (f['run-id'] !== undefined) {
    const entry = index[f['run-id']];
    if (!entry) {
      throw new Error(`未知 runId: ${f['run-id']}（运行中: ${Object.keys(index).join(', ') || '无'}）`);
    }
    const state = tryLoadState(entry.statePath);
    if (!state) throw new Error(`run ${f['run-id']} 的 statePath 已失效: ${entry.statePath}`);
    const meta = runMeta(state, entry.statePath);
    return {
      ...statusView(state, entry.statePath, tasksDirFor(f, state)),
      ...(meta.projectRoot ? { projectRoot: meta.projectRoot, type: meta.type } : {}),
      startedAt: state.startedAt,
      statePath: entry.statePath,
    };
  }

  // 发现（D2 全局清单，D3 一律先列）：惰性校验 → 概要清单；currentStage 空 = 待收束仍展示（D4）
  // --project 过滤：statePath 前缀之外，临时模式 run（statePath 在 ~/.ddo/tmp 下）经 state.dirs.projectRoot
  // 判定归属——失效条目（state 不可读）无法归属，静默跳过不计 stale
  const runs = [];
  let staleCount = 0;
  for (const [runId, entry] of Object.entries(index)) {
    if (proj && !entry.statePath.startsWith(proj + path.sep)) {
      const st = tryLoadState(entry.statePath);
      if (!st) continue;
      const root = st.dirs && st.dirs.projectRoot;
      if (!root || path.resolve(root) !== proj) continue;
      runs.push(resumeRow(f, runId, entry, st));
      continue;
    }
    const state = tryLoadState(entry.statePath);
    if (!state) {
      staleCount++;
      continue;
    }
    runs.push(resumeRow(f, runId, entry, state));
  }
  return {
    runs,
    staleCount,
    hint: runs.length
      ? '用 resume --run-id <runId> 加载选定 run 的完整状态（含门选项与可执行命令）'
      : '无运行中的 run：新起用 run start；历史见 ~/.ddo/history/runs.jsonl',
  };
}

/** 概要行（列清单用）：元数据 + 标题 + 位置概要 + 待收束提示，全局清单与 --project 过滤共用。 */
function resumeRow(f, runId, entry, state) {
  const meta = runMeta(state, entry.statePath);
  return {
    runId,
    title: state.title,
    ...(meta.projectRoot ? { projectRoot: meta.projectRoot, type: meta.type } : {}),
    startedAt: state.startedAt,
    currentStage: state.currentStage.map((e) => summaryPosition(state, tasksDirFor(f, state), e)),
    ...(state.currentStage.length ? {} : { completable: true, note: '全部相位完成，待收束（run finish --status done）' }),
  };
}

// ---------------------------------------------------------------- list 域（09：发现层数据面）

function listTasks(f) {
  const tasksDir = f['tasks-dir'] ? path.resolve(f['tasks-dir']) : ATOM_TASKS_DIR;
  const tasks = [];
  for (const name of fs.readdirSync(tasksDir).sort()) {
    const cfgFile = path.join(tasksDir, name, 'config.json');
    if (!fs.existsSync(cfgFile)) continue; // _schema 等非任务目录
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    tasks.push({
      name: cfg.name,
      version: cfg.version,
      ...(cfg.desc ? { desc: cfg.desc } : {}),
      phases: (Array.isArray(cfg.phases) ? cfg.phases : [{ id: '01', type: 'action' }]).map((ph) => ({
        id: String(ph.id).padStart(2, '0'),
        ...(ph.summary ? { summary: ph.summary } : {}),
        type: ph.type === 'human' ? 'human' : 'action',
      })),
      ...(Array.isArray(cfg.configurable) && cfg.configurable.length ? { configurable: cfg.configurable } : {}),
    });
  }
  return { tasks };
}

/** 预设清单（run 20261125-221045-c6ec FC-2/DEC-2/DEC-5）：
 *  显式 --workflows-dir → 单源现状语义；缺省 → 内置 + ddoHome()/workflows 加性合并，
 *  user 源行附 source:"user"（builtin 行保持原样，AC-3/AC-5）；跨源同名冲突 fail-fast（不遮蔽内置）。
 *  等价性：用户源不存在/为空时输出与现状逐字段一致（源内保持文件名排序，内置块在前）。 */
function listWorkflows(f) {
  const explicit = f['workflows-dir'] ? path.resolve(f['workflows-dir']) : null;
  const srcList = sources.workflowSources(explicit);
  const workflows = [];
  const seen = new Map(); // name → { kind, file }（跨源同名检测；同源重名维持现状列出行为）
  const conflicts = new Map(); // name → [先出现路径, 后出现路径]
  for (const src of srcList) {
    let files = [];
    try {
      files = fs.readdirSync(src.dir).sort();
    } catch {
      continue; // 源目录不存在 → 跳过（未部署 ~/.ddo 行为等价）
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const wf = JSON.parse(fs.readFileSync(path.join(src.dir, file), 'utf8'));
        const prev = seen.get(wf.name);
        if (prev && prev.kind !== src.kind && !conflicts.has(wf.name)) {
          conflicts.set(wf.name, `${prev.kind}: ${prev.file}；${src.kind}: ${path.join(src.dir, file)}`); // 跨源同名 → 冲突
        }
        if (!prev) seen.set(wf.name, { kind: src.kind, file: path.join(src.dir, file) });
        workflows.push({
          name: wf.name,
          version: wf.version,
          ...(wf.description ? { description: wf.description } : {}),
          stages: (Array.isArray(wf.stages) ? wf.stages : []).map((s) => s.task),
          ...(wf.startup ? { startup: wf.startup } : {}), // 启动追问声明（guide 消费；结构由 loadWorkflow 校验）
          ...(src.kind === 'user' ? { source: src.kind } : {}), // source 仅标 user 行：builtin 行与显式通道保持原样（AC-3/AC-5 等价性）
        });
      } catch {
        // 解析失败的预设不在发现层报错——run start 加载时 fail fast
      }
    }
  }
  if (conflicts.size) {
    const detail = [...conflicts.entries()].map(([name, where]) => `${name}（${where}）`).join('，');
    throw new Error(`workflow 预设同名冲突: ${detail}——重命名或删除其一，内置预设不被遮蔽`);
  }
  return { workflows };
}

// ---------------------------------------------------------------- 命令注册表

const REGISTRY = [
  {
    name: 'list tasks',
    summary: '原子任务注册表：全部任务的 desc/相位概要/可配置项（10 冷启动引导数据面）',
    usage: 'list tasks [--tasks-dir <path>]',
    options: [
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: listTasks,
  },
  {
    name: 'list workflows',
    summary: '预设工作流清单：name/version/description/阶段链（10 冷启动引导数据面）',
    usage: 'list workflows [--workflows-dir <path>]',
    options: [
      { flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' },
    ],
    run: listWorkflows,
  },
  {
    name: 'run start',
    summary: '按预设装配启动 run：物化 .state.json + 注册 index（06）；--ephemeral 临时模式材料落 ~/.ddo/tmp；--multi-repos 多仓库隔离注册',
    usage: 'run start --title <text> [--workflow basic] [--type feat] [--dir-name <name>] [--ephemeral] [--project <path>] [--multi-repos <path[,path...]>] [--config <task>.<key>=<JSON>] [--workflows-dir <path>] [--tasks-dir <path>]',
    options: [
      { flag: '--title', desc: 'run 标题（一句话描述，进 state 与 history）', required: true },
      { flag: '--workflow', desc: 'workflow 预设名（workflows/<name>.json，缺省 basic）' },
      { flag: '--type', desc: 'run 类型（目录第一段，缺省 feat）' },
      { flag: '--dir-name', desc: '运行目录名（目录第二段，缺省 runId；与 --ephemeral 互斥）' },
      { flag: '--config', desc: '运行级旋钮覆盖：<task>.<key>=<JSON>，可重复（如 --config test-design.capabilities=\'["unit"]\'）；校验任务在链、键已声明，defaults 预填后应用（同键后者胜）' },
      { flag: '--ephemeral', desc: '布尔旗标：临时模式——项目内不创建 runId 目录，运行材料（含 .state.json）落 ~/.ddo/tmp/<type>/<runId>/，run finish 后直接删除（蕴含免归档；适合过程信息无需保留的流程型 run）' },
      { flag: '--project', desc: '项目根（缺省 cwd）；multi 模式下为隔离容器根' },
      { flag: '--multi-repos', desc: '多仓库隔离注册：主检出路径逗号分隔（首位=主仓库），须与 --project <容器> 同用；逐仓库校验全或无，state.git 物化为 multiRepo/container/repos' },
      { flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: runStart,
  },
  {
    name: 'run finish',
    summary: '结束迁移：runDir 整目录 zip 归档 → history 追加 → index 移除（--no-archive 免归档；临时模式 run 改走删除分支）',
    usage: 'run finish --state <path> --status <done|aborted|failed> [--no-archive]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--status', desc: '终态：done（完成）| aborted（用户中止）| failed（失败终止）', required: true },
      { flag: '--no-archive', desc: '布尔旗标：跳过用户级 history 归档（runId 目录 zip 与 runs.jsonl 追加）；index 移除与 currentStage 清空照旧；临时模式（state.ephemeral）蕴含本语义且额外删除 runDir' },
    ],
    run: runFinish,
  },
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
    rawOutput: true, // 04 P2 定稿：exec 输出裸 prompt 文本，四通道唯一例外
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
  {
    name: 'resume',
    summary: '断点重续入口：发现运行中的 run（全局 index，惰性校验）→ 概要清单 → --run-id 加载完整状态（08）',
    usage: 'resume [--run-id <id>] [--project <path>] [--tasks-dir <path>]',
    options: [
      { flag: '--run-id', desc: '选定 runId，输出其完整状态视图（与 status 同构，另含 projectRoot/type/startedAt）' },
      { flag: '--project', desc: '项目根过滤（statePath 前缀匹配 + state.dirs.projectRoot 归属——临时模式 run 的 statePath 在项目外；缺省不过滤，全局清单）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: runResume,
  },
  {
    name: 'status',
    summary: '中断恢复定位：当前位置 + 开着的确认门选项 + 派生的可执行命令清单（07）',
    usage: 'status --state <path> [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: runStatus,
  },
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
  {
    name: 'subflow start',
    summary: '运行期创建子流程：在指定 stage 下沉，物化嵌套子 state（<runDir>/subflows/sf-n/.state.json）并注册父 subflows；depth 超三层拒绝；存在 active 子流程时父流程 next/run finish 被拦截',
    usage: 'subflow start --state <父path> --at <stageId> --title <text> [--workflow basic] [--config <task>.<key>=<JSON>] [--workflows-dir <path>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '父 .state.json 绝对路径', required: true },
      { flag: '--at', desc: '下沉挂靠的 stageId（须在父 currentStage 内）', required: true },
      { flag: '--title', desc: '子流程标题（一句话，进子 state 与父注册表）', required: true },
      { flag: '--workflow', desc: '子流程预设名（缺省 basic；沿用既有预设格式，运行期选择）' },
      { flag: '--config', desc: '子流程运行级旋钮覆盖：<task>.<key>=<JSON>，可重复（语义同 run start）' },
      { flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省沿用父 state.dirs.tasksDir > 仓库 atom-tasks/）' },
    ],
    run: subflowStartCmd,
  },
  {
    name: 'subflow close',
    summary: '子流程收口留痕：校验子 state 终态（currentStage 空）后置 closed + closedAt；--abandon 放弃收口（跳过终态校验，标 abandoned）；全部子流程 closed 后父流程恢复推进',
    usage: 'subflow close --state <父path> --id <sf-n> [--abandon]',
    options: [
      { flag: '--state', desc: '父 .state.json 绝对路径', required: true },
      { flag: '--id', desc: '子流程 id（sf-<n>，见 status 的 subflows 视图）', required: true },
      { flag: '--abandon', desc: '布尔旗标：放弃收口——跳过子 state 终态校验，条目标 abandoned（用户决议放弃的留痕，父流程可继续）' },
    ],
    run: subflowCloseCmd,
  },
  {
    name: 'deps check',
    summary: '依赖检查：枚举原子任务声明的 dependencies 并逐项本机执行（exit 0=支持），输出支持情况报告（结果型，不写 state）',
    usage: 'deps check --state <path> [--task <name>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--task', desc: '指定检查的任务名（可为链外任务，如启用前预检）；缺省检查当前链全部声明了 dependencies 的任务' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: depsCheck,
  },
  {
    name: 'guide',
    summary: '启动检查唯一数据源：startupCheck（运行中 run 清单 + resume 指引）+ 五问引导 payload（goal/worktree/mode/type/home，顺序定版）；无 state、无副作用',
    usage: 'guide [--workflows-dir <path>] [--tasks-dir <path>]',
    options: [
      { flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；自定义模式时配套 list tasks）' },
    ],
    run: runGuide,
  },
  {
    name: 'im listen',
    summary: 'Lark IM 桥接监听（issue #89）：轮询配置 chat，@ddo-bot /ddo-code-flow <需求> 触发创建/恢复 run，inbox/outbox mailbox 贯通流水输入输出',
    usage: 'im listen [--project <path>] [--workflow <name>] [--type <type>] [--chat-id <id>]... [--interval-ms <n>] [--once]',
    options: [
      { flag: '--project', desc: '项目根（缺省 cwd；触发创建的 run 落位于该项目 .ddo/runs）' },
      { flag: '--workflow', desc: '触发创建 run 的工作流（缺省 config.lark.defaults.workflow → basic）' },
      { flag: '--type', desc: 'run 类型（缺省 config.lark.defaults.type → feat）' },
      { flag: '--chat-id', desc: '监听的 Lark chat ID（oc_ 开头，可重复；缺省取 config.lark.chatIds，两者均空为用法错误）' },
      { flag: '--interval-ms', desc: '轮询间隔毫秒（缺省 config.lark.defaults.intervalMs → 5000；下限 1000）' },
      { flag: '--once', desc: '布尔旗标：单轮预检模式——完成 token/拉取后输出 summary 并退出（不常驻、不长持锁）' },
    ],
    run: runImListen,
    selfOutput: true, // 输出由命令自理（常驻启动即打 JSON 后长驻；--once 完成后打 summary）——四通道的 exec.rawOutput 之外第二例外
  },
];

const topVerbs = () => REGISTRY.filter((c) => !c.name.includes(' '));
const domains = () => [...new Set(REGISTRY.filter((c) => c.name.includes(' ')).map((c) => c.name.split(' ')[0]))];

// ---------------------------------------------------------------- 参数解析

// 布尔旗标集：bare 形式合法（置 true、不吞下一个 token）；= 形式仅接受 true|false
const BOOLEAN_FLAGS = new Set(['no-archive', 'ephemeral', 'abandon', 'once']);
// 多值旗标集：可重复出现，收集为数组（--config <task>.<key>=<JSON>，测试工作流 DEC-C；--chat-id，IM 桥接 API-1）
const MULTI_FLAGS = new Set(['config', 'chat-id']);

function parseArgv(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') return { positional, flags, help: true };
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 0) {
        const key = tok.slice(2, eq);
        const val = tok.slice(eq + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          if (val !== 'true' && val !== 'false') throw new UsageError(`布尔旗标 ${tok} 取值须为 true|false`);
          flags[key] = val === 'true';
        } else if (MULTI_FLAGS.has(key)) {
          (flags[key] = flags[key] || []).push(val);
        } else {
          flags[key] = val;
        }
      } else if (BOOLEAN_FLAGS.has(tok.slice(2))) {
        flags[tok.slice(2)] = true;
      } else if (MULTI_FLAGS.has(tok.slice(2))) {
        if (i + 1 >= argv.length) throw new UsageError(`flag 缺少取值: ${tok}`);
        (flags[tok.slice(2)] = flags[tok.slice(2)] || []).push(argv[++i]);
      } else if (i + 1 < argv.length) {
        flags[tok.slice(2)] = argv[++i];
      } else {
        throw new UsageError(`flag 缺少取值: ${tok}`);
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags, help: false };
}

function need(flags, key, cmdName) {
  if (flags[key] === undefined) throw new UsageError(`${cmdName}: 缺少必填参数 --${key}（用 --help 查看用法）`);
  return flags[key];
}

// 必填参数校验：由注册表 options[].required 声明驱动（注册处即契约源）
for (const cmd of REGISTRY) {
  const raw = cmd.run;
  cmd.run = (f) => {
    for (const o of cmd.options || []) {
      if (o.required && f[o.flag.slice(2)] === undefined) need(f, o.flag.slice(2), cmd.name);
    }
    return raw(f);
  };
}

// ---------------------------------------------------------------- help 渲染

/**
 * im listen（issue #89 / plan R2 API-1）：Lark IM 桥接监听入口。
 * 配置优先级 CLI flag > <DDO_HOME>/im/config.json > 内置缺省（DEC-5/DEC-9）；
 * 触发格式 @ddo-bot /ddo-code-flow <需求>（FR-2）；输出自理（selfOutput）：
 * 常驻启动即打一次 JSON 后长驻轮询（事件走 stderr），--once 预检完成后打 summary 退出。
 */
function runImListen(f) {
  const imMailbox = require('./lib/im/mailbox'); // 惰性加载：非 IM 命令零启动成本
  const imListener = require('./lib/im/listener');
  const projectRoot = path.resolve(f.project || process.cwd());
  const cfg = imMailbox.loadImConfig(); // fail-fast（缺失/非法/凭证空 → exit 1，stderr 附模板，AC-6/VA-6）
  imMailbox.assertProjectAllowed(projectRoot, cfg); // R3：路径白名单（缺省 ~/work_area，config.projectWhitelist 可配）
  const lark = cfg.lark || {};
  const d = lark.defaults || {};
  const workflow = f.workflow || d.workflow || 'basic';
  const type = f.type || d.type || 'feat';
  const intervalMs = Number(f['interval-ms'] !== undefined ? f['interval-ms'] : (d.intervalMs !== undefined ? d.intervalMs : 5000));
  const chatIds = Array.isArray(f['chat-id']) && f['chat-id'].length
    ? f['chat-id'].map(String)
    : (Array.isArray(lark.chatIds) ? lark.chatIds.map(String) : []);
  const botName = lark.botName || 'ddo-bot';
  const ackEmoji = lark.ackEmoji || 'Get'; // 收到确认表情（用户修订 2026-12-03）：@ 消息先打「GET」表情再处理
  if (!NAME_RE.test(type)) throw new UsageError(`--type 非法: ${type}`);
  if (!Number.isInteger(intervalMs) || intervalMs < 1000) {
    throw new UsageError(`--interval-ms 非法: ${intervalMs}（须为 ≥1000 的整数毫秒）`);
  }
  if (!chatIds.length) {
    throw new UsageError('im listen: 未指定 --chat-id 且 config.lark.chatIds 为空——用可重复的 --chat-id <oc_xxx> 或在 <DDO_HOME>/im/config.json 配置 lark.chatIds');
  }
  const opts = { projectRoot, workflow, type, chatIds, intervalMs, cliPath: __filename, botName, ackEmoji, appId: lark.appId, appSecret: lark.appSecret };
  const print = (obj) => process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  if (f.once === true) {
    imListener.start({ ...opts, once: true })
      .then(print)
      .catch((e) => {
        process.stderr.write(`[失败] im listen --once: ${e.message}\n`);
        process.exitCode = 1;
      });
    return;
  }
  print(imListener.start({ ...opts, once: false }));
}

function renderGlobalHelp() {
  const lines = [
    'ddo-tools — v2 确定性执行内核',
    '（SKILL.md 是调用入口；命令与参数细节以本 help 及各命令 --help 为权威）',
    '',
    '用法: node cli.js <命令> [--flag value | --flag=value]',
    '      node cli.js --help              本总览',
    `      node cli.js <domain> --help     域内命令${domains().length ? `（域: ${domains().join(', ')}）` : ''}`,
    '      node cli.js <命令> --help',
    '',
    '命令:',
  ];
  const verbs = topVerbs();
  if (verbs.length) {
    lines.push('  顶层动词:');
    for (const c of verbs) lines.push(`    ${c.name.padEnd(12)}${c.summary}`);
  }
  for (const d of domains()) {
    lines.push(`  ${d} 域:`);
    for (const c of REGISTRY.filter((x) => x.name.startsWith(`${d} `))) {
      lines.push(`    ${c.name.padEnd(12)}${c.summary}`);
    }
  }
  if (!REGISTRY.length) lines.push('  （暂无已注册命令——命令随各设计轮次登记）');
  lines.push('', '退出码: 0 成功 · 1 硬失败 · 2 用法错误。stdout 仅输出 JSON。');
  return lines.join('\n');
}

function renderDomainHelp(domain) {
  const cmds = REGISTRY.filter((c) => c.name.startsWith(`${domain} `));
  if (!cmds.length) throw new UsageError(`未知域: ${domain}（用 --help 查看全部）`);
  const lines = [`域 ${domain} — 命令:`, ''];
  for (const c of cmds) lines.push(`  ${c.name}`, `    ${c.summary}`, `    用法: ${c.usage}`, '');
  return lines.join('\n');
}

function renderCommandHelp(cmd) {
  const lines = [`${cmd.name} — ${cmd.summary}`, '', `用法: ${cmd.usage}`];
  if (cmd.options && cmd.options.length) {
    lines.push('', '参数:');
    for (const o of cmd.options) lines.push(`  ${o.flag.padEnd(22)}${o.desc}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- 主流程

/**
 * R-3 白名单守卫挂点（STATE-SPEC §4.4，P-2）：DDO_STATE_STRICT=1 时对带 --state 的命令
 * 做写后深比对，越 WRITER_ALLOWLIST 的顶层键 → stderr 报告 + exit 1（开发/测试守卫）；
 * 缺省关闭（零运行时成本）。state 文件消失仅 ephemeral finish 的删除分支合法。
 */
function runGuarded(cmd, flags) {
  const statePath = flags.state;
  if (process.env.DDO_STATE_STRICT !== '1' || !statePath) return cmd.run(flags);
  const before = fs.existsSync(statePath) ? readState(statePath) : null;
  const result = cmd.run(flags);
  if (!fs.existsSync(statePath)) {
    if (!(before && before.ephemeral === true && cmd.name === 'run finish')) {
      process.stderr.write(`[STRICT] 命令 ${cmd.name} 执行后 state 文件不存在（越白名单写/删）: ${statePath}\n`);
      process.exitCode = 1;
    }
    return result;
  }
  const after = readState(statePath);
  const violations = strictViolations(before, after, cmd.name);
  if (violations.length) {
    const wl = (WRITER_ALLOWLIST[cmd.name] || []).join(', ') || '∅（纯读命令）';
    process.stderr.write(`[STRICT] 命令 ${cmd.name} 越白名单写入: ${violations.join(', ')}（白名单: ${wl}）\n`);
    process.exitCode = 1;
  }
  return result;
}

function main() {
  const argv = process.argv.slice(2);
  const { positional, flags, help } = parseArgv(argv);

  if (!positional.length) {
    process.stdout.write(`${renderGlobalHelp()}\n`);
    return 0;
  }
  // 顶层动词与两段式统一：位置参数整体拼 key 查注册表（03 plan §3.4 框架扩展）
  const name = positional.join(' ');
  const cmd = REGISTRY.find((c) => c.name === name);
  if (cmd) {
    if (help) {
      process.stdout.write(`${renderCommandHelp(cmd)}\n`);
      return 0;
    }
    const result = runGuarded(cmd, flags);
    if (cmd.selfOutput) return process.exitCode || 0; // 输出已由命令自理（im listen）
    if (cmd.rawOutput) process.stdout.write(`${result}\n`);
    else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return process.exitCode || 0; // 命令可自设 exitCode（如 validate 校验失败仍输出 JSON）
  }
  if (positional.length === 1) {
    throw new UsageError(`未知命令: ${name}（用 --help 查看全部）`);
  }
  const domain = positional[0];
  if (REGISTRY.some((c) => c.name.startsWith(`${domain} `))) {
    const text = `${renderDomainHelp(domain)}\n`;
    if (help) process.stdout.write(text);
    else {
      process.stderr.write(text);
      return 2;
    }
    return 0;
  }
  throw new UsageError(`未知命令: ${name}（用 --help 查看全部）`);
}

// 不用 process.exit()：管道下它会截断未冲刷的 stdout。设 exitCode 让 Node
// 在流冲刷完毕后自然退出（validate 的自设 exitCode 经 main 的返回值回传）。
try {
  process.exitCode = main();
} catch (e) {
  if (e instanceof UsageError || e.usage === true) {
    process.stderr.write(`[用法错误] ${e.message}\n`);
    process.exitCode = 2;
  } else {
    process.stderr.write(`[失败] ${e.message}\n`);
    process.exitCode = 1;
  }
}
