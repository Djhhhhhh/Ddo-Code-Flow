'use strict';
// IM mailbox（issue #89 / plan R2 FILE-3、MODEL-1～9、DEC-5/6/9）：
// 配置加载（DDO_HOME/im/config.json，只读）、项目级 mailbox 路径与 JSONL CRUD、持有锁。
// 全部落盘走 fsutil.atomicWrite；JSONL 读改写沿用 journal 先例（读全文→变更→原子写回）。

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { ddoHome } = require('../index-registry');
const { atomicWrite } = require('../fsutil');

const VERSION = 1;

/** 本地时间 ISO 8601（对齐 cli.js nowIso 语义，便于人工扫读）。 */
function nowIso() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n, l = 2) => String(Math.abs(n)).padStart(l, '0');
  const [hh, mm] = [Math.floor(Math.abs(off) / 60), Math.abs(off) % 60];
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(hh)}:${pad(mm)}`;
}

// ---------------------------------------------------------------- 配置（DEC-5/DEC-9）

function imRoot() {
  return path.join(ddoHome(), 'im');
}

function imConfigPath() {
  return path.join(imRoot(), 'config.json');
}

function configTemplate() {
  return JSON.stringify({
    version: 1,
    projectWhitelist: ['~/work_area'],
    lark: {
      appId: '<cli_xxx>',
      appSecret: '<app secret>',
      botName: 'ddo-bot',
      ackEmoji: 'Get',
      chatIds: ['oc_xxx'],
      defaults: { workflow: 'basic', type: 'feat', intervalMs: 5000 },
    },
  }, null, 2);
}

const DEFAULT_WHITELIST = ['~/work_area'];

const expandHome = (p) => (String(p).startsWith('~/') ? path.join(os.homedir(), String(p).slice(2)) : String(p));

/**
 * 路径白名单（R3 用户修订）：--project 必须位于白名单目录内（自身或子目录）；
 * 白名单取 config.projectWhitelist，缺省 ['~/work_area']。不在白名单 → 抛错（fail-fast）。
 */
function assertProjectAllowed(projectRoot, cfg) {
  const list = Array.isArray(cfg && cfg.projectWhitelist) && cfg.projectWhitelist.length
    ? cfg.projectWhitelist
    : DEFAULT_WHITELIST;
  const target = path.resolve(projectRoot);
  const allowed = list.some((entry) => {
    const base = path.resolve(expandHome(entry));
    return target === base || target.startsWith(base + path.sep);
  });
  if (!allowed) {
    throw new Error(`项目根不在 IM 路径白名单内: ${target}（白名单: ${list.join('、')}——在 <DDO_HOME>/im/config.json 的 projectWhitelist 中调整）`);
  }
  return true;
}

/**
 * 加载 IM 配置（只读单点）。缺失/JSON 非法/lark 凭证为空 → 抛错（启动 fail-fast），
 * 错误信息自带文件路径与字段模板，且不打印任何 secret 取值（AC-6）。
 */
function loadImConfig() {
  const file = imConfigPath();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new Error(`IM 配置缺失: ${file}——按以下模板创建（建议 chmod 600，凭证只放本文件）:\n${configTemplate()}`);
    }
    throw e;
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (e) {
    throw new Error(`IM 配置不是合法 JSON: ${file}（${e.message}）——按以下模板修正:\n${configTemplate()}`);
  }
  const lark = cfg && cfg.lark;
  if (!lark || typeof lark.appId !== 'string' || !lark.appId || typeof lark.appSecret !== 'string' || !lark.appSecret) {
    throw new Error(`IM 配置缺少 lark.appId / lark.appSecret（非空字符串）: ${file}——按以下模板修正:\n${configTemplate()}`);
  }
  return cfg;
}

// ---------------------------------------------------------------- 项目 mailbox 路径（PD-2）

/** project-key = sha256(项目绝对路径) 前 16 hex（PD-2）。 */
function projectKey(projectRoot) {
  return crypto.createHash('sha256').update(path.resolve(projectRoot)).digest('hex').slice(0, 16);
}

function mailboxDir(projectRoot) {
  return path.join(imRoot(), 'lark', projectKey(projectRoot));
}

function listenerLockPath(dir) { return path.join(dir, 'listener.lock'); }
function listenerJsonPath(dir) { return path.join(dir, 'listener.json'); }
function cursorPath(dir) { return path.join(dir, 'cursor.json'); }
function messagesPath(dir) { return path.join(dir, 'messages.jsonl'); }
function bindingPath(dir) { return path.join(dir, 'binding.json'); }
function outboxPath(dir) { return path.join(dir, 'outbox.jsonl'); }
function runImDir(runDir) { return path.join(runDir, 'im'); }
function runInboxPath(runDir) { return path.join(runImDir(runDir), 'inbox.jsonl'); }
function runOutboxPath(runDir) { return path.join(runImDir(runDir), 'outbox.jsonl'); }

// ---------------------------------------------------------------- 通用 JSON / JSONL 底座

/** 损坏/版本不符的 JSON 文件：改名带时间戳 .bak（保留原始证据）后返回 null 由调用方重建。 */
function readVersionedJson(file) {
  let v;
  try {
    v = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return undefined; // 首次创建
    backup(file);
    return null; // 损坏 → 已备份，重建
  }
  if (!v || v.version !== VERSION) {
    if (fs.existsSync(file)) backup(file);
    return null;
  }
  return v;
}

function backup(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    fs.renameSync(file, `${file}.${stamp}.bak`);
    process.stderr.write(`[im-mailbox] 文件异常已备份重建: ${file} → ${file}.${stamp}.bak\n`);
  } catch (_) { /* 备份尽力而为 */ }
}

function writeJson(file, obj) {
  atomicWrite(file, `${JSON.stringify(obj, null, 2)}\n`);
}

/** JSONL 读全文为对象数组；破行跳过（半截崩溃产物容错，journal 先例）。 */
function readJsonl(file) {
  let prev = '';
  try {
    prev = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { rows: [] };
  }
  const rows = [];
  for (const line of prev.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t));
    } catch { /* 破行跳过 */ }
  }
  return { rows };
}

/** JSONL 原子写回（整文件替换，杜绝半行）。 */
function writeJsonl(file, rows) {
  atomicWrite(file, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

// ---------------------------------------------------------------- mailbox 初始化

/** 首次绑定/启动时确保 mailbox 结构存在（version=1）；损坏文件已由 readVersionedJson 备份。 */
function ensureMailbox(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (readVersionedJson(listenerJsonPath(dir)) == null) {
    writeJson(listenerJsonPath(dir), { version: VERSION, status: 'starting', updatedAt: nowIso() });
  }
  if (readVersionedJson(cursorPath(dir)) == null) {
    writeJson(cursorPath(dir), { version: VERSION, chats: {} });
  }
  for (const f of [messagesPath(dir), outboxPath(dir)]) {
    if (!fs.existsSync(f)) writeJsonl(f, []);
  }
  return dir;
}

// ---------------------------------------------------------------- listener.json / 持有锁（DEC-6）

const LOCK_STALE_MS = 90 * 1000;
const LOCK_HEARTBEAT_MS = 30 * 1000;

/**
 * 取持有锁：O_EXCL；已存在且锁龄 < 90s → {ok:false, heldBy}（第二进程 exit 1，AC-5）；
 * 锁龄 ≥ 90s（持锁方崩溃）→ 打破重取。返回句柄（heartbeat/release）。
 */
function acquireListenerLock(dir) {
  const file = listenerLockPath(dir);
  fs.mkdirSync(dir, { recursive: true });
  for (;;) {
    try {
      fs.writeFileSync(file, `${JSON.stringify({ pid: process.pid, startedAt: nowIso() })}\n`, { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = Infinity;
      try {
        age = Date.now() - fs.statSync(file).mtimeMs;
      } catch (_) { /* 锁刚好消失，重试 */ }
      if (age >= LOCK_STALE_MS) {
        try { fs.unlinkSync(file); } catch (_) { /* 已被打破 */ }
        continue;
      }
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* 内容损坏按陈旧处理 */ }
      return { ok: false, heldBy: holder && holder.pid, lockAgeMs: age, file };
    }
  }
  const heartbeat = () => {
    try { fs.utimesSync(file, new Date(), new Date()); } catch (_) { /* 心跳尽力而为 */ }
  };
  heartbeat();
  const timer = setInterval(heartbeat, LOCK_HEARTBEAT_MS);
  timer.unref();
  return {
    ok: true,
    file,
    release: () => {
      clearInterval(timer);
      try { fs.unlinkSync(file); } catch (_) { /* 已被打破则忽略 */ }
    },
  };
}

function writeListenerStatus(dir, patch, { reset = false } = {}) {
  const file = listenerJsonPath(dir);
  const cur = reset ? { version: VERSION } : (readVersionedJson(file) || { version: VERSION });
  writeJson(file, { ...cur, version: VERSION, ...patch, updatedAt: nowIso() });
}

// ---------------------------------------------------------------- cursor（MODEL-3）

function readCursor(dir) {
  return readVersionedJson(cursorPath(dir)) || { version: VERSION, chats: {} };
}

function writeCursor(dir, cursor) {
  writeJson(cursorPath(dir), { ...cursor, version: VERSION });
}

// ---------------------------------------------------------------- messages（MODEL-4）

/** 追加原始消息（幂等：chatId+messageId 已存在返回 false）。 */
function appendMessage(dir, msg) {
  const file = messagesPath(dir);
  const { rows } = readJsonl(file);
  if (rows.some((r) => r.chatId === msg.chatId && r.messageId === msg.messageId)) return false;
  rows.push({
    version: VERSION,
    receivedAt: nowIso(),
    chatId: msg.chatId,
    messageId: msg.messageId,
    createTime: msg.createTime,
    senderId: msg.senderId,
    text: msg.text,
    mentions: msg.mentions,
    kind: msg.kind || 'text',
    handling: 'received',
  });
  writeJsonl(file, rows);
  return true;
}

function listMessages(dir) {
  return readJsonl(messagesPath(dir)).rows;
}

/** 更新 handling（received → ignored|triggered|recovered → replied|pending-reply）。 */
function updateMessageHandling(dir, chatId, messageId, handling) {
  const file = messagesPath(dir);
  const { rows } = readJsonl(file);
  for (const r of rows) {
    if (r.chatId === chatId && r.messageId === messageId) {
      r.handling = handling;
      break;
    }
  }
  writeJsonl(file, rows);
}

// ---------------------------------------------------------------- binding（MODEL-5）

function readBinding(dir) {
  const b = readVersionedJson(bindingPath(dir));
  return b && b.status ? b : null;
}

function writeBinding(dir, binding) {
  writeJson(bindingPath(dir), { version: VERSION, ...binding, updatedAt: nowIso() });
}

// ---------------------------------------------------------------- listener outbox（MODEL-6 / ALG-3）

function listOutbox(dir) {
  return readJsonl(outboxPath(dir)).rows;
}

function appendOutbox(dir, entry) {
  const file = outboxPath(dir);
  const { rows } = readJsonl(file);
  if (rows.some((r) => r.id === entry.id)) return false; // id 本地幂等键
  rows.push({
    attempts: 0,
    status: 'pending',
    createdAt: nowIso(),
    ...entry,
  });
  writeJsonl(file, rows);
  return true;
}

/** 按 id 原子更新 outbox 行（合并 patch）。 */
function updateOutbox(dir, id, patch) {
  const file = outboxPath(dir);
  const { rows } = readJsonl(file);
  for (const r of rows) {
    if (r.id === id) {
      Object.assign(r, patch);
      break;
    }
  }
  writeJsonl(file, rows);
}

// ---------------------------------------------------------------- run 级 inbox/outbox（MODEL-7/8）

/** run inbox 追加（id=messageId 入队幂等）。 */
function appendRunInbox(runDir, entry) {
  const file = runInboxPath(runDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { rows } = readJsonl(file);
  if (rows.some((r) => r.id === entry.id)) return false;
  rows.push({ receivedAt: nowIso(), source: 'lark', ...entry });
  writeJsonl(file, rows);
  return true;
}

function listRunOutbox(runDir) {
  return readJsonl(runOutboxPath(runDir)).rows;
}

/** run outbox 行状态回写（sent/failed，宿主与 listener 共用行契约）。 */
function updateRunOutbox(runDir, id, patch) {
  const file = runOutboxPath(runDir);
  const { rows } = readJsonl(file);
  for (const r of rows) {
    if (r.id === id) {
      Object.assign(r, patch);
      break;
    }
  }
  writeJsonl(file, rows);
}

module.exports = {
  VERSION,
  nowIso,
  imRoot,
  imConfigPath,
  loadImConfig,
  configTemplate,
  assertProjectAllowed,
  projectKey,
  mailboxDir,
  ensureMailbox,
  acquireListenerLock,
  writeListenerStatus,
  readCursor,
  writeCursor,
  appendMessage,
  listMessages,
  updateMessageHandling,
  readBinding,
  writeBinding,
  listOutbox,
  appendOutbox,
  updateOutbox,
  appendRunInbox,
  listRunOutbox,
  updateRunOutbox,
  runInboxPath,
  runOutboxPath,
};
