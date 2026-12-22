'use strict';
// 原子写与锁：所有落盘操作的公共底座（02 基线 §8）。

const fs = require('fs');
const path = require('path');

const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_MAX_RETRIES = 5;
const RENAME_RETRY_MS = 30;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 同目录临时文件 + rename，杜绝半截文件被读到；Windows 瞬态 EPERM/EBUSY/EACCES 短退避重试。 */
function atomicWrite(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
  try {
    fs.writeFileSync(tmp, data);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* 清理尽力而为 */ }
    throw e;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (RENAME_RETRY_CODES.has(e.code) && attempt < RENAME_MAX_RETRIES) {
        sleepSync(RENAME_RETRY_MS);
        continue;
      }
      try { fs.unlinkSync(tmp); } catch (_) { /* 清理尽力而为 */ }
      throw e;
    }
  }
}

const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS = 2000;
const LOCK_STALE_MS = 10000;

/**
 * 锁文件互斥（O_EXCL）。获取失败按 50ms 重试至 2s 超时；
 * 锁龄超过 10s 视为陈旧锁（持锁方已崩溃），直接打破。
 * 拿到锁后写入 PID 并立即关闭 FD（杜绝 FD 泄漏与 Windows EBUSY 残留）；
 * 返回 fn() 的结果；fn 抛错则透传，锁总被释放。
 */
function withLock(lockFile, fn) {
  const dir = path.dirname(lockFile);
  fs.mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lockFile, 'wx');
      break; // 拿到锁
    } catch (e) {
      if (e.code === 'EEXIST') {
        try {
          const age = Date.now() - fs.statSync(lockFile).mtimeMs;
          if (age > LOCK_STALE_MS) {
            fs.unlinkSync(lockFile); // 打破陈旧锁，下轮自取
            continue;
          }
        } catch (_) { /* 锁刚好消失，重试 */ }
        if (Date.now() > deadline) {
          throw new Error(`lock timeout: ${lockFile}`);
        }
        sleepSync(LOCK_RETRY_MS);
        continue;
      }
      // Windows NTFS 并发删除竞态（STATUS_DELETE_PENDING）会抛出瞬态 EPERM/EACCES/EBUSY，截止前短退避重试
      if (RENAME_RETRY_CODES.has(e.code) && Date.now() <= deadline) {
        sleepSync(LOCK_RETRY_MS);
        continue;
      }
      throw e;
    }
  }
  try {
    try {
      fs.writeSync(fd, `${process.pid}\n`);
    } finally {
      fs.closeSync(fd);
    }
    return fn();
  } finally {
    try { fs.unlinkSync(lockFile); } catch (_) { /* 已被打破则忽略 */ }
  }
}

module.exports = { atomicWrite, withLock };
