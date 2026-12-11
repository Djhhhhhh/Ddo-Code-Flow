'use strict';
// tools/tests/pack.test.js — WS-8 验收测试：
// 1. eval/bench/ddo-pack 通过 pack install 一键挂载，guide/list workflows/run start 可运行 model-quick-eval 并复用内置 reporting；
// 2. 同名冲突 fail-fast 覆盖 builtin↔pack 与 packA↔packB（workflow 与 atom-task 双维度）；
// 3. 既有 ~/.ddo/{workflows,atom-tasks} 用户源零迁移完全兼容；
// 4. 全部内置原子任务具备合法 category 分级且 list tasks 返回 category 与 byCategory。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validateTaskConfig } = require('../lib/workflow');

const ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');
const EVAL_PACK_DIR = path.join(ROOT, 'eval', 'bench', 'ddo-pack');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-pack-test-'));
  const ddoHome = path.join(dir, 'ddo-home');
  const project = path.join(dir, 'project');
  fs.mkdirSync(ddoHome, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  return { dir, ddoHome, project };
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DDO_HOME: sb.ddoHome },
  });
}

function makePack(root, name, { workflows = {}, tasks = {}, minEngineVersion = '2.2.0', disabled = false } = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'atom-tasks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({
    name,
    version: '1.0.0',
    description: `测试包 ${name}`,
    minEngineVersion,
    ...(disabled ? { disabled: true } : {}),
    workflowsDir: 'workflows',
    tasksDir: 'atom-tasks',
  }, null, 2));
  for (const [wfName, stages] of Object.entries(workflows)) {
    fs.writeFileSync(path.join(dir, 'workflows', `${wfName}.json`), JSON.stringify({
      name: wfName,
      version: '1.0.0',
      description: `pack workflow ${wfName}`,
      stages,
    }, null, 2));
  }
  for (const [taskName, desc] of Object.entries(tasks)) {
    const tdir = path.join(dir, 'atom-tasks', taskName);
    fs.mkdirSync(tdir, { recursive: true });
    fs.writeFileSync(path.join(tdir, 'config.json'), JSON.stringify({
      name: taskName,
      version: '1.0.0',
      category: 'optional',
      desc: desc || `pack task ${taskName}`,
    }, null, 2));
    fs.writeFileSync(path.join(tdir, 'prompt.md'), `# ${taskName}\n`);
  }
  return dir;
}

test('官方样板 eval/bench/ddo-pack：pack install 一键挂载 → guide 可见 → run start 复用内置 reporting → pack remove 卸载', () => {
  const sb = sandbox();
  try {
    // 1. 安装
    const ins = cli(['pack', 'install', EVAL_PACK_DIR], sb);
    assert.equal(ins.status, 0, ins.stderr);
    const insOut = JSON.parse(ins.stdout);
    assert.equal(insOut.installed, true);
    assert.equal(insOut.name, 'ddo-eval-pack');
    assert.ok(insOut.workflows.includes('model-quick-eval'));
    assert.equal(insOut.tasks.length, 7);

    // 2. pack list 列出已安装包
    const pl = cli(['pack', 'list'], sb);
    assert.equal(pl.status, 0, pl.stderr);
    const plOut = JSON.parse(pl.stdout);
    assert.equal(plOut.packs.length, 1);
    assert.equal(plOut.packs[0].name, 'ddo-eval-pack');

    // 3. guide 与 list workflows 可见 model-quick-eval
    const gd = cli(['guide'], sb);
    assert.equal(gd.status, 0, gd.stderr);
    const modeQ = JSON.parse(gd.stdout).questions.find((q) => q.id === 'mode');
    assert.ok(modeQ.options.some((o) => o.name === 'model-quick-eval'), 'guide 应展示已安装 Pack 的预设');

    // 4. run start 启动 model-quick-eval 并天然复用内置 reporting
    const start = cli([
      'run', 'start',
      '--title', 'Pack 启动验证',
      '--workflow', 'model-quick-eval',
      '--project', sb.project,
      '--config', 'eval-prepare.reports=["sheet"]',
    ], sb);
    assert.equal(start.status, 0, start.stderr);
    const started = JSON.parse(start.stdout);
    const state = JSON.parse(fs.readFileSync(started.statePath, 'utf8'));
    assert.ok('eval-prepare' in state.stages);
    assert.ok('report-sheet' in state.stages);
    assert.ok(!('report-wechat' in state.stages));
    assert.ok('reporting' in state.stages, 'Pack 工作流应直接复用内置 reporting 任务');

    // 5. pack remove 卸载后不再出现在 list workflows
    const rm = cli(['pack', 'remove', 'ddo-eval-pack'], sb);
    assert.equal(rm.status, 0, rm.stderr);
    const lw = JSON.parse(cli(['list', 'workflows'], sb).stdout);
    assert.ok(!lw.workflows.some((w) => w.name === 'model-quick-eval'));
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('同名冲突 fail-fast：覆盖 builtin↔pack 与 packA↔packB（workflow 与 atom-task）', () => {
  const sb = sandbox();
  try {
    // 1. builtin ↔ pack workflow 冲突：pack install 阶段拦截
    const clashWfPack = makePack(sb.dir, 'pack-clash-wf', {
      workflows: { basic: [{ task: 'requirement', dependOn: [] }] },
    });
    const r1 = cli(['pack', 'install', clashWfPack], sb);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /workflow 预设同名冲突: basic/);

    // 2. builtin ↔ pack task 冲突：手工放入 packs/ 时在 list/run start 同样 fail-fast
    const clashTaskPack = makePack(sb.dir, 'pack-clash-task', {
      tasks: { coding: '企图覆盖内置 coding' },
    });
    const r2 = cli(['pack', 'install', clashTaskPack], sb);
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /原子任务同名冲突: coding/);

    // 3. packA ↔ packB 冲突（安装期与运行期双层 fail-fast）
    const packA = makePack(sb.dir, 'pack-a', {
      workflows: { 'shared-flow': [{ task: 'shared-task', dependOn: [] }] },
      tasks: { 'shared-task': 'A 提供的任务' },
    });
    const packB = makePack(sb.dir, 'pack-b', {
      workflows: { 'shared-flow': [{ task: 'shared-task', dependOn: [] }] },
      tasks: { 'shared-task': 'B 提供的任务' },
    });
    assert.equal(cli(['pack', 'install', packA], sb).status, 0);
    const rB = cli(['pack', 'install', packB], sb);
    assert.equal(rB.status, 1);
    assert.match(rB.stderr, /workflow 预设同名冲突: shared-flow/);
    assert.match(rB.stderr, /原子任务同名冲突: shared-task/);

    // 若用户绕过 CLI 手工拷贝 packB 到 ~/.ddo/packs/，引擎发现与启动仍 fail-fast
    fs.cpSync(packB, path.join(sb.ddoHome, 'packs', 'pack-b'), { recursive: true });
    const lwClash = cli(['list', 'workflows'], sb);
    assert.equal(lwClash.status, 1);
    assert.match(lwClash.stderr, /shared-flow/);
    assert.match(lwClash.stderr, /pack:pack-a/);
    assert.match(lwClash.stderr, /pack:pack-b/);

    const ltClash = cli(['list', 'tasks'], sb);
    assert.equal(ltClash.status, 1);
    assert.match(ltClash.stderr, /shared-task/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('向后兼容与生命周期分级：既有 ~/.ddo/{workflows,atom-tasks} 零迁移兼容 + 全量内置任务带合法 category', () => {
  const sb = sandbox();
  try {
    // 1. 既有用户源（~/.ddo/workflows + ~/.ddo/atom-tasks）与 Pack 共存
    fs.mkdirSync(path.join(sb.ddoHome, 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(sb.ddoHome, 'atom-tasks', 'legacy-user-task'), { recursive: true });
    fs.writeFileSync(path.join(sb.ddoHome, 'atom-tasks', 'legacy-user-task', 'config.json'), JSON.stringify({
      name: 'legacy-user-task', version: '1.0.0', desc: '存量用户任务',
    }));
    fs.writeFileSync(path.join(sb.ddoHome, 'atom-tasks', 'legacy-user-task', 'prompt.md'), '# legacy\n');
    fs.writeFileSync(path.join(sb.ddoHome, 'workflows', 'legacy-flow.json'), JSON.stringify({
      name: 'legacy-flow', version: '1.0.0', description: '存量用户流',
      stages: [{ task: 'legacy-user-task', dependOn: [] }, { task: 'reporting', dependOn: ['legacy-user-task'] }],
    }));

    const start = cli(['run', 'start', '--title', '存量兼容', '--workflow', 'legacy-flow', '--project', sb.project], sb);
    assert.equal(start.status, 0, start.stderr);

    // 2. 全量内置 atom-tasks 均为 core 且声明 positioning 并通过 schema 校验
    const builtinDir = path.join(ROOT, 'atom-tasks');
    let count = 0;
    for (const d of fs.readdirSync(builtinDir).sort()) {
      const cfgPath = path.join(builtinDir, d, 'config.json');
      if (!fs.existsSync(cfgPath)) continue;
      count++;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      assert.equal(cfg.category, 'core', `内置任务 ${d} 应为 core: ${cfg.category}`);
      assert.ok(typeof cfg.positioning === 'string' && cfg.positioning.trim().length > 0, `内置任务 ${d} 缺少 positioning`);
      assert.equal(validateTaskConfig(cfg, d), true);
    }
    assert.equal(count, 14);

    // 3. list tasks 返回 category=core 与 byCategory.core
    const lt = cli(['list', 'tasks'], sb);
    assert.equal(lt.status, 0, lt.stderr);
    const out = JSON.parse(lt.stdout);
    assert.equal(out.tasks.find((t) => t.name === 'spec').category, 'core');
    assert.equal(out.tasks.find((t) => t.name === 'git-delivery').category, 'core');
    assert.equal(out.byCategory.core.length, 14);
    assert.equal(out.byCategory.hook, undefined);
    assert.equal(out.byCategory.deprecated, undefined);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('P1-1 回归：禁用高版本包（.disabled / disabled:true）与损坏 pack.json 不连坐 doctor/pack list/list workflows/run start，pack install 仍严检', () => {
  const sb = sandbox();
  try {
    const packsDir = path.join(sb.ddoHome, 'packs');
    fs.mkdirSync(packsDir, { recursive: true });

    // 1. 禁用高版本包（.disabled 文件短路）
    const disDot = makePack(packsDir, 'disabled-future-dot', { minEngineVersion: '99.0.0' });
    fs.writeFileSync(path.join(disDot, '.disabled'), '');

    // 2. 禁用高版本包（pack.json disabled: true 短路）
    makePack(packsDir, 'disabled-future-json', { minEngineVersion: '99.0.0', disabled: true });

    // 3. 损坏 pack.json（无 .disabled）
    const brokenDir = path.join(packsDir, 'broken-pack');
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'pack.json'), '{not-valid-json');

    // doctor / pack list / list workflows / run start 均 exit 0
    const doc = cli(['doctor', '--project', sb.project], sb);
    assert.equal(doc.status, 0, doc.stderr);
    const docOut = JSON.parse(doc.stdout);
    assert.ok(Array.isArray(docOut.invalidPacks) && docOut.invalidPacks.some((p) => p.dirName === 'broken-pack'));

    const pl = cli(['pack', 'list'], sb);
    assert.equal(pl.status, 0, pl.stderr);
    const plOut = JSON.parse(pl.stdout);
    assert.equal(plOut.packs.find((p) => p.name === 'disabled-future-dot').disabled, true);
    assert.equal(plOut.packs.find((p) => p.name === 'disabled-future-json').disabled, true);
    assert.equal(plOut.packs.find((p) => p.dirName === 'broken-pack').valid, false);

    const lw = cli(['list', 'workflows'], sb);
    assert.equal(lw.status, 0, lw.stderr);

    const st = cli(['run', 'start', '--title', '坏包隔离冒烟', '--workflow', 'basic', '--project', sb.project], sb);
    assert.equal(st.status, 0, st.stderr);

    // pack install 对损坏/高版本包仍严格 fail-fast（exit 1）
    const badSrc = makePack(sb.dir, 'future-strict', { minEngineVersion: '99.0.0' });
    const insBad = cli(['pack', 'install', badSrc], sb);
    assert.equal(insBad.status, 1);
    assert.match(insBad.stderr, /要求引擎版本/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('P1-2 回归：pack install <targetDir> --force 同路径安装拦截且零数据丢失', () => {
  const sb = sandbox();
  try {
    const src = makePack(sb.dir, 'self-guard', { workflows: { 'sg-flow': [{ task: 'requirement', dependOn: [] }] } });
    const ins1 = cli(['pack', 'install', src, '--copy'], sb);
    assert.equal(ins1.status, 0, ins1.stderr);
    const installedDir = JSON.parse(ins1.stdout).targetDir;
    const marker = path.join(installedDir, 'keep-me.txt');
    fs.writeFileSync(marker, 'precious-data');

    // 对已安装目标目录同路径执行 --force → exit 1 且文件完好无损
    const selfForce = cli(['pack', 'install', installedDir, '--force'], sb);
    assert.equal(selfForce.status, 1);
    assert.match(selfForce.stderr, /禁止自删/);
    assert.equal(fs.existsSync(marker), true, '同路径 --force 绝不可删除目标目录内文件');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'precious-data');
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('实验孵化包 packs/tasking：pack install / pack list / basic-tasked 启动与 task-decompose 组装闭环', () => {
  const sb = sandbox();
  try {
    const taskingPackDir = path.join(ROOT, 'packs', 'tasking');
    const ins = cli(['pack', 'install', taskingPackDir], sb);
    assert.equal(ins.status, 0, ins.stderr);
    const insOut = JSON.parse(ins.stdout);
    assert.equal(insOut.name, 'tasking');
    assert.deepEqual(insOut.tasks, ['task-decompose']);
    assert.deepEqual(insOut.workflows, ['basic-tasked']);

    const pl = JSON.parse(cli(['pack', 'list'], sb).stdout);
    assert.ok(pl.packs.some((p) => p.name === 'tasking' && p.valid === true));

    const start = cli(['run', 'start', '--title', '垂直切片测试', '--workflow', 'basic-tasked', '--project', sb.project], sb);
    assert.equal(start.status, 0, start.stderr);
    const state = JSON.parse(fs.readFileSync(JSON.parse(start.stdout).statePath, 'utf8'));
    assert.ok('task-decompose' in state.stages);
    assert.deepEqual(state.stages['task-decompose'].dependOn, ['plan']);
    assert.deepEqual(state.stages.coding.dependOn, ['task-decompose']);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});
