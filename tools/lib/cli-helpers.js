'use strict';
// tools/lib/cli-helpers.js — CLI 命令层共用基础工具（零副作用纯工具 + 位置/产物防逃逸）。

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sources = require('./sources');

const ATOM_TASKS_DIR = path.join(__dirname, '..', '..', 'atom-tasks');
const WORKFLOWS_DIR = path.join(__dirname, '..', '..', 'workflows');
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

class UsageError extends Error {}

/** 本地时间 ISO 8601 带时区偏移（与 runId 本地日期一致）。 */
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

/** 执行位置：task 在 currentStage 中的当前相位；不在 → null。 */
function currentPosition(state, taskName) {
  for (const entry of state.currentStage) {
    if (stageIdOf(entry) === taskName) return phaseOf(entry);
  }
  return null;
}

/** 产物路径防逃逸：file 须为 runDir 内相对路径，返回拼接后的绝对路径。 */
function artifactPath(runDir, file) {
  const normalized = typeof file === 'string' ? file.replace(/\\/g, '/') : '';
  if (
    typeof file !== 'string' || !file ||
    path.isAbsolute(file) || path.win32.isAbsolute(file) ||
    file.split('/').includes('..') ||
    file.split(path.sep).includes('..') ||
    normalized.split('/').includes('..')
  ) {
    throw new Error(`产物声明非法: ${JSON.stringify(file)}（须为 runDir 内相对路径，禁绝对路径与 ..）`);
  }
  const joined = path.join(runDir, normalized);
  const rel = path.relative(runDir, joined);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`产物声明越界: ${file}`);
  return joined;
}

/** _del 归档子目录：<runDir>/_del/rollback-<n>，n = 现有最大编号 + 1。 */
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

/** 将单个文件或目录防碰撞归档至 delDir：先用 basename，碰撞则按 stageId/relPath 或递增后缀确保唯一，绝不覆盖。 */
function moveToDel(src, relPath, delDir, stageId = '') {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(delDir, { recursive: true });
  const normRel = String(relPath).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const base = path.basename(normRel);
  const candidates = [path.join(delDir, base)];
  if (normRel !== base) candidates.push(path.join(delDir, normRel));
  if (stageId) candidates.push(path.join(delDir, stageId, normRel));
  let dest = candidates.find((c) => !fs.existsSync(c));
  if (!dest) {
    const ext = path.extname(base);
    const stem = ext ? base.slice(0, -ext.length) : base;
    for (let i = 2; ; i++) {
      const alt = path.join(delDir, `${stem}-${i}${ext}`);
      if (!fs.existsSync(alt)) { dest = alt; break; }
    }
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(src, dest);
  return true;
}

/** 任务目录三级取值：--tasks-dir flag > state.dirs.tasksDir > skillRoot 缺省。 */
function tasksDirFor(f, state) {
  if (f && f['tasks-dir']) return path.resolve(f['tasks-dir']);
  return (state && state.dirs && state.dirs.tasksDir) || ATOM_TASKS_DIR;
}

/** 运行级 overlay 任务目录：显式传非内置 --tasks-dir 时保持密闭单源通道返回 null；否则取 state.dirs.overlayTasksDir。 */
function overlayTasksDirFor(f, state) {
  const primary = tasksDirFor(f, state);
  if (path.resolve(primary) !== sources.BUILTIN_TASKS_DIR) return null;
  return (state && state.dirs && state.dirs.overlayTasksDir) || null;
}

/** 阶段的 output 声明文件全集（去重）：相位级 + 顶层。 */
function outputDecls(tasksDir, stageId, overlayTasksDir) {
  const cfg = sources.readTaskConfig(tasksDir, stageId, overlayTasksDir);
  const decls = [];
  for (const ph of Array.isArray(cfg.phases) ? cfg.phases : []) {
    if (ph.output !== undefined) decls.push(ph.output);
  }
  if (cfg.output !== undefined) decls.push(cfg.output);
  return decls;
}

function stageOutputFiles(tasksDir, stageId, overlayTasksDir) {
  return [...new Set(outputDecls(tasksDir, stageId, overlayTasksDir).flatMap((d) => (
    typeof d === 'string' ? [d] : (d && d.updates) || (d && d.files) || []
  )))];
}

function stageOutputDirs(tasksDir, stageId, overlayTasksDir) {
  return [...new Set(outputDecls(tasksDir, stageId, overlayTasksDir).flatMap((d) => (d && Array.isArray(d.dirs) ? d.dirs : [])))];
}

function phaseOutputDecl(tasksDir, stageId, phase, overlayTasksDir) {
  const cfg = sources.readTaskConfig(tasksDir, stageId, overlayTasksDir);
  if (Array.isArray(cfg.phases)) {
    const entry = cfg.phases.find((p) => String(p.id).padStart(2, '0') === phase);
    return (entry && entry.output) || null;
  }
  return phase === '01' ? (cfg.output || null) : null;
}

/** E 区登记快照（STATE-SPEC §5.1/A1）。 */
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
    const names = fs.readdirSync(dirAbs).filter((n) => {
      try { return fs.statSync(path.join(dirAbs, n)).isFile(); } catch { return false; }
    });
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

/** rollback 重置集合：目标 ∪「目标 → currentStage 各项」的全部 DAG 路径节点。 */
function rollbackResetSet(stages, target, currentStage) {
  const desc = descendants(stages, target);
  const reset = new Set([target]);
  for (const entry of currentStage) {
    const c = stageIdOf(entry);
    if (desc.has(c)) reset.add(c);
    for (const a of ancestors(stages, c)) {
      if (a === target || desc.has(a)) reset.add(a);
    }
  }
  return reset;
}

/** exec/validate 共享前置：--task 合法性、位置校验、--phase 一致性、任务目录存在性。 */
function phaseContext(f, state, verb) {
  const taskName = f.task;
  if (!NAME_RE.test(taskName)) throw new UsageError(`--task 非法: ${taskName}`);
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
  const primary = tasksDirFor(f, state);
  const overlayTasksDir = overlayTasksDirFor(f, state);
  const taskDir = sources.findTaskDir(primary, taskName, overlayTasksDir);
  if (!taskDir) {
    const searched = sources.taskSources(primary, overlayTasksDir).map((s) => s.dir).join(' 与 ');
    throw new Error(`原子任务不存在或结构不完整: ${taskName}（查找: ${searched}；可用任务见 list tasks）`);
  }
  if (!fs.existsSync(path.join(taskDir, 'prompt.md')) || !fs.existsSync(path.join(taskDir, 'config.json'))) {
    throw new Error(`原子任务不存在或结构不完整: ${taskDir}（需含 prompt.md + config.json；可用任务见 list tasks）`);
  }
  return { taskName, phase, taskDir };
}

module.exports = {
  ATOM_TASKS_DIR,
  WORKFLOWS_DIR,
  NAME_RE,
  UsageError,
  nowIso,
  stageIdOf,
  phaseOf,
  currentPosition,
  artifactPath,
  nextDelDir,
  moveToDel,
  tasksDirFor,
  overlayTasksDirFor,
  outputDecls,
  stageOutputFiles,
  stageOutputDirs,
  phaseOutputDecl,
  snapshotArtifacts,
  ancestors,
  descendants,
  rollbackResetSet,
  phaseContext,
};
