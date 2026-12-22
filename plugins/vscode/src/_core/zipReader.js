// AUTO-GENERATED FROM plugins/core - DO NOT EDIT
'use strict';
/**
 * zipReader.js —— 零依赖纯 Node.js ZIP 只读解析器（基于 node:zlib inflateRawSync）。
 * 契约：严格只读、零磁盘解压、零外部 unzip 二进制依赖，原生兼容 Windows / macOS / Linux。
 * 支持标准 ZIP EOCD + Central Directory、Store (method 0)、Deflate (method 8)、UTF-8 文件名、
 * 加密条目拒绝、长度一致性与 IEEE CRC32 完整性校验。
 */

const fs = require('node:fs');
const zlib = require('node:zlib');

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_ZIP_FILE_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 1024 * 1024;

// IEEE 802.3 CRC32（多项式 0xEDB88320，与 tools/lib/zip.js 同源算法）
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function normalizeEntryName(name) {
  return String(name || '').replace(/\\/g, '/');
}

function findEocdOffset(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return -1;
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLen === buf.length) return i;
  }
  return -1;
}

function parseCentralDirectory(buf) {
  const entries = new Map();
  const eocd = findEocdOffset(buf);
  if (eocd < 0) return entries;

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > eocd) return entries;

  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdEnd) return new Map();
    if (buf.readUInt32LE(cursor) !== CD_SIG) return new Map();
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const entryCrc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const nextCursor = nameStart + nameLen + extraLen + commentLen;
    if (nextCursor > cdEnd) return new Map();

    const name = normalizeEntryName(buf.subarray(nameStart, nameStart + nameLen).toString('utf8'));
    entries.set(name, {
      name,
      flags,
      method,
      crc32: entryCrc,
      compressedSize,
      size: uncompressedSize,
      localHeaderOffset,
      isDirectory: name.endsWith('/'),
    });
    cursor = nextCursor;
  }
  return entries;
}

function readZipBufferSafe(zipPath) {
  try {
    const st = fs.statSync(zipPath);
    if (!st.isFile() || st.size < 22 || st.size > MAX_ZIP_FILE_BYTES) return null;
    return fs.readFileSync(zipPath);
  } catch {
    return null;
  }
}

function extractEntryFromBuffer(buf, entry, maxBytes) {
  if (!entry || entry.isDirectory) return null;
  if (entry.flags & 0x0001) return null; // 拒绝加密条目
  if (entry.size > maxBytes) return null;
  const lfh = entry.localHeaderOffset;
  if (lfh < 0 || lfh + 30 > buf.length) return null;
  if (buf.readUInt32LE(lfh) !== LFH_SIG) return null;

  const lfhNameLen = buf.readUInt16LE(lfh + 26);
  const lfhExtraLen = buf.readUInt16LE(lfh + 28);
  const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart < 0 || dataEnd > buf.length || dataEnd < dataStart) return null;

  const payload = buf.subarray(dataStart, dataEnd);
  let out = null;
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.size || payload.length > maxBytes) return null;
    out = Buffer.from(payload);
  } else if (entry.method === 8) {
    try {
      out = zlib.inflateRawSync(payload, { maxOutputLength: maxBytes });
    } catch {
      return null;
    }
  } else {
    return null;
  }
  if (!out || out.length !== entry.size || out.length > maxBytes) return null;
  if (crc32(out) !== entry.crc32) return null;
  return out;
}

/** 列出 zip 内全部条目（Map<name, entryMeta>）；失败或截断归档优雅降级返回空 Map。 */
function listZipEntries(zipPath) {
  const buf = readZipBufferSafe(zipPath);
  if (!buf) return new Map();
  return parseCentralDirectory(buf);
}

/** 读取 zip 内指定条目为 Buffer（支持 Store 0 / Deflate 8 / maxBytes 限额 / CRC32 校验）；失败返回 null。 */
function readZipEntryBuffer(zipPath, entryName, opts) {
  const maxBytes = (opts && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0)
    ? opts.maxBytes
    : DEFAULT_MAX_ENTRY_BYTES;
  const buf = readZipBufferSafe(zipPath);
  if (!buf) return null;
  const entries = parseCentralDirectory(buf);
  const target = normalizeEntryName(entryName);
  const entry = entries.get(target);
  if (!entry) return null;
  return extractEntryFromBuffer(buf, entry, maxBytes);
}

/** 读取 zip 内指定条目为 UTF-8 文本；失败或超限返回 null。 */
function readZipEntryText(zipPath, entryName, opts) {
  const raw = readZipEntryBuffer(zipPath, entryName, opts);
  return raw === null ? null : raw.toString('utf8');
}

module.exports = {
  listZipEntries,
  readZipEntryBuffer,
  readZipEntryText,
  parseCentralDirectory,
  findEocdOffset,
  crc32,
};
