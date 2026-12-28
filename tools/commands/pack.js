'use strict';
// tools/commands/pack.js — Workflow Pack 管理命令（pack list / pack install / pack remove，WS-8）。

const fs = require('node:fs');
const path = require('node:path');
const sources = require('../lib/sources');
const registry = require('../lib/index-registry');
const { NAME_RE, UsageError } = require('../lib/cli-helpers');

function listDirWorkflows(dir) {
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  } catch {
    return [];
  }
}

function listDirTasks(dir) {
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => !d.name.startsWith('_') && sources.hasTask(dir, d.name))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function removeEntry(dest) {
  try {
    const st = fs.lstatSync(dest);
    if (st.isSymbolicLink() || st.isFile()) fs.unlinkSync(dest);
    else fs.rmSync(dest, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function installEntry(srcDir, destDir, forceCopy, dereference = false) {
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  removeEntry(destDir);
  if (!forceCopy) {
    try {
      fs.symlinkSync(srcDir, destDir, process.platform === 'win32' ? 'junction' : 'dir');
      return 'symlink';
    } catch { /* 无符号链接权限时回退拷贝 */ }
  }
  fs.cpSync(srcDir, destDir, { recursive: true, ...(dereference ? { dereference: true } : {}) });
  return 'copy';
}

function realpathNative(p) {
  return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p);
}

function isSameOrChild(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 判断源目录是否位于临时运行目录（~/.ddo/tmp/）内：联合 path.resolve 与 realpathSync.native 防软链与大小写假阴性。 */
function isInsideTmpRuns(srcDir) {
  const tmpRoot = path.resolve(registry.tmpRunsHome());
  const resolvedSrc = path.resolve(srcDir);
  if (isSameOrChild(tmpRoot, resolvedSrc)) return true;
  if (entryExists(tmpRoot) && entryExists(resolvedSrc)) {
    try {
      const realTmp = realpathNative(tmpRoot);
      const realSrc = realpathNative(resolvedSrc);
      if (isSameOrChild(realTmp, realSrc)) return true;
    } catch { /* ignore realpath failure */ }
  }
  return false;
}

function entryExists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function isSameOrNested(a, b) {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  if (isSameOrChild(ra, rb) || isSameOrChild(rb, ra)) return true;
  if (entryExists(ra) && entryExists(rb)) {
    try {
      const realA = realpathNative(ra);
      const realB = realpathNative(rb);
      if (isSameOrChild(realA, realB) || isSameOrChild(realB, realA)) return true;
    } catch { /* 悬空软链等情况跳过 realpath */ }
  }
  return false;
}

function packList() {
  const packsDir = sources.packsRootDir();
  const packs = sources.discoverPacks({ includeDisabled: true, tolerant: true }).map((p) => {
    if (!p.valid) {
      return {
        name: p.name,
        dirName: p.dirName,
        valid: false,
        disabled: p.disabled,
        dir: p.dir,
        error: p.error,
        workflows: [],
        tasks: [],
      };
    }
    return {
      name: p.name,
      version: p.version,
      ...(p.description ? { description: p.description } : {}),
      ...(p.minEngineVersion ? { minEngineVersion: p.minEngineVersion } : {}),
      valid: true,
      disabled: p.disabled,
      dir: p.dir,
      workflows: listDirWorkflows(p.workflowsDir),
      tasks: listDirTasks(p.tasksDir),
    };
  });
  return { packsDir, packs };
}

function checkIncomingConflicts(packInfo, workflows, tasks) {
  const incomingKind = `pack:${packInfo.name}`;
  const conflicts = [];

  for (const src of sources.workflowSources(null)) {
    if (src.kind === incomingKind) continue; // 允许同 pack 覆盖重装
    for (const wf of workflows) {
      const existing = path.join(src.dir, `${wf}.json`);
      if (fs.existsSync(existing)) {
        conflicts.push(`workflow 预设同名冲突: ${wf}（${src.kind}: ${existing}；${incomingKind}: ${path.join(packInfo.workflowsDir, `${wf}.json`)}）`);
      }
    }
  }
  for (const src of sources.taskSources(null)) {
    if (src.kind === incomingKind) continue;
    for (const t of tasks) {
      if (sources.hasTask(src.dir, t)) {
        conflicts.push(`原子任务同名冲突: ${t}（${src.kind}: ${path.join(src.dir, t)}；${incomingKind}: ${path.join(packInfo.tasksDir, t)}）`);
      }
    }
  }
  if (conflicts.length) {
    throw new Error(`安装 Pack ${packInfo.name} 存在同名冲突，已中止：\n  ${conflicts.join('\n  ')}`);
  }
}

function packInstall(f, extraArgs) {
  const rawDir = f.from || (Array.isArray(extraArgs) && extraArgs[0]);
  if (!rawDir) {
    throw new UsageError('pack install: 缺少 Pack 目录路径（用法: pack install <localDir> 或 pack install --from <localDir>）');
  }
  const srcDir = path.resolve(rawDir);
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    throw new Error(`pack install: 目录不存在: ${srcDir}`);
  }
  const manifestPath = path.join(srcDir, 'pack.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`pack install: 缺少 pack.json: ${manifestPath}`);
  }
  let rawManifest;
  try {
    rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    throw new Error(`pack install: pack.json 解析失败: ${e.message}`);
  }
  const info = sources.validatePackManifest(rawManifest, srcDir);
  const workflows = listDirWorkflows(info.workflowsDir);
  const tasks = listDirTasks(info.tasksDir);

  const targetDir = path.join(sources.packsRootDir(), info.name);
  if (isSameOrNested(srcDir, targetDir)) {
    throw new Error(`pack install: 源目录与目标安装目录相同或存在父子嵌套，已中止（禁止自删）: ${srcDir} ↔ ${targetDir}`);
  }
  if (entryExists(targetDir) && f.force !== true) {
    throw new Error(`Pack 已安装: ${info.name}（${targetDir}；如需覆盖请加 --force）`);
  }
  checkIncomingConflicts(info, workflows, tasks);

  const inTmp = isInsideTmpRuns(srcDir);
  const forcedCopy = inTmp;
  if (forcedCopy) {
    process.stderr.write(`[pack install] 检测到源目录位于临时运行目录内，已自动切换为物理拷贝防软链死链: ${srcDir}\n`);
  }
  const mode = installEntry(srcDir, targetDir, f.copy === true || forcedCopy, forcedCopy);
  return {
    installed: true,
    name: info.name,
    version: info.version,
    ...(info.description ? { description: info.description } : {}),
    sourceDir: srcDir,
    targetDir,
    mode,
    ...(forcedCopy ? { forcedCopy: true } : {}),
    workflows,
    tasks,
  };
}

function packRemove(f, extraArgs) {
  const name = f.name || (Array.isArray(extraArgs) && extraArgs[0]);
  if (!name) {
    throw new UsageError('pack remove: 缺少 Pack 名称（用法: pack remove <name> 或 pack remove --name <name>）');
  }
  if (!NAME_RE.test(name)) throw new UsageError(`pack remove: 非法 Pack 名称: ${name}`);
  const targetDir = path.join(sources.packsRootDir(), name);
  if (!removeEntry(targetDir)) {
    throw new Error(`Pack 未安装: ${name}（查找: ${targetDir}）`);
  }
  return { removed: true, name, targetDir };
}

const commands = [
  {
    name: 'pack list',
    summary: '列出已安装的 Workflow Pack（~/.ddo/packs/*/pack.json）及其提供的预设与原子任务',
    usage: 'pack list',
    options: [],
    run: packList,
  },
  {
    name: 'pack install',
    summary: '安装本地 Workflow Pack 到 ~/.ddo/packs/<name>（校验 pack.json、minEngineVersion 与同名冲突 fail-fast）',
    usage: 'pack install <localDir> [--force] [--copy]',
    options: [
      { flag: '--from', desc: '本地 Pack 目录路径（也可直接作为位置参数传入）' },
      { flag: '--force', desc: '布尔旗标：允许覆盖同名已安装 Pack' },
      { flag: '--copy', desc: '布尔旗标：使用完整目录拷贝而非符号链接' },
    ],
    booleanFlags: ['force', 'copy'],
    acceptsArgs: true,
    run: packInstall,
  },
  {
    name: 'pack remove',
    summary: '从 ~/.ddo/packs/ 卸载指定 Workflow Pack',
    usage: 'pack remove <name>',
    options: [
      { flag: '--name', desc: '要卸载的 Pack 名称（也可直接作为位置参数传入）' },
    ],
    acceptsArgs: true,
    run: packRemove,
  },
];

module.exports = { commands, packList, packInstall, packRemove };
