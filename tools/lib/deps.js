'use strict';
// 原子任务依赖检查（测试工作流 DEC-E）：声明读取（任务 config.dependencies）
// + 逐项本机执行（checks 脚本，bash，exit 0=支持）。
// 只读：不写 state；单项结果独立——检查失败是「询问输入」，不是命令错误。

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('node:child_process');
const { findTaskDir } = require('./sources');

const TIMEOUT_MS = 60000;
const NODE_SCRIPT_EXTS = new Set(['.js', '.cjs', '.mjs']);

/** 读单任务依赖声明；任务不存在返回 null（由调用方决定报错），无声明返回 []。 */
function readDependencies(tasksDir, taskName, overlayTasksDir) {
  const taskDir = findTaskDir(tasksDir, taskName, overlayTasksDir); // 经 sources 合并解析（run 20261125-221045-c6ec）
  if (!taskDir) return null;
  const cfg = JSON.parse(fs.readFileSync(path.join(taskDir, 'config.json'), 'utf8'));
  return Array.isArray(cfg.dependencies) ? cfg.dependencies : [];
}

/**
 * 逐项执行依赖检查。check 为相对任务目录的脚本路径（如 checks/<file>.js 或 checks/<file>.sh）：
 * - .js / .cjs / .mjs：使用当前 Node 运行时（process.execPath）跨平台原生执行；
 * - .sh：在非 Windows 使用 bash，在 Windows 仅当可用时尝试，缺失 bash 返回清晰跨平台提示；
 * 以任务目录为 cwd，exit 0 → supported:true；缺失/超时/非零退出均记 supported:false 并带 detail（截断 200 字）。
 */
function checkDependencies(tasksDir, taskName, deps, overlayTasksDir) {
  return deps.map((d) => {
    const taskDir = findTaskDir(tasksDir, taskName, overlayTasksDir) || path.join(tasksDir, taskName);
    const script = path.join(taskDir, d.check || '');
    let supported = false;
    let detail = '';
    if (!d.check || !fs.existsSync(script)) {
      detail = `检查脚本缺失: ${d.check || '(未声明)'}`;
    } else {
      const ext = path.extname(script).toLowerCase();
      const isNodeScript = NODE_SCRIPT_EXTS.has(ext);
      const runner = isNodeScript ? process.execPath : 'bash';
      const r = spawnSync(runner, [script], {
        cwd: taskDir,
        encoding: 'utf8',
        timeout: TIMEOUT_MS,
      });
      supported = !r.error && r.status === 0;
      if (!supported) {
        let msg;
        if (r.error && !isNodeScript && process.platform === 'win32') {
          msg = `Windows 环境未检测到可用 bash，无法执行 ${d.check}（建议改用跨平台 .js 脚本）: ${r.error.message}`;
        } else {
          msg = r.error ? r.error.message : String(r.stderr || r.stdout || `exit ${r.status}`).trim();
        }
        detail = msg.slice(0, 200);
      }
    }
    return {
      task: taskName,
      id: d.id,
      desc: d.desc,
      required: !!d.required,
      supported,
      ...(d.install ? { install: d.install } : {}),
      ...(detail ? { detail } : {}),
    };
  });
}

module.exports = { readDependencies, checkDependencies };
