'use strict';
// tools/tests/zip.test.js — 纯 Node zip 写入器测试（#51 DEC-1 / VA-1）。
//
// 结构断言（签名/EOCD/中心目录/method）用纯 JS 直读 Buffer；产物可解性与内容
// 一致性借系统 unzip 交叉验证（仅测试环境依赖，运行时零依赖）。
// 隔离约定同前：mkdtemp 沙箱 + finally 递归删除。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readZipEntries, hasExternalUnzip } = require('./_helpers');

const { buildZip, zipDir, crc32 } = require(path.join(__dirname, '..', 'lib', 'zip.js'));

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-zip-test-'));
  return { dir };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

function eocdOf(zip) {
  return zip.subarray(zip.length - 22);
}

test('crc32：已知向量（"123456789" → 0xCBF43926）', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('buildZip：EOCD/中心目录结构、UTF-8 条目名、空文件条目', () => {
  const zip = buildZip([
    { name: 'a.md', data: Buffer.from('# hello\n'.repeat(100), 'utf8') },
    { name: '规格.md', data: Buffer.from('中文内容'.repeat(50), 'utf8') },
    { name: 'sub/empty.txt', data: Buffer.alloc(0) },
  ]);
  const eocd = eocdOf(zip);
  assert.equal(eocd.readUInt32LE(0), 0x06054b50, 'EOCD 签名');
  assert.equal(eocd.readUInt16LE(8), 3, '本盘条目数');
  assert.equal(eocd.readUInt16LE(10), 3, '总条目数');
  const cdOffset = eocd.readUInt32LE(16);
  const cdSize = eocd.readUInt32LE(12);
  assert.equal(zip.readUInt32LE(cdOffset), 0x02014b50, '中心目录首签名');
  assert.equal(cdOffset + cdSize, zip.length - 22, '中心目录紧贴 EOCD');
  assert.ok(zip.subarray(cdOffset, cdOffset + cdSize).includes(Buffer.from('规格.md', 'utf8')), 'UTF-8 名入中心目录');
});

test('buildZip：确定性（乱序传入同字节）与不可压内容降级 store', () => {
  const entries = [
    { name: 'r.bin', data: crypto.randomBytes(4096) }, // 随机内容 deflate 无收益 → method 0
    { name: 't.txt', data: Buffer.from('aaaa'.repeat(1000), 'utf8') }, // 高重复 → method 8
  ];
  const z1 = buildZip(entries);
  const z2 = buildZip([...entries].reverse());
  assert.ok(z1.equals(z2), '同输入（乱序传入）应产出逐字节一致的 zip');

  const eocd = eocdOf(z1);
  const cdOffset = eocd.readUInt32LE(16);
  // 字典序：r.bin < t.txt，第一条中心目录记录属于 r.bin（method 偏移 +10）
  assert.equal(z1.readUInt16LE(cdOffset + 10), 0, '随机内容应降级 store');
  // 第二条 = 首条 46 字节头 + 名长 5 → t.txt 的 method
  const second = cdOffset + 46 + 'r.bin'.length;
  assert.equal(z1.readUInt16LE(second + 10), 8, '高重复文本应走 deflate');
});

test('zipDir：目录打包（含点开头与嵌套 _del/）→ 纯 Node CRC32 逐字节校验（并可选 unzip 交叉验证）', () => {
  const sb = sandbox();
  try {
    const dir = path.join(sb.dir, 'run');
    fs.mkdirSync(path.join(dir, '_del', 'rollback-1'), { recursive: true });
    const stateBuf = Buffer.from(`${JSON.stringify({ runId: 'x', currentStage: ['spec:02'] }, null, 2)}\n`);
    fs.writeFileSync(path.join(dir, '.state.json'), stateBuf);
    fs.writeFileSync(path.join(dir, 'spec.md'), '# spec\n中文内容');
    fs.writeFileSync(path.join(dir, '_del', 'rollback-1', 'spec.md'), '旧 spec');
    const zipFile = path.join(sb.dir, 'out.zip');
    fs.writeFileSync(zipFile, zipDir(dir));

    const expected = [
      ['.state.json', stateBuf],
      ['spec.md', Buffer.from('# spec\n中文内容')],
      ['_del/rollback-1/spec.md', Buffer.from('旧 spec')],
    ];
    const entries = readZipEntries(zipFile);
    assert.equal(entries.size, expected.length);
    for (const [rel, expect] of expected) {
      assert.ok(entries.has(rel), `缺少条目: ${rel}`);
      assert.ok(Buffer.compare(entries.get(rel).data, expect) === 0, `${rel} 内容应逐字节一致`);
    }

    if (hasExternalUnzip()) {
      const t = spawnSync('unzip', ['-t', zipFile], { encoding: 'utf8' });
      assert.equal(t.status, 0, `${t.stdout}\n${t.stderr}`); // 完整性校验（CRC 全通过）
      for (const [rel, expect] of expected) {
        const p = spawnSync('unzip', ['-p', zipFile, rel], { maxBuffer: 10 * 1024 * 1024 });
        assert.equal(p.status, 0, `${rel}: ${p.stderr}`);
        assert.ok(Buffer.compare(p.stdout, expect) === 0, `${rel} unzip 交叉验证内容一致`);
      }
    }
  } finally {
    cleanup(sb);
  }
});

test('zipDir：压缩收益——高重复文本产物明显小于原目录', () => {
  const sb = sandbox();
  try {
    const dir = path.join(sb.dir, 'run');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# spec\n'.repeat(2000));
    fs.writeFileSync(path.join(dir, 'plan.md'), '# plan\n'.repeat(2000));
    const raw = 2 * '# spec\n'.repeat(2000).length;
    const zipped = zipDir(dir).length;
    assert.ok(zipped < raw / 2, `压缩率异常: ${zipped}/${raw}`);
  } finally {
    cleanup(sb);
  }
});

test('plugins/core/zipReader：零依赖纯 Node 读取 Store(0)/Deflate(8)/UTF-8/完整性校验/防 zip-bomb 与插件全链路集成', () => {
  const zipReader = require(path.join(__dirname, '..', '..', 'plugins', 'core', 'zipReader.js'));
  const { loadStateFromZip } = require(path.join(__dirname, '..', '..', 'plugins', 'core', 'runDiscovery.js'));
  const { collectArtifacts, collectStateFiles } = require(path.join(__dirname, '..', '..', 'plugins', 'core', 'artifactView.js'));
  const { buildSearchIndex } = require(path.join(__dirname, '..', '..', 'plugins', 'core', 'historySearch.js'));
  const sb = sandbox();
  try {
    const stateObj = {
      runId: '20261222-120000-abcd',
      title: '纯 Node ZIP 读取验证',
      startedAt: '2026-12-22T12:00:00.000+08:00',
      dirs: { projectRoot: sb.dir, runDir: path.join(sb.dir, 'run') },
      currentStage: [],
      stages: { spec: { status: 'done', dependOn: [], at: '2026-12-22T12:00:00.000+08:00' } },
      artifacts: {
        spec: [{ phase: '01', recordedAt: '2026-12-22T12:00:00.000+08:00', trigger: 'next', files: [{ path: '中文/规格.md', bytes: 1, sha256: '0'.repeat(64) }] }],
      },
    };
    const randomBin = crypto.randomBytes(256); // 不可压 → method 0 (Store)
    const bigText = '# 规格说明\n中文内容测试\n'.repeat(120); // 高重复 → method 8 (Deflate)
    const usageLine = '{"seq":1,"at":"2026-12-22T12:00:00.000+08:00","event":"decision","stage":"spec","option":"同意","note":"ZIP_SEARCH_MARKER"}\n';
    const zipBuf = buildZip([
      { name: '.state.json', data: Buffer.from(JSON.stringify(stateObj, null, 2), 'utf8') },
      { name: 'store.bin', data: randomBin },
      { name: '中文/规格.md', data: Buffer.from(bigText, 'utf8') },
      { name: '.usage.jsonl', data: Buffer.from(usageLine, 'utf8') },
    ]);
    const zipFile = path.join(sb.dir, 'archive.zip');
    fs.writeFileSync(zipFile, zipBuf);

    // 1. listZipEntries 与 Store/Deflate/UTF-8 解码
    const list = zipReader.listZipEntries(zipFile);
    assert.equal(list.size, 4);
    assert.equal(list.get('store.bin').method, 0);
    assert.equal(list.get('中文/规格.md').method, 8);
    assert.ok(zipReader.readZipEntryBuffer(zipFile, 'store.bin').equals(randomBin));
    assert.equal(zipReader.readZipEntryText(zipFile, '中文/规格.md'), bigText);
    assert.equal(zipReader.readZipEntryText(zipFile, 'not-exists.md'), null);

    // 2. EOCD 带尾部 comment 兼容
    const comment = Buffer.from('ddo-archive-comment', 'utf8');
    const withComment = Buffer.concat([zipBuf, comment]);
    withComment.writeUInt16LE(comment.length, zipBuf.length - 2);
    const commentZip = path.join(sb.dir, 'comment.zip');
    fs.writeFileSync(commentZip, withComment);
    assert.equal(zipReader.readZipEntryText(commentZip, '中文/规格.md'), bigText);

    // 3. maxBytes 预检保护 + 伪造小 uncompressedSize 触发 inflateRawSync maxOutputLength 拦截（防 zip bomb）
    assert.equal(zipReader.readZipEntryText(zipFile, '中文/规格.md', { maxBytes: 16 }), null);
    const forgedBomb = Buffer.from(zipBuf);
    const eocdOff = zipReader.findEocdOffset(forgedBomb);
    const cdOff = forgedBomb.readUInt32LE(eocdOff + 16);
    const cdEnd = cdOff + forgedBomb.readUInt32LE(eocdOff + 12);
    for (let p = cdOff; p < cdEnd;) {
      const nLen = forgedBomb.readUInt16LE(p + 28);
      const eLen = forgedBomb.readUInt16LE(p + 30);
      const cLen = forgedBomb.readUInt16LE(p + 32);
      const name = forgedBomb.subarray(p + 46, p + 46 + nLen).toString('utf8');
      if (name === '中文/规格.md') {
        forgedBomb.writeUInt32LE(10, p + 24); // 伪造 CD uncompressedSize = 10 绕过头预检
      }
      p += 46 + nLen + eLen + cLen;
    }
    const bombZip = path.join(sb.dir, 'bomb.zip');
    fs.writeFileSync(bombZip, forgedBomb);
    assert.equal(zipReader.readZipEntryText(bombZip, '中文/规格.md', { maxBytes: 64 }), null);

    // 4. CRC32 损坏、加密条目（flags & 0x0001）、截断 CD 与非法文件全部优雅降级
    const badCrcBuf = Buffer.from(zipBuf);
    badCrcBuf.writeUInt32LE(0xdeadbeef, cdOff + 16); // 破坏首条目 CD CRC32
    const badCrcZip = path.join(sb.dir, 'bad-crc.zip');
    fs.writeFileSync(badCrcZip, badCrcBuf);
    assert.equal(zipReader.readZipEntryText(badCrcZip, '.state.json'), null);

    const encBuf = Buffer.from(zipBuf);
    encBuf.writeUInt16LE(encBuf.readUInt16LE(cdOff + 8) | 0x0001, cdOff + 8); // 标记加密
    const encZip = path.join(sb.dir, 'enc.zip');
    fs.writeFileSync(encZip, encBuf);
    assert.equal(zipReader.readZipEntryText(encZip, '.state.json'), null);

    const truncCdBuf = Buffer.from(zipBuf);
    truncCdBuf.writeUInt16LE(99, eocdOff + 10); // 声明 99 条但实际仅 4 条（截断 CD）
    const truncCdZip = path.join(sb.dir, 'trunc-cd.zip');
    fs.writeFileSync(truncCdZip, truncCdBuf);
    assert.equal(zipReader.listZipEntries(truncCdZip).size, 0);

    const badZip = path.join(sb.dir, 'corrupt.zip');
    fs.writeFileSync(badZip, Buffer.from('not-a-zip-file'));
    assert.equal(zipReader.listZipEntries(badZip).size, 0);
    assert.equal(zipReader.readZipEntryText(badZip, '.state.json'), null);
    assert.equal(zipReader.readZipEntryText(path.join(sb.dir, 'missing.zip'), '.state.json'), null);

    // 5. 插件核心全链路集成：runDiscovery + artifactView + historySearch
    const loadedState = loadStateFromZip(zipFile);
    assert.ok(loadedState);
    assert.equal(loadedState.runId, stateObj.runId);
    assert.equal(loadStateFromZip(badZip), null);

    const artifacts = collectArtifacts(loadedState, { archiveOnly: true, archiveZip: zipFile });
    const specArt = artifacts.find((a) => a.rel === '中文/规格.md');
    assert.ok(specArt, '应登记归档内的 UTF-8 产物');
    assert.equal(specArt.content, bigText);
    const stateFiles = collectStateFiles(loadedState, { archiveOnly: true, archiveZip: zipFile });
    const logArt = stateFiles.find((a) => a.rel === '.usage.jsonl');
    assert.ok(logArt && logArt.content && logArt.content.includes('ZIP_SEARCH_MARKER'));

    const ddoHome = path.join(sb.dir, 'ddo-home');
    const histDir = path.join(ddoHome, 'history');
    fs.mkdirSync(histDir, { recursive: true });
    fs.writeFileSync(path.join(ddoHome, 'index.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(histDir, `${stateObj.runId}.zip`), zipBuf);
    fs.writeFileSync(path.join(histDir, 'runs.jsonl'), `${JSON.stringify({
      runId: stateObj.runId,
      title: stateObj.title,
      startedAt: stateObj.startedAt,
      endedAt: '2026-12-22T12:10:00.000+08:00',
      finalStatus: 'done',
      statePath: path.join(sb.dir, 'run', '.state.json'),
    })}\n`, 'utf8');
    const searchIdx = buildSearchIndex({ indexPath: path.join(ddoHome, 'index.json'), projectRoots: [] });
    assert.ok(
      searchIdx.records.some((r) => r.runId === stateObj.runId && r.kind === 'usage' && r.event && String(r.event.note).includes('ZIP_SEARCH_MARKER')),
      'historySearch 应能通过纯 Node zipReader 索引归档内的 .usage.jsonl 决策事件',
    );
  } finally {
    cleanup(sb);
  }
});
