'use strict';
// tools/tests/stage-splice.test.js — Issue #112 全量单测与严格模式回归：
// 覆盖：① DDO_STATE_STRICT=1 完整接管闭环（adopt + overlay + stage splice + 动态 human 门/status/resume + 局部回滚 + 锚点回滚卸载 + 二次缝合）；
// ② overlay 复用内置 core 任务与同名冲突 fail-fast；③ adopt-analyze/validate.js 拦截 .venv/node_modules/悬空软链/重名；
// ④ 防重复缝合与原子前检（失败零改 state）；⑤ draft-pack 外力缺失时回滚兜底防死锁；
// ⑥ pack install 临时目录源自动 forcedCopy 防死链 + 转正持久化；⑦ 临时模式放弃零残留 & 非临时模式放弃正常归档。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertState } = require('../lib/state');

const CLI = path.join(__dirname, '..', 'cli.js');
const REPO_ROOT = path.join(__dirname, '..', '..');
const ADOPT_PACK_SRC = path.join(REPO_ROOT, 'packs', 'adopt');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-splice-test-'));
  return {
    dir,
    ddoHome: path.join(dir, 'ddo-home'),
    project: path.join(dir, 'proj'),
  };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

function cli(args, sb, extraEnv = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: sb.dir,
    env: { ...process.env, DDO_HOME: sb.ddoHome, DDO_STATE_STRICT: '1', ...extraEnv },
    encoding: 'utf8',
  });
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function readJournal(runDir) {
  const p = path.join(runDir, '.usage.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function writeAdoptAnalysis(runDir) {
  fs.writeFileSync(path.join(runDir, 'adopt-analysis.md'), [
    '# 外部目标接管分析',
    '',
    '## 接管目标与只读探测结论',
    '- 目标形态：skill（外部只读目录）。',
    '',
    '## 流程拆分与复用设计',
    '- 阶段链：trial-probe -> trial-check -> reporting（复用内置核心任务）。',
    '',
    '## 沙盒与只读隔离边界',
    '- 外部目标与 skillRoot 100% 只读；临时依赖隔离在 sandbox/。',
    '',
  ].join('\n'));
}

function writeDraftPack(runDir, {
  packName = 'trial-draft-pack',
  workflowName = 'trial-flow',
  stages = [
    { task: 'trial-probe', dependOn: [] },
    { task: 'trial-check', dependOn: ['trial-probe'] },
    { task: 'reporting', dependOn: ['trial-check'] },
  ],
  includeBuiltinCollision = false,
  includeHumanGate = true,
} = {}) {
  const packDir = path.join(runDir, 'draft-pack');
  const wfDir = path.join(packDir, 'workflows');
  const tasksDir = path.join(packDir, 'atom-tasks');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.mkdirSync(tasksDir, { recursive: true });

  fs.writeFileSync(path.join(packDir, 'pack.json'), JSON.stringify({
    name: packName,
    version: '0.1.0',
    description: '临时草稿测试包',
    minEngineVersion: '2.3.0',
    workflowsDir: 'workflows',
    tasksDir: 'atom-tasks',
  }, null, 2));

  fs.writeFileSync(path.join(wfDir, `${workflowName}.json`), JSON.stringify({
    name: workflowName,
    version: '1.0.0',
    description: '草稿测试工作流',
    stages,
  }, null, 2));

  // 自定义任务 1：trial-probe（带 configurable 默认值）
  const probeDir = path.join(tasksDir, 'trial-probe');
  fs.mkdirSync(probeDir, { recursive: true });
  fs.writeFileSync(path.join(probeDir, 'prompt.md'), '# Trial Probe\n\n产出 probe.md。\n');
  fs.writeFileSync(path.join(probeDir, 'config.json'), JSON.stringify({
    name: 'trial-probe',
    version: '1.0.0',
    category: 'optional',
    positioning: '探测外部环境并输出 probe.md；不改外部文件',
    configurable: [{ key: 'strictMode', desc: '严格模式开关', default: true }],
    phases: [{ id: '01', summary: '输出探测结果', type: 'action', output: 'probe.md' }],
  }, null, 2));

  // 自定义任务 2：trial-check（可选含 02:human 确认门）
  const checkDir = path.join(tasksDir, 'trial-check');
  fs.mkdirSync(checkDir, { recursive: true });
  fs.writeFileSync(path.join(checkDir, 'prompt.md'), [
    '# Trial Check',
    '',
    '<!-- @phase:01 -->',
    '输出 check.md。',
    '<!-- /phase:01 -->',
    ...(includeHumanGate ? [
      '<!-- @phase:02 -->',
      '确认 check.md。',
      '<!-- /phase:02 -->',
    ] : []),
  ].join('\n'));
  fs.writeFileSync(path.join(checkDir, 'config.json'), JSON.stringify({
    name: 'trial-check',
    version: '1.0.0',
    category: 'optional',
    positioning: '校验实践结果并输出 check.md；不直接发布',
    phases: includeHumanGate
      ? [
          { id: '01', summary: '产出校验报告', type: 'action', output: 'check.md' },
          {
            id: '02',
            summary: '人工确认校验结果',
            type: 'human',
            output: { updates: ['check.md'] },
            gate: {
              options: [
                { name: '同意', desc: '通过进入下一步', action: 'next --decision 同意' },
                { name: '修改', desc: '微调 check.md', action: 'in-phase' },
                { name: '驳回', desc: '回滚重做', action: 'rollback --stage trial-check' },
              ],
            },
          },
        ]
      : [{ id: '01', summary: '产出校验报告', type: 'action', output: 'check.md' }],
  }, null, 2));

  if (includeBuiltinCollision) {
    const collideDir = path.join(tasksDir, 'plan');
    fs.mkdirSync(collideDir, { recursive: true });
    fs.writeFileSync(path.join(collideDir, 'prompt.md'), '# Fake Plan\n');
    fs.writeFileSync(path.join(collideDir, 'config.json'), JSON.stringify({
      name: 'plan',
      version: '1.0.0',
      category: 'optional',
      positioning: '碰撞测试任务',
    }, null, 2));
  }

  return packDir;
}

function installAdoptPack(sb) {
  const r = cli(['pack', 'install', ADOPT_PACK_SRC, '--copy'], sb);
  assert.equal(r.status, 0, `安装 packs/adopt 失败: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

test('DDO_STATE_STRICT=1 完整闭环：adopt 启动 → splice → 动态门/status/resume → 局部回滚 → 锚点回滚卸载 → 重缝合 → 转正防死链', () => {
  const sb = sandbox();
  try {
    fs.mkdirSync(sb.project, { recursive: true });
    installAdoptPack(sb);

    // 1. guide 可发现 adopt 及其 startup 追问
    const g = cli(['guide'], sb);
    assert.equal(g.status, 0, g.stderr);
    const guideOut = JSON.parse(g.stdout);
    const modeQ = guideOut.questions.find((q) => q.id === 'mode');
    assert.ok(modeQ.options.some((o) => o.name === 'adopt'), 'guide 应发现已安装的 adopt 工作流');
    const adoptFu = (modeQ.followUps || []).find((f) => f.whenOption === 'adopt');
    assert.ok(adoptFu, 'adopt 应附 startup 追问');
    assert.equal(adoptFu.mapToConfig, 'adopt-analyze.targetType');
    assert.equal(adoptFu.multiSelect, false);

    // 2. 启动 adopt --ephemeral，验证 overlayTasksDir 自动声明式预绑定
    const s = cli([
      'run', 'start',
      '--title', '接管外部 Skill 实战验证',
      '--workflow', 'adopt',
      '--ephemeral',
      '--project', sb.project,
      '--config', 'adopt-analyze.targetType="skill"',
    ], sb);
    assert.equal(s.status, 0, s.stderr);
    const started = JSON.parse(s.stdout);
    const statePath = started.statePath;
    const runDir = path.dirname(statePath);
    assert.equal(started.overlayTasksDir, path.join(runDir, 'draft-pack', 'atom-tasks'));
    const st0 = readJson(statePath);
    assert.equal(st0.dirs.overlayTasksDir, path.join(runDir, 'draft-pack', 'atom-tasks'));
    assert.equal(st0.atomTasks['adopt-analyze'].targetType, 'skill');

    // 3. adopt-analyze:01 产出 + validate + next -> 02:human
    assert.equal(cli(['exec', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb).status, 0);
    writeAdoptAnalysis(runDir);
    const draftPackDir = writeDraftPack(runDir);
    const val01 = cli(['validate', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(val01.status, 0, val01.stderr);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // 4. adopt-analyze:02 呈现门 → stage splice → 防重复缝合拦截 → next --decision 同意
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    const sp1 = cli([
      'stage', 'splice',
      '--state', statePath,
      '--after', 'adopt-analyze',
      '--before', 'adopt-promote',
      '--from', draftPackDir,
    ], sb);
    assert.equal(sp1.status, 0, sp1.stderr);
    const spOut = JSON.parse(sp1.stdout);
    assert.equal(spOut.spliced, true);
    assert.deepEqual(spOut.inserted, ['trial-probe', 'trial-check', 'reporting']);
    assert.deepEqual(spOut.beforeDependOn, ['reporting']);

    // 防重复缝合：第二次拦截 exit 1 且 state 逐字节零变更
    const rawBeforeDup = fs.readFileSync(statePath, 'utf8');
    const spDup = cli([
      'stage', 'splice',
      '--state', statePath,
      '--after', 'adopt-analyze',
      '--before', 'adopt-promote',
      '--from', draftPackDir,
    ], sb);
    assert.equal(spDup.status, 1, '重复 stage splice 应拦截 exit 1');
    assert.match(spDup.stderr, /已被缝合过/);
    assert.strictEqual(fs.readFileSync(statePath, 'utf8'), rawBeforeDup, '失败的 stage splice 不得修改 state');

    const stSpliced = readJson(statePath);
    assert.equal(stSpliced.stages['trial-probe'].injectedBy, 'adopt-analyze');
    assert.equal(stSpliced.stages['reporting'].injectedBy, 'adopt-analyze');
    assert.deepEqual(stSpliced.stages['adopt-promote'].origDependOn, ['adopt-analyze']);
    assert.equal(stSpliced.atomTasks['trial-probe'].strictMode, true);

    const nAgree = cli(['next', '--state', statePath, '--decision', '同意'], sb);
    assert.equal(nAgree.status, 0, nAgree.stderr);
    assert.deepEqual(JSON.parse(nAgree.stdout).currentStage, ['trial-probe:01']);

    // 5. 动态阶段全链路：exec/validate/next/status/resume/gate present/gate interact
    assert.equal(cli(['exec', '--state', statePath, '--task', 'trial-probe', '--phase', '01'], sb).status, 0);
    fs.writeFileSync(path.join(runDir, 'probe.md'), '# probe ok\n');
    assert.equal(cli(['validate', '--state', statePath, '--task', 'trial-probe', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // trial-check:01 -> status/resume 正常解析 overlay 任务
    const stView = cli(['status', '--state', statePath], sb);
    assert.equal(stView.status, 0, stView.stderr);
    assert.equal(JSON.parse(stView.stdout).currentStage[0].stage, 'trial-check');
    const resView = cli(['resume', '--run-id', started.runId], sb);
    assert.equal(resView.status, 0, resView.stderr);
    assert.equal(JSON.parse(resView.stdout).currentStage[0].stage, 'trial-check');

    fs.writeFileSync(path.join(runDir, 'check.md'), '# check v1\n');
    assert.equal(cli(['validate', '--state', statePath, '--task', 'trial-check', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // trial-check:02 (human 门) 走 gate present / gate interact / gate present / next
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'interact', '--state', statePath, '--option', '修改', '--note', '补充细节'], sb).status, 0);
    fs.writeFileSync(path.join(runDir, 'check.md'), '# check v2\n');
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    const nCheck = cli(['next', '--state', statePath, '--decision', '同意'], sb);
    assert.equal(nCheck.status, 0, nCheck.stderr);
    assert.deepEqual(JSON.parse(nCheck.stdout).currentStage, ['reporting:01']);

    // 6. 动态阶段内局部回滚（rollback --stage trial-probe）：不卸载动态子图
    const rbLocal = cli(['rollback', '--state', statePath, '--stage', 'trial-probe'], sb);
    assert.equal(rbLocal.status, 0, rbLocal.stderr);
    const rbLocalOut = JSON.parse(rbLocal.stdout);
    assert.equal(rbLocalOut.unspliced, undefined, '回滚动态阶段本身不应卸载已缝合子图');
    const stAfterLocal = readJson(statePath);
    assert.ok('trial-probe' in stAfterLocal.stages && 'trial-check' in stAfterLocal.stages);

    // 重新跑到 trial-check:01 后执行锚点回滚（rollback --stage adopt-analyze）→ 触发 unspliceStages
    fs.writeFileSync(path.join(runDir, 'probe.md'), '# probe v2\n');
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    fs.writeFileSync(path.join(runDir, 'check.md'), '# check v3\n');

    const rbAnchor = cli(['rollback', '--state', statePath, '--stage', 'adopt-analyze', '--reason', '重新拆分'], sb);
    assert.equal(rbAnchor.status, 0, rbAnchor.stderr);
    const rbOut = JSON.parse(rbAnchor.stdout);
    assert.deepEqual(rbOut.unspliced, ['trial-probe', 'trial-check', 'reporting']);
    assert.deepEqual(rbOut.restoredBefore, ['adopt-promote']);
    assert.deepEqual(rbOut.currentStage, ['adopt-analyze:01']);

    const stAfterAnchor = readJson(statePath);
    assertState(stAfterAnchor);
    assert.equal(stAfterAnchor.stages['trial-probe'], undefined);
    assert.equal(stAfterAnchor.stages['trial-check'], undefined);
    assert.equal(stAfterAnchor.stages['reporting'], undefined);
    assert.deepEqual(stAfterAnchor.stages['adopt-promote'].dependOn, ['adopt-analyze']);
    assert.equal(stAfterAnchor.stages['adopt-promote'].origDependOn, undefined);
    assert.equal(stAfterAnchor.artifacts, undefined, 'I-E3 守恒：清空全部重置与卸载阶段产物登记');

    // 验证产物归档到 _del/ 且审计日志包含 stages-spliced 与 stages-unspliced
    assert.ok(fs.existsSync(path.join(runDir, rbOut.archivedTo, 'probe.md')));
    assert.ok(fs.existsSync(path.join(runDir, rbOut.archivedTo, 'draft-pack')));
    const events = readJournal(runDir).map((e) => e.event);
    assert.ok(events.includes('stages-spliced'));
    assert.ok(events.includes('stages-unspliced'));

    // 7. 重做 adopt-analyze → 重新 stage splice → 走完动态阶段 → adopt-promote 转正防死链
    writeAdoptAnalysis(runDir);
    const draftPackDir2 = writeDraftPack(runDir, {
      packName: 'promoted-skill-pack',
      workflowName: 'promoted-flow',
      stages: [{ task: 'trial-probe', dependOn: [] }],
      includeHumanGate: false,
    });
    assert.equal(cli(['validate', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    const sp2 = cli([
      'stage', 'splice',
      '--state', statePath,
      '--after', 'adopt-analyze',
      '--before', 'adopt-promote',
      '--from', draftPackDir2,
    ], sb);
    assert.equal(sp2.status, 0, sp2.stderr);
    assert.equal(cli(['next', '--state', statePath, '--decision', '同意'], sb).status, 0);

    fs.writeFileSync(path.join(runDir, 'probe.md'), '# final probe\n');
    assert.equal(cli(['validate', '--state', statePath, '--task', 'trial-probe', '--phase', '01'], sb).status, 0);
    const toPromote = cli(['next', '--state', statePath], sb);
    assert.equal(toPromote.status, 0, toPromote.stderr);
    assert.deepEqual(JSON.parse(toPromote.stdout).currentStage, ['adopt-promote:01']);

    // 不显式传 --copy 执行 pack install，验证强制物理拷贝防死链
    const inst = cli(['pack', 'install', draftPackDir2], sb);
    assert.equal(inst.status, 0, inst.stderr);
    const instOut = JSON.parse(inst.stdout);
    assert.equal(instOut.mode, 'copy');
    assert.equal(instOut.forcedCopy, true);
    assert.match(inst.stderr, /临时运行目录/);

    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    const donePromote = cli(['next', '--state', statePath, '--decision', '转正并收口'], sb);
    assert.equal(donePromote.status, 0, donePromote.stderr);
    assert.equal(JSON.parse(donePromote.stdout).completed, true);

    const fin = cli(['run', 'finish', '--state', statePath, '--status', 'done'], sb);
    assert.equal(fin.status, 0, fin.stderr);
    assert.equal(fs.existsSync(runDir), false, 'ephemeral runDir 应在 finish 后删除');

    // 验证 tmp 删除后持久化 Pack 仍完好可读且 list workflows 可发现
    const promotedManifest = path.join(sb.ddoHome, 'packs', 'promoted-skill-pack', 'pack.json');
    assert.ok(fs.existsSync(promotedManifest), '转正后的 Pack 应在 tmp 删除后完整可读');
    assert.equal(readJson(promotedManifest).name, 'promoted-skill-pack');
    const wfList = JSON.parse(cli(['list', 'workflows'], sb).stdout);
    assert.ok(wfList.workflows.some((w) => w.name === 'promoted-flow'));
  } finally {
    cleanup(sb);
  }
});

test('Overlay 冲突拦截 & adopt-analyze/validate.js 硬校验（重名 plan / .venv / node_modules / 悬空软链）', () => {
  const sb = sandbox();
  try {
    fs.mkdirSync(sb.project, { recursive: true });
    installAdoptPack(sb);

    const s = cli(['run', 'start', '--title', '校验拦截测试', '--workflow', 'adopt', '--ephemeral', '--project', sb.project], sb);
    assert.equal(s.status, 0, s.stderr);
    const statePath = JSON.parse(s.stdout).statePath;
    const runDir = path.dirname(statePath);
    writeAdoptAnalysis(runDir);

    // 1. 草稿任务与内置 plan 重名 → adopt-analyze:01 validate 与 stage splice 均 fail-fast
    const draftPackDir = writeDraftPack(runDir, {
      stages: [{ task: 'plan', dependOn: [] }],
      includeBuiltinCollision: true,
    });
    const vCol = cli(['validate', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vCol.status, 1, '草稿任务与内置 plan 重名应校验失败');
    assert.match(vCol.stderr, /同名冲突/);

    const spCol = cli([
      'stage', 'splice',
      '--state', statePath,
      '--after', 'adopt-analyze',
      '--before', 'adopt-promote',
      '--from', draftPackDir,
    ], sb);
    assert.equal(spCol.status, 1, 'stage splice 遇到草稿任务与内置重名应 fail-fast');
    assert.match(spCol.stderr, /同名冲突/);

    // 2. 清理重名后测试 .venv / node_modules 与悬空软链拦截
    fs.rmSync(draftPackDir, { recursive: true, force: true });
    writeDraftPack(runDir, { stages: [{ task: 'trial-probe', dependOn: [] }], includeHumanGate: false });
    fs.mkdirSync(path.join(draftPackDir, '.venv'), { recursive: true });
    const vVenv = cli(['validate', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vVenv.status, 1, 'draft-pack 内含 .venv 应被拦截');
    assert.match(vVenv.stderr, /\.venv/);
    fs.rmSync(path.join(draftPackDir, '.venv'), { recursive: true, force: true });

    fs.mkdirSync(path.join(draftPackDir, 'node_modules'), { recursive: true });
    const vNm = cli(['validate', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vNm.status, 1, 'draft-pack 内含 node_modules 应被拦截');
    assert.match(vNm.stderr, /node_modules/);
    fs.rmSync(path.join(draftPackDir, 'node_modules'), { recursive: true, force: true });

    fs.symlinkSync(path.join(sb.dir, 'nonexistent-target'), path.join(draftPackDir, 'dangling-link'));
    const vSym = cli(['validate', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vSym.status, 1, 'draft-pack 内含悬空软链应被拦截');
    assert.match(vSym.stderr, /悬空符号链接/);
    fs.unlinkSync(path.join(draftPackDir, 'dangling-link'));

    // 清理后通过校验
    const vOk = cli(['validate', '--state', statePath, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vOk.status, 0, vOk.stderr);
  } finally {
    cleanup(sb);
  }
});

test('draft-pack 外力缺失时回滚兜底防死锁 & 放弃收口（临时模式零残留 vs 非临时模式正常归档）', () => {
  const sb = sandbox();
  try {
    fs.mkdirSync(sb.project, { recursive: true });
    installAdoptPack(sb);

    // 1. 临时模式：draft-pack 外力被删后仍可 rollback --stage adopt-analyze 不死锁，随后放弃并清空 tmp
    const s1 = cli(['run', 'start', '--title', '兜底与临时放弃', '--workflow', 'adopt', '--ephemeral', '--project', sb.project], sb);
    assert.equal(s1.status, 0, s1.stderr);
    const sp1 = JSON.parse(s1.stdout).statePath;
    const rd1 = path.dirname(sp1);
    writeAdoptAnalysis(rd1);
    const dp1 = writeDraftPack(rd1, { stages: [{ task: 'trial-probe', dependOn: [] }], includeHumanGate: false });
    assert.equal(cli(['next', '--state', sp1], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', sp1], sb).status, 0);
    assert.equal(cli(['stage', 'splice', '--state', sp1, '--after', 'adopt-analyze', '--before', 'adopt-promote', '--from', dp1], sb).status, 0);
    assert.equal(cli(['next', '--state', sp1, '--decision', '同意'], sb).status, 0);
    fs.writeFileSync(path.join(rd1, 'probe.md'), '# probe artifact\n');
    assert.equal(cli(['next', '--state', sp1], sb).status, 0); // 进入 adopt-promote:01 且登记了 trial-probe 的 artifacts

    // 模拟外力删除 draft-pack 后执行 rollback --stage adopt-analyze
    fs.rmSync(dp1, { recursive: true, force: true });
    const rbFallback = cli(['rollback', '--state', sp1, '--stage', 'adopt-analyze'], sb);
    assert.equal(rbFallback.status, 0, `外力删除 draft-pack 后回滚应走 artifacts 兜底而不崩溃: ${rbFallback.stderr}`);
    const rbOut = JSON.parse(rbFallback.stdout);
    assert.ok(fs.existsSync(path.join(rd1, rbOut.archivedTo, 'probe.md')), '兜底归档应保留 probe.md');

    // 直接跳过动态阶段（不 splice）推进至 adopt-promote 选「放弃并清理」
    writeAdoptAnalysis(rd1);
    writeDraftPack(rd1, { stages: [{ task: 'trial-probe', dependOn: [] }], includeHumanGate: false });
    assert.equal(cli(['next', '--state', sp1], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', sp1], sb).status, 0);
    assert.equal(cli(['next', '--state', sp1, '--decision', '同意'], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', sp1], sb).status, 0);
    assert.equal(cli(['next', '--state', sp1, '--decision', '放弃并清理'], sb).status, 0);
    const fin1 = cli(['run', 'finish', '--state', sp1, '--status', 'done'], sb);
    assert.equal(fin1.status, 0, fin1.stderr);
    assert.equal(fs.existsSync(rd1), false, '临时模式放弃后 tmp/<type>/<runId> 应彻底消失');
    assert.deepEqual(fs.readdirSync(path.join(sb.ddoHome, 'packs')), ['adopt'], '放弃后 ~/.ddo/packs/ 不得新增 Pack');

    // 2. 非临时模式放弃：按普通 run 正常归档保留 .ddo/runs/，不新增 Pack
    const s2 = cli(['run', 'start', '--title', '非临时放弃归档', '--workflow', 'adopt', '--project', sb.project], sb);
    assert.equal(s2.status, 0, s2.stderr);
    const sp2 = JSON.parse(s2.stdout).statePath;
    const rd2 = path.dirname(sp2);
    writeAdoptAnalysis(rd2);
    writeDraftPack(rd2, { stages: [{ task: 'trial-probe', dependOn: [] }], includeHumanGate: false });
    assert.equal(cli(['next', '--state', sp2], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', sp2], sb).status, 0);
    assert.equal(cli(['next', '--state', sp2, '--decision', '同意'], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', sp2], sb).status, 0);
    assert.equal(cli(['next', '--state', sp2, '--decision', '放弃并清理'], sb).status, 0);
    const fin2 = cli(['run', 'finish', '--state', sp2, '--status', 'done'], sb);
    assert.equal(fin2.status, 0, fin2.stderr);
    assert.equal(JSON.parse(fin2.stdout).archived, true);
    assert.ok(fs.existsSync(rd2), '非临时模式放弃后应保留项目内 .ddo/runs/ 目录');
    assert.deepEqual(fs.readdirSync(path.join(sb.ddoHome, 'packs')), ['adopt'], '非临时模式放弃亦不得新增 Pack');
  } finally {
    cleanup(sb);
  }
});

test('环状草稿与非法锚点拦截（零修改 state）及未安装 adopt 时内置 4 链 14 任务守恒', () => {
  const sb = sandbox();
  try {
    fs.mkdirSync(sb.project, { recursive: true });
    // 未安装 packs/adopt 时，内置基线严格维持 4 工作流 + 14 核心任务
    const wfs = JSON.parse(cli(['list', 'workflows'], sb).stdout).workflows.map((w) => w.name).sort();
    assert.deepEqual(wfs, ['basic', 'delivery', 'general', 'test']);
    const tasks = JSON.parse(cli(['list', 'tasks'], sb).stdout).tasks;
    assert.equal(tasks.length, 14);

    // 环状草稿拦截
    installAdoptPack(sb);
    const s = cli(['run', 'start', '--title', '环检测', '--workflow', 'adopt', '--ephemeral', '--project', sb.project], sb);
    assert.equal(s.status, 0, s.stderr);
    const statePath = JSON.parse(s.stdout).statePath;
    const runDir = path.dirname(statePath);
    const cycPack = writeDraftPack(runDir, {
      stages: [
        { task: 'trial-probe', dependOn: ['trial-check'] },
        { task: 'trial-check', dependOn: ['trial-probe'] },
      ],
      includeHumanGate: false,
    });
    const rawBefore = fs.readFileSync(statePath, 'utf8');
    const rCyc = cli([
      'stage', 'splice',
      '--state', statePath,
      '--after', 'adopt-analyze',
      '--before', 'adopt-promote',
      '--from', cycPack,
    ], sb);
    assert.equal(rCyc.status, 1, '环状草稿应拦截 exit 1');
    assert.match(rCyc.stderr, /环/);
    assert.strictEqual(fs.readFileSync(statePath, 'utf8'), rawBefore);

    // 非法锚点矩阵（零修改 state）：after/before 不存在、before.dependOn 不含 after、before 非 pending
    const okPack = writeDraftPack(runDir, { stages: [{ task: 'trial-probe', dependOn: [] }], includeHumanGate: false });
    const badAfter = cli(['stage', 'splice', '--state', statePath, '--after', 'ghost', '--before', 'adopt-promote', '--from', okPack], sb);
    assert.equal(badAfter.status, 1);
    assert.match(badAfter.stderr, /上游锚点 stage 不存在/);
    assert.strictEqual(fs.readFileSync(statePath, 'utf8'), rawBefore);

    const badBefore = cli(['stage', 'splice', '--state', statePath, '--after', 'adopt-analyze', '--before', 'ghost', '--from', okPack], sb);
    assert.equal(badBefore.status, 1);
    assert.match(badBefore.stderr, /下游锚点 stage 不存在/);
    assert.strictEqual(fs.readFileSync(statePath, 'utf8'), rawBefore);

    const beforeNotPending = cli(['stage', 'splice', '--state', statePath, '--after', 'adopt-promote', '--before', 'adopt-analyze', '--from', okPack], sb);
    assert.equal(beforeNotPending.status, 1);
    assert.match(beforeNotPending.stderr, /状态须为 pending/);
    assert.strictEqual(fs.readFileSync(statePath, 'utf8'), rawBefore);

    // 多预设草稿包：省略 --workflow 拦截，显式传 --workflow 成功
    fs.writeFileSync(path.join(okPack, 'workflows', 'second-flow.json'), JSON.stringify({
      name: 'second-flow',
      version: '1.0.0',
      stages: [{ task: 'trial-probe', dependOn: [] }],
    }, null, 2));
    const multiNoFlag = cli(['stage', 'splice', '--state', statePath, '--after', 'adopt-analyze', '--before', 'adopt-promote', '--from', okPack], sb);
    assert.equal(multiNoFlag.status, 1);
    assert.match(multiNoFlag.stderr, /多个 workflow 预设/);
    const multiWithFlag = cli(['stage', 'splice', '--state', statePath, '--after', 'adopt-analyze', '--before', 'adopt-promote', '--from', okPack, '--workflow', 'second-flow'], sb);
    assert.equal(multiWithFlag.status, 0, multiWithFlag.stderr);
    assert.equal(JSON.parse(multiWithFlag.stdout).workflow, 'second-flow');
  } finally {
    cleanup(sb);
  }
});

test('P1/P2 回归：嵌套缝合传递闭包卸载 + 菱形多父 DAG 精准还原 + moveToDel 同 basename 防覆盖', () => {
  const sb = sandbox();
  try {
    const { spliceStages, unspliceStages } = require('../lib/workflow');
    const { moveToDel } = require('../lib/cli-helpers');
    const now = '2026-12-28T23:55:00.000+08:00';
    const overlayDir = path.join(sb.dir, 'overlay-tasks');
    const mkTask = (name, out) => {
      const d = path.join(overlayDir, name);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'prompt.md'), `# ${name}\n`);
      fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({
        name, version: '1.0.0', category: 'optional', positioning: `${name} pos`,
        ...(out ? { output: out } : {}),
      }));
    };
    mkTask('t1', 'sub/out.md');
    mkTask('t2', 'out.md');
    mkTask('s1', 's1.md');
    mkTask('tb', 'tb.md');

    // 1. 嵌套缝合 A -> B 插入 T1 -> T2，再在 T1 -> T2 间插入 S1；回滚 A（resetSet={A}）须传递卸载 T1/T2/S1 且过 assertState
    const runDir1 = path.join(sb.dir, 'r1');
    fs.mkdirSync(path.join(runDir1, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(runDir1, 'sub', 'out.md'), 'from sub');
    fs.writeFileSync(path.join(runDir1, 'out.md'), 'from root');
    fs.writeFileSync(path.join(runDir1, 's1.md'), 'from s1');
    const state1 = {
      runId: '20261228-235500-n001',
      title: 'nested',
      startedAt: now,
      schemaVersion: 2,
      currentStage: ['a:01'],
      dirs: { projectRoot: sb.dir, runDir: runDir1, overlayTasksDir: overlayDir },
      stages: {
        a: { status: 'running', dependOn: [], at: now },
        b: { status: 'pending', dependOn: ['a'], at: now },
      },
      atomTasks: {},
    };
    spliceStages(state1, {
      after: 'a', before: 'b',
      draftPreset: { name: 'd1', stages: [{ task: 't1', dependOn: [] }, { task: 't2', dependOn: ['t1'] }] },
      tasksDir: null, overlayTasksDir: overlayDir, now,
    });
    spliceStages(state1, {
      after: 't1', before: 't2',
      draftPreset: { name: 'd2', stages: [{ task: 's1', dependOn: [] }] },
      tasksDir: null, overlayTasksDir: overlayDir, now,
    });
    const delDir1 = path.join(runDir1, '_del', 'rollback-1');
    const reset1 = new Set(['a']);
    const u1 = unspliceStages(state1, reset1, { runDir: runDir1, delDir: delDir1, tasksDir: null, overlayTasksDir: overlayDir });
    assert.deepEqual([...u1.removed].sort(), ['s1', 't1', 't2']);
    assert.deepEqual(u1.restoredBefore, ['b']);
    assert.deepEqual(state1.stages.b.dependOn, ['a']);
    assert.equal(state1.stages.b.origDependOn, undefined);
    assertState(state1);
    // 验证 sub/out.md 与顶层 out.md 均已无损归档（无覆盖）
    assert.equal(fs.readFileSync(path.join(delDir1, 'out.md'), 'utf8'), 'from sub');
    assert.equal(fs.readFileSync(path.join(delDir1, 't2', 'out.md'), 'utf8'), 'from root');

    // 2. 菱形多父 DAG：A->C, B->C, A->D；B->C 缝合 tb，A->D 缝合 t1；回滚 A 时 C 必须保持 dependOn=['a','tb'] 不脱钩
    const state2 = {
      runId: '20261228-235500-n002',
      title: 'diamond',
      startedAt: now,
      schemaVersion: 2,
      currentStage: ['a:01'],
      dirs: { projectRoot: sb.dir, runDir: sb.dir, overlayTasksDir: overlayDir },
      stages: {
        a: { status: 'running', dependOn: [], at: now },
        b: { status: 'running', dependOn: [], at: now },
        c: { status: 'pending', dependOn: ['a', 'b'], at: now },
        d: { status: 'pending', dependOn: ['a'], at: now },
      },
      atomTasks: {},
    };
    spliceStages(state2, {
      after: 'b', before: 'c',
      draftPreset: { name: 'db', stages: [{ task: 'tb', dependOn: [] }] },
      tasksDir: null, overlayTasksDir: overlayDir, now,
    });
    spliceStages(state2, {
      after: 'a', before: 'd',
      draftPreset: { name: 'da', stages: [{ task: 't1', dependOn: [] }] },
      tasksDir: null, overlayTasksDir: overlayDir, now,
    });
    const u2 = unspliceStages(state2, new Set(['a']), {
      runDir: sb.dir, delDir: path.join(sb.dir, '_del-d'), tasksDir: null, overlayTasksDir: overlayDir,
    });
    assert.deepEqual(u2.removed, ['t1']);
    assert.deepEqual(u2.restoredBefore, ['d']);
    assert.deepEqual(state2.stages.c.dependOn, ['a', 'tb'], '未卸载分支 B->C 的 tb 不得被误脱钩');
    assert.deepEqual(state2.stages.c.origDependOn, ['a', 'b']);
    assertState(state2);
    // 确认 moveToDel 二次顶层同名文件也自动递增后缀不覆盖
    const f1 = path.join(sb.dir, 'same.txt');
    const f2 = path.join(sb.dir, 'same2.txt');
    const dDel = path.join(sb.dir, 'del-uniq');
    fs.writeFileSync(f1, 'v1');
    fs.writeFileSync(f2, 'v2');
    assert.equal(moveToDel(f1, 'same.txt', dDel), true);
    assert.equal(moveToDel(f2, 'same.txt', dDel), true);
    assert.equal(fs.readFileSync(path.join(dDel, 'same.txt'), 'utf8'), 'v1');
    assert.equal(fs.readFileSync(path.join(dDel, 'same-2.txt'), 'utf8'), 'v2');
  } finally {
    cleanup(sb);
  }
});

test('P1/P2/P3 回归：--overlay-tasks-dir 联用 --config、when/tasksDir/越界软链拦截、deps/gate auto/subflow/assertState 负向与源去重', () => {
  const sb = sandbox();
  try {
    fs.mkdirSync(sb.project, { recursive: true });
    installAdoptPack(sb);

    // 1. --overlay-tasks-dir + --config 联用（P1-3）+ deps check + gate auto + 显式 --tasks-dir 密闭单源
    const extOverlay = path.join(sb.dir, 'ext-overlay');
    const wfDir = path.join(sb.dir, 'ext-wf');
    fs.mkdirSync(wfDir, { recursive: true });
    const ovTaskDir = path.join(extOverlay, 'ov-demo');
    fs.mkdirSync(path.join(ovTaskDir, 'checks'), { recursive: true });
    fs.writeFileSync(path.join(ovTaskDir, 'checks', 'ok.js'), 'process.exit(0);\n');
    fs.writeFileSync(path.join(ovTaskDir, 'prompt.md'), '# ov-demo\n');
    fs.writeFileSync(path.join(ovTaskDir, 'config.json'), JSON.stringify({
      name: 'ov-demo',
      version: '1.0.0',
      category: 'optional',
      positioning: '测试 overlay 任务',
      configurable: [{ key: 'flag', desc: '测试开关', default: false }],
      dependencies: [{ id: 'ok-dep', desc: '依赖测试', check: 'checks/ok.js', required: true }],
      phases: [{
        id: '01',
        summary: '门',
        type: 'human',
        gate: { options: [{ name: '同意', desc: '通过', action: 'next --decision 同意' }] },
      }],
    }, null, 2));
    fs.writeFileSync(path.join(wfDir, 'ov-wf.json'), JSON.stringify({
      name: 'ov-wf',
      version: '1.0.0',
      stages: [{ task: 'ov-demo', dependOn: [] }],
    }, null, 2));

    const rOv = cli([
      'run', 'start',
      '--title', 'overlay config 联用',
      '--workflows-dir', wfDir,
      '--workflow', 'ov-wf',
      '--overlay-tasks-dir', extOverlay,
      '--config', 'ov-demo.flag=true',
      '--project', sb.project,
    ], sb);
    assert.equal(rOv.status, 0, rOv.stderr);
    const ovStatePath = JSON.parse(rOv.stdout).statePath;
    assert.equal(readJson(ovStatePath).atomTasks['ov-demo'].flag, true);

    // deps check 解析 overlay 任务
    const dc = cli(['deps', 'check', '--state', ovStatePath], sb);
    assert.equal(dc.status, 0, dc.stderr);
    assert.equal(JSON.parse(dc.stdout).summary.supported, 1);

    // 显式 --tasks-dir 密闭单源通道应忽略 overlayTasksDir
    const isoTasks = path.join(sb.dir, 'iso-tasks');
    fs.mkdirSync(isoTasks, { recursive: true });
    const isoStatus = cli(['status', '--state', ovStatePath, '--tasks-dir', isoTasks], sb);
    assert.equal(isoStatus.status, 1, '显式 --tasks-dir 密闭单源不得解析 overlay 任务');

    // gate auto 解析 overlay 任务门
    const policyPath = path.join(sb.dir, 'policy.json');
    fs.writeFileSync(policyPath, JSON.stringify({ defaults: { prefer: ['同意'] } }));
    const ga = cli(['gate', 'auto', '--state', ovStatePath, '--policy', policyPath], sb);
    assert.equal(ga.status, 0, ga.stderr);
    assert.equal(JSON.parse(ga.stdout).next.completed, true);

    // 2. sources.taskSources 同源物理路径去重（P2-6）
    const sources = require('../lib/sources');
    const adoptTasksDir = path.join(sb.ddoHome, 'packs', 'adopt', 'atom-tasks');
    const prevDdoHome = process.env.DDO_HOME;
    process.env.DDO_HOME = sb.ddoHome;
    try {
      const srcList = sources.taskSources(null, adoptTasksDir);
      assert.equal(srcList.filter((s) => s.kind === 'overlay').length, 0, '指向已安装 Pack 同一物理目录的 overlay 应自动去重');
    } finally {
      if (prevDdoHome === undefined) delete process.env.DDO_HOME;
      else process.env.DDO_HOME = prevDdoHome;
    }

    // 3. adopt-analyze/validate.js 与 stage splice：tasksDir 失配、when 拦截、引用已有 stage 拦截、越界指向真实文件软链拦截
    const s = cli(['run', 'start', '--title', '边界校验', '--workflow', 'adopt', '--ephemeral', '--project', sb.project], sb);
    assert.equal(s.status, 0, s.stderr);
    const sp = JSON.parse(s.stdout).statePath;
    const rd = path.dirname(sp);
    writeAdoptAnalysis(rd);
    const dp = writeDraftPack(rd, { stages: [{ task: 'trial-probe', dependOn: [] }], includeHumanGate: false });

    // 越界指向草稿包外真实文件软链拦截
    const outsideFile = path.join(sb.dir, 'outside.txt');
    fs.writeFileSync(outsideFile, 'secret');
    fs.symlinkSync(outsideFile, path.join(dp, 'escape-link'));
    const vEsc = cli(['validate', '--state', sp, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vEsc.status, 1);
    assert.match(vEsc.stderr, /越界符号链接/);
    fs.unlinkSync(path.join(dp, 'escape-link'));

    // 草稿含 when 条件裁剪拦截（validate 与 stage splice 均拦截）
    fs.writeFileSync(path.join(dp, 'workflows', 'trial-flow.json'), JSON.stringify({
      name: 'trial-flow',
      version: '1.0.0',
      stages: [
        { task: 'trial-probe', dependOn: [] },
        { task: 'reporting', dependOn: ['trial-probe'], when: { config: 'trial-probe.strictMode', includes: true } },
      ],
    }, null, 2));
    const vWhen = cli(['validate', '--state', sp, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vWhen.status, 1);
    assert.match(vWhen.stderr, /when/);
    const spWhen = cli(['stage', 'splice', '--state', sp, '--after', 'adopt-analyze', '--before', 'adopt-promote', '--from', dp], sb);
    assert.equal(spWhen.status, 1);
    assert.match(spWhen.stderr, /when/);

    // 草稿引用主流程已有阶段（adopt-analyze）在 validate 拦截
    fs.writeFileSync(path.join(dp, 'workflows', 'trial-flow.json'), JSON.stringify({
      name: 'trial-flow',
      version: '1.0.0',
      stages: [{ task: 'adopt-analyze', dependOn: [] }],
    }, null, 2));
    const vDupStage = cli(['validate', '--state', sp, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vDupStage.status, 1);
    assert.match(vDupStage.stderr, /已有阶段重名/);

    // pack.json tasksDir 与冻结 overlayTasksDir 失配拦截
    fs.rmSync(dp, { recursive: true, force: true });
    writeDraftPack(rd, { stages: [{ task: 'trial-probe', dependOn: [] }], includeHumanGate: false });
    fs.renameSync(path.join(dp, 'atom-tasks'), path.join(dp, 'custom-tasks'));
    const mf = readJson(path.join(dp, 'pack.json'));
    mf.tasksDir = 'custom-tasks';
    fs.writeFileSync(path.join(dp, 'pack.json'), JSON.stringify(mf, null, 2));
    const vMis = cli(['validate', '--state', sp, '--task', 'adopt-analyze', '--phase', '01'], sb);
    assert.equal(vMis.status, 1);
    assert.match(vMis.stderr, /overlayTasksDir/);
    const spMis = cli(['stage', 'splice', '--state', sp, '--after', 'adopt-analyze', '--before', 'adopt-promote', '--from', dp], sb);
    assert.equal(spMis.status, 1);
    assert.match(spMis.stderr, /overlayTasksDir/);

    // 4. subflow start --workflow adopt 同步绑定 child.dirs.overlayTasksDir（P3-2）
    const pRun = cli(['run', 'start', '--title', '父流程', '--workflow', 'general', '--project', sb.project], sb);
    assert.equal(pRun.status, 0, pRun.stderr);
    const pStatePath = JSON.parse(pRun.stdout).statePath;
    const sf = cli(['subflow', 'start', '--state', pStatePath, '--at', 'requirement', '--title', '子接管', '--workflow', 'adopt'], sb);
    assert.equal(sf.status, 0, sf.stderr);
    const sfStatePath = JSON.parse(sf.stdout).statePath;
    const sfState = readJson(sfStatePath);
    assert.equal(sfState.dirs.overlayTasksDir, path.join(path.dirname(sfStatePath), 'draft-pack', 'atom-tasks'));

    // 5. assertState() 负向断言（overlayTasksDir / injectedBy / origDependOn）
    const baseSt = {
      runId: '20261228-235500-bad1',
      title: 't',
      startedAt: '2026-12-28T23:55:00.000+08:00',
      currentStage: [],
      dirs: { projectRoot: sb.project, runDir: path.join(sb.project, '.ddo', 'runs', 'feat', 'x'), overlayTasksDir: 'relative/path' },
      stages: { a: { status: 'pending', dependOn: [], at: '2026-12-28T23:55:00.000+08:00' } },
    };
    assert.throws(() => assertState(baseSt), /overlayTasksDir must be an absolute path/);
    baseSt.dirs.overlayTasksDir = path.join(sb.project, 'ok');
    baseSt.stages.a.injectedBy = 'missing-anchor';
    assert.throws(() => assertState(baseSt), /injectedBy must reference another existing stage/);
    baseSt.stages.a.injectedBy = 'a';
    assert.throws(() => assertState(baseSt), /injectedBy must reference another existing stage/);
    delete baseSt.stages.a.injectedBy;
    baseSt.stages.a.origDependOn = [''];
    assert.throws(() => assertState(baseSt), /origDependOn must be an array of non-empty strings/);
  } finally {
    cleanup(sb);
  }
});
