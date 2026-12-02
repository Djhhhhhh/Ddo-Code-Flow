'use strict';
// IM listener（issue #89 / plan R2 FILE-5、ALG-0/2/3）：
// 持有锁 + 轮询循环 + cursor 提交 + outbox 重试 + 信号收口 + run outbox 中继。
// 设计不变量：cursor 只在本批消息全部「处理确定」后前移；回复失败保留 pending 不丢；
// listener 事件只走 stderr 与 mailbox 文件（DEC-8，不进 .usage.jsonl）。

const path = require('path');
const mailbox = require('./mailbox');
const session = require('./session');
const { makeClient, LarkError } = require('./lark-client');

const MAX_PAGES_PER_ROUND = 5; // PD-1：单轮每 chat ≤5 页 × page_size 20
const PAGE_SIZE = 20;
const SENDING_RECLAIM_MS = 60 * 1000; // PD-4：sending 超 60s 回收 pending
const MAX_ATTEMPTS = 8; // PD-1/PD-4
const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 60 * 1000;
const FAIL_ROUNDS_LIMIT = 10; // COMPAT-2：连续失败 ≥10 轮转 failed
const MESSAGES_SIZE_LIMIT = 20 * 1024 * 1024; // COMPAT-5：膨胀防护（粗粒度字节数）

const log = (msg) => process.stderr.write(`[im-listener] ${msg}\n`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function backoffDelayMs(attempts) {
  const base = Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);
  const jitter = 1 + (Math.random() * 0.4 - 0.2); // ±20%（PD-1）
  return Math.round(base * jitter);
}

/**
 * 单 chat 拉取与处理（ALG-2）：拉取有限页 → 落盘（幂等）→ 逐条 ALG-1 → 全部定论后推 cursor。
 * 任一步失败 → 抛错，该 chat cursor 不前移（下轮重拉，幂等键去重）。
 */
async function pollChat(ctx, chatId) {
  const { dir, client } = ctx;
  const cursor = mailbox.readCursor(dir);
  const chatCursor = (cursor.chats && cursor.chats[chatId]) || null;
  // 时间窗参数为秒级、cursor 存毫秒（官方契约，OQ-5 核对）
  const startTime = chatCursor && chatCursor.lastCreateTime
    ? Math.floor(chatCursor.lastCreateTime / 1000)
    : Math.floor(Date.now() / 1000);
  if (!chatCursor) log(`chat ${chatId} 首次监听：以当前时刻为起点，不回扫历史`);

  let pageToken = null;
  let handled = 0;
  let maxCreate = chatCursor ? chatCursor.lastCreateTime : 0;
  let maxMessageId = chatCursor ? chatCursor.lastMessageId : null;

  for (let page = 0; page < MAX_PAGES_PER_ROUND; page++) {
    const result = await client.listMessages({ chatId, startTime, pageSize: PAGE_SIZE, pageToken });
    for (const m of result.items) {
      const cid = m.chatId || chatId;
      if (m.deleted) continue; // 撤回消息：不落盘不推进
      if (m.sender && m.sender.type === 'app') continue; // 应用消息（含本 bot 回复）防自环
      mailbox.appendMessage(dir, {
        chatId: cid,
        messageId: m.messageId,
        createTime: m.createTime,
        senderId: m.sender && m.sender.id,
        text: m.text,
        mentions: m.mentions,
        kind: m.msgType === 'text' ? 'text' : 'other',
      });
      const row = mailbox.listMessages(dir).find((r) => r.chatId === cid && r.messageId === m.messageId);
      if (row && row.handling !== 'received') continue; // 已定论（时间窗重叠/重复投递去重）
      // 收到确认（用户修订 2026-12-03）：@ 到机器人的消息先打「GET」表情 ack（尽力而为，失败不阻断），
      // emoji 取 config.lark.ackEmoji（缺省 Get）；未 @ 机器人的消息不打（避免刷屏）
      if (ctx.client.addReaction && session.classify({ text: m.text, mentions: m.mentions }, ctx.botName).kind !== 'none') {
        try {
          await ctx.client.addReaction(m.messageId, ctx.ackEmoji || 'Get');
        } catch (e) {
          log(`表情确认失败（不阻断处理）: ${m.messageId} ${e.message}`);
        }
      }
      const outcome = session.handleMessage({
        dir,
        projectRoot: ctx.projectRoot,
        msg: { chatId: cid, messageId: m.messageId, text: m.text, mentions: m.mentions },
        botName: ctx.botName,
        workflow: ctx.workflow,
        type: ctx.type,
        cliPath: ctx.cliPath,
      });
      if (outcome.handling === 'undetermined') {
        throw new Error(`消息处理未定论（run start 失败），cursor 暂不推进: ${m.messageId}`);
      }
      handled++;
      for (const rep of outcome.replies || []) {
        mailbox.appendOutbox(dir, {
          id: `ob-${m.messageId}`,
          chatId: cid,
          replyToMessageId: rep.replyTo || m.messageId,
          text: rep.text,
        });
      }
      if (m.createTime > maxCreate || (m.createTime === maxCreate && m.messageId !== maxMessageId)) {
        maxCreate = m.createTime;
        maxMessageId = m.messageId;
      }
      log(`消息 ${m.messageId} 处理: ${outcome.handling}`);
    }
    if (!result.hasMore || !result.pageToken) break;
    pageToken = result.pageToken;
  }

  if (maxMessageId !== null && (!chatCursor || maxMessageId !== chatCursor.lastMessageId)) {
    const next = { ...cursor, chats: { ...cursor.chats, [chatId]: { lastCreateTime: maxCreate, lastMessageId: maxMessageId } } };
    mailbox.writeCursor(dir, next); // 全部定论后才提交（ALG-2 不变量）
  }
  return handled;
}

/** run outbox 中继（MODEL-8→API-4/5）：宿主 pending 行 → listener outbox 投递（幂等 id）。 */
function relayRunOutbox(ctx) {
  const binding = mailbox.readBinding(ctx.dir);
  if (!binding || binding.status !== 'active' || !binding.statePath) return;
  const runDir = path.dirname(binding.statePath);
  for (const r of mailbox.listRunOutbox(runDir)) {
    if (!r || r.status !== 'pending' || typeof r.id !== 'string') continue;
    const created = mailbox.appendOutbox(ctx.dir, {
      id: `ro-${binding.runId}-${r.id}`,
      runId: binding.runId,
      chatId: binding.chatId,
      replyToMessageId: binding.triggerMessageId,
      text: String(r.text || ''),
    });
    if (created) log(`run outbox 行接入投递: ${r.id}（run ${binding.runId}）`);
  }
}

/** 投递回执写回 run outbox（sent/failed）。 */
function reportRunOutbox(ctx) {
  const binding = mailbox.readBinding(ctx.dir);
  if (!binding || binding.status !== 'active' || !binding.statePath) return;
  const runDir = path.dirname(binding.statePath);
  const prefix = `ro-${binding.runId}-`;
  for (const ob of mailbox.listOutbox(ctx.dir)) {
    if (!ob.id || !ob.id.startsWith(prefix)) continue;
    if (ob.status !== 'sent' && ob.status !== 'failed') continue;
    mailbox.updateRunOutbox(runDir, ob.id.slice(prefix.length), {
      status: ob.status,
      ...(ob.sentMessageId ? { sentMessageId: ob.sentMessageId } : {}),
      ...(ob.error ? { error: ob.error } : {}),
    });
  }
}

/** outbox 发送与重试（ALG-3）：sending 回收 → pending 到期抢占 → reply → sent/failed/退避。 */
async function sendOutbox(ctx) {
  const { dir, client } = ctx;
  for (const r of mailbox.listOutbox(dir)) {
    if (r.status === 'sent' || r.status === 'failed') continue;
    const now = Date.now();
    if (r.status === 'sending') {
      const since = r.sendingAt ? Date.parse(r.sendingAt) : 0;
      if (since && now - since < SENDING_RECLAIM_MS) continue;
      mailbox.updateOutbox(dir, r.id, { status: 'pending' }); // 进程中断遗留回收（AC-8）
      continue;
    }
    if (r.nextAttemptAt && Date.parse(r.nextAttemptAt) > now) continue; // 退避未到期
    if (!r.replyToMessageId) {
      mailbox.updateOutbox(dir, r.id, { status: 'failed', error: '缺少 replyToMessageId，无法回复', failedAt: mailbox.nowIso() });
      continue;
    }
    const attempts = (r.attempts || 0) + 1;
    mailbox.updateOutbox(dir, r.id, { status: 'sending', sendingAt: mailbox.nowIso(), attempts });
    try {
      const remoteId = await client.reply(r.replyToMessageId, r.text);
      mailbox.updateOutbox(dir, r.id, { status: 'sent', sentMessageId: remoteId || undefined, sentAt: mailbox.nowIso() });
      log(`outbox ${r.id} 已送达（远端 ${remoteId || '?'}）`);
    } catch (e) {
      if (e instanceof LarkError && !e.retryable) {
        mailbox.updateOutbox(dir, r.id, { status: 'failed', error: e.message, failedAt: mailbox.nowIso() });
        log(`outbox ${r.id} 不可重试失败: ${e.message}`);
      } else if (attempts >= MAX_ATTEMPTS) {
        mailbox.updateOutbox(dir, r.id, { status: 'failed', error: e.message, failedAt: mailbox.nowIso() });
        log(`outbox ${r.id} 重试超限转 failed（行保留）`);
      } else {
        mailbox.updateOutbox(dir, r.id, {
          status: 'pending',
          attempts,
          nextAttemptAt: new Date(now + backoffDelayMs(attempts)).toISOString(),
          error: e.message,
        });
        log(`outbox ${r.id} 退避重试（第 ${attempts} 次）: ${e.message}`);
      }
    }
  }
}

/** 单轮（ALG-0 步骤 2）：binding 体检 → 膨胀检查 → 逐 chat 拉取处理 → run outbox 中继与回执 → 发送。 */
async function round(ctx, chatIds) {
  session.reconcileBinding(ctx.dir);
  const total = mailbox.listMessages(ctx.dir).reduce((n, r) => n + JSON.stringify(r).length + 1, 0);
  if (total > MESSAGES_SIZE_LIMIT) {
    throw new Error(`messages.jsonl 约 ${(total / 1024 / 1024).toFixed(1)}MB 超过 20MB 阈值（COMPAT-5）——请人工归档后重启（不自动删记录）`);
  }
  let handled = 0;
  for (const chatId of chatIds) {
    handled += await pollChat(ctx, chatId);
  }
  relayRunOutbox(ctx);
  reportRunOutbox(ctx);
  await sendOutbox(ctx);
  return handled;
}

/** 启动入口（ALG-0）。once=true → 返回 Promise<summary>（预检后退出）；常驻 → 返回 startup 并自管生命周期。 */
function start(opts) {
  const { projectRoot, workflow, type, chatIds, intervalMs, once, cliPath, botName, appId, appSecret } = opts;
  const dir = mailbox.ensureMailbox(mailbox.mailboxDir(projectRoot));
  if (once) return runOnce({ ...opts, dir });

  const lock = mailbox.acquireListenerLock(dir);
  if (!lock.ok) {
    throw new Error(`listener 已在运行（pid ${lock.heldBy ?? '?'}，锁龄 ${Math.round(lock.lockAgeMs / 1000)}s）——同项目至多一个 listener（AC-5）`);
  }
  const client = opts.client || makeClient({ appId, appSecret, log }); // opts.client：测试注入点
  const ctx = { dir, client, projectRoot, workflow, type, cliPath, botName, ackEmoji: opts.ackEmoji };
  mailbox.writeListenerStatus(dir, {
    status: 'polling',
    projectRoot: path.resolve(projectRoot),
    workflow,
    type,
    chatIds,
    intervalMs,
    pid: process.pid,
    startedAt: mailbox.nowIso(),
  }, { reset: true }); // 常驻启动重置整文件——不沿用上次 --once 的 once/stoppedAt 残留

  let stopping = false;
  let failRounds = 0;
  const shutdown = (sig) => {
    if (stopping) return;
    stopping = true;
    log(`收到 ${sig}，收口中（完成当前步骤后退出）`);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  (async () => {
    while (!stopping) {
      try {
        await round(ctx, chatIds);
        failRounds = 0;
      } catch (e) {
        failRounds++;
        log(`第 ${failRounds} 轮失败: ${e.message}`);
        if (failRounds >= FAIL_ROUNDS_LIMIT) {
          mailbox.writeListenerStatus(dir, { status: 'failed', error: e.message });
          log(`连续失败 ${failRounds} 轮，转 failed 停止自动轮询（本地记录保留）`);
          lock.release();
          process.exitCode = 1;
          return;
        }
        await sleep(backoffDelayMs(failRounds));
      }
      const deadline = Date.now() + intervalMs;
      while (!stopping && Date.now() < deadline) await sleep(Math.min(250, deadline - Date.now())); // 可中断等待
    }
    mailbox.writeListenerStatus(dir, { status: 'stopping', stoppedAt: mailbox.nowIso() });
    lock.release();
    log('已收口（listener.json=stopping，锁已释放）');
  })().catch((e) => {
    process.stderr.write(`[im-listener] 致命错误: ${e.stack || e.message}\n`);
    try { mailbox.writeListenerStatus(dir, { status: 'failed', error: e.message }); } catch (_) { /* 尽力而为 */ }
    try { lock.release(); } catch (_) { /* 尽力而为 */ }
    process.exitCode = 1;
  });

  return { pid: process.pid, projectRoot: path.resolve(projectRoot), mailboxDir: dir, status: 'polling', chatIds, intervalMs, workflow, type };
}

/** --once 模式：token 预检 + 单轮处理后返回 summary（不常驻、finally 释放锁）。 */
async function runOnce(opts) {
  const { dir, projectRoot, chatIds, workflow, type, cliPath, botName, appId, appSecret } = opts;
  const lock = mailbox.acquireListenerLock(dir);
  if (!lock.ok) {
    throw new Error(`listener 已在运行（pid ${lock.heldBy ?? '?'}）——预检与常驻实例互斥`);
  }
  try {
    const client = opts.client || makeClient({ appId, appSecret, log }); // opts.client：测试注入点
    const ctx = { dir, client, projectRoot, workflow, type, cliPath, botName, ackEmoji: opts.ackEmoji };
    mailbox.writeListenerStatus(dir, { status: 'polling', once: true, pid: process.pid, startedAt: mailbox.nowIso(), chatIds });
    await client.getToken(); // 预检 1：token（VA-1）
    let handled = 0;
    for (const chatId of chatIds) {
      handled += await pollChat(ctx, chatId); // 预检 2：真实拉取与处理
    }
    relayRunOutbox(ctx);
    reportRunOutbox(ctx);
    await sendOutbox(ctx);
    mailbox.writeListenerStatus(dir, { status: 'stopping', once: true, stoppedAt: mailbox.nowIso() });
    return { pid: process.pid, projectRoot: path.resolve(projectRoot), mailboxDir: dir, status: 'completed', chats: chatIds.length, handled };
  } finally {
    lock.release();
  }
}

module.exports = { start, pollChat, sendOutbox, relayRunOutbox, reportRunOutbox, round };
