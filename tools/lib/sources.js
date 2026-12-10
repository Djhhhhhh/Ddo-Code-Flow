'use strict';
// 本地注册源路径发现与冲突检测（单向纯路径层，零依赖 workflow.js——严格 DAG）。
//
// 语义：
// - 加性合并：内置源 + ddoHome() 下用户注册源（workflows / atom-tasks，尊重 DDO_HOME）；
// - 同名冲突 fail-fast：预设与任务均按名拦截（builtin vs user），不静默遮蔽任何一方；
// - 等价性：用户源目录不存在/为空时，解析结果与现状逐字段一致（AC-5）；
// - 合并激活条件：预设未显式传 --workflows-dir（explicit 即密闭单源通道）；
//   任务主目录为内置缺省目录（--tasks-dir 定制通道不合并）。

const fs = require('fs');
const path = require('path');
const { ddoHome } = require('./index-registry');

const BUILTIN_WORKFLOWS_DIR = path.join(__dirname, '..', '..', 'workflows');
const BUILTIN_TASKS_DIR = path.join(__dirname, '..', '..', 'atom-tasks');

/** 用户本地注册目录（每次现算，尊重 DDO_HOME 变更；不缓存）。 */
function userWorkflowsDir() {
  return path.join(ddoHome(), 'workflows');
}

function userTasksDir() {
  return path.join(ddoHome(), 'atom-tasks');
}

/** 任务在某目录下可解析的最小条件：存在 config.json。 */
function hasTask(dir, task) {
  try {
    return fs.statSync(path.join(dir, task, 'config.json')).isFile();
  } catch {
    return false;
  }
}

/**
 * 任务名称级解析：primary 命中即返；primary 为内置缺省目录时追加查用户源；
 * 双源同名 → 抛错（任何调用时点都不静默遮蔽）。
 * 返回任务物理目录绝对路径；两处均无 → null。
 */
function findTaskDir(primary, task) {
  const primaryDir = path.resolve(primary);
  const inPrimary = hasTask(primaryDir, task);
  if (primaryDir !== BUILTIN_TASKS_DIR) return inPrimary ? path.join(primaryDir, task) : null;
  const userDir = userTasksDir();
  const inUser = hasTask(userDir, task);
  if (inPrimary && inUser) {
    throw new Error(
      `原子任务同名冲突: ${task}（builtin: ${path.join(primaryDir, task)}；user: ${path.join(userDir, task)}）——重命名或删除其一，内置任务不被遮蔽`
    );
  }
  if (inPrimary) return path.join(primaryDir, task);
  if (inUser) return path.join(userDir, task);
  return null;
}

/** 读取任务 config.json（经 findTaskDir 解析）。任务不可解析 → 抛「原子任务不存在」。 */
function readTaskConfig(primary, task) {
  const dir = findTaskDir(primary, task);
  if (!dir) {
    const extra = path.resolve(primary) === BUILTIN_TASKS_DIR ? ` 与 ${userTasksDir()}` : '';
    throw new Error(`原子任务不存在: ${task}（查找: ${path.resolve(primary)}${extra}）`);
  }
  return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
}

/** 源清单（listWorkflows 合并扫描用）：explicit 单源；缺省 builtin + user。 */
function workflowSources(explicitDir) {
  if (explicitDir) return [{ kind: 'explicit', dir: path.resolve(explicitDir) }];
  return [
    { kind: 'builtin', dir: BUILTIN_WORKFLOWS_DIR },
    { kind: 'user', dir: userWorkflowsDir() },
  ];
}

/**
 * 纯文件系统路径发现与冲突检测（不解析/校验预设内容，由 workflow.js 单向调用）。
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
    throw new Error(`workflow 预设同名冲突: ${name}（${detail}）——重命名或删除其一，内置预设不被遮蔽`);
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
  userWorkflowsDir,
  userTasksDir,
  hasTask,
  findTaskDir,
  readTaskConfig,
  workflowSources,
  resolveWorkflowFile,
};
