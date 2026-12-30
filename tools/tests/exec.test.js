'use strict';
// tools/tests/exec.test.js — exec 组装器与 14 个 GA 核心任务上下文钩子测试（v3）。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { escapeRegExp } = require('./_helpers');

const CLI = path.join(__dirname, '..', 'cli.js');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-exec-test-'));
  return {
    dir,
    ddoHome: path.join(dir, 'ddo-home'),
    statePath: path.join(dir, 'run', '.state.json'),
    runDir: path.join(dir, 'run'),
  };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, DDO_HOME: sb.ddoHome },
    encoding: 'utf8',
  });
}

function writeState(sb, extra = {}) {
  fs.mkdirSync(sb.runDir, { recursive: true });
  const state = {
    runId: '20260922-120000-t001',
    title: 'exec 测试',
    startedAt: '2026-09-22T12:00:00+08:00',
    git: { mainBranch: 'main', worktreePath: sb.dir },
    dirs: { projectRoot: sb.dir, runDir: sb.runDir },
    currentStage: ['spec:01'],
    stages: {
      spec: { status: 'running', dependOn: [], at: '2026-09-22T12:00:01+08:00' },
    },
    atomTasks: {},
    ...extra,
  };
  fs.writeFileSync(sb.statePath, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

const put = (sb, file, content) => {
  fs.writeFileSync(path.join(sb.runDir, file), content);
};

test('exec：任务不存在 / 相位未声明 → exit 1；--task 非法 → exit 2', () => {
  const sb = sandbox();
  try {
    writeState(sb);
    assert.equal(cli(['exec', '--state', sb.statePath, '--task', 'no-such-task'], sb).status, 1);
    put(sb, 'requirement.md', '# 需求\n做一个功能');
    assert.equal(cli(['exec', '--state', sb.statePath, '--task', 'spec', '--phase', '03'], sb).status, 1);
    assert.equal(cli(['exec', '--state', sb.statePath, '--task', '../evil'], sb).status, 2);
    assert.equal(cli(['exec', '--state', sb.statePath], sb).status, 2);
  } finally {
    cleanup(sb);
  }
});

test('exec spec :01：仅含相位 01 指令 + requirement/workdir 注入 + 缺 requirement 自动回退 title', () => {
  const sb = sandbox();
  try {
    writeState(sb);
    put(sb, 'requirement.md', '# 需求原文\n支持暗黑模式');
    const r = cli(['exec', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout;
    assert.match(out, /编写纯净终版 `spec\.md`/);
    assert.doesNotMatch(out, /相位 02：需求对齐人工确认门/);
    assert.match(out, /## Context: 工作目录/);
    assert.match(out, /## Context: Requirement/);
    assert.match(out, /支持暗黑模式/);
    assert.match(out, /## Output Contract（产出契约：spec\.md）/);
    assert.match(out, /BQ-\{N\}/);
    assert.ok(!out.startsWith('{'), '输出必须是裸文本而非 JSON');

    // 松耦合回退：无 requirement.md 时不崩溃，自动回退 state.title
    fs.unlinkSync(path.join(sb.runDir, 'requirement.md'));
    const rFb = cli(['exec', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(rFb.status, 0, rFb.stderr);
    assert.match(rFb.stdout, /自动回退/);
    assert.match(rFb.stdout, /exec 测试/);
  } finally {
    cleanup(sb);
  }
});

test('exec spec :02：含 L2 交互硬约束 + 待确认 spec 注入；缺 spec.md → exit 1', () => {
  const sb = sandbox();
  try {
    writeState(sb, { currentStage: ['spec:02'] });
    put(sb, 'spec.md', '# Spec（草稿）\n暗黑模式');
    const r = cli(['exec', '--state', sb.statePath, '--task', 'spec', '--phase', '02'], sb);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /交互硬约束/);
    assert.match(r.stdout, /AskUserQuestion/);
    assert.match(r.stdout, /## Context: Alignment Spec（待确认）/);
    assert.doesNotMatch(r.stdout, /相位 01：编写纯净终版/);

    fs.unlinkSync(path.join(sb.runDir, 'spec.md'));
    assert.equal(cli(['exec', '--state', sb.statePath, '--task', 'spec', '--phase', '02'], sb).status, 1);
  } finally {
    cleanup(sb);
  }
});

test('配置三层合并：标量覆盖、rules 拼接（任务默认 → 用户级 → run 级）', () => {
  const sb = sandbox();
  try {
    writeState(sb, {
      atomTasks: { spec: { extra_ctx: 'run 级扩展', rules: ['run 级规则'] } },
    });
    fs.mkdirSync(sb.ddoHome, { recursive: true });
    fs.writeFileSync(path.join(sb.ddoHome, 'atom-tasks.json'), JSON.stringify({
      spec: { extra_ctx: '用户级扩展', rules: ['用户级规则'] },
    }));
    const r = cli(['exec', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout;
    assert.match(out, /run 级扩展/);
    assert.doesNotMatch(out, /用户级扩展/);
    const lines = out.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
    const i1 = lines.findIndex((l) => l.includes('严格区分用户原话'));
    const i2 = lines.indexOf('用户级规则');
    const i3 = lines.indexOf('run 级规则');
    assert.ok(i1 !== -1 && i2 !== -1 && i3 !== -1, '三层 rules 均在');
    assert.ok(i1 < i2 && i2 < i3, 'rules 按层序拼接');
  } finally {
    cleanup(sb);
  }
});

test('exec 任务目录取值：--tasks-dir flag > state.dirs.tasksDir（无 flag 不得回落仓库缺省）', () => {
  const sb = sandbox();
  try {
    const mk = (root, marker) => {
      const dir = path.join(sb.dir, root, 'spec');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'prompt.md'), `# spec 指令\n${marker}\n`);
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
        name: 'spec', version: '1.0.0', desc: '取值测试任务',
        phases: [{ id: '01', type: 'action', summary: '单相位' }],
      }));
      return path.join(sb.dir, root);
    };
    const fromState = mk('tasks-state', 'MARKER-FROM-STATE-TASKS-DIR');
    const fromFlag = mk('tasks-flag', 'MARKER-FROM-FLAG-TASKS-DIR');
    writeState(sb, { dirs: { projectRoot: sb.dir, runDir: sb.runDir, tasksDir: fromState } });

    const noFlag = cli(['exec', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(noFlag.status, 0);
    assert.match(noFlag.stdout, /MARKER-FROM-STATE-TASKS-DIR/);
    assert.doesNotMatch(noFlag.stdout, /MARKER-FROM-FLAG-TASKS-DIR/);

    const withFlag = cli(['exec', '--state', sb.statePath, '--task', 'spec', '--tasks-dir', fromFlag], sb);
    assert.equal(withFlag.status, 0);
    assert.match(withFlag.stdout, /MARKER-FROM-FLAG-TASKS-DIR/);
    assert.doesNotMatch(withFlag.stdout, /MARKER-FROM-STATE-TASKS-DIR/);
  } finally {
    cleanup(sb);
  }
});

const WORKDIR_CODING = { currentStage: ['coding:01'], stages: { coding: { status: 'running', dependOn: [], at: '...' } } };

test('exec coding：松耦合存在即注（无 plan.md 不崩溃；支持单文件 tasks.md 与旧 tasks/task-*.md）', () => {
  const sb = sandbox();
  try {
    writeState(sb, WORKDIR_CODING);
    // 裸跑无上游文件也不崩溃
    const bare = cli(['exec', '--state', sb.statePath, '--task', 'coding'], sb);
    assert.equal(bare.status, 0, bare.stderr);
    assert.match(bare.stdout, /裸跑兜底提示/);
    assert.doesNotMatch(bare.stdout, /current_phase|status:\s*completed/); // 无 v1 手动写 state 违禁提示

    // 单文件 tasks.md + plan.md 存在时均注入
    put(sb, 'tasks.md', '# Tasks\n### Slice 1：端到端闭环');
    put(sb, 'plan.md', '# Plan\n步骤一');
    const r = cli(['exec', '--state', sb.statePath, '--task', 'coding'], sb);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /## Context: Tasks（垂直切片清单）/);
    assert.match(r.stdout, /Slice 1：端到端闭环/);
    assert.match(r.stdout, /## Context: Plan/);

    // 兼容旧 tasks/task-*.md 目录形态
    fs.unlinkSync(path.join(sb.runDir, 'tasks.md'));
    fs.mkdirSync(path.join(sb.runDir, 'tasks'));
    fs.writeFileSync(path.join(sb.runDir, 'tasks', 'task-01.md'), '# 任务一\n实现 A');
    const rLegacy = cli(['exec', '--state', sb.statePath, '--task', 'coding'], sb);
    assert.equal(rLegacy.status, 0, rLegacy.stderr);
    assert.match(rLegacy.stdout, /### task-01\.md/);
  } finally {
    cleanup(sb);
  }
});

test('exec coding 工作目录：worktree / projectRoot / multiRepo 三分支一致', () => {
  const sb = sandbox();
  try {
    // 1. worktree 分支
    writeState(sb, WORKDIR_CODING);
    const rWt = cli(['exec', '--state', sb.statePath, '--task', 'coding'], sb);
    assert.equal(rWt.status, 0);
    assert.match(rWt.stdout, new RegExp(`生效工作目录：${escapeRegExp(sb.dir)}`));
    assert.match(rWt.stdout, /不得触碰主工作树/);

    // 2. projectRoot 分支（无 worktreePath）
    for (const extra of [{ git: { mainBranch: 'main' } }, { git: { mainBranch: 'main', worktreePath: '' } }, { git: undefined }]) {
      writeState(sb, { ...WORKDIR_CODING, ...extra });
      const rPr = cli(['exec', '--state', sb.statePath, '--task', 'coding'], sb);
      assert.equal(rPr.status, 0);
      assert.match(rPr.stdout, /（当前项目目录）/);
      assert.match(rPr.stdout, /不涉及 worktree/);
      assert.doesNotMatch(rPr.stdout, /不得触碰主工作树/);
    }

    // 3. multiRepo 分支
    const container = path.join(sb.dir, 'container');
    const repos = [
      { role: 'primary', name: 'app', repoPath: path.join(sb.dir, 'app'), worktreePath: path.join(container, 'app'), branch: 'feat/multi', mainBranch: 'main' },
      { role: 'member', name: 'web', repoPath: path.join(sb.dir, 'web'), worktreePath: path.join(container, 'web'), branch: 'feat/multi', mainBranch: 'develop' },
    ];
    writeState(sb, {
      ...WORKDIR_CODING,
      git: { mainBranch: 'main', branch: 'feat/multi', worktreePath: repos[0].worktreePath, multiRepo: true, container, repos },
      dirs: { projectRoot: container, runDir: path.join(container, '.ddo', 'runs', 'feat', 'r1'), projects: repos.map((x) => x.worktreePath) },
    });
    const rMulti = cli(['exec', '--state', sb.statePath, '--task', 'coding'], sb);
    assert.equal(rMulti.status, 0);
    assert.match(rMulti.stdout, /主仓库锚点/);
    assert.match(rMulti.stdout, /app（主仓库）/);
    assert.match(rMulti.stdout, /web（成员仓库）/);
  } finally {
    cleanup(sb);
  }
});

test('exec plan / working / review / reporting / test-*：松耦合回退、Profile 路由与 reporting 禁读长文', () => {
  const sb = sandbox();
  try {
    // 1. plan：Profile 路由（bugfix / refactor / feature）+ 缺 spec 回退 requirement
    writeState(sb, {
      currentStage: ['plan:01'],
      stages: { plan: { status: 'running', dependOn: [], at: 'x' } },
      atomTasks: { plan: { profile: 'bugfix' } },
    });
    put(sb, 'requirement.md', '# 需求\n修复坏包连坐');
    const rPlan = cli(['exec', '--state', sb.statePath, '--task', 'plan'], sb);
    assert.equal(rPlan.status, 0, rPlan.stderr);
    assert.match(rPlan.stdout, /Plan Profile: `bugfix`/);
    assert.match(rPlan.stdout, /自动回退/);

    // 2. working：零前置不报错 + 注入 workdir 与 runDir
    writeState(sb, { currentStage: ['working:01'], stages: { working: { status: 'running', dependOn: [], at: 'x' } } });
    const rWork = cli(['exec', '--state', sb.statePath, '--task', 'working'], sb);
    assert.equal(rWork.status, 0, rWork.stderr);
    assert.match(rWork.stdout, /## Context: 工作目录/);
    assert.match(rWork.stdout, /Run 目录/);

    // 3. review：自动注入 6 大审阅维度清单（项目级优先覆盖内置）
    writeState(sb, {
      currentStage: ['review:01'],
      stages: { review: { status: 'running', dependOn: [], at: 'x' } },
      atomTasks: { review: { models: ['claude', 'gemini'] } },
    });
    const rRevBuiltin = cli(['exec', '--state', sb.statePath, '--task', 'review'], sb);
    assert.equal(rRevBuiltin.status, 0, rRevBuiltin.stderr);
    assert.match(rRevBuiltin.stdout, /反逻辑特化/);
    assert.match(rRevBuiltin.stdout, /反过度校验/);
    assert.match(rRevBuiltin.stdout, /claude、gemini/);

    // 项目级 checklist 覆盖内置
    fs.mkdirSync(path.join(sb.dir, '.ddo'), { recursive: true });
    fs.writeFileSync(path.join(sb.dir, '.ddo', 'review-checklist.md'), '# PROJECT-CUSTOM-CHECKLIST\n');
    const rRevProj = cli(['exec', '--state', sb.statePath, '--task', 'review'], sb);
    assert.equal(rRevProj.status, 0, rRevProj.stderr);
    assert.match(rRevProj.stdout, /PROJECT-CUSTOM-CHECKLIST/);
    assert.doesNotMatch(rRevProj.stdout, /DDO 代码审阅核心清单/);

    // 4. reporting：绝不注入 spec.md / plan.md / research.md 全文，只注入真实产物清单与轻量摘要
    writeState(sb, { currentStage: ['reporting:01'], stages: { reporting: { status: 'running', dependOn: [], at: 'x' } } });
    put(sb, 'spec.md', 'SECRET_SPEC_BODY_MUST_NOT_INJECT');
    put(sb, 'plan.md', 'SECRET_PLAN_BODY_MUST_NOT_INJECT');
    put(sb, 'research.md', 'SECRET_RESEARCH_BODY_MUST_NOT_INJECT');
    put(sb, 'review-report.md', '# Review\nPASS_REVIEW_MARKER');
    const rRep = cli(['exec', '--state', sb.statePath, '--task', 'reporting'], sb);
    assert.equal(rRep.status, 0, rRep.stderr);
    assert.match(rRep.stdout, /PASS_REVIEW_MARKER/);
    assert.match(rRep.stdout, /`spec\.md`/);
    assert.doesNotMatch(rRep.stdout, /SECRET_SPEC_BODY_MUST_NOT_INJECT/);
    assert.doesNotMatch(rRep.stdout, /SECRET_PLAN_BODY_MUST_NOT_INJECT/);
    assert.doesNotMatch(rRep.stdout, /SECRET_RESEARCH_BODY_MUST_NOT_INJECT/);

    // 5. test-unit / test-api / test-e2e：均注入 workdir 且无 test-design.md 时松耦合不报错
    for (const t of ['test-unit', 'test-api', 'test-e2e']) {
      writeState(sb, { currentStage: [`${t}:01`], stages: { [t]: { status: 'running', dependOn: [], at: 'x' } } });
      const rt = cli(['exec', '--state', sb.statePath, '--task', t], sb);
      assert.equal(rt.status, 0, `${t}: ${rt.stderr}`);
      assert.match(rt.stdout, /## Context: 工作目录/);
    }
  } finally {
    cleanup(sb);
  }
});

test('exec research：相位 01 完整注入双宿主图解与 8 项硬约束；相位 02 轻量探测 HTML 不灌正文', () => {
  const sb = sandbox();
  try {
    // 1. Phase 01：验证双宿主落盘策略与全部 8 项硬约束锚点
    writeState(sb, {
      title: '可视化架构调研',
      currentStage: ['research:01'],
      stages: { research: { status: 'running', dependOn: [], at: 'x' } },
    });
    const r01 = cli(['exec', '--state', sb.statePath, '--task', 'research', '--phase', '01'], sb);
    assert.equal(r01.status, 0, r01.stderr);
    for (const kw of [
      'generative_ui',
      'UserFacing=true',
      'RequestFeedback=false',
      'research-visual.html',
      '单页非 Tab 纵览布局',
      '免点击直出优先',
      '极简去框化排版',
      'Floating Tooltip',
      '>= 12px',
      'prefers-color-scheme',
      '防脱离宿主白屏',
      'transform-box: fill-box',
      '~200ms',
      '(0,0)',
    ]) {
      assert.ok(r01.stdout.includes(kw), `research:01 缺少关键约束锚点: ${kw}`);
    }

    // 2. Phase 02（无 runDir/research-visual.html，模拟 Antigravity Artifact 落盘）：不报错并给出预览线索
    writeState(sb, {
      title: '可视化架构调研',
      currentStage: ['research:02'],
      stages: { research: { status: 'waiting-human', dependOn: [], at: 'x' } },
    });
    put(sb, 'research.md', '# 调研报告\n## 执行摘要\n- 结论\n');
    const r02Agy = cli(['exec', '--state', sb.statePath, '--task', 'research', '--phase', '02'], sb);
    assert.equal(r02Agy.status, 0, r02Agy.stderr);
    assert.match(r02Agy.stdout, /Visual Diagram（预览线索）/);
    assert.match(r02Agy.stdout, /file:\/\/\//);

    // 3. Phase 02（存在 runDir/research-visual.html）：注入轻量路径与 file:// 链接，不灌入 HTML 正文
    put(sb, 'research-visual.html', '<!DOCTYPE html><html><body>SECRET_VISUAL_HTML_BODY_DO_NOT_INJECT</body></html>');
    const r02Local = cli(['exec', '--state', sb.statePath, '--task', 'research', '--phase', '02'], sb);
    assert.equal(r02Local.status, 0, r02Local.stderr);
    assert.match(r02Local.stdout, /Visual Diagram（已落盘）/);
    assert.match(r02Local.stdout, /research-visual\.html/);
    assert.match(r02Local.stdout, /file:\/\//);
    assert.doesNotMatch(r02Local.stdout, /SECRET_VISUAL_HTML_BODY_DO_NOT_INJECT/);
  } finally {
    cleanup(sb);
  }
});
