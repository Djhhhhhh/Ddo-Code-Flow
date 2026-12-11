'use strict';
// tools/tests/delivery.test.js — git-delivery 原子任务与 delivery 工作流验收测试（v3）。
// 覆盖：workflows/delivery.json、git-delivery 6 个旋钮（mode/baseBranch/draft/pushCommand/prCommand/cleanupWorktree）、
// mode=push-only、自动探测并尊重仓库自有 PR/MR 模板、禁止 .ddo/ 污染、单仓与 multiRepo 形态、02:human 门。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-delivery-test-'));
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project, { recursive: true });
  return { dir, ddoHome: path.join(dir, 'ddo-home'), project };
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

function initGitRepo(dir, branch = 'feat/demo') {
  fs.mkdirSync(dir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  spawnSync('git', ['add', '.'], { cwd: dir });
  spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });
  if (branch && branch !== 'main') {
    spawnSync('git', ['checkout', '-q', '-b', branch], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'change.txt'), 'hello\n');
    spawnSync('git', ['add', 'change.txt'], { cwd: dir });
    spawnSync('git', ['commit', '-q', '-m', 'feat: demo change'], { cwd: dir });
  }
}

test('workflows/delivery.json 与 git-delivery 注册信息：6 个旋钮与两相位门齐全', () => {
  const sb = sandbox();
  try {
    const lw = JSON.parse(cli(['list', 'workflows'], sb).stdout);
    const deliv = lw.workflows.find((w) => w.name === 'delivery');
    assert.ok(deliv, 'delivery 快捷链应在 list workflows 中');
    assert.deepEqual(deliv.stages, ['git-delivery']);

    const lt = JSON.parse(cli(['list', 'tasks'], sb).stdout);
    const gd = lt.tasks.find((t) => t.name === 'git-delivery');
    assert.ok(gd, 'git-delivery 应在 list tasks 中');
    assert.equal(gd.category, 'core');
    assert.ok(gd.positioning && gd.positioning.length > 0);
    assert.deepEqual(gd.phases.map((p) => `${p.id}:${p.type}`), ['01:action', '02:human']);
    assert.deepEqual(
      gd.configurable.map((c) => c.key),
      ['mode', 'baseBranch', 'draft', 'pushCommand', 'prCommand', 'cleanupWorktree'],
    );
  } finally {
    cleanup(sb);
  }
});

test('git-delivery：run start --workflow delivery 支持 6 个旋钮覆盖（含 mode=push-only）', () => {
  const sb = sandbox();
  try {
    initGitRepo(sb.project);
    const start = cli([
      'run', 'start',
      '--title', 'Gerrit 推送交付',
      '--workflow', 'delivery',
      '--project', sb.project,
      '--config', 'git-delivery.mode="push-only"',
      '--config', 'git-delivery.baseBranch="main"',
      '--config', 'git-delivery.draft=true',
      '--config', 'git-delivery.pushCommand="git push origin HEAD:refs/for/main"',
      '--config', 'git-delivery.prCommand="glab mr create"',
      '--config', 'git-delivery.cleanupWorktree=true',
    ], sb);
    assert.equal(start.status, 0, start.stderr);
    const out = JSON.parse(start.stdout);
    assert.deepEqual(out.currentStage, ['git-delivery:01']);
    assert.deepEqual(out.atomTasks['git-delivery'], {
      mode: 'push-only',
      baseBranch: 'main',
      draft: true,
      pushCommand: 'git push origin HEAD:refs/for/main',
      prCommand: 'glab mr create',
      cleanupWorktree: true,
    });

    const ex = cli(['exec', '--state', out.statePath, '--task', 'git-delivery'], sb);
    assert.equal(ex.status, 0, ex.stderr);
    assert.match(ex.stdout, /`mode`: `push-only`/);
    assert.match(ex.stdout, /refs\/for\/main/);
    assert.match(ex.stdout, /严禁将 \.ddo\//);
    assert.match(ex.stdout, /Output Contract（产出契约：delivery-info\.md）/);
  } finally {
    cleanup(sb);
  }
});

test('git-delivery：自动探测仓库自有 .github/pull_request_template.md 并注入严格遵循提示', () => {
  const sb = sandbox();
  try {
    initGitRepo(sb.project);
    fs.mkdirSync(path.join(sb.project, '.github'), { recursive: true });
    fs.writeFileSync(path.join(sb.project, '.github', 'pull_request_template.md'), '## Summary\n## Testing\n');
    const start = cli(['run', 'start', '--title', 'PR 模板探测', '--workflow', 'delivery', '--project', sb.project], sb);
    assert.equal(start.status, 0, start.stderr);
    const statePath = JSON.parse(start.stdout).statePath;
    fs.writeFileSync(path.join(path.dirname(statePath), 'execution-report.md'), '# 执行报告\n已完成。');

    const ex = cli(['exec', '--state', statePath, '--task', 'git-delivery'], sb);
    assert.equal(ex.status, 0, ex.stderr);
    assert.match(ex.stdout, /\.github\/pull_request_template\.md/);
    assert.match(ex.stdout, /严格按其字段填写/);
    assert.match(ex.stdout, /## Context: Execution Report/);
  } finally {
    cleanup(sb);
  }
});

test('git-delivery：单仓与 multiRepo 形态 delivery-info.md 校验 + 02:human 门闭环（已完成/未完成）', () => {
  const sb = sandbox();
  try {
    initGitRepo(sb.project);
    const start = cli(['run', 'start', '--title', '交付闭环', '--workflow', 'delivery', '--project', sb.project], sb);
    assert.equal(start.status, 0, start.stderr);
    const statePath = JSON.parse(start.stdout).statePath;
    const runDir = path.dirname(statePath);

    // 1. 写入合规的 delivery-info.md（含单仓与 multiRepo skipped 行）
    fs.writeFileSync(path.join(runDir, 'delivery-info.md'), [
      '# Git 交付记录（Delivery Info）',
      '',
      '> 模式：`pr`｜Draft：`false`｜清理 Worktree：`false`',
      '',
      '## 交付对象与结果',
      '| 仓库 | 分支 → 基分支 | 推送结果 | PR / MR 链接 | 使用模板 | 状态 |',
      '|---|---|---|---|---|---|',
      '| `app` | `feat/demo` → `main` | 已推送（`abc1234`） | https://github.com/org/app/pull/1 | `.github/pull_request_template.md` | 已创建 |',
      '| `docs` | `feat/demo` → `main` | 无新增提交 | - | - | skipped |',
      '',
      '- **`.ddo/` 污染检查**：已确认待推送提交中不含任何 `.ddo/` 路径。',
      '',
      '## 收尾状态',
      '- **人工确认**：待确认',
      '- **Worktree 清理**：未启用',
    ].join('\n'));

    const val = cli(['validate', '--state', statePath, '--task', 'git-delivery'], sb);
    assert.equal(val.status, 0, val.stderr);

    // 2. 推进至 02:human 开门（已完成 / 未完成）
    const n1 = cli(['next', '--state', statePath], sb);
    assert.equal(n1.status, 0, n1.stderr);
    const n1Out = JSON.parse(n1.stdout);
    assert.deepEqual(n1Out.currentStage, ['git-delivery:02']);
    assert.deepEqual(n1Out.openedGates[0].options.map((o) => o.name), ['已完成', '未完成']);

    // 3. 未呈现门选项直接决议拦截
    assert.equal(cli(['next', '--state', statePath, '--decision', '已完成'], sb).status, 1);

    // 4. 呈现后决策 已完成 → 收口
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    const n2 = cli(['next', '--state', statePath, '--decision', '已完成'], sb);
    assert.equal(n2.status, 0, n2.stderr);
    assert.equal(JSON.parse(n2.stdout).completed, true);
  } finally {
    cleanup(sb);
  }
});

test('git-delivery：multiRepo state 在 exec 时逐仓库注入现状', () => {
  const sb = sandbox();
  try {
    const repoA = path.join(sb.dir, 'repo-a');
    const repoB = path.join(sb.dir, 'repo-b');
    initGitRepo(repoA, 'main');
    initGitRepo(repoB, 'main');

    const start = cli([
      'run', 'start',
      '--title', 'multi delivery',
      '--workflow', 'delivery',
      '--worktree', 'multi',
      '--branch', 'feat/multi-deliv',
      '--multi-repos', `${repoA},${repoB}`,
      '--worktree-dir', path.join(sb.dir, 'wt-root'),
    ], sb);
    assert.equal(start.status, 0, start.stderr);
    const statePath = JSON.parse(start.stdout).statePath;

    const ex = cli(['exec', '--state', statePath, '--task', 'git-delivery'], sb);
    assert.equal(ex.status, 0, ex.stderr);
    assert.match(ex.stdout, /多仓库交付现状（multiRepo）/);
    assert.match(ex.stdout, /repo-a \[primary\]/);
    assert.match(ex.stdout, /repo-b \[member\]/);
  } finally {
    cleanup(sb);
  }
});
