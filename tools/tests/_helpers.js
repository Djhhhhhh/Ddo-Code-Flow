'use strict';
// tools/tests/_helpers.js — 跨平台测试共享辅助函数（纯 Node 内建模块，零第三方依赖）。

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { crc32 } = require(path.join(__dirname, '..', 'lib', 'zip.js'));

/** 转义正则元字符，避免 Windows 反斜杠路径拼入 RegExp 报错或误匹配。 */
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 统一 CRLF → LF，防止 Windows 检出或 core.autocrlf 导致多行断言失败。 */
function normalizeNewlines(str) {
  return String(str).replace(/\r\n/g, '\n');
}

/**
 * 纯 Node.js ZIP 解析与完整性校验（Central Directory + Local File Header + CRC32）。
 * 支持 store (method 0) 与 deflate (method 8)；校验不通过立即抛错。
 * 返回 Map<entryName, { data: Buffer, method: number, crc32: number, size: number }>。
 */
function readZipEntries(zipInput) {
  const buf = Buffer.isBuffer(zipInput) ? zipInput : fs.readFileSync(zipInput);
  if (buf.length < 22) throw new Error('Invalid ZIP: buffer too short for EOCD');

  // 从末尾向前查找 EOCD 签名 0x06054b50（允许 ZIP 末尾注释，最长 65535 字节）
  const minPos = Math.max(0, buf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let p = buf.length - 22; p >= minPos; p--) {
    if (buf.readUInt32LE(p) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(p + 20);
      if (p + 22 + commentLen === buf.length) {
        eocdOffset = p;
        break;
      }
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP: EOCD signature not found');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) throw new Error('Invalid ZIP: central directory out of bounds');

  const entries = new Map();
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdOffset + cdSize) throw new Error(`Invalid ZIP: truncated CD header at entry ${i}`);
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error(`Invalid ZIP: bad CD signature at entry ${i}`);

    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP: bad local file header for "${name}"`);
    }
    const lfNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfNameLen + lfExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`Unsupported ZIP compression method ${method} for "${name}"`);

    if (data.length !== uncompSize) {
      throw new Error(`ZIP size mismatch for "${name}": expected ${uncompSize}, got ${data.length}`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC32 mismatch for "${name}": expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}`);
    }
    entries.set(name, { data, method, crc32: actualCrc, size: uncompSize });
  }
  return entries;
}

/** 探测本机是否存在可用的外部 unzip 二进制（仅用于可选交叉验证，不可用时返回 false）。 */
function hasExternalUnzip() {
  const r = spawnSync('unzip', ['-v'], { encoding: 'utf8' });
  return !r.error && r.status === 0;
}

module.exports = { escapeRegExp, normalizeNewlines, readZipEntries, hasExternalUnzip };
