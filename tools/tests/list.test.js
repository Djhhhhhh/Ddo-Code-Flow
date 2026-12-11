'use strict';
// tools/tests/list.test.js — list 域发现命令测试（v3：4 条内置工作流 + 14 个 GA 核心任务 + positioning 守卫）。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');
const REPO_ROOT = path.join(__dirname, '..', '..');

const EXPECTED_CORE_TASKS = [
  'coding', 'git-delivery', 'plan', 'reporting', 'requirement', 'research',
  'review', 'spec', 'test-api', 'test-design', 'test-e2e', 'test-scope', 'test-unit', 'working',
];
const EXPECTED_WORKFLOWS = ['basic', 'delivery', 'general', 'test'];

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-list-test-'));
  return { dir, ddoHome: path.join(dir, 'ddo-home'), project: path.join(dir, 'proj'), wf: path.join(dir, 'wf') };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: sb.dir,
    env: { ...process.env, DDO_HOME: sb.ddoHome },
    encoding: 'utf8',
  });
}

test('list tasks：内置精确 14 个 GA 核心任务，全部声明 category=core 与非空 positioning', () => {
  const sb = sandbox();
  try {
    const r = cli(['list', 'tasks'], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.tasks.map((t) => t.name).sort(), EXPECTED_CORE_TASKS);
    assert.equal(out.tasks.length, 14);
    assert.deepEqual(Object.keys(out.byCategory), ['core']);
    assert.equal(out.byCategory.core.length, 14);

    for (const t of out.tasks) {
      assert.equal(t.category, 'core', `${t.name} 应为 core`);
      assert.ok(typeof t.positioning === 'string' && t.positioning.trim().length > 0, `${t.name} 缺少 positioning`);
      const cfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'atom-tasks', t.name, 'config.json'), 'utf8'));
      assert.ok(typeof cfg.positioning === 'string' && cfg.positioning.trim().length > 0, `${t.name} config.json 缺少 positioning`);
    }

    const spec = out.tasks.find((t) => t.name === 'spec');
    assert.deepEqual(spec.phases.map((p) => `${p.id}:${p.type}`), ['01:action', '02:human']);
    assert.equal(spec.configurable, undefined);

    const plan = out.tasks.find((t) => t.name === 'plan');
    assert.deepEqual(plan.configurable.map((c) => c.key), ['profile']);
    assert.equal(plan.configurable[0].default, 'auto');

    const gd = out.tasks.find((t) => t.name === 'git-delivery');
    assert.deepEqual(
      gd.configurable.map((c) => c.key),
      ['mode', 'baseBranch', 'draft', 'pushCommand', 'prCommand', 'cleanupWorktree'],
    );
  } finally {
    cleanup(sb);
  }
});

test('list workflows：内置精确 4 条正交工作流（basic/delivery/general/test）与自定义目录通道', () => {
  const sb = sandbox();
  try {
    const def = JSON.parse(cli(['list', 'workflows'], sb).stdout);
    assert.deepEqual(def.workflows.map((w) => w.name).sort(), EXPECTED_WORKFLOWS);

    const basic = def.workflows.find((w) => w.name === 'basic');
    assert.equal(basic.version, '3.0.0');
    assert.deepEqual(basic.stages, ['requirement', 'spec', 'research', 'plan', 'coding', 'review', 'reporting', 'git-delivery']);
    assert.equal(basic.startup.mapToConfig, 'requirement.addons');

    const general = def.workflows.find((w) => w.name === 'general');
    assert.deepEqual(general.stages, ['requirement', 'research', 'plan', 'working', 'reporting']);

    const testWf = def.workflows.find((w) => w.name === 'test');
    assert.deepEqual(testWf.stages, ['test-scope', 'test-design', 'test-unit', 'test-api', 'test-e2e', 'reporting']);

    const delivery = def.workflows.find((w) => w.name === 'delivery');
    assert.deepEqual(delivery.stages, ['git-delivery']);

    fs.mkdirSync(sb.wf, { recursive: true });
    fs.writeFileSync(path.join(sb.wf, 'custom-demo.json'), JSON.stringify({
      name: 'custom-demo', version: '1.0.0', description: '引导拼出的自定义链',
      stages: [{ task: 'requirement', dependOn: [] }, { task: 'working', dependOn: ['requirement'] }],
    }));
    const custom = JSON.parse(cli(['list', 'workflows', '--workflows-dir', sb.wf], sb).stdout);
    assert.deepEqual(custom.workflows.map((w) => w.name), ['custom-demo']);
    assert.deepEqual(custom.workflows[0].stages, ['requirement', 'working']);
  } finally {
    cleanup(sb);
  }
});

test('run start 预填：链内任务有 default 的旋钮进 state.atomTasks；无 default 与链外任务不进', () => {
  const sb = sandbox();
  try {
    const tasksDir = path.join(sb.dir, 'tasks');
    const mkTask = (name, configurable) => {
      const d = path.join(tasksDir, name);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'prompt.md'), `# ${name}\n`);
      fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({
        name, version: '1.0.0', category: 'core', positioning: `${name} positioning`,
        ...(configurable ? { configurable } : {}),
      }));
    };
    mkTask('t-with-def', [{ key: 'flag', desc: '有默认', default: false }]);
    mkTask('t-no-def', [{ key: 'opt', desc: '无默认' }]);
    mkTask('t-outside', [{ key: 'x', desc: '链外', default: 1 }]);

    fs.mkdirSync(sb.wf, { recursive: true });
    fs.writeFileSync(path.join(sb.wf, 'mixed.json'), JSON.stringify({
      name: 'mixed', version: '1.0.0',
      stages: [
        { task: 't-with-def', dependOn: [] },
        { task: 't-no-def', dependOn: ['t-with-def'] },
      ],
    }));
    const r = cli(['run', 'start', '--title', 't', '--workflow', 'mixed',
      '--workflows-dir', sb.wf, '--tasks-dir', tasksDir, '--project', sb.project], sb);
    assert.equal(r.status, 0, r.stderr);
    const state = JSON.parse(fs.readFileSync(JSON.parse(r.stdout).statePath, 'utf8'));
    assert.deepEqual(state.atomTasks, { 't-with-def': { flag: false } });
  } finally {
    cleanup(sb);
  }
});

test('错误指路：未知预设列现有；任务不存在指向 list tasks', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', 't', '--workflow', 'ghost', '--project', sb.project], sb);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /现有: basic/);
    assert.match(r.stderr, /list workflows/);

    const runDir = path.join(sb.project, '.ddo', 'runs', 'feat', 'x');
    fs.mkdirSync(runDir, { recursive: true });
    const statePath = path.join(runDir, '.state.json');
    fs.writeFileSync(statePath, JSON.stringify({
      runId: '20260924-100000-l001', title: 't', startedAt: 't',
      git: { mainBranch: '' }, currentStage: ['ghost-task:01'],
      stages: { 'ghost-task': { status: 'running', dependOn: [], at: 't' } }, atomTasks: {},
    }));
    const e = cli(['exec', '--state', statePath, '--task', 'ghost-task'], sb);
    assert.equal(e.status, 1);
    assert.match(e.stderr, /原子任务不存在/);
    assert.match(e.stderr, /list tasks/);
  } finally {
    cleanup(sb);
  }
});
