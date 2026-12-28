'use strict';
// 本地注册源与 Workflow Pack 路径发现及冲突检测（单向纯路径层，零依赖 workflow.js——严格 DAG）。
//
// 语义：
// - 加性合并：内置源 + ddoHome()/{workflows,atom-tasks} 用户注册源 + ddoHome()/packs/<name>/ 生态包；
// - 同名冲突 fail-fast：任意两源（builtin / user / packA / packB）同名均拦截报错并指出双方路径，绝不静默遮蔽；
// - Pack 内 workflow 可自然复用内置 atom-tasks（统一走 taskSources）；
// - 等价性：用户源与 packs 目录不存在/为空时，行为与纯内置源 100% 等价；
// - 显式 --workflows-dir / --tasks-dir 为密闭单源通道，不合并外部源。

const fs = require('node:fs');
const path = require('node:path');
const { ddoHome } = require('./index-registry');

const REPO_ROOT = path.join(__dirname, '..', '..');
const BUILTIN_WORKFLOWS_DIR = path.join(REPO_ROOT, 'workflows');
const BUILTIN_TASKS_DIR = path.join(REPO_ROOT, 'atom-tasks');
const PACK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)/;
const DISABLED_MARKER = '.disabled';

/** 用户本地注册目录（每次现算，尊重 DDO_HOME 变更；不缓存）。 */
function userWorkflowsDir() {
  return path.join(ddoHome(), 'workflows');
}

function userTasksDir() {
  return path.join(ddoHome(), 'atom-tasks');
}

function packsRootDir() {
  return path.join(ddoHome(), 'packs');
}

/** 读取当前引擎版本号（来自根 package.json，缺省 2.2.0）。 */
function engineVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && SEMVER_RE.test(pkg.version)) return pkg.version;
  } catch { /* fallback */ }
  return '2.2.0';
}

function parseSemver(v) {
  const m = String(v || '').match(SEMVER_RE);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** 校验 pack 内子目录相对路径不得逃逸 packDir。 */
function resolvePackSubdir(packDir, rel, field) {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || path.win32.isAbsolute(rel)) {
    throw new Error(`pack.json ${field} 非法: ${JSON.stringify(rel)}（须为 pack 目录内相对路径）`);
  }
  const abs = path.resolve(packDir, rel);
  const diff = path.relative(path.resolve(packDir), abs);
  if (diff.startsWith('..') || path.isAbsolute(diff)) {
    throw new Error(`pack.json ${field} 越界: ${rel}`);
  }
  return abs;
}

/** 校验 pack.json 契约并返回规范化描述。 */
function validatePackManifest(manifest, packDir, { skipEngineCheck = false } = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`pack.json 须为 JSON 对象: ${packDir}`);
  }
  if (typeof manifest.name !== 'string' || !PACK_NAME_RE.test(manifest.name)) {
    throw new Error(`pack.json name 非法: ${JSON.stringify(manifest.name)}`);
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error(`pack.json (${manifest.name}) 缺少合法 version`);
  }
  if (manifest.minEngineVersion !== undefined) {
    if (!parseSemver(manifest.minEngineVersion)) {
      throw new Error(`pack.json (${manifest.name}) minEngineVersion 格式非法: ${manifest.minEngineVersion}`);
    }
    if (!skipEngineCheck) {
      const cur = engineVersion();
      if (compareSemver(cur, manifest.minEngineVersion) < 0) {
        throw new Error(`Pack ${manifest.name} 要求引擎版本 >= ${manifest.minEngineVersion}，当前版本 ${cur}`);
      }
    }
  }
  const workflowsRel = manifest.workflowsDir === undefined ? 'workflows' : manifest.workflowsDir;
  const tasksRel = manifest.tasksDir === undefined ? 'atom-tasks' : manifest.tasksDir;
  const workflowsDir = resolvePackSubdir(packDir, workflowsRel, 'workflowsDir');
  const tasksDir = resolvePackSubdir(packDir, tasksRel, 'tasksDir');
  return {
    name: manifest.name,
    version: manifest.version,
    description: typeof manifest.description === 'string' ? manifest.description : '',
    minEngineVersion: manifest.minEngineVersion || null,
    disabled: manifest.disabled === true,
    dir: path.resolve(packDir),
    workflowsDir,
    tasksDir,
    manifest,
  };
}

/** 扫描 ~/.ddo/packs/<packName>/pack.json（默认跳过禁用项；includeDisabled=true 返回全量；tolerant=true 捕获单包异常）。 */
function discoverPacks({ includeDisabled = false, tolerant = false } = {}) {
  const root = packsRootDir();
  if (!fs.existsSync(root)) return [];
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const packs = [];
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (ent.name.startsWith('.') || ent.name.startsWith('_')) continue;
    const packDir = path.join(root, ent.name);
    let isDir = ent.isDirectory();
    if (!isDir && ent.isSymbolicLink()) {
      try { isDir = fs.statSync(packDir).isDirectory(); } catch { isDir = false; }
    }
    if (!isDir) continue;
    const manifestFile = path.join(packDir, 'pack.json');
    if (!fs.existsSync(manifestFile)) continue;
    const hasDotDisabled = fs.existsSync(path.join(packDir, DISABLED_MARKER));
    if (!includeDisabled && hasDotDisabled) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      const rawDisabled = !!(raw && typeof raw === 'object' && !Array.isArray(raw) && raw.disabled === true);
      const disabled = hasDotDisabled || rawDisabled;
      if (!includeDisabled && disabled) continue;
      const info = validatePackManifest(raw, packDir, { skipEngineCheck: disabled });
      packs.push({ ...info, disabled, valid: true, dirName: ent.name });
    } catch (e) {
      if (!tolerant) throw e;
      packs.push({
        dirName: ent.name,
        name: ent.name,
        dir: path.resolve(packDir),
        valid: false,
        disabled: hasDotDisabled,
        error: e.message,
      });
    }
  }
  return packs;
}

/** 任务在某目录下可解析的最小条件：存在 config.json。 */
function hasTask(dir, task) {
  try {
    return fs.statSync(path.join(dir, task, 'config.json')).isFile();
  } catch {
    return false;
  }
}

function canonicalDir(dir) {
  const abs = path.resolve(dir);
  try {
    return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/** 任务源清单：explicit（非内置）密闭单源；内置缺省 = builtin + user + 已启用 packs + 可选运行级 overlay。 */
function taskSources(primary, overlayTasksDir) {
  const primaryDir = primary ? path.resolve(primary) : BUILTIN_TASKS_DIR;
  if (primaryDir !== BUILTIN_TASKS_DIR) {
    return [{ kind: 'explicit', dir: primaryDir }];
  }
  const list = [
    { kind: 'builtin', dir: BUILTIN_TASKS_DIR },
    { kind: 'user', dir: userTasksDir() },
  ];
  for (const p of discoverPacks({ tolerant: true })) {
    if (!p.valid) continue;
    if (fs.existsSync(p.tasksDir)) {
      list.push({ kind: `pack:${p.name}`, pack: p.name, dir: p.tasksDir });
    }
  }
  if (typeof overlayTasksDir === 'string' && overlayTasksDir.trim()) {
    const resolvedOverlay = path.resolve(overlayTasksDir);
    if (fs.existsSync(resolvedOverlay) && fs.statSync(resolvedOverlay).isDirectory()) {
      const overlayCanon = canonicalDir(resolvedOverlay);
      const dup = list.some((src) => fs.existsSync(src.dir) && canonicalDir(src.dir) === overlayCanon);
      if (!dup) {
        list.push({ kind: 'overlay', dir: resolvedOverlay });
      }
    }
  }
  return list;
}

/**
 * 任务名称级解析：primary 非内置 → 单源密闭通道；
 * primary 为内置缺省 → 遍历 builtin + user + packs (+ overlay)，任意多源同名冲突 fail-fast。
 */
function findTaskDir(primary, task, overlayTasksDir) {
  const srcList = taskSources(primary, overlayTasksDir);
  const hits = [];
  for (const src of srcList) {
    if (hasTask(src.dir, task)) {
      hits.push({ kind: src.kind, dirPath: path.join(src.dir, task) });
    }
  }
  if (hits.length > 1) {
    const detail = hits.map((h) => `${h.kind}: ${h.dirPath}`).join('；');
    throw new Error(`原子任务同名冲突: ${task}（${detail}）——重命名或移除冲突源，内置任务不被遮蔽`);
  }
  return hits.length === 1 ? hits[0].dirPath : null;
}

/** 读取任务 config.json（经 findTaskDir 解析）。任务不可解析 → 抛「原子任务不存在」。 */
function readTaskConfig(primary, task, overlayTasksDir) {
  const dir = findTaskDir(primary, task, overlayTasksDir);
  if (!dir) {
    const srcList = taskSources(primary, overlayTasksDir);
    const searched = srcList.map((s) => s.dir).join(' 与 ');
    throw new Error(`原子任务不存在: ${task}（查找: ${searched}）`);
  }
  return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
}

/** 预设源清单：explicit 单源；缺省 = builtin + user + 已启用 packs。 */
function workflowSources(explicitDir) {
  if (explicitDir) return [{ kind: 'explicit', dir: path.resolve(explicitDir) }];
  const list = [
    { kind: 'builtin', dir: BUILTIN_WORKFLOWS_DIR },
    { kind: 'user', dir: userWorkflowsDir() },
  ];
  for (const p of discoverPacks({ tolerant: true })) {
    if (!p.valid) continue;
    if (fs.existsSync(p.workflowsDir)) {
      list.push({ kind: `pack:${p.name}`, pack: p.name, dir: p.workflowsDir });
    }
  }
  return list;
}

/**
 * 纯文件系统路径发现与冲突检测（由 workflow.js 单向调用，零循环依赖）。
 * 返回 { kind, dir, filePath }；同名冲突或零命中均立即抛错。
 */
function resolveWorkflowFile(explicitDir, name) {
  if (explicitDir) {
    const dir = path.resolve(explicitDir);
    return { kind: 'explicit', dir, filePath: path.join(dir, `${name}.json`) };
  }
  const sourcesList = workflowSources(null);
  const hits = [];
  for (const src of sourcesList) {
    const filePath = path.join(src.dir, `${name}.json`);
    if (fs.existsSync(filePath)) hits.push({ kind: src.kind, dir: src.dir, filePath });
  }
  if (hits.length > 1) {
    const detail = hits.map((h) => `${h.kind}: ${h.filePath}`).join('；');
    throw new Error(`workflow 预设同名冲突: ${name}（${detail}）——重命名或移除冲突源，内置预设不被遮蔽`);
  }
  if (hits.length === 1) return hits[0];

  const existing = [...new Set(
    sourcesList.flatMap((src) => {
      try {
        return fs.readdirSync(src.dir).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5));
      } catch {
        return [];
      }
    }),
  )].join(', ');
  const searched = sourcesList.map((s) => s.dir).join(' 与 ');
  throw new Error(
    `workflow 预设不存在: ${name}（查找: ${searched}` +
    `${existing ? `（现有: ${existing}——完整清单用 list workflows）` : '（预设目录为空）'}）`
  );
}

module.exports = {
  BUILTIN_WORKFLOWS_DIR,
  BUILTIN_TASKS_DIR,
  DISABLED_MARKER,
  userWorkflowsDir,
  userTasksDir,
  packsRootDir,
  engineVersion,
  validatePackManifest,
  discoverPacks,
  hasTask,
  taskSources,
  findTaskDir,
  readTaskConfig,
  workflowSources,
  resolveWorkflowFile,
};
