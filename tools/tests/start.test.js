'use strict';
// tools/tests/start.test.js — run start 装配行为测试（06 plan v1.0 契约）。
//
// 隔离约定（同 cli.test.js）：每用例 mkdtemp 独立沙箱，DDO_HOME 指向沙箱内，
// project 也在沙箱内（state / .ddo 目录只写沙箱）；finally 递归删除，不触碰真实 ~/.ddo。
// 原子任务与预设直接读仓库 atom-tasks/、workflows/（只读）；坏预设写在沙箱内经 --workflows-dir 传入。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-start-test-'));
  return { dir, ddoHome: path.join(dir, 'ddo-home'), project: path.join(dir, 'project'), wf: path.join(dir, 'wf') };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: sb.dir,
    env: { ...process.env, DDO_HOME: sb.ddoHome }, // 临时模式材料居 DDO_HOME/tmp，沙箱天然隔离
    encoding: 'utf8',
  });
}

function writePreset(sb, name, body) {
  fs.mkdirSync(sb.wf, { recursive: true });
  fs.writeFileSync(path.join(sb.wf, `${name}.json`), JSON.stringify(body));
}

// ---------------------------------------------------------------- run start 成功路径

test('run start：物化 state（basic 五阶段）+ 注册 index', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', '链路冒烟', '--project', sb.project], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.match(out.runId, /^\d{8}-\d{6}-[0-9a-f]{4}$/);
    assert.equal(out.workflow, 'basic');
    assert.deepStrictEqual(out.currentStage, ['requirement:01']);
    assert.equal(out.title, '链路冒烟');

    // state 结构（02 §5）
    const state = JSON.parse(fs.readFileSync(out.statePath, 'utf8'));
    assert.equal(state.runId, out.runId);
    assert.equal(state.title, '链路冒烟');
    assert.deepStrictEqual(state.currentStage, ['requirement:01']);
    assert.equal(Object.keys(state.stages).length, 5);
    assert.equal(state.stages.requirement.status, 'running'); // 首相位 action → running（P2）
    assert.equal(state.stages.spec.status, 'pending');
    assert.deepStrictEqual(state.stages.spec.dependOn, ['requirement']);
    assert.deepStrictEqual(state.atomTasks, {
      requirement: { addons: [] },
      plan: { profile: 'auto' },
      review: { models: [] },
      'git-delivery': {
        mode: 'pr',
        baseBranch: '',
        draft: false,
        pushCommand: '',
        prCommand: '',
        cleanupWorktree: false,
      },
    });
    // 非 git 沙箱 → mainBranch 为空串（D5：字段必存、值可空）
    assert.strictEqual(state.git.mainBranch, '');

    // index 注册（02 §4：纯指针）
    const idx = JSON.parse(fs.readFileSync(path.join(sb.ddoHome, 'index.json'), 'utf8'));
    assert.ok(idx[out.runId]);
    assert.equal(idx[out.runId].statePath, out.statePath);
    assert.ok(idx[out.runId].startedAt);
  } finally {
    cleanup(sb);
  }
});

test('run start：目录布局 .ddo/runs/<type>/<dirName>，index 含 startedAt', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project, '--type', 'fix', '--dir-name', 'my-run'], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.statePath, path.join(sb.project, '.ddo', 'runs', 'fix', 'my-run', '.state.json'));
  } finally {
    cleanup(sb);
  }
});

test('run start：git 仓库 → mainBranch 走推断链（init.defaultBranch 档）；主检出不产出 worktree 字段（VA-3）', () => {
  const sb = sandbox();
  try {
    fs.mkdirSync(sb.project, { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: sb.project });
    spawnSync('git', ['config', 'init.defaultBranch', 'trunk'], { cwd: sb.project });
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project], sb);
    assert.equal(r.status, 0, r.stderr);
    const state = JSON.parse(fs.readFileSync(JSON.parse(r.stdout).statePath, 'utf8'));
    assert.equal(state.git.mainBranch, 'trunk');
    assert.ok(!('worktreePath' in state.git), '主检出不得出现 worktreePath');
    assert.ok(!('branch' in state.git), '主检出不得出现 branch');
  } finally {
    cleanup(sb);
  }
});

test('run start：projectRoot 位于 worktree → git 自动捕获 branch/worktreePath（WTT 注册内置，VA-2）', () => {
  const sb = sandbox();
  try {
    fs.mkdirSync(sb.project, { recursive: true });
    const g = (...a) => spawnSync('git', a, { cwd: sb.project, encoding: 'utf8' });
    g('init', '-q', '-b', 'main');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const wt = path.join(sb.dir, 'project-feat-wtt');
    g('worktree', 'add', '-q', wt, '-b', 'feat/wtt-demo');
    const r = cli(['run', 'start', '--title', 't', '--project', wt], sb);
    assert.equal(r.status, 0, r.stderr);
    const state = JSON.parse(fs.readFileSync(JSON.parse(r.stdout).statePath, 'utf8'));
    assert.equal(state.git.branch, 'feat/wtt-demo');          // 第三档捕获
    assert.equal(state.git.worktreePath, wt);                 // = dirs.projectRoot（新拓扑单一性）
    assert.equal(state.git.mainBranch, 'main');               // mainBranch 推断不受第三档影响
    assert.equal(state.dirs.projectRoot, wt);
    assert.ok(state.dirs.runDir.startsWith(wt + path.sep), 'runDir 落在 worktree 内');
  } finally {
    cleanup(sb);
  }
});

test('run start：全局 init.defaultBranch=master 环境下，git init -b main + worktree 仍准确推断 mainBranch=main', () => {
  const sb = sandbox();
  try {
    const fakeGlobalCfg = path.join(sb.dir, 'fake-global.gitconfig');
    fs.writeFileSync(fakeGlobalCfg, '[init]\n\tdefaultBranch = master\n');
    const envWithGlobal = { ...process.env, DDO_HOME: sb.ddoHome, GIT_CONFIG_GLOBAL: fakeGlobalCfg };

    fs.mkdirSync(sb.project, { recursive: true });
    const g = (...a) => spawnSync('git', a, { cwd: sb.project, env: envWithGlobal, encoding: 'utf8' });
    g('init', '-q', '-b', 'main');
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const wt = path.join(sb.dir, 'project-feat-global-polluted');
    g('worktree', 'add', '-q', wt, '-b', 'feat/ws1-demo');

    const r = spawnSync(process.execPath, [CLI, 'run', 'start', '--title', 't', '--project', wt], {
      cwd: sb.dir,
      env: envWithGlobal,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const state = JSON.parse(fs.readFileSync(JSON.parse(r.stdout).statePath, 'utf8'));
    assert.equal(state.git.mainBranch, 'main', '不得被全局 init.defaultBranch=master 污染');
    assert.equal(state.git.branch, 'feat/ws1-demo');
    assert.equal(state.git.worktreePath, wt);

    // 反向场景：全局 init.defaultBranch=main，但仓库真实主分支为 master + worktree
    fs.writeFileSync(fakeGlobalCfg, '[init]\n\tdefaultBranch = main\n');
    const masterRepo = path.join(sb.dir, 'master-repo');
    fs.mkdirSync(masterRepo, { recursive: true });
    const gm = (...a) => spawnSync('git', a, { cwd: masterRepo, env: envWithGlobal, encoding: 'utf8' });
    gm('init', '-q', '-b', 'master');
    gm('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const wtMaster = path.join(sb.dir, 'master-repo-feat');
    gm('worktree', 'add', '-q', wtMaster, '-b', 'feat/m');

    const rm = spawnSync(process.execPath, [CLI, 'run', 'start', '--title', 'tm', '--project', wtMaster], {
      cwd: sb.dir,
      env: envWithGlobal,
      encoding: 'utf8',
    });
    assert.equal(rm.status, 0, rm.stderr);
    const stMaster = JSON.parse(fs.readFileSync(JSON.parse(rm.stdout).statePath, 'utf8'));
    assert.equal(stMaster.git.mainBranch, 'master', '仓库真实主分支为 master 时不得被全局 main 覆盖');
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- 预设校验 fail fast

test('run start：任务不存在 → exit 1（不产生半截 run）', () => {
  const sb = sandbox();
  try {
    writePreset(sb, 'bad-task', { name: 'bad-task', version: '1.0.0', stages: [{ task: 'no-such-task', dependOn: [] }] });
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project, '--workflow', 'bad-task', '--workflows-dir', sb.wf], sb);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /原子任务不存在/);
    assert.ok(!fs.existsSync(path.join(sb.project, '.ddo'))); // 无半截产物
    assert.ok(!fs.existsSync(path.join(sb.ddoHome, 'index.json'))); // index 未注册
  } finally {
    cleanup(sb);
  }
});

test('run start：DAG 有环 → exit 1', () => {
  const sb = sandbox();
  try {
    writePreset(sb, 'cycle', {
      name: 'cycle', version: '1.0.0',
      stages: [
        { task: 'requirement', dependOn: ['spec'] },
        { task: 'spec', dependOn: ['requirement'] },
      ],
    });
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project, '--workflow', 'cycle', '--workflows-dir', sb.wf], sb);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /存在环/);
  } finally {
    cleanup(sb);
  }
});

test('run start：任务重复出现 → exit 1', () => {
  const sb = sandbox();
  try {
    writePreset(sb, 'dup', {
      name: 'dup', version: '1.0.0',
      stages: [
        { task: 'requirement', dependOn: [] },
        { task: 'requirement', dependOn: [] },
      ],
    });
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project, '--workflow', 'dup', '--workflows-dir', sb.wf], sb);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /任务重复出现/);
  } finally {
    cleanup(sb);
  }
});

test('run start：dependOn 引用不存在 → exit 1；预设文件不存在 → exit 1', () => {
  const sb = sandbox();
  try {
    writePreset(sb, 'badref', {
      name: 'badref', version: '1.0.0',
      stages: [{ task: 'requirement', dependOn: ['ghost'] }],
    });
    const r1 = cli(['run', 'start', '--title', 't', '--project', sb.project, '--workflow', 'badref', '--workflows-dir', sb.wf], sb);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /引用不存在的 stage: ghost/);

    const r2 = cli(['run', 'start', '--title', 't', '--project', sb.project, '--workflow', 'ghost', '--workflows-dir', sb.wf], sb);
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /预设不存在/);
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- 参数边界

test('run start：--dir-name 含路径段 → exit 2（用法错误）', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project, '--dir-name', 'a/b'], sb);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /dir-name 非法/);
  } finally {
    cleanup(sb);
  }
});

test('run start：运行目录已存在（同 --dir-name 二次启动）→ exit 1', () => {
  const sb = sandbox();
  try {
    const first = cli(['run', 'start', '--title', 't1', '--project', sb.project, '--dir-name', 'dup-run'], sb);
    assert.equal(first.status, 0, first.stderr);
    const second = cli(['run', 'start', '--title', 't2', '--project', sb.project, '--dir-name', 'dup-run'], sb);
    assert.equal(second.status, 1);
    assert.match(second.stderr, /运行目录已存在/);
    // index 中只有第一次的注册
    const idx = JSON.parse(fs.readFileSync(path.join(sb.ddoHome, 'index.json'), 'utf8'));
    assert.equal(Object.keys(idx).length, 1);
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- 临时模式（--ephemeral）

test('run start --ephemeral：材料落 ~/.ddo/tmp/<type>/<runId>/，项目内零创建，state 含标记（VA-2）', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', '临时链', '--project', sb.project, '--ephemeral'], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    const runDir = path.join(sb.ddoHome, 'tmp', 'feat', out.runId);
    assert.equal(out.statePath, path.join(runDir, '.state.json'));
    assert.ok(!fs.existsSync(path.join(sb.project, '.ddo')), '项目内不得创建 .ddo');
    const state = JSON.parse(fs.readFileSync(out.statePath, 'utf8'));
    assert.strictEqual(state.ephemeral, true);
    assert.equal(state.dirs.projectRoot, sb.project); // projectRoot 仍指真实项目（workdir/resume 归属依据）
    assert.equal(state.dirs.runDir, runDir);
    // index 注册照常——中断恢复寻址不变
    const idx = JSON.parse(fs.readFileSync(path.join(sb.ddoHome, 'index.json'), 'utf8'));
    assert.equal(idx[out.runId].statePath, out.statePath);
  } finally {
    cleanup(sb);
  }
});

test('run start --ephemeral 与 --dir-name 并传 → exit 2（互斥 fail fast）', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project, '--ephemeral', '--dir-name', 'named'], sb);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /互斥/);
    assert.ok(!fs.existsSync(path.join(sb.ddoHome, 'tmp')), '不得产生半截材料');
  } finally {
    cleanup(sb);
  }
});

test('run start 缺省（无 --ephemeral）：现状回归——项目内 runId 目录、state 无 ephemeral 字段（VA-1）', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', 't', '--project', sb.project], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.statePath, path.join(sb.project, '.ddo', 'runs', 'feat', out.runId, '.state.json'));
    const state = JSON.parse(fs.readFileSync(out.statePath, 'utf8'));
    assert.ok(!('ephemeral' in state), '缺省不得写入 ephemeral 字段');
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- 多仓库隔离（--multi-repos）

// 沙箱造两仓库 + 容器 + 各自 worktree（等价于 git-worktree multi 前置动作的产物）。
function setupMultiRepos(sb) {
  const g = (...a) => spawnSync('git', a, { encoding: 'utf8' });
  const mk = (dir, branch) => {
    fs.mkdirSync(dir, { recursive: true });
    g('init', '-q', '-b', branch, dir);
    g('-C', dir, 'config', 'init.defaultBranch', branch); // -b 不落 config，推断链第二档需要显式配置
    g('-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  };
  const primary = path.join(sb.dir, 'app');
  const member = path.join(sb.dir, 'web');
  mk(primary, 'main');
  mk(member, 'develop');
  const container = path.join(sb.dir, 'app-feat-multi');
  fs.mkdirSync(container, { recursive: true });
  g('-C', primary, 'worktree', 'add', '-q', path.join(container, 'app'), '-b', 'feat/multi-demo');
  g('-C', member, 'worktree', 'add', '-q', path.join(container, 'web'), '-b', 'feat/multi-demo');
  return { primary, member, container };
}

test('run start --multi-repos：逐仓库注册 state.git 多仓库形态 + dirs.projects（AC-1/AC-5 state 面）', () => {
  const sb = sandbox();
  try {
    const { primary, member, container } = setupMultiRepos(sb);
    const r = cli(['run', 'start', '--title', '多仓库', '--project', container, '--multi-repos', `${primary},${member}`], sb);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.statePath, path.join(container, '.ddo', 'runs', 'feat', out.runId, '.state.json')); // runDir 在容器 .ddo
    const state = JSON.parse(fs.readFileSync(out.statePath, 'utf8'));
    assert.strictEqual(state.git.multiRepo, true);
    assert.equal(state.git.container, container);
    assert.equal(state.git.worktreePath, path.join(container, 'app'));       // 主仓库首位
    assert.equal(state.git.branch, 'feat/multi-demo');
    assert.equal(state.git.mainBranch, 'main');
    assert.deepStrictEqual(state.git.repos.map((x) => x.role), ['primary', 'member']);
    assert.deepStrictEqual(state.git.repos.map((x) => x.name), ['app', 'web']);
    assert.equal(state.git.repos[0].repoPath, primary);
    assert.equal(state.git.repos[1].mainBranch, 'develop');                  // 成员仓库独立推断
    assert.deepStrictEqual(state.dirs.projects, [path.join(container, 'app'), path.join(container, 'web')]);
    assert.ok(state.dirs.runDir.startsWith(container + path.sep), 'runDir 落在容器内');
  } finally {
    cleanup(sb);
  }
});

test('run start --multi-repos：worktree 缺失 → exit 1 全或无，不写 state 不注册 index', () => {
  const sb = sandbox();
  try {
    const { primary, member, container } = setupMultiRepos(sb);
    fs.rmSync(path.join(container, 'web'), { recursive: true, force: true }); // 成员 worktree 缺失
    const r = cli(['run', 'start', '--title', 't', '--project', container, '--multi-repos', `${primary},${member}`], sb);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /多仓库校验失败/);
    assert.match(r.stderr, /web/);
    assert.ok(!fs.existsSync(path.join(container, '.ddo')), '不得产生半截 run');
    assert.ok(!fs.existsSync(path.join(sb.ddoHome, 'index.json')));
  } finally {
    cleanup(sb);
  }
});

test('run start --multi-repos：缺 --project → exit 2（用法错误）', () => {
  const sb = sandbox();
  try {
    const r = cli(['run', 'start', '--title', 't', '--multi-repos', sb.project], sb);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--multi-repos 需与 --project/);
  } finally {
    cleanup(sb);
  }
});

test('引擎原生 worktree 生命周期：run start --worktree single → 脏工作区拒绝清理 → 提交后 run finish --cleanup-worktree 安全清理且保留本地分支', () => {
  const sb = sandbox();
  try {
    const repo = path.join(sb.dir, 'repo-wt');
    fs.mkdirSync(repo, { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'app.js'), 'console.log(1);\n');
    spawnSync('git', ['add', '.'], { cwd: repo });
    spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo });

    // release-dev 缺 --base-branch → exit 2
    const badRel = cli(['run', 'start', '--title', 'rel test', '--project', repo, '--worktree', 'release-dev'], sb);
    assert.equal(badRel.status, 2);

    // single 模式：自动建分支与隔离 worktree，并把 state 落盘于新 worktree
    const wtRoot = path.join(sb.dir, 'wt-parent');
    const started = cli([
      'run', 'start',
      '--title', 'Engine Worktree Test',
      '--project', repo,
      '--worktree', 'single',
      '--worktree-dir', wtRoot,
    ], sb);
    assert.equal(started.status, 0, started.stderr);
    const out = JSON.parse(started.stdout);
    assert.ok(out.worktree && out.worktree.worktreePath);
    const wtPath = out.worktree.worktreePath;
    const branchName = out.worktree.branch;
    assert.equal(branchName, 'feat/engine-worktree-test');
    assert.ok(fs.existsSync(wtPath));
    assert.ok(out.statePath.startsWith(wtPath + path.sep));

    // 写入未提交脏文件 → run finish --cleanup-worktree（无 --force）必须拒绝清理（exit 1）
    fs.writeFileSync(path.join(wtPath, 'dirty.txt'), 'uncommitted change\n');
    const blocked = cli(['run', 'finish', '--state', out.statePath, '--status', 'done', '--cleanup-worktree', '--no-archive'], sb);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /未提交改动/);
    assert.equal(fs.existsSync(wtPath), true, '脏工作区绝不可被误删');

    // 提交改动后正常 --cleanup-worktree → 成功移除 worktree 且本地分支保留
    spawnSync('git', ['add', 'dirty.txt'], { cwd: wtPath });
    spawnSync('git', ['commit', '-q', '-m', 'feat: commit dirty'], { cwd: wtPath });
    const finished = cli(['run', 'finish', '--state', out.statePath, '--status', 'done', '--cleanup-worktree', '--no-archive'], sb);
    assert.equal(finished.status, 0, finished.stderr);
    const finOut = JSON.parse(finished.stdout);
    assert.equal(finOut.worktreeCleanup.cleaned, true);
    assert.equal(fs.existsSync(wtPath), false, 'worktree 应已移除');
    const brExists = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { cwd: repo });
    assert.equal(brExists.status, 0, '本地分支必须保留，永不自动删除');
  } finally {
    cleanup(sb);
  }
});
