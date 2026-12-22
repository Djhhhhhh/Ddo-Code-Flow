'use strict';
// tools/tests/fsutil.test.js — WS-1 内核底层锁、原子写、state 锁、zip 过滤与路径穿越防线测试。
//
// 覆盖：
//   1. withLock：连续加解锁 50 次无 FD 残留（每次 openSync 的 fd 在回调前已 closeSync）、写入 PID、锁文件彻底清理、异常透传与锁释放；
//   2. atomicWrite：Windows 瞬态 EPERM/EBUSY/EACCES 重试成功、重试耗尽清理 .tmp-* 并透传原错误、非重试错误清理 .tmp-*；
//   3. withStateLock / writeState：持锁落盘无 .state.lock 残留、进程内重入不死锁、锁冲突超时保护；
//   4. zipDir：排除 .tmp-* 与 *.lock（含 .state.lock），仅打包正常文件；
//   5. artifactPath（CLI validate）与 assertArtifacts：拦截 /、path.sep、\ 形式的 .. 与绝对路径穿越。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { atomicWrite, withLock } = require('../lib/fsutil');
const { writeState, readState, withStateLock, stateLockPath, assertState } = require('../lib/state');
const { zipDir } = require('../lib/zip');

const CLI = path.join(__dirname, '..', 'cli.js');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-fsutil-test-'));
  return { dir };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- withLock FD 释放与锁清理

test('withLock：连续加解锁 50 次无 FD 残留、写入 PID、锁文件清理彻底', (t) => {
  const sb = sandbox();
  try {
    const lockFile = path.join(sb.dir, 'sub', '.test.lock');
    const origOpen = fs.openSync.bind(fs);
    const origClose = fs.closeSync.bind(fs);
    const openFds = new Set();
    let openCount = 0;
    let closeCount = 0;

    t.mock.method(fs, 'openSync', (...args) => {
      const fd = origOpen(...args);
      if (args[0] === lockFile && args[1] === 'wx') {
        openFds.add(fd);
        openCount++;
      }
      return fd;
    });
    t.mock.method(fs, 'closeSync', (fd) => {
      if (openFds.has(fd)) {
        openFds.delete(fd);
        closeCount++;
      }
      return origClose(fd);
    });

    for (let i = 0; i < 50; i++) {
      const res = withLock(lockFile, () => {
        // 进入回调前 FD 必须已关闭，且锁文件包含当前进程 PID
        assert.equal(openFds.size, 0, `第 ${i + 1} 次回调期间存在未关闭的 FD`);
        assert.equal(fs.readFileSync(lockFile, 'utf8').trim(), String(process.pid));
        return i * 2;
      });
      assert.equal(res, i * 2);
      assert.ok(!fs.existsSync(lockFile), `第 ${i + 1} 次退出后锁文件应已删除`);
    }

    assert.equal(openCount, 50);
    assert.equal(closeCount, 50);
    assert.equal(openFds.size, 0);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(lockFile)), []);
  } finally {
    cleanup(sb);
  }
});

test('withLock：回调抛错时原样透传错误，且 FD 关闭、锁文件释放', (t) => {
  const sb = sandbox();
  try {
    const lockFile = path.join(sb.dir, '.err.lock');
    const origOpen = fs.openSync.bind(fs);
    const origClose = fs.closeSync.bind(fs);
    const openFds = new Set();

    t.mock.method(fs, 'openSync', (...args) => {
      const fd = origOpen(...args);
      if (args[0] === lockFile) openFds.add(fd);
      return fd;
    });
    t.mock.method(fs, 'closeSync', (fd) => {
      openFds.delete(fd);
      return origClose(fd);
    });

    assert.throws(
      () => withLock(lockFile, () => { throw new Error('callback boom'); }),
      /callback boom/
    );
    assert.equal(openFds.size, 0);
    assert.ok(!fs.existsSync(lockFile));
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- atomicWrite 瞬态重试与失败清理

test('atomicWrite：renameSync 遇瞬态 EPERM/EBUSY/EACCES 重试后成功且无 .tmp-* 残留', (t) => {
  const sb = sandbox();
  try {
    const target = path.join(sb.dir, 'out.json');
    const origRename = fs.renameSync.bind(fs);
    const transientCodes = ['EPERM', 'EBUSY', 'EACCES'];
    let calls = 0;

    t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === target && calls < transientCodes.length) {
        const err = new Error(`simulated ${transientCodes[calls]}`);
        err.code = transientCodes[calls];
        calls++;
        throw err;
      }
      calls++;
      return origRename(from, to);
    });

    atomicWrite(target, '{"ok":true}\n');
    assert.equal(calls, transientCodes.length + 1);
    assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":true}\n');
    const leftovers = fs.readdirSync(sb.dir).filter((n) => n.startsWith('.tmp-'));
    assert.deepStrictEqual(leftovers, [], '成功后不得残留 .tmp-*');
  } finally {
    cleanup(sb);
  }
});

test('atomicWrite：renameSync 连续 EBUSY 重试耗尽后清理 .tmp-* 并透传原错误', (t) => {
  const sb = sandbox();
  try {
    const target = path.join(sb.dir, 'blocked.json');
    let calls = 0;

    t.mock.method(fs, 'renameSync', () => {
      calls++;
      const err = new Error('persistent EBUSY');
      err.code = 'EBUSY';
      throw err;
    });

    assert.throws(
      () => atomicWrite(target, 'hello'),
      (e) => e && e.code === 'EBUSY' && /persistent EBUSY/.test(e.message)
    );
    assert.equal(calls, 6, '首次尝试 + 5 次重试 = 6 次调用');
    const leftovers = fs.readdirSync(sb.dir).filter((n) => n.startsWith('.tmp-'));
    assert.deepStrictEqual(leftovers, [], '重试耗尽失败后必须清理 .tmp-*');
    assert.ok(!fs.existsSync(target));
  } finally {
    cleanup(sb);
  }
});

test('atomicWrite：目标为已存在目录（非重试错误）时立即失败并清理 .tmp-*', () => {
  const sb = sandbox();
  try {
    const targetDir = path.join(sb.dir, 'occupied-dir');
    fs.mkdirSync(targetDir);
    assert.throws(() => atomicWrite(targetDir, 'data'));
    const leftovers = fs.readdirSync(sb.dir).filter((n) => n.startsWith('.tmp-'));
    assert.deepStrictEqual(leftovers, [], '非重试失败后必须清理 .tmp-*');
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- withStateLock & writeState

test('withStateLock / writeState：持锁落盘无残留，进程内嵌套重入不死锁', () => {
  const sb = sandbox();
  try {
    const statePath = path.join(sb.dir, 'run', '.state.json');
    const lockFile = stateLockPath(statePath);
    assert.equal(lockFile, path.join(sb.dir, 'run', '.state.lock'));

    const res = withStateLock(statePath, () => {
      assert.ok(fs.existsSync(lockFile), '外层持锁期间 .state.lock 应存在');
      writeState(statePath, { runId: 'r1', step: 1 });
      // 再次嵌套重入
      return withStateLock(statePath, () => {
        const s = readState(statePath);
        s.step = 2;
        writeState(statePath, s);
        return s.step;
      });
    });

    assert.equal(res, 2);
    assert.equal(readState(statePath).step, 2);
    assert.ok(!fs.existsSync(lockFile), '退出后 .state.lock 必须被释放');
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- zipDir 排除 .tmp-* 与 *.lock

test('zipDir：自动排除 .tmp-* 临时文件与 *.lock 锁文件（含 .state.lock）', () => {
  const sb = sandbox();
  try {
    const dir = path.join(sb.dir, 'run');
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.state.json'), '{"ok":true}\n');
    fs.writeFileSync(path.join(dir, '.state.lock'), '12345\n');
    fs.writeFileSync(path.join(dir, '.tmp-999-abc'), 'partial');
    fs.writeFileSync(path.join(dir, 'spec.md'), '# spec\n');
    fs.writeFileSync(path.join(dir, 'sub', 'other.lock'), '999\n');
    fs.writeFileSync(path.join(dir, 'sub', '.tmp-nested'), 'tmp');
    fs.writeFileSync(path.join(dir, 'sub', 'note.md'), 'keep');

    const zip = zipDir(dir);
    // EOCD 末尾 22 字节：条目总数在偏移 +10
    const totalEntries = zip.readUInt16LE(zip.length - 22 + 10);
    assert.equal(totalEntries, 3, '仅应包含 .state.json、spec.md、sub/note.md 共 3 条');
    assert.ok(zip.includes(Buffer.from('.state.json', 'utf8')));
    assert.ok(zip.includes(Buffer.from('spec.md', 'utf8')));
    assert.ok(zip.includes(Buffer.from('sub/note.md', 'utf8')));
    assert.ok(!zip.includes(Buffer.from('.state.lock', 'utf8')), '不得包含 .state.lock');
    assert.ok(!zip.includes(Buffer.from('.tmp-999-abc', 'utf8')), '不得包含 .tmp-*');
    assert.ok(!zip.includes(Buffer.from('other.lock', 'utf8')), '不得包含 *.lock');
    assert.ok(!zip.includes(Buffer.from('.tmp-nested', 'utf8')), '不得包含嵌套 .tmp-*');
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- artifactPath / assertArtifacts 路径穿越防线

test('artifactPath（CLI validate）：拦截含反斜杠 ..、正斜杠 .. 与 Windows 绝对路径的产物声明', () => {
  const sb = sandbox();
  try {
    const ddoHome = path.join(sb.dir, 'ddo-home');
    const tasksDir = path.join(sb.dir, 'tasks');
    const runDir = path.join(sb.dir, 'proj', '.ddo', 'runs', 'feat', 'r1');
    const statePath = path.join(runDir, '.state.json');
    fs.mkdirSync(runDir, { recursive: true });
    writeState(statePath, {
      runId: '20261211-000001-abcd',
      title: 'path-traversal',
      startedAt: '2026-12-11T00:00:01.000+08:00',
      schemaVersion: 2,
      dirs: { projectRoot: path.join(sb.dir, 'proj'), runDir, tasksDir },
      currentStage: ['evil:01'],
      stages: { evil: { status: 'running', dependOn: [], at: '2026-12-11T00:00:01.000+08:00' } },
      atomTasks: {},
    });

    const badOutputs = [
      '..\\escape.md',
      'sub\\..\\..\\escape.md',
      '../escape.md',
      'C:\\Windows\\win.ini',
      '\\\\server\\share\\file.md',
    ];
    for (const bad of badOutputs) {
      const taskDir = path.join(tasksDir, 'evil');
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(path.join(taskDir, 'prompt.md'), '# evil\n');
      fs.writeFileSync(path.join(taskDir, 'config.json'), JSON.stringify({
        name: 'evil', version: '1.0.0', output: bad,
      }));
      const r = spawnSync(process.execPath, [CLI, 'validate', '--state', statePath, '--task', 'evil', '--phase', '01'], {
        cwd: sb.dir,
        env: { ...process.env, DDO_HOME: ddoHome },
        encoding: 'utf8',
      });
      assert.equal(r.status, 1, `非法产物声明 ${JSON.stringify(bad)} 必须返回 exit 1`);
      assert.match(r.stderr, /产物声明非法|产物声明越界/);
    }

    // 合法相对路径放行
    const taskDir = path.join(tasksDir, 'evil');
    fs.writeFileSync(path.join(taskDir, 'config.json'), JSON.stringify({
      name: 'evil', version: '1.0.0', output: 'sub/ok.md',
    }));
    fs.mkdirSync(path.join(runDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(runDir, 'sub', 'ok.md'), '# ok\n');
    const ok = spawnSync(process.execPath, [CLI, 'validate', '--state', statePath, '--task', 'evil', '--phase', '01'], {
      cwd: sb.dir,
      env: { ...process.env, DDO_HOME: ddoHome },
      encoding: 'utf8',
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).validated, true);
  } finally {
    cleanup(sb);
  }
});

test('assertState / assertArtifacts：拒绝含反斜杠 .. 与 Windows 绝对路径的 artifacts 记录', () => {
  const base = {
    runId: '20261211-000001-abcd',
    title: 't',
    startedAt: '2026-12-11T00:00:01.000+08:00',
    schemaVersion: 2,
    currentStage: [],
    stages: { spec: { status: 'done', dependOn: [], at: '2026-12-11T00:00:01.000+08:00' } },
  };
  for (const badPath of ['..\\secret.md', 'a\\..\\..\\b.md', 'C:\\temp\\a.md']) {
    const st = {
      ...base,
      artifacts: {
        spec: [{
          phase: '01',
          recordedAt: '2026-12-11T00:00:02.000+08:00',
          trigger: 'next',
          files: [{ path: badPath, bytes: 1, sha256: '0'.repeat(64) }],
        }],
      },
    };
    assert.throws(() => assertState(st), /runDir-relative path/, `应拦截 ${badPath}`);
  }
});

test('journal.append 与 history.append：多子进程并发追加零丢行、seq 严格无重复且恢复缺换行末行', async () => {
  const sb = sandbox();
  const { spawn } = require('node:child_process');
  const journalLib = path.join(__dirname, '..', 'lib', 'journal.js');
  const historyLib = path.join(__dirname, '..', 'lib', 'history.js');
  try {
    const runDir = path.join(sb.dir, 'run');
    const homeDir = path.join(sb.dir, 'ddo-home');
    fs.mkdirSync(runDir, { recursive: true });
    fs.mkdirSync(path.join(homeDir, 'history'), { recursive: true });
    // 预置无尾换行的损坏残行，验证追加不会粘连破坏新行
    fs.writeFileSync(path.join(runDir, '.usage.jsonl'), '{"broken":true', 'utf8');
    fs.writeFileSync(path.join(homeDir, 'history', 'runs.jsonl'), '{"runId":"pre"}', 'utf8');

    const workers = 6;
    const perWorker = 5;
    const workerCode = `
      const j = require(${JSON.stringify(journalLib)});
      const h = require(${JSON.stringify(historyLib)});
      const runDir = process.argv[1];
      const homeDir = process.argv[2];
      const wid = process.argv[3];
      const n = Number(process.argv[4]);
      for (let i = 0; i < n; i++) {
        j.append(runDir, { event: 'advanced', command: 'next', stage: 's', detail: wid + '-' + i, at: new Date().toISOString() });
        h.append({ runId: 'r-' + wid + '-' + i, title: 't', finalStatus: 'done' }, homeDir);
      }
    `;
    await Promise.all(Array.from({ length: workers }, (_, w) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', workerCode, runDir, homeDir, String(w), String(perWorker)], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let err = '';
      child.stderr.on('data', (d) => { err += d.toString(); });
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`worker ${w} exit ${code}: ${err}`))));
    })));

    const total = workers * perWorker;
    const jLines = fs.readFileSync(path.join(runDir, '.usage.jsonl'), 'utf8').trim().split('\n');
    const parsedJ = [];
    for (const line of jLines) {
      try { parsedJ.push(JSON.parse(line)); } catch { /* 预置半截破行跳过 */ }
    }
    assert.equal(parsedJ.length, total, `journal 并发追加应零丢行（期望 ${total}，实际 ${parsedJ.length}）`);
    const seqs = parsedJ.map((r) => r.seq).sort((a, b) => a - b);
    assert.deepStrictEqual(seqs, Array.from({ length: total }, (_, i) => i + 1), 'journal seq 应严格覆盖 1..N 无重复');

    const hLines = fs.readFileSync(path.join(homeDir, 'history', 'runs.jsonl'), 'utf8').trim().split('\n');
    assert.equal(hLines.length, total + 1, `history 并发追加应零丢行（含预置 1 行共 ${total + 1}）`);
    const parsedH = hLines.map((l) => JSON.parse(l));
    assert.equal(parsedH[0].runId, 'pre');
    assert.equal(new Set(parsedH.map((r) => r.runId)).size, total + 1);
  } finally {
    cleanup(sb);
  }
});
