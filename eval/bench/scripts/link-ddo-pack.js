#!/usr/bin/env node
'use strict';
/**
 * eval/bench/scripts/link-ddo-pack.js
 * 一键将 eval/bench/ddo-pack/ 中的评测预设与原子任务注册/卸载到 $DDO_HOME（默认 ~/.ddo/），
 * 使 model-quick-eval 无需侵入核心内置源即可使用，并自然复用内置 reporting 等通用任务。
 *
 * 用法：
 *   node eval/bench/scripts/link-ddo-pack.js install     # 注册（默认动作）
 *   node eval/bench/scripts/link-ddo-pack.js uninstall   # 卸载
 *   node eval/bench/scripts/link-ddo-pack.js status      # 查看挂载状态
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PACK_ROOT = path.resolve(__dirname, '..', 'ddo-pack');
const PACK_WORKFLOWS = path.join(PACK_ROOT, 'workflows');
const PACK_TASKS = path.join(PACK_ROOT, 'atom-tasks');

function ddoHome() {
  return process.env.DDO_HOME ? path.resolve(process.env.DDO_HOME) : path.join(os.homedir(), '.ddo');
}

function listPackAssets() {
  const workflows = fs.existsSync(PACK_WORKFLOWS)
    ? fs.readdirSync(PACK_WORKFLOWS).filter((f) => f.endsWith('.json')).sort()
    : [];
  const tasks = fs.existsSync(PACK_TASKS)
    ? fs.readdirSync(PACK_TASKS, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
        .map((d) => d.name)
        .sort()
    : [];
  return { workflows, tasks };
}

function linkOrCopy(src, dest, isDir) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    const st = fs.lstatSync(dest);
    if (st.isSymbolicLink() || st.isFile()) fs.unlinkSync(dest);
    else fs.rmSync(dest, { recursive: true, force: true });
  } catch { /* dest 不存在 */ }

  try {
    const type = isDir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file';
    fs.symlinkSync(src, dest, type);
    return 'symlink';
  } catch {
    if (isDir) fs.cpSync(src, dest, { recursive: true });
    else fs.copyFileSync(src, dest);
    return 'copy';
  }
}

function isUnderPackRoot(target) {
  const rel = path.relative(PACK_ROOT, path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function removeEntry(dest, { verifyPackOwner = false } = {}) {
  try {
    const st = fs.lstatSync(dest);
    if (st.isSymbolicLink()) {
      if (verifyPackOwner) {
        const rawTarget = fs.readlinkSync(dest);
        const resolved = path.resolve(path.dirname(dest), rawTarget);
        if (!isUnderPackRoot(resolved)) return false;
      }
      fs.unlinkSync(dest);
      return true;
    }
    if (verifyPackOwner) return false;
    if (st.isFile()) fs.unlinkSync(dest);
    else fs.rmSync(dest, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function install() {
  const home = ddoHome();
  const { workflows, tasks } = listPackAssets();
  const installed = { home, workflows: [], tasks: [] };

  for (const wf of workflows) {
    const src = path.join(PACK_WORKFLOWS, wf);
    const dest = path.join(home, 'workflows', wf);
    const mode = linkOrCopy(src, dest, false);
    installed.workflows.push({ name: wf.replace(/\.json$/, ''), dest, mode });
  }
  for (const t of tasks) {
    const src = path.join(PACK_TASKS, t);
    const dest = path.join(home, 'atom-tasks', t);
    const mode = linkOrCopy(src, dest, true);
    installed.tasks.push({ name: t, dest, mode });
  }
  process.stdout.write(JSON.stringify({ ok: true, action: 'install', ...installed }, null, 2) + '\n');
}

function uninstall() {
  const home = ddoHome();
  const { workflows, tasks } = listPackAssets();
  const removed = { home, workflows: [], tasks: [] };

  for (const wf of workflows) {
    const dest = path.join(home, 'workflows', wf);
    if (removeEntry(dest, { verifyPackOwner: true })) removed.workflows.push(wf.replace(/\.json$/, ''));
  }
  for (const t of tasks) {
    const dest = path.join(home, 'atom-tasks', t);
    if (removeEntry(dest, { verifyPackOwner: true })) removed.tasks.push(t);
  }
  process.stdout.write(JSON.stringify({ ok: true, action: 'uninstall', ...removed }, null, 2) + '\n');
}

function status() {
  const home = ddoHome();
  const { workflows, tasks } = listPackAssets();
  const wfStatus = workflows.map((wf) => ({
    name: wf.replace(/\.json$/, ''),
    installed: fs.existsSync(path.join(home, 'workflows', wf)),
  }));
  const taskStatus = tasks.map((t) => ({
    name: t,
    installed: fs.existsSync(path.join(home, 'atom-tasks', t)),
  }));
  process.stdout.write(JSON.stringify({ ok: true, action: 'status', home, workflows: wfStatus, tasks: taskStatus }, null, 2) + '\n');
}

const cmd = process.argv[2] || 'install';
if (cmd === 'install') install();
else if (cmd === 'uninstall') uninstall();
else if (cmd === 'status') status();
else {
  process.stderr.write(`Unknown command: ${cmd} (expected: install | uninstall | status)\n`);
  process.exit(2);
}
