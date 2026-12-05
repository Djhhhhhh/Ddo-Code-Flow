'use strict';
// Lark REST client（issue #89 / plan R2 FILE-2、API-5~8、OQ-5 契约已按官方文档核对）：
// - token: POST /open-apis/auth/v3/tenant_access_token/internal（body {app_id, app_secret}；expire 秒；内存缓存，过期前 60s 刷新）
// - 拉取: GET /open-apis/im/v1/messages（container_id_type=chat；start/end_time 秒级；create_time 毫秒；content 在 body.content）
// - 回复: POST /open-apis/im/v1/messages/:message_id/reply（{msg_type:"text", content:JSON字符串}）
// 约束：HTTPS、连接 5s / 响应 30s 超时、响应体上限 2MB；日志只记 endpoint/status/消息 ID（AC-6 脱敏）。

const https = require('node:https');

const BASE = 'open.feishu.cn';
const CONNECT_TIMEOUT_MS = 5 * 1000;
const RESPONSE_TIMEOUT_MS = 30 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** 错误分类（ALG-3）：retryable=网络/429/5xx；其余（401/403/4xx）为不可重试。 */
class LarkError extends Error {
  constructor(message, { status = 0, code = null, retryable = false } = {}) {
    super(message);
    this.name = 'LarkError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

function request(method, urlPath, { query, body, accessToken }) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    let pathname = urlPath;
    if (query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      const s = qs.toString();
      if (s) pathname += `?${s}`;
    }
    const payload = body === undefined ? null : JSON.stringify(body);
    if (payload !== null) headers['Content-Length'] = Buffer.byteLength(payload);

    const req = https.request(
      { host: BASE, path: pathname, method, headers, timeout: CONNECT_TIMEOUT_MS },
      (res) => {
        const chunks = [];
        let size = 0;
        let timedOut = false;
        res.setTimeout(RESPONSE_TIMEOUT_MS, () => {
          timedOut = true;
          res.destroy(new LarkError(`响应超时（>${RESPONSE_TIMEOUT_MS}ms）: ${method} ${urlPath}`, { retryable: true }));
        });
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            res.destroy(new LarkError(`响应体超限（>${MAX_BODY_BYTES}B）: ${method} ${urlPath}`, { retryable: true }));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (timedOut) return;
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (_) { /* 非 JSON 按原文 */ }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('timeout', () => req.destroy(new LarkError(`连接超时（>${CONNECT_TIMEOUT_MS}ms）: ${method} ${urlPath}`, { retryable: true })));
    req.on('error', (e) => reject(e instanceof LarkError ? e : new LarkError(`网络错误: ${method} ${urlPath}（${e.message}）`, { retryable: true })));
    if (payload !== null) req.write(payload);
    req.end();
  });
}

/** 业务码判定：HTTP 2xx 且 body.code===0 才成功；分类映射 LarkError。 */
async function call(method, urlPath, opts, log) {
  const res = await request(method, urlPath, opts);
  const status = res.status;
  const bizCode = res.json && Number.isFinite(res.json.code) ? res.json.code : null;
  const ok = status >= 200 && status < 300 && (bizCode === null || bizCode === 0);
  if (ok) return res.json || {};
  const retryable = status === 429 || status >= 500;
  const msg = (res.json && res.json.msg) || (res.text || '').slice(0, 200) || `HTTP ${status}`;
  if (log) log(`${method} ${urlPath} → HTTP ${status} code=${bizCode}`); // 只记 endpoint/status，不记 token/正文（AC-6）
  throw new LarkError(`Lark API 失败: ${msg}`, { status, code: bizCode, retryable });
}

function makeClient({ appId, appSecret, log }) {
  let cache = { token: null, expireAt: 0 }; // token 仅内存（FR-8）

  async function getToken() {
    const now = Date.now();
    if (cache.token && now < cache.expireAt - 60 * 1000) return cache.token;
    const json = await call('POST', '/open-apis/auth/v3/tenant_access_token/internal', {
      body: { app_id: appId, app_secret: appSecret },
    }, log);
    if (!json.tenant_access_token) throw new LarkError('token 响应缺少 tenant_access_token', { retryable: true });
    const expire = Number(json.expire) || 7200;
    cache = { token: json.tenant_access_token, expireAt: now + expire * 1000 };
    return cache.token;
  }

  /** 拉取一页消息（API-7）：start/end_time 秒级时间戳；返回归一化 items（升序）。 */
  async function listMessages({ chatId, startTime, endTime, pageSize = 20, pageToken }) {
    const token = await getToken();
    const json = await call('GET', '/open-apis/im/v1/messages', {
      accessToken: token,
      query: {
        container_id_type: 'chat',
        container_id: chatId,
        start_time: startTime,
        end_time: endTime,
        sort_type: 'ByCreateTimeAsc',
        page_size: pageSize,
        page_token: pageToken,
      },
    }, log);
    const data = json.data || {};
    const items = (Array.isArray(data.items) ? data.items : []).map((it) => ({
      messageId: it.message_id,
      chatId: it.chat_id,
      createTime: Number(it.create_time) || 0, // 毫秒
      msgType: it.msg_type,
      deleted: it.deleted === true,
      sender: {
        id: it.sender && it.sender.id,
        idType: it.sender && it.sender.id_type, // open_id | app_id
        type: it.sender && it.sender.sender_type, // user | app | anonymous | unknown
      },
      text: extractText(it),
      mentions: Array.isArray(it.mentions) ? it.mentions.map((m) => ({ key: m.key, id: m.id, name: m.name })) : [],
    }));
    return { items, hasMore: data.has_more === true, pageToken: data.page_token || null };
  }

  /** 回复消息（API-8）：返回远端 message_id。 */
  async function reply(messageId, text) {
    const token = await getToken();
    const json = await call('POST', `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
      accessToken: token,
      body: { msg_type: 'text', content: JSON.stringify({ text }) },
    }, log);
    const remoteId = json.data && json.data.message_id;
    if (log) log(`reply ${messageId} → sent ${remoteId || '?'}`);
    return remoteId || null;
  }

  /** 表情回复（收到确认 ack）：POST /im/v1/messages/:id/reactions；权限 im:message 或 im:message.reactions:write_only。 */
  async function addReaction(messageId, emojiType) {
    const token = await getToken();
    const json = await call('POST', `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions`, {
      accessToken: token,
      body: { reaction_type: { emoji_type: emojiType } },
    }, log);
    if (log) log(`reaction ${messageId} → ${emojiType}`);
    return (json.data && json.data.reaction_id) || null;
  }

  return { getToken, listMessages, reply, addReaction };
}

/** 提取文本：text 类型取 body.content 的 .text；撤回消息固定英文提示（跳过由调用方判定）。 */
function extractText(item) {
  const raw = item && item.body && item.body.content;
  if (typeof raw !== 'string' || !raw) return '';
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed.text === 'string' ? parsed.text : '';
  } catch (_) {
    return raw;
  }
}

module.exports = { makeClient, LarkError, BASE };
