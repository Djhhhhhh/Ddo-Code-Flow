'use strict';
// ~/.ddo/history/runs.jsonl（02 基线 §6）：一行一个已结束 run，仅追加。
// 采用同目录文件锁（.runs.jsonl.lock）+ 末字节换行探测 + fs.appendFileSync 安全追加，并发零丢行。

const fs = require('fs');
const path = require('path');
const { ddoHome } = require('./index-registry');
const { atomicWrite, withLock } = require('./fsutil');
const { zipDir } = require('./zip');

function historyPath(home = ddoHome()) {
  return path.join(home, 'history', 'runs.jsonl');
}

function historyLockPath(home = ddoHome()) {
  return path.join(home, 'history', '.runs.jsonl.lock');
}

/** 仅读取文件末尾 1 字节判断是否需要补前置换行（O(1) 内存，防半行粘连）。 */
function needsLeadingNewline(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (st.size === 0) return false;
    const buf = Buffer.alloc(1);
    fs.readSync(fd, buf, 0, 1, st.size - 1);
    return buf[0] !== 0x0a;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** 追加一行（文件锁互斥 + appendFileSync 追加写，并发零丢行）。 */
function append(record, home = ddoHome()) {
  const file = historyPath(home);
  withLock(historyLockPath(home), () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const prefix = needsLeadingNewline(file) ? '\n' : '';
    fs.appendFileSync(file, `${prefix}${JSON.stringify(record)}\n`, 'utf8');
  });
}

/**
 * runDir 整目录 zip 归档（#51 BQ-1-A）：落 ~/.ddo/history/<runId>.zip，取代旧 state 目录副本
 * （.state.json 以 zip 内条目形式保留）。幂等覆盖（atomicWrite 原子落盘），源目录零改动。
 */
function archiveRunZip(runId, runDir, home = ddoHome()) {
  const dest = path.join(home, 'history', `${runId}.zip`);
  atomicWrite(dest, zipDir(runDir));
  return dest;
}

module.exports = { append, archiveRunZip };
