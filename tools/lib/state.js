'use strict';
// .state.json 读写：现读不缓存（四通道契约），原子写，基本结构校验（02 基线 §5）。

const fs = require('fs');
const path = require('path');
const { atomicWrite, withLock } = require('./fsutil');

const heldStateLocks = new Set();

function stateLockPath(statePath) {
  return path.join(path.dirname(statePath), '.state.lock');
}

/** 同目录文件锁包装 state 写路径（进程内按规范化锁路径可重入，避免外层 read→modify→write 与 writeState 自锁）。 */
function withStateLock(statePath, fn) {
  const lockFile = path.resolve(stateLockPath(statePath));
  if (heldStateLocks.has(lockFile)) return fn();
  return withLock(lockFile, () => {
    heldStateLocks.add(lockFile);
    try {
      return fn();
    } finally {
      heldStateLocks.delete(lockFile);
    }
  });
}

const REQUIRED_TOP = ['runId', 'title', 'startedAt', 'currentStage', 'stages'];
// 实际使用的 5 值（12 D4 收敛）：v4 遗留的 skipped/rework/waiting-remote-gate 无写入方无消费方，移除
const STATUS_ENUM = new Set(['pending', 'running', 'done', 'failed', 'waiting-human']);

function readState(statePath) {
  return JSON.parse(fs.readFileSync(statePath, 'utf8'));
}

function writeState(statePath, state) {
  withStateLock(statePath, () => {
    atomicWrite(statePath, `${JSON.stringify(state, null, 2)}\n`);
  });
}

// ---------------------------------------------------------------- v2 加性扩展（schema v2 / STATE-SPEC §3）

/** 写入方白名单（R-3 / STATE-SPEC §4.4）：每命令只准写其声明字段集；
 *  未列出者（exec/validate/status/resume/list/guide/deps check）= 纯读，白名单为空集。
 *  模式语义：'*create*' 前缀 = 全量创建放行；'stages.*.gate.x' 映射到顶层键 stages 比较。 */
const WRITER_ALLOWLIST = {
  'run start':      ['*create*'],                                  // 全量创建（A/B/C/E 空骨架）
  'next':           ['currentStage', 'stages', 'artifacts'],
  'gate present':   ['stages.*.gate.presentedAt', 'stages.*.gate'],// 隐式门物化限 gate 整对象
  'gate auto':      ['stages.*.gate.presentedAt', 'stages.*.gate.lastInteractedAt', 'currentStage', 'stages', 'artifacts'],// present/interact 语义 + next 决议路径（§4.3.6）
  'gate interact':  ['stages.*.gate.lastInteractedAt'],
  'rollback':       ['currentStage', 'stages', 'artifacts'],
  'subflow start':  ['*create*child*', 'subflows'],                // 子创建+父注册
  'subflow close':  ['subflows'],
  'run finish':     ['currentStage'],
};

/** R-3 守卫（DDO_STATE_STRICT=1 时由 cli 挂点调用）：命令前后 state 深比对，
 *  返回越白名单的顶层键数组（空 = 合规）。before=null 表示命令前文件不存在（创建场景）。 */
function strictViolations(before, after, command) {
  const patterns = WRITER_ALLOWLIST[command] || [];
  if (patterns.some((p) => p.startsWith('*create'))) return [];
  const allowed = new Set(patterns.map((p) => p.split('.')[0]));
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const out = [];
  for (const k of keys) {
    const changed = before == null || after == null || JSON.stringify(before[k]) !== JSON.stringify(after[k]);
    if (changed && !allowed.has(k)) out.push(k);
  }
  return out;
}

/** E 产物区校验（v2 可选段 / STATE-SPEC §3.5）：键 ⊆ stages 键（I-E3）；
 *  条目 {phase(两位), recordedAt(ISO), trigger 恒 "next", files[{path(相对防逃逸), bytes, sha256}]}。 */
function assertArtifacts(artifacts, stages) {
  if (!artifacts || typeof artifacts !== 'object' || Array.isArray(artifacts)) {
    throw new Error('state.artifacts must be an object');
  }
  for (const [stageId, entries] of Object.entries(artifacts)) {
    if (!(stageId in (stages || {}))) {
      throw new Error(`state.artifacts 键 "${stageId}" 须 ⊆ stages 的键（I-E3）`);
    }
    if (!Array.isArray(entries) || !entries.length) {
      throw new Error(`state.artifacts["${stageId}"] must be a non-empty array`);
    }
    for (const [i, e] of entries.entries()) {
      const where = `state.artifacts["${stageId}"][${i}]`;
      if (!e || typeof e !== 'object') throw new Error(`${where} must be an object`);
      if (typeof e.phase !== 'string' || !/^\d{2}$/.test(e.phase)) {
        throw new Error(`${where}.phase must be a two-digit phase id`);
      }
      if (typeof e.recordedAt !== 'string' || !ISO_RE.test(e.recordedAt)) {
        throw new Error(`${where}.recordedAt must be an ISO 8601 string`);
      }
      if (e.trigger !== 'next') {
        throw new Error(`${where}.trigger must be "next"（登记只发生在 next，I-E2）`);
      }
      if (!Array.isArray(e.files)) {
        throw new Error(`${where}.files must be an array（声明缺失时空数组登记）`);
      }
      for (const [j, f] of e.files.entries()) {
        const fw = `${where}.files[${j}]`;
        if (!f || typeof f !== 'object') throw new Error(`${fw} must be an object`);
        if (
          typeof f.path !== 'string' || !f.path ||
          path.isAbsolute(f.path) || path.win32.isAbsolute(f.path) ||
          f.path.split('/').includes('..') || f.path.split(path.sep).includes('..') ||
          f.path.replace(/\\/g, '/').split('/').includes('..')
        ) {
          throw new Error(`${fw}.path must be a runDir-relative path（禁绝对路径与 ..，I-4）`);
        }
        if (!Number.isInteger(f.bytes) || f.bytes < 0) {
          throw new Error(`${fw}.bytes must be a non-negative integer`);
        }
        if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) {
          throw new Error(`${fw}.sha256 must be a hex digest（64 位）`);
        }
      }
    }
  }
  return true;
}

/** 结构断言：缺必填字段/非法枚举直接抛错（硬失败 exit 1）。 */
function assertState(state) {
  for (const k of REQUIRED_TOP) {
    if (state[k] === undefined) throw new Error(`state missing required field: ${k}`);
  }
  if (typeof state.runId !== 'string' || !state.runId) throw new Error('state.runId must be a non-empty string');
  if (typeof state.title !== 'string' || !state.title) throw new Error('state.title must be a non-empty string');
  if (!Array.isArray(state.currentStage)) throw new Error('state.currentStage must be an array');
  // 临时模式标记（runId 目录创建可配 DEC-5）：可选布尔，缺省 = 正常模式（存量 state 零迁移）
  if (state.ephemeral !== undefined && typeof state.ephemeral !== 'boolean') {
    throw new Error('state.ephemeral must be a boolean');
  }
  // v2 可选段（STATE-SPEC §3.1/§3.5）：缺失 = v1 旧语义零迁移（I-6），出现即须完整合法
  if (state.schemaVersion !== undefined) {
    if (!Number.isInteger(state.schemaVersion) || state.schemaVersion < 1 || state.schemaVersion > 2) {
      throw new Error('state.schemaVersion must be an integer in [1, 2]');
    }
  }
  if (state.workflow !== undefined && (typeof state.workflow !== 'string' || !state.workflow)) {
    throw new Error('state.workflow must be a non-empty string');
  }
  if (state.artifacts !== undefined) assertArtifacts(state.artifacts, state.stages);
  for (const [id, st] of Object.entries(state.stages || {})) {
    if (!STATUS_ENUM.has(st.status)) throw new Error(`stages[${id}].status invalid: ${st.status}`);
    if (!Array.isArray(st.dependOn)) throw new Error(`stages[${id}].dependOn must be an array`);
    if (typeof st.at !== 'string') throw new Error(`stages[${id}].at must be an ISO 8601 string`);
    if (st.gate !== undefined) assertGate(id, st.gate);
  }
  if (state.dirs !== undefined) assertDirs(state.dirs, state.ephemeral === true);
  if (state.git !== undefined) assertGit(state.git);
  // 子流程编排（可选段模式，同 multiRepo 先例）：注册表在父侧，溯源段在子侧；缺失 = 旧语义零迁移
  if (state.subflows !== undefined) assertSubflows(state.subflows, state.dirs);
  if (state.subflow !== undefined) assertSubflowMeta(state.subflow);
  // 不变量 I2：multi 模式下 dirs.projects 与 git.repos 工作树同序一致（两侧都出现时校验）
  if (state.git && state.git.multiRepo === true && state.dirs && state.dirs.projects !== undefined) {
    const expected = state.git.repos.map((r) => r.worktreePath);
    if (JSON.stringify(expected) !== JSON.stringify(state.dirs.projects)) {
      throw new Error('state.dirs.projects 须与 git.repos 的 worktreePath 同序一致');
    }
  }
  return true;
}

/** 多仓库可选段校验（multi 模式，出现即须完整；缺失 = 单仓库旧语义零迁移）。
 *  不变量：repos 主仓库首位且与 git.worktreePath 一致；worktreePath 全局唯一；
 *  dirs.projects 与 repos 工作树同序一致（I2/I3，两侧都出现时校验）。 */
function assertGit(git) {
  if (!git || typeof git !== 'object') throw new Error('state.git must be an object');
  if (git.multiRepo === undefined) return;
  if (typeof git.multiRepo !== 'boolean') throw new Error('state.git.multiRepo must be a boolean');
  if (git.multiRepo !== true) return;
  if (typeof git.container !== 'string' || !path.isAbsolute(git.container)) {
    throw new Error('state.git.container must be an absolute path');
  }
  if (!Array.isArray(git.repos) || !git.repos.length) {
    throw new Error('state.git.repos must be a non-empty array');
  }
  const seen = new Set();
  for (const [i, r] of git.repos.entries()) {
    const where = `state.git.repos[${i}]`;
    if (!r || typeof r !== 'object') throw new Error(`${where} must be an object`);
    if (r.role !== 'primary' && r.role !== 'member') throw new Error(`${where}.role must be "primary" | "member"`);
    for (const k of ['name', 'repoPath', 'worktreePath', 'branch', 'mainBranch']) {
      if (typeof r[k] !== 'string' || !r[k]) throw new Error(`${where}.${k} must be a non-empty string`);
    }
    if (!path.isAbsolute(r.repoPath) || !path.isAbsolute(r.worktreePath)) {
      throw new Error(`${where}.repoPath / worktreePath must be absolute paths`);
    }
    if (seen.has(r.worktreePath)) throw new Error(`${where} worktreePath 重复: ${r.worktreePath}`);
    seen.add(r.worktreePath);
  }
  if (git.repos[0].role !== 'primary') throw new Error('state.git.repos[0].role must be "primary"（主仓库首位）');
  if (git.repos[0].worktreePath !== git.worktreePath) {
    throw new Error('state.git.repos[0].worktreePath 须与 git.worktreePath 一致');
  }
}

/** 子流程注册表校验（子流程编排，可选段·父侧）：出现即非空数组。
 *  不变量：id 匹配 sf-<n> 且不重复；statePath 绝对且位于本 runDir/subflows/ 之内（I-S1 防逃逸）；
 *  closed 必附 closedAt（I-S3 留痕）；active 不得带 closedAt。 */
function assertSubflows(entries, dirs) {
  if (!Array.isArray(entries) || !entries.length) {
    throw new Error('state.subflows must be a non-empty array');
  }
  const seen = new Set();
  for (const [i, e] of entries.entries()) {
    const where = `state.subflows[${i}]`;
    if (!e || typeof e !== 'object') throw new Error(`${where} must be an object`);
    if (typeof e.id !== 'string' || !/^sf-\d+$/.test(e.id)) {
      throw new Error(`${where}.id must match sf-<n>`);
    }
    if (seen.has(e.id)) throw new Error(`${where}.id 重复: ${e.id}`);
    seen.add(e.id);
    for (const k of ['title', 'workflow', 'atStage']) {
      if (typeof e[k] !== 'string' || !e[k]) throw new Error(`${where}.${k} must be a non-empty string`);
    }
    if (typeof e.statePath !== 'string' || !path.isAbsolute(e.statePath)) {
      throw new Error(`${where}.statePath must be an absolute path`);
    }
    if (e.status !== 'active' && e.status !== 'closed') {
      throw new Error(`${where}.status must be "active" | "closed"`);
    }
    if (typeof e.startedAt !== 'string' || !ISO_RE.test(e.startedAt)) {
      throw new Error(`${where}.startedAt must be an ISO 8601 string`);
    }
    if (e.status === 'closed' && e.closedAt === undefined) {
      throw new Error(`${where}.closedAt 必填（closed 必附收口时刻）`);
    }
    if (e.closedAt !== undefined && (typeof e.closedAt !== 'string' || !ISO_RE.test(e.closedAt))) {
      throw new Error(`${where}.closedAt must be an ISO 8601 string`);
    }
    if (e.status === 'active' && e.closedAt !== undefined) {
      throw new Error(`${where}.active 条目不得带 closedAt`);
    }
    if (e.abandoned !== undefined && typeof e.abandoned !== 'boolean') {
      throw new Error(`${where}.abandoned must be a boolean`);
    }
    if (dirs && dirs.runDir) {
      const base = path.join(dirs.runDir, 'subflows');
      const rel = path.relative(base, e.statePath);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`${where}.statePath 须位于 ${base} 之内`);
      }
    }
  }
  return true;
}

/** 子流程溯源段校验（可选段·子侧）：顶层 run 无此段（depth 视为 1）；depth 合法域 [2,3]（I-S4）。 */
function assertSubflowMeta(m) {
  if (!m || typeof m !== 'object') throw new Error('state.subflow must be an object');
  if (!Number.isInteger(m.depth) || m.depth < 2 || m.depth > 3) {
    throw new Error('state.subflow.depth must be an integer in [2, 3]');
  }
  if (typeof m.parentStatePath !== 'string' || !path.isAbsolute(m.parentStatePath)) {
    throw new Error('state.subflow.parentStatePath must be an absolute path');
  }
  for (const k of ['parentRunId', 'atStage', 'title']) {
    if (typeof m[k] !== 'string' || !m[k]) throw new Error(`state.subflow.${k} must be a non-empty string`);
  }
  return true;
}

/** 目录声明校验（11 §1.2，可选字段）：两绝对路径，runDir 须位于 projectRoot 之内——
 *  临时模式例外（spec I3 收窄）：ephemeral 时运行材料居 ~/.ddo/tmp 下，contain 检查放行，
 *  绝对路径校验保留。缺失容错（历史 state）。 */
function assertDirs(dirs, ephemeral = false) {
  if (!dirs || typeof dirs !== 'object') throw new Error('state.dirs must be an object');
  if (typeof dirs.projectRoot !== 'string' || !path.isAbsolute(dirs.projectRoot)) {
    throw new Error('state.dirs.projectRoot must be an absolute path');
  }
  if (typeof dirs.runDir !== 'string' || !path.isAbsolute(dirs.runDir)) {
    throw new Error('state.dirs.runDir must be an absolute path');
  }
  if (!ephemeral) {
    const rel = path.relative(dirs.projectRoot, dirs.runDir);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('state.dirs.runDir 必须位于 projectRoot 之内');
    }
  }
  if (dirs.tasksDir !== undefined && (typeof dirs.tasksDir !== 'string' || !path.isAbsolute(dirs.tasksDir))) {
    throw new Error('state.dirs.tasksDir must be an absolute path'); // 12 D1：可选，出现即须绝对路径
  }
  if (dirs.projects !== undefined) {
    if (!Array.isArray(dirs.projects) || !dirs.projects.length) {
      throw new Error('state.dirs.projects must be a non-empty array');
    }
    for (const p of dirs.projects) {
      if (typeof p !== 'string' || !path.isAbsolute(p)) {
        throw new Error('state.dirs.projects[] must be absolute paths');
      }
    }
  }
}

/** 确认门形态校验（07 plan §3.2：可选字段，出现即须完整；留痕字段为交互协议结构闭环增补）。 */
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
function assertGate(id, gate) {
  const where = `stages[${id}].gate`;
  if (!gate || typeof gate !== 'object') throw new Error(`${where} must be an object`);
  if (typeof gate.phase !== 'string' || !/^\d{2}$/.test(gate.phase)) throw new Error(`${where}.phase must be a two-digit phase id`);
  if (typeof gate.openedAt !== 'string') throw new Error(`${where}.openedAt must be an ISO 8601 string`);
  if (!Array.isArray(gate.options) || !gate.options.length) throw new Error(`${where}.options must be a non-empty array`);
  for (const t of gate.options) {
    if (!t || typeof t.name !== 'string' || !t.name) throw new Error(`${where}.options[] missing name`);
    if (typeof t.desc !== 'string' || !t.desc) throw new Error(`${where}.options[${t.name}] missing desc`);
    if (typeof t.action !== 'string' || !t.action) throw new Error(`${where}.options[${t.name}] missing action`);
  }
  if (gate.presentedAt !== undefined && (typeof gate.presentedAt !== 'string' || !ISO_RE.test(gate.presentedAt))) {
    throw new Error(`${where}.presentedAt must be an ISO 8601 string`);
  }
  // v2 有界化（STATE-SPEC §3.3）：覆盖式标量，取代 v1 interactions[]（后者读取兼容、写入废止）
  if (gate.lastInteractedAt !== undefined && (typeof gate.lastInteractedAt !== 'string' || !ISO_RE.test(gate.lastInteractedAt))) {
    throw new Error(`${where}.lastInteractedAt must be an ISO 8601 string`);
  }
  if (gate.interactions !== undefined) {
    if (!Array.isArray(gate.interactions)) throw new Error(`${where}.interactions must be an array`);
    for (const [i, it] of gate.interactions.entries()) {
      if (!it || typeof it !== 'object') throw new Error(`${where}.interactions[${i}] must be an object`);
      if (typeof it.option !== 'string' || !it.option) throw new Error(`${where}.interactions[${i}].option must be a non-empty string`);
      if (typeof it.at !== 'string' || !ISO_RE.test(it.at)) throw new Error(`${where}.interactions[${i}].at must be an ISO 8601 string`);
      if (it.note !== undefined && typeof it.note !== 'string') throw new Error(`${where}.interactions[${i}].note must be a string`);
    }
  }
  if (gate.decision !== undefined && typeof gate.decision !== 'string') throw new Error(`${where}.decision must be a string`);
  if (gate.closedAt !== undefined && typeof gate.closedAt !== 'string') throw new Error(`${where}.closedAt must be an ISO 8601 string`);
}

module.exports = { readState, writeState, withStateLock, stateLockPath, assertState, STATUS_ENUM, WRITER_ALLOWLIST, strictViolations };
