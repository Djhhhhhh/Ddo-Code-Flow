'use strict';
// tools/tests/preferences-validator.test.js — 用户偏好（含任务旋钮偏好）与可插拔分层语义校验测试（v3）。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const preferences = require('../lib/preferences');

const ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-ws9-test-'));
  const ddoHome = path.join(dir, 'ddo-home');
  const runDir = path.join(dir, 'run');
  const statePath = path.join(runDir, '.state.json');
  fs.mkdirSync(ddoHome, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  return { dir, ddoHome, runDir, statePath };
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DDO_HOME: sb.ddoHome },
  });
}

function writeState(sb, taskName, phase = '01') {
  fs.writeFileSync(sb.statePath, JSON.stringify({
    runId: '20261211-010000-ws91',
    title: 'WS-9 语义校验测试',
    startedAt: '2026-12-11T01:00:00+08:00',
    schemaVersion: 2,
    git: { mainBranch: 'main' },
    dirs: { projectRoot: sb.dir, runDir: sb.runDir },
    currentStage: [`${taskName}:${phase}`],
    stages: { [taskName]: { status: 'running', dependOn: [], at: '2026-12-11T01:00:00+08:00' } },
    atomTasks: {},
  }, null, 2));
}

function validPlanMarkdown(extraBody = '') {
  return [
    '# 示例项目 技术 Plan',
    '## 一、背景与设计目标',
    '- 模块化改造与边界说明。',
    extraBody,
    '## 二、整体架构与核心流程',
    '```mermaid\nflowchart LR\n  A --> B\n```',
    '## 三、详细设计',
    '- 核心数据结构与接口设计。',
    '## 四、文件变更与验证锚点',
    '| 文件路径 | 变更类型 | 变更职责 |',
    '|---|---|---|',
    '| `tools/commands/flow.js` | 变更 | 接入分层 validator |',
  ].join('\n');
}

const VALID_SPEC = [
  '# 示例 Spec',
  '## 目标与范围',
  '- **目标**：提升校验准确度。',
  '- **In Scope**：分层语义校验钩子。',
  '- **Non-goals**：引入第三方依赖。',
  '## 需求与验收',
  '- **分层校验**（来源：用户原话）',
  '  - **要求**：区分硬错误与非阻断提示。',
  '  - **验收**：启发式提示返回 exit 0 与 stderr 提示。',
].join('\n');

test('用户级启动偏好：无 preferences.json 时 guide 向后兼容；有偏好时返回 savedDefaults 与快选提示', () => {
  const sb = sandbox();
  const prevHome = process.env.DDO_HOME;
  process.env.DDO_HOME = sb.ddoHome;
  try {
    const g1 = cli(['guide'], sb);
    assert.equal(g1.status, 0, g1.stderr);
    const out1 = JSON.parse(g1.stdout);
    assert.equal('savedDefaults' in out1, false);
    assert.equal('quickSelect' in out1, false);
    assert.equal(out1.questions.length, 5);

    const written = preferences.writePreferences({ worktree: 'none', workflow: 'basic', type: 'feat', home: '正常' });
    assert.deepEqual(written, { worktree: 'none', workflow: 'basic', type: 'feat', home: '正常' });
    assert.deepEqual(preferences.readPreferences(), written);

    const g2 = cli(['guide'], sb);
    assert.equal(g2.status, 0, g2.stderr);
    const out2 = JSON.parse(g2.stdout);
    assert.deepEqual(out2.savedDefaults, { worktree: 'none', workflow: 'basic', type: 'feat', home: '正常' });
    assert.ok(out2.quickSelect && out2.quickSelect.summary.includes('workflow=basic'));
    assert.match(out2.quickSelect.hint, /显式确认/);
    assert.equal(out2.questions.length, 5);

    assert.throws(() => preferences.writePreferences({ worktree: 'invalid-mode' }), /worktree 非法/);
    fs.writeFileSync(preferences.preferencesPath(), '{not-json');
    assert.equal(preferences.readPreferences(), null);
    assert.equal(cli(['guide'], sb).status, 0);
  } finally {
    if (prevHome === undefined) delete process.env.DDO_HOME;
    else process.env.DDO_HOME = prevHome;
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('任务级偏好合法性校验：git-delivery 6 个旋钮、test-design.unitMode、review.models 及 run start 传导', () => {
  const sb = sandbox();
  const prevHome = process.env.DDO_HOME;
  process.env.DDO_HOME = sb.ddoHome;
  try {
    const valid = preferences.writePreferences({
      atomTasks: {
        'git-delivery': {
          mode: 'push-only',
          baseBranch: 'develop',
          draft: true,
          pushCommand: 'git push origin HEAD:refs/for/develop',
          prCommand: 'glab mr create',
          cleanupWorktree: true,
        },
        'test-design': {
          unitMode: 'serial',
          capabilities: ['unit', 'api'],
        },
        review: {
          models: ['claude-sonnet', 'gemini-pro'],
        },
      },
    });
    assert.equal(valid.atomTasks['git-delivery'].mode, 'push-only');
    assert.equal(valid.atomTasks['git-delivery'].cleanupWorktree, true);
    assert.equal(valid.atomTasks['test-design'].unitMode, 'serial');
    assert.deepEqual(valid.atomTasks.review.models, ['claude-sonnet', 'gemini-pro']);

    // run start 自动吸收偏好并在传入 --config 时允许 CLI 覆盖
    const proj = path.join(sb.dir, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const startTest = cli(['run', 'start', '--title', 'pref-test', '--workflow', 'test', '--project', proj], sb);
    assert.equal(startTest.status, 0, startTest.stderr);
    const stOut = JSON.parse(startTest.stdout);
    assert.equal(stOut.atomTasks['test-design'].unitMode, 'serial');
    assert.deepEqual(stOut.atomTasks['test-design'].capabilities, ['unit', 'api']);

    const startDeliv = cli(['run', 'start', '--title', 'pref-deliv', '--workflow', 'delivery', '--project', proj], sb);
    assert.equal(startDeliv.status, 0, startDeliv.stderr);
    assert.equal(JSON.parse(startDeliv.stdout).atomTasks['git-delivery'].mode, 'push-only');

    // 非法取值严格拦截
    assert.throws(() => preferences.writePreferences({ atomTasks: { 'git-delivery': { mode: 'bad-mode' } } }), /git-delivery\.mode 非法/);
    assert.throws(() => preferences.writePreferences({ atomTasks: { 'git-delivery': { draft: 'yes' } } }), /git-delivery\.draft 须为布尔值/);
    assert.throws(() => preferences.writePreferences({ atomTasks: { 'git-delivery': { cleanupWorktree: 1 } } }), /git-delivery\.cleanupWorktree 须为布尔值/);
    assert.throws(() => preferences.writePreferences({ atomTasks: { 'test-design': { unitMode: 'turbo' } } }), /test-design\.unitMode 非法/);
    assert.throws(() => preferences.writePreferences({ atomTasks: { review: { models: [''] } } }), /review\.models 须为非空字符串数组/);
  } finally {
    if (prevHome === undefined) delete process.env.DDO_HOME;
    else process.env.DDO_HOME = prevHome;
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('plan 任务挂载 validate.js（分层校验）：仅硬拦引用分册缺失/为空，无字符数比对，未链接分册降级 warning', () => {
  const sb = sandbox();
  try {
    writeState(sb, 'plan', '01');
    const plansDir = path.join(sb.runDir, 'plans');
    fs.mkdirSync(plansDir, { recursive: true });
    fs.writeFileSync(path.join(plansDir, '01-arch.md'), '# 分册 01\n简短真实内容。\n');

    // 1. 合法 split plan（无字符数误差限制）→ exit 0
    const manifestOk = '详见 [架构分册](plans/01-arch.md)\n| 文档 | 字符数 | 状态 |\n|---|---|---|\n| `plans/01-arch.md` | 99999 | current |';
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), validPlanMarkdown(manifestOk));
    const rOk = cli(['validate', '--state', sb.statePath, '--task', 'plan', '--phase', '01'], sb);
    assert.equal(rOk.status, 0, `${rOk.stdout}\n${rOk.stderr}`);
    assert.deepEqual(JSON.parse(rOk.stdout), { validated: true });

    // 2. 缺失分册（引用 plans/02-api.md 但磁盘不存在）→ 硬拦 exit 1
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), validPlanMarkdown(`${manifestOk}\n| \`plans/02-api.md\` | 200 | current |`));
    const rMissing = cli(['validate', '--state', sb.statePath, '--task', 'plan', '--phase', '01'], sb);
    assert.equal(rMissing.status, 1);
    assert.ok(JSON.parse(rMissing.stdout).errors.some((e) => e.includes('split 分册缺失') && e.includes('plans/02-api.md')));

    // 3. 磁盘存在未登记的孤立分册 → 降级 warning（exit 0 + stderr [校验提示]）
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), validPlanMarkdown(manifestOk));
    fs.writeFileSync(path.join(plansDir, '02-orphan.md'), '# 未登记分册\n');
    const rOrphan = cli(['validate', '--state', sb.statePath, '--task', 'plan', '--phase', '01'], sb);
    assert.equal(rOrphan.status, 0, rOrphan.stderr);
    assert.ok(JSON.parse(rOrphan.stdout).warnings.some((w) => w.includes('02-orphan.md')));
    assert.match(rOrphan.stderr, /\[校验提示\]/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('spec 任务挂载 validate.js 与自定义 validator：代码外占位符降级 warning，代码内不误报，stderr 输出 [校验提示]', () => {
  const sb = sandbox();
  try {
    writeState(sb, 'spec', '01');
    // 代码外残留占位符 → warning（exit 0 + stderr [校验提示]）
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), VALID_SPEC.replace('# 示例 Spec', '# {{ 项目名称 }} Spec'));
    const rWarnSpec = cli(['validate', '--state', sb.statePath, '--task', 'spec', '--phase', '01'], sb);
    assert.equal(rWarnSpec.status, 0, rWarnSpec.stderr);
    assert.ok(JSON.parse(rWarnSpec.stdout).warnings.some((w) => w.includes('未替换占位符')));
    assert.match(rWarnSpec.stderr, /\[校验提示\]/);

    // 围栏代码块与行内反引号内的 {{ var }} 不误报 → exit 0 且无 warnings
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), `${VALID_SPEC}\n行内 \`{{ inline_tpl }}\`：\n\`\`\`text\n{{ example_template }}\n\`\`\`\n`);
    const rCode = cli(['validate', '--state', sb.statePath, '--task', 'spec', '--phase', '01'], sb);
    assert.equal(rCode.status, 0, rCode.stderr);
    assert.deepEqual(JSON.parse(rCode.stdout), { validated: true });

    // 自定义 validator 支持 warnings 且 stderr 输出 [校验提示]
    const tasksDir = path.join(sb.dir, 'tasks');
    const demoDir = path.join(tasksDir, 'custom-sem');
    fs.mkdirSync(demoDir, { recursive: true });
    fs.writeFileSync(path.join(demoDir, 'prompt.md'), '# custom-sem\n');
    fs.writeFileSync(path.join(demoDir, 'config.json'), JSON.stringify({
      name: 'custom-sem',
      version: '1.0.0',
      validator: 'check-sem.js',
      output: 'out.md',
    }));
    fs.writeFileSync(path.join(demoDir, 'check-sem.js'), `
      'use strict';
      module.exports = ({ files }) => ({
        ok: true,
        errors: [],
        warnings: ['checked:' + files.length],
      });
    `);
    writeState(sb, 'custom-sem', '01');
    fs.writeFileSync(path.join(sb.runDir, 'out.md'), '# ok\n');
    const rWarn = cli(['validate', '--state', sb.statePath, '--task', 'custom-sem', '--tasks-dir', tasksDir], sb);
    assert.equal(rWarn.status, 0, rWarn.stderr);
    const wOut = JSON.parse(rWarn.stdout);
    assert.equal(wOut.validated, true);
    assert.deepEqual(wOut.warnings, ['checked:1']);
    assert.match(rWarn.stderr, /\[校验提示\] checked:1/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});
