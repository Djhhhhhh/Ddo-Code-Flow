'use strict';
// tools/tests/doctor-gc.test.js — WS-7 验收测试：
// 1. 发行包白名单（package.json files + build-skill-bundle.js）不含 eval/、plugins/、docs/index.html、tools/tests/；
// 2. doctor 只读环境诊断在干净与异常沙箱返回准确 JSON 且零写入；
// 3. gc 默认 --dry-run 零写入，--apply 精准清理僵尸索引与过期残留且绝不误删活跃 run。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');
const BUNDLE_SCRIPT = path.join(ROOT, 'tools', 'scripts', 'build-skill-bundle.js');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-doctor-gc-'));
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

test('Skill 发行包白名单：build-skill-bundle.js --dry-run 排除 eval/、plugins/、docs/index.html、tools/tests/', () => {
  const r = spawnSync(process.execPath, [BUNDLE_SCRIPT, '--dry-run'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.dryRun, true);
  assert.ok(out.files.includes('package.json'), '应包含根 package.json 供 engineVersion 读取');
  assert.ok(out.files.includes('SKILL.md'), '应包含 SKILL.md');
  assert.ok(out.files.includes('tools/cli.js'), '应包含 tools/cli.js');
  assert.ok(out.files.some((f) => f.startsWith('tools/commands/')), '应包含 tools/commands/');
  assert.ok(out.files.some((f) => f.startsWith('tools/lib/')), '应包含 tools/lib/');
  assert.ok(out.files.some((f) => f.startsWith('workflows/')), '应包含 workflows/');
  assert.ok(out.files.some((f) => f.startsWith('atom-tasks/')), '应包含 atom-tasks/');

  for (const forbidden of ['eval/', 'plugins/', 'docs/index.html', 'tools/tests/', 'packs/']) {
    assert.ok(
      !out.files.some((f) => f === forbidden || f.startsWith(forbidden)),
      `发行清单不应包含 ${forbidden}`,
    );
  }
  assert.ok(out.totalBytes < 600 * 1024, `未压缩发行体积应保持轻量（当前 ${out.totalKB} KB）`);

  // 验证实际输出目录模式与 P2-3：bundle 内 sources.engineVersion() === 根 package.json version
  const rootVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-bundle-out-'));
  try {
    const b = spawnSync(process.execPath, [BUNDLE_SCRIPT, '--out', tmpOut], { encoding: 'utf8' });
    assert.equal(b.status, 0, b.stderr);
    assert.ok(fs.existsSync(path.join(tmpOut, 'package.json')));
    assert.ok(fs.existsSync(path.join(tmpOut, 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(tmpOut, 'tools', 'cli.js')));
    assert.equal(fs.existsSync(path.join(tmpOut, 'eval')), false);
    assert.equal(fs.existsSync(path.join(tmpOut, 'plugins')), false);
    assert.equal(fs.existsSync(path.join(tmpOut, 'tools', 'tests')), false);
    assert.equal(fs.existsSync(path.join(tmpOut, 'packs')), false);
    const bundledSources = require(path.join(tmpOut, 'tools', 'lib', 'sources.js'));
    assert.equal(bundledSources.engineVersion(), rootVersion, 'bundle 内 engineVersion 必须等于根 package.json 版本');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('doctor：干净沙箱与异常沙箱返回准确 JSON 且严格只读零写入', () => {
  const sb = sandbox();
  try {
    // 1. 干净沙箱（ddoHome 尚无 index.json）
    const r1 = cli(['doctor', '--project', sb.project], sb);
    assert.equal(r1.status, 0, r1.stderr);
    const d1 = JSON.parse(r1.stdout);
    assert.equal(d1.ok, true);
    assert.equal(d1.node.ok, true);
    assert.equal(d1.ddoHome.writable, true);
    assert.equal(d1.index.staleRuns, 0);
    assert.equal(d1.sources.ok, true);
    assert.equal(fs.existsSync(path.join(sb.ddoHome, 'index.json')), false, 'doctor 不得创建 index.json');

    // 2. 异常沙箱：注入僵尸 index 条目 + 同名 workflow 冲突 + 工作区 .ddo 文件
    fs.writeFileSync(path.join(sb.ddoHome, 'index.json'), JSON.stringify({
      'ghost-run-1': { statePath: path.join(sb.dir, 'nonexistent', '.state.json'), startedAt: '2026-01-01T00:00:00+08:00' },
    }));
    fs.mkdirSync(path.join(sb.ddoHome, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(sb.ddoHome, 'workflows', 'basic.json'), JSON.stringify({ name: 'basic', version: '1.0.0', stages: [] }));
    fs.mkdirSync(path.join(sb.project, '.ddo', 'runs'), { recursive: true });
    fs.writeFileSync(path.join(sb.project, '.ddo', 'runs', 'sample.txt'), 'hello-ddo');

    const r2 = cli(['doctor', '--project', sb.project], sb);
    assert.equal(r2.status, 0, r2.stderr);
    const d2 = JSON.parse(r2.stdout);
    assert.equal(d2.ok, false);
    assert.equal(d2.index.staleRuns, 1);
    assert.deepEqual(d2.index.staleRunIds, ['ghost-run-1']);
    assert.equal(d2.sources.ok, false);
    assert.equal(d2.sources.conflicts.length, 1);
    assert.equal(d2.workspaceDdo.exists, true);
    assert.equal(d2.workspaceDdo.files, 1);
    assert.ok(d2.issues.some((i) => i.includes('同名冲突')));
    assert.ok(d2.warnings.some((w) => w.includes('僵尸指针')));
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('gc：默认 --dry-run 零写入，--apply 精准清理僵尸索引与过期残留且绝不误删活跃 run', () => {
  const sb = sandbox();
  try {
    // 1. 创建一个活跃 run（正常模式）+ 一个活跃临时 run
    const sActive = cli(['run', 'start', '--title', '活跃运行', '--workflow', 'basic', '--project', sb.project, '--dir-name', 'active-run'], sb);
    assert.equal(sActive.status, 0, sActive.stderr);
    const activeRun = JSON.parse(sActive.stdout);
    const activeDel = path.join(path.dirname(activeRun.statePath), '_del', 'rollback-1');
    fs.mkdirSync(activeDel, { recursive: true });
    fs.writeFileSync(path.join(activeDel, 'old.md'), 'keep me because run is active');

    const sEph = cli(['run', 'start', '--title', '活跃临时运行', '--workflow', 'basic', '--project', sb.project, '--ephemeral'], sb);
    assert.equal(sEph.status, 0, sEph.stderr);
    const activeEph = JSON.parse(sEph.stdout);

    // 2. 创建一个已收口 run，含 _del/ 过期残留与 .tmp-* 残留
    const sClosed = cli(['run', 'start', '--title', '已收口运行', '--workflow', 'basic', '--project', sb.project, '--dir-name', 'closed-run'], sb);
    assert.equal(sClosed.status, 0, sClosed.stderr);
    const closedRun = JSON.parse(sClosed.stdout);
    assert.equal(cli(['run', 'finish', '--state', closedRun.statePath, '--status', 'done', '--no-archive'], sb).status, 0);
    const closedDir = path.dirname(closedRun.statePath);
    const closedDel = path.join(closedDir, '_del', 'rollback-1');
    fs.mkdirSync(closedDel, { recursive: true });
    fs.writeFileSync(path.join(closedDel, 'stale-spec.md'), 'old spec content');
    const staleTmpFile = path.join(closedDir, '.tmp-leftover-123');
    fs.writeFileSync(staleTmpFile, 'tmp leftover');

    // 3. 在 ~/.ddo/tmp/ 放置一个未在 index 中且已收口的过期临时目录
    const deadTmpDir = path.join(sb.ddoHome, 'tmp', 'feat', 'dead-tmp-run');
    fs.mkdirSync(deadTmpDir, { recursive: true });
    fs.writeFileSync(path.join(deadTmpDir, '.state.json'), JSON.stringify({ runId: 'dead-tmp-run', currentStage: [] }));

    // 4. 在 index.json 注入一个失效指针
    const idxPath = path.join(sb.ddoHome, 'index.json');
    const idxBefore = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    idxBefore['stale-ptr-99'] = { statePath: path.join(sb.dir, 'missing', '.state.json'), startedAt: '2026-01-01T00:00:00+08:00' };
    fs.writeFileSync(idxPath, JSON.stringify(idxBefore, null, 2));
    const idxRawBefore = fs.readFileSync(idxPath, 'utf8');

    // 5. 默认 --dry-run（--older-than-days 0 匹配全部过期项，但零写入）
    const dry = cli(['gc', '--project', sb.project, '--older-than-days', '0'], sb);
    assert.equal(dry.status, 0, dry.stderr);
    const dryOut = JSON.parse(dry.stdout);
    assert.equal(dryOut.mode, 'dry-run');
    assert.deepEqual(dryOut.staleIndex.runIds, ['stale-ptr-99']);
    assert.equal(dryOut.staleIndex.removed, 0);
    assert.ok(dryOut.candidates.some((c) => c.kind === 'closed-run-del'));
    assert.ok(dryOut.candidates.some((c) => c.kind === 'stale-tmp-file'));
    assert.ok(dryOut.candidates.some((c) => c.kind === 'expired-tmp-run'));
    assert.ok(dryOut.skipped.some((s) => s.reason === 'active-run' && s.runId === activeRun.runId));
    assert.ok(dryOut.skipped.some((s) => s.reason === 'active-run' && s.runId === activeEph.runId));
    // 验证零写入
    assert.equal(fs.readFileSync(idxPath, 'utf8'), idxRawBefore);
    assert.ok(fs.existsSync(closedDel));
    assert.ok(fs.existsSync(staleTmpFile));
    assert.ok(fs.existsSync(deadTmpDir));

    // 6. 执行 --apply
    const app = cli(['gc', '--apply', '--project', sb.project, '--older-than-days', '0'], sb);
    assert.equal(app.status, 0, app.stderr);
    const appOut = JSON.parse(app.stdout);
    assert.equal(appOut.mode, 'apply');
    assert.equal(appOut.staleIndex.removed, 1);
    assert.ok(appOut.reclaimed.files >= 3);
    assert.ok(appOut.reclaimed.bytes > 0);

    // 验证清理结果与活跃保护
    const idxAfter = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    assert.equal('stale-ptr-99' in idxAfter, false, '失效指针应已移除');
    assert.equal(activeRun.runId in idxAfter, true, '活跃正常 run 索引必须保留');
    assert.equal(activeEph.runId in idxAfter, true, '活跃临时 run 索引必须保留');
    assert.equal(fs.existsSync(path.join(closedDir, '_del')), false, '已收口 run 的过期 _del 应被清理');
    assert.equal(fs.existsSync(staleTmpFile), false, '残留 .tmp-* 应被清理');
    assert.equal(fs.existsSync(closedRun.statePath), true, '已收口 run 的 .state.json 必须保留');
    assert.equal(fs.existsSync(deadTmpDir), false, '过期死临时目录应被清理');
    assert.equal(fs.existsSync(activeDel), true, '活跃 run 的 _del 绝不可误删');
    assert.equal(fs.existsSync(activeEph.statePath), true, '活跃临时 run 绝不可误删');

    // 7. --dry-run 与 --apply 互斥 → exit 2
    const bad = cli(['gc', '--dry-run', '--apply'], sb);
    assert.equal(bad.status, 2);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('P2-4 回归：symlink 任务冲突检出 + 损坏 state 与僵尸指针口径拆分 + gc.scanTmpRuns 保护 activeIndexDirs', () => {
  const sb = sandbox();
  try {
    // 1. symlink 任务目录同名冲突（链接一个真实内置同名任务 spec 到 ~/.ddo/atom-tasks/spec）
    const extTask = path.join(sb.dir, 'external-spec');
    fs.mkdirSync(extTask, { recursive: true });
    fs.writeFileSync(path.join(extTask, 'config.json'), JSON.stringify({ name: 'spec', version: '1.0.0' }));
    fs.writeFileSync(path.join(extTask, 'prompt.md'), '# ext\n');
    fs.mkdirSync(path.join(sb.ddoHome, 'atom-tasks'), { recursive: true });
    fs.symlinkSync(extTask, path.join(sb.ddoHome, 'atom-tasks', 'spec'), process.platform === 'win32' ? 'junction' : 'dir');

    // 2. index.json 同时包含 1 条物理缺失（staleRuns）与 1 条文件存在但损坏（corruptedRuns）
    const corruptDir = path.join(sb.ddoHome, 'tmp', 'feat', 'dir-corrupt-active');
    fs.mkdirSync(corruptDir, { recursive: true });
    const corruptStatePath = path.join(corruptDir, '.state.json');
    fs.writeFileSync(corruptStatePath, '{corrupted-json');
    fs.writeFileSync(path.join(sb.ddoHome, 'index.json'), JSON.stringify({
      'missing-ptr': { statePath: path.join(sb.dir, 'gone', '.state.json'), startedAt: '2026-01-01T00:00:00+08:00' },
      'corrupt-ptr': { statePath: corruptStatePath, startedAt: '2026-01-01T00:00:00+08:00' },
    }, null, 2));

    const doc = cli(['doctor', '--project', sb.project], sb);
    assert.equal(doc.status, 0, doc.stderr);
    const d = JSON.parse(doc.stdout);
    // symlink 任务冲突必须被检出
    assert.equal(d.sources.ok, false);
    assert.ok(d.sources.conflicts.some((c) => c.type === 'atom-task' && c.name === 'spec'));
    // staleRuns 与 corruptedRuns 严格拆分
    assert.deepEqual(d.index.staleRunIds, ['missing-ptr']);
    assert.deepEqual(d.index.corruptedRunIds, ['corrupt-ptr']);
    assert.ok(d.warnings.some((w) => w.includes('损坏状态文件') && w.includes('corrupt-ptr')));

    // 3. gc --apply：只清理 missing-ptr，而 corruptDir 因处于 activeIndexDirs（即使目录名 != runId 且 state 不可解析）绝不被误删
    const g = cli(['gc', '--apply', '--project', sb.project, '--older-than-days', '0'], sb);
    assert.equal(g.status, 0, g.stderr);
    const gOut = JSON.parse(g.stdout);
    assert.deepEqual(gOut.staleIndex.runIds, ['missing-ptr']);
    assert.equal(fs.existsSync(corruptDir), true, 'activeIndexDirs 指向的目录绝不可被 scanTmpRuns 误删');
    assert.ok(gOut.skipped.some((s) => s.path === corruptDir && s.reason === 'active-run'));
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});
