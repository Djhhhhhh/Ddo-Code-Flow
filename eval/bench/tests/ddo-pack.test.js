'use strict';
// eval/bench/tests/ddo-pack.test.js — WS-4 验收测试：
// 1. 根 workflows/ 仅保留 5 条通用工程预设；根 atom-tasks/ 不含 eval-* / report-*；
// 2. 通过 link-ddo-pack.js 在隔离 DDO_HOME 一键注册/卸载，model-quick-eval 可启动并复用内置 reporting。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const ENGINE_CLI = path.join(REPO_ROOT, 'tools', 'cli.js');
const LINK_SCRIPT = path.join(REPO_ROOT, 'eval', 'bench', 'scripts', 'link-ddo-pack.js');

test('核心内置源净化：workflows/ 仅 4 条正交预设，atom-tasks/ 仅 14 个 GA 任务且不含 eval-* 与 report-*，packs/tasking/ 结构合法', () => {
  const workflows = fs.readdirSync(path.join(REPO_ROOT, 'workflows'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
  assert.deepEqual(workflows, ['basic', 'delivery', 'general', 'test']);

  const tasks = fs.readdirSync(path.join(REPO_ROOT, 'atom-tasks'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => d.name)
    .sort();
  assert.equal(tasks.length, 14);
  const leaked = tasks.filter((t) => t.startsWith('eval-') || t.startsWith('report-'));
  assert.deepEqual(leaked, [], `核心 atom-tasks/ 不应残留评测/自媒体任务: ${leaked.join(', ')}`);

  // packs/tasking/ 孵化包结构校验
  const taskingPack = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'packs', 'tasking', 'pack.json'), 'utf8'));
  assert.equal(taskingPack.name, 'tasking');
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'packs', 'tasking', 'atom-tasks', 'task-decompose', 'config.json')));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'packs', 'tasking', 'workflows', 'basic-tasked.json')));

  // 未挂载 pack 时，guide 与 list workflows 不含 model-quick-eval
  const ddoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-clean-home-'));
  try {
    const r = spawnSync(process.execPath, [ENGINE_CLI, 'list', 'workflows'], {
      encoding: 'utf8',
      env: { ...process.env, DDO_HOME: ddoHome },
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.workflows.map((w) => w.name).sort(), ['basic', 'delivery', 'general', 'test']);
  } finally {
    fs.rmSync(ddoHome, { recursive: true, force: true });
  }
});

test('eval/bench/ddo-pack：通过 link-ddo-pack.js 挂载后可启动 model-quick-eval 并复用内置 reporting', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-eval-pack-'));
  const ddoHome = path.join(tmp, 'ddo-home');
  const project = path.join(tmp, 'proj');
  fs.mkdirSync(project, { recursive: true });
  const env = { ...process.env, DDO_HOME: ddoHome };
  try {
    // 1. 安装挂载
    const ins = spawnSync(process.execPath, [LINK_SCRIPT, 'install'], { encoding: 'utf8', env });
    assert.equal(ins.status, 0, ins.stderr);
    const insOut = JSON.parse(ins.stdout);
    assert.equal(insOut.ok, true);
    assert.equal(insOut.tasks.length, 7);
    assert.equal(insOut.workflows.length, 1);

    // 2. guide 与 list workflows 可见 model-quick-eval
    const lw = spawnSync(process.execPath, [ENGINE_CLI, 'list', 'workflows'], { encoding: 'utf8', env });
    assert.equal(lw.status, 0, lw.stderr);
    assert.ok(JSON.parse(lw.stdout).workflows.some((w) => w.name === 'model-quick-eval'));

    // 3. run start 可完整物化 DAG（含链尾内置 reporting 任务与 when 裁剪）
    const start = spawnSync(process.execPath, [
      ENGINE_CLI, 'run', 'start',
      '--title', '评测包烟雾验证',
      '--workflow', 'model-quick-eval',
      '--project', project,
      '--config', 'eval-prepare.reports=["wechat"]',
    ], { encoding: 'utf8', env });
    assert.equal(start.status, 0, start.stderr);
    const started = JSON.parse(start.stdout);
    const state = JSON.parse(fs.readFileSync(started.statePath, 'utf8'));
    assert.ok('eval-prepare' in state.stages);
    assert.ok('eval-run' in state.stages);
    assert.ok('report-wechat' in state.stages);
    assert.ok(!('report-sheet' in state.stages), '未选中的 report-sheet 应被 when 裁剪');
    assert.ok('reporting' in state.stages, '链尾应成功复用内置 reporting 任务');

    // 4. 卸载后清理干净
    const un = spawnSync(process.execPath, [LINK_SCRIPT, 'uninstall'], { encoding: 'utf8', env });
    assert.equal(un.status, 0, un.stderr);
    const lw2 = spawnSync(process.execPath, [ENGINE_CLI, 'list', 'workflows'], { encoding: 'utf8', env });
    assert.equal(lw2.status, 0, lw2.stderr);
    assert.ok(!JSON.parse(lw2.stdout).workflows.some((w) => w.name === 'model-quick-eval'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
