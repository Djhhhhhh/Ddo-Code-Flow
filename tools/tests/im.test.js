'use strict';
// tools/tests/im.test.js — Lark IM 桥接本地层测试（issue #89 plan R2 FILE-7、VA-1~VA-6 可模拟部分）。
//
// 隔离约定（同 start.test.js）：每用例 mkdtemp 沙箱，DDO_HOME 指向沙箱内，project 也在沙箱内；
// Lark 网络层全部用 stub client（不发真实请求）；run start 经真实 CLI 子进程（只写沙箱）。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');
const mailbox = require('../lib/im/mailbox');
const session = require('../lib/im/session');
const listener = require('../lib/im/listener');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-im-test-'));
  return { dir, ddoHome: path.join(dir, 'ddo-home'), project: path.join(dir, 'project') };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: sb.dir,
    env: { ...process.env, DDO_HOME: sb.ddoHome },
    encoding: 'utf8',
  });
}

function writeConfig(sb, lark) {
  fs.mkdirSync(path.join(sb.ddoHome, 'im'), { recursive: true });
  fs.writeFileSync(path.join(sb.ddoHome, 'im', 'config.json'), JSON.stringify({ version: 1, lark }));
}

function fakeClient(messagesByChat, replyImpl) {
  return {
    getToken: async () => 't-fake',
    listMessages: async ({ chatId, pageToken }) => {
      const all = messagesByChat[chatId] || [];
      const page = pageToken ? all.slice(Number(pageToken)) : all;
      const items = page.slice(0, 2); // 每页 2 条，验证分页
      const next = pageToken ? Number(pageToken) : 0;
      const hasMore = next + items.length < all.length;
      return { items, hasMore, pageToken: hasMore ? String(next + items.length) : null };
    },
    reply: replyImpl || (async () => `om-reply-${Math.random().toString(16).slice(2, 8)}`),
  };
}

const mention = (n) => ({ key: `@_user_${n}`, id: `ou_${n}`, name: 'ddo-bot' });
const userMsg = (i, text, extra = {}) => ({
  messageId: `om_${i}`,
  chatId: 'oc_test',
  createTime: 1700000000000 + i * 1000,
  msgType: 'text',
  deleted: false,
  sender: { id: `ou_u${i}`, idType: 'open_id', type: 'user' },
  text,
  mentions: extra.mentions || [],
  ...extra,
});

// ---------------------------------------------------------------- 配置加载（DEC-5/DEC-9、AC-6）

test('loadImConfig：缺失/非法/凭证空 fail-fast，错误信息含模板且不泄露 secret', () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    const capture = (fn) => { try { fn(); return null; } catch (e) { return e; } };
    const e1 = capture(() => mailbox.loadImConfig()); // 缺失（目录未建）
    assert.ok(e1 && /IM 配置缺失/.test(e1.message));
    assert.ok(e1.message.includes('config.json'));
    assert.ok(e1.message.includes('appSecret'));
    writeConfig(sb, { appId: 'cli_x', appSecret: 'sec_x' }); // 合法
    assert.equal(mailbox.loadImConfig().lark.appId, 'cli_x');
    fs.writeFileSync(path.join(sb.ddoHome, 'im', 'config.json'), '{oops'); // JSON 非法
    assert.ok(/不是合法 JSON/.test(capture(() => mailbox.loadImConfig()).message));
    writeConfig(sb, { appId: '', appSecret: 'sec_secret' }); // 凭证空
    const e3 = capture(() => mailbox.loadImConfig());
    assert.ok(/缺少 lark\.appId/.test(e3.message));
    assert.ok(!e3.message.includes('sec_secret')); // 错误信息不带任何 secret 取值
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- mailbox 幂等与持有锁（MODEL-4/DEC-6、AC-5）

test('mailbox：消息幂等、outbox CRUD、cursor 写读、损坏文件 .bak 重建', () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    assert.ok(fs.existsSync(path.join(dir, 'messages.jsonl')));
    // project-key 稳定
    assert.equal(mailbox.projectKey(sb.project), mailbox.projectKey(path.resolve(sb.project)));

    assert.equal(mailbox.appendMessage(dir, { chatId: 'oc_1', messageId: 'om_1', createTime: 1, text: 'a', mentions: [] }), true);
    assert.equal(mailbox.appendMessage(dir, { chatId: 'oc_1', messageId: 'om_1', createTime: 1, text: 'a', mentions: [] }), false); // 幂等
    mailbox.updateMessageHandling(dir, 'oc_1', 'om_1', 'ignored');
    assert.equal(mailbox.listMessages(dir)[0].handling, 'ignored');

    mailbox.appendOutbox(dir, { id: 'ob_1', chatId: 'oc_1', replyToMessageId: 'om_1', text: 'hi' });
    assert.equal(mailbox.appendOutbox(dir, { id: 'ob_1', chatId: 'oc_1', replyToMessageId: 'om_1', text: 'hi' }), false); // id 幂等
    mailbox.updateOutbox(dir, 'ob_1', { status: 'sent', sentMessageId: 'om_r' });
    assert.equal(mailbox.listOutbox(dir)[0].status, 'sent');

    mailbox.writeCursor(dir, { chats: { oc_1: { lastCreateTime: 1, lastMessageId: 'om_1' } } });
    assert.equal(mailbox.readCursor(dir).chats.oc_1.lastMessageId, 'om_1');

    // 损坏 listener.json → .bak 重建
    fs.writeFileSync(path.join(dir, 'listener.json'), 'NOT-JSON');
    mailbox.writeListenerStatus(dir, { status: 'polling' });
    const lj = JSON.parse(fs.readFileSync(path.join(dir, 'listener.json'), 'utf8'));
    assert.equal(lj.status, 'polling');
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('listener.json.') && f.endsWith('.bak')));
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

test('持有锁：第二获取失败、陈旧锁打破（AC-5 / DEC-6）', () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    const first = mailbox.acquireListenerLock(dir);
    assert.equal(first.ok, true);
    const second = mailbox.acquireListenerLock(dir);
    assert.equal(second.ok, false);
    assert.equal(second.heldBy, process.pid);
    first.release();
    const third = mailbox.acquireListenerLock(dir); // 释放后可重取
    assert.equal(third.ok, true);
    // 模拟崩溃残留：锁龄 ≥ 90s 被打破
    fs.utimesSync(third.file, new Date(Date.now() - 120 * 1000), new Date(Date.now() - 120 * 1000));
    const fourth = mailbox.acquireListenerLock(dir);
    assert.equal(fourth.ok, true);
    fourth.release();
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- 触发解析（FR-2）

test('classify：命令触发/提问/决议/未提及 + 放宽匹配 + 名称归一化（R3）', () => {
  const m = (text, mentions) => ({ text, mentions });
  // 触发：命令前缀（忽略大小写/全角斜杠/连字符下划线互换）
  assert.deepEqual(session.classify(m('@_user_1 /ddo-code-flow 修个 bug', [mention(1)]), 'ddo-bot'), { kind: 'trigger', demand: '修个 bug' });
  assert.equal(session.classify(m('@_user_1 /Ddo-Code-Flow 修个 bug', [mention(1)]), 'ddo-bot').kind, 'trigger');
  assert.equal(session.classify(m('@_user_1 ／ddo_code_flow 修个 bug', [mention(1)]), 'ddo-bot').kind, 'trigger');
  assert.deepEqual(session.classify(m('@_user_1 /ddo-code-flow', [mention(1)]), 'ddo-bot'), { kind: 'trigger', demand: '' }); // 空需求 → 用法回复
  // 提问：@ + 无命令 → 问答模式（只回复不执行流水）
  assert.deepEqual(session.classify(m('@_user_1 这个方案怎么想的', [mention(1)]), 'ddo-bot'), { kind: 'question', text: '这个方案怎么想的' });
  assert.deepEqual(session.classify(m('@_user_1', [mention(1)]), 'ddo-bot'), { kind: 'question', text: '' });
  // 决议关键词
  assert.deepEqual(session.classify(m('@_user_1 通过', [mention(1)]), 'ddo-bot'), { kind: 'decision', option: '同意', note: '' });
  assert.equal(session.classify(m('@_user_1 同意', [mention(1)]), 'ddo-bot').option, '同意');
  assert.equal(session.classify(m('@_user_1 驳回', [mention(1)]), 'ddo-bot').option, '驳回');
  assert.deepEqual(session.classify(m('@_user_1 提问：为什么选轮询', [mention(1)]), 'ddo-bot'), { kind: 'decision', option: '提问', note: '为什么选轮询' });
  assert.deepEqual(session.classify(m('@_user_1 修改 加个白名单', [mention(1)]), 'ddo-bot'), { kind: 'decision', option: '修改', note: '加个白名单' });
  // 未提及机器人 / 归一化互认
  assert.equal(session.classify(m('/ddo-code-flow 修个 bug', []), 'ddo-bot').kind, 'none');
  assert.equal(session.classify(m('@_user_1 /ddo-code-flow 需求', [{ key: '@_user_1', id: 'ou_bot', name: 'Ddo Bot' }]), 'ddo-bot').kind, 'trigger');
  assert.equal(session.classify(m('@_user_1 /ddo-code-flow 需求', [mention(1)]), 'Ddo Bot').kind, 'trigger');
  assert.equal(session.classify(m('@_user_1 /ddo-code-flow 需求', [{ key: '@_user_1', id: 'ou_x', name: '别人' }]), 'ddo-bot').kind, 'none');
});

test('白名单（R3）：缺省 ~/work_area；config.projectWhitelist 可配；越界 fail-fast', () => {
  const osHome = os.homedir();
  // 缺省白名单：~/work_area 内通过
  assert.equal(mailbox.assertProjectAllowed(path.join(osHome, 'work_area', 'proj'), null), true);
  assert.equal(mailbox.assertProjectAllowed(path.join(osHome, 'work_area'), null), true);
  // 越界抛错
  assert.throws(() => mailbox.assertProjectAllowed('/tmp/elsewhere', null), /不在 IM 路径白名单内/);
  // 相邻目录前缀伪造（work_area-evil）不得通过
  assert.throws(() => mailbox.assertProjectAllowed(path.join(osHome, 'work_area-evil'), null), /白名单/);
  // 自定义白名单（含 ~ 展开与沙箱路径）
  const sb = sandbox();
  try {
    assert.equal(mailbox.assertProjectAllowed(sb.project, { projectWhitelist: [sb.dir] }), true);
    assert.throws(() => mailbox.assertProjectAllowed('/tmp/elsewhere', { projectWhitelist: [sb.dir] }), /白名单/);
  } finally {
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- 全链路：创建→恢复→中继→送达（VA-2/3/4）

test('pollChat + handleMessage：首触创建 run、重复恢复、run outbox 中继送达（真 run start）', async () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome; // 父进程 mailbox 路径与子进程 run start 的 index 同源
    fs.mkdirSync(sb.project, { recursive: true });
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    const msgs = [
      userMsg(1, '闲聊不算触发', { mentions: [] }),
      userMsg(2, '@_user_1 /ddo-code-flow 修复登录跳转', { mentions: [mention(1)] }),
      userMsg(3, '@_user_1 /ddo-code-flow 再补个需求', { mentions: [mention(1)] }),
    ];
    const client = fakeClient({ oc_test: msgs });
    const ctx = { dir, client, projectRoot: sb.project, workflow: 'basic', type: 'feat', cliPath: CLI, botName: 'ddo-bot' };

    await listener.pollChat(ctx, 'oc_test');

    // VA-2：恰好一条 run；消息处理定论
    const states = fs.readdirSync(path.join(sb.project, '.ddo', 'runs', 'feat'));
    assert.equal(states.length, 1);
    const rows = mailbox.listMessages(dir);
    assert.equal(rows.length, 3);
    assert.equal(rows.find((r) => r.messageId === 'om_1').handling, 'ignored');
    assert.equal(rows.find((r) => r.messageId === 'om_2').handling, 'triggered');
    assert.equal(rows.find((r) => r.messageId === 'om_3').handling, 'recovered');
    // VA-3：binding 指向唯一 run；两条触发输入都进同一 run inbox
    const binding = mailbox.readBinding(dir);
    assert.equal(binding.status, 'active');
    assert.equal(binding.triggerMessageId, 'om_2');
    const statePath = binding.statePath;
    const runDir = path.dirname(statePath);
    const inbox = JSON.parse(JSON.stringify(fs.readFileSync(path.join(runDir, 'im', 'inbox.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))));
    assert.deepEqual(inbox.map((r) => r.id).sort(), ['om_2', 'om_3']);
    assert.ok(inbox.every((r) => r.runId === binding.runId));
    // cursor 推进到最后一条已定论消息
    const cursor = mailbox.readCursor(dir);
    assert.equal(cursor.chats.oc_test.lastMessageId, 'om_3');

    // 宿主写 run outbox → 中继 → stub reply 送达（VA-4）
    fs.writeFileSync(path.join(runDir, 'im', 'outbox.jsonl'), `${JSON.stringify({ id: 'ro1', kind: 'stage', text: 'spec 已批准', createdAt: 'x', status: 'pending' })}\n`);
    listener.relayRunOutbox(ctx);
    const relayed = mailbox.listOutbox(dir).find((r) => r.id === `ro-${binding.runId}-ro1`);
    assert.ok(relayed, 'run outbox 行已接入 listener outbox');
    await listener.sendOutbox(ctx);
    assert.equal(mailbox.listOutbox(dir).find((r) => r.id === `ro-${binding.runId}-ro1`).status, 'sent');
    listener.reportRunOutbox(ctx);
    const runOutboxRow = JSON.parse(fs.readFileSync(path.join(runDir, 'im', 'outbox.jsonl'), 'utf8').trim().split('\n')[0]);
    assert.equal(runOutboxRow.status, 'sent');
    assert.ok(runOutboxRow.sentMessageId);

    // outbox 幂等：sendOutbox 再跑不产生新投递/重复发送
    const sentCount = mailbox.listOutbox(dir).filter((r) => r.status === 'sent').length;
    await listener.sendOutbox(ctx);
    assert.equal(mailbox.listOutbox(dir).filter((r) => r.status === 'sent').length, sentCount);
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

test('sendOutbox：不可重试 4xx → failed；可重试错误 → 退避 pending（ALG-3 / AC-8）', async () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    mailbox.appendOutbox(dir, { id: 'ob_fatal', chatId: 'oc_1', replyToMessageId: 'om_1', text: 'x' });
    mailbox.appendOutbox(dir, { id: 'ob_retry', chatId: 'oc_1', replyToMessageId: 'om_1', text: 'y' });
    const { LarkError } = require('../lib/im/lark-client');
    // 第一条 4xx 不可重试 → failed；第二条 429 → pending + nextAttemptAt（按 outbox 行序投递）
    let flipped = false;
    const client = {
      reply: async () => {
        if (!flipped) { flipped = true; throw new LarkError('forbidden', { status: 403, retryable: false }); }
        throw new LarkError('rate limited', { status: 429, retryable: true });
      },
    };
    await listener.sendOutbox({ dir, client });
    const rows = mailbox.listOutbox(dir);
    assert.equal(rows.find((r) => r.id === 'ob_fatal').status, 'failed');
    const retry = rows.find((r) => r.id === 'ob_retry');
    assert.equal(retry.status, 'pending');
    assert.ok(retry.nextAttemptAt);
    assert.equal(retry.attempts, 1);
    // 未到期 → 跳过；到期后可再投
    mailbox.updateOutbox(dir, 'ob_retry', { nextAttemptAt: new Date(Date.now() - 1000).toISOString() });
    client.reply = async () => 'om_delivered';
    await listener.sendOutbox({ dir, client });
    assert.equal(mailbox.listOutbox(dir).find((r) => r.id === 'ob_retry').status, 'sent');
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

test('pollChat：应用消息防自环、撤回跳过、cursor 不越过未定论消息', async () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    fs.mkdirSync(sb.project, { recursive: true });
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    const msgs = [
      userMsg(1, '@_user_1 /ddo-code-flow 需求A', { mentions: [mention(1)] }),
      { ...userMsg(2, 'bot 自己的回复', { mentions: [] }), sender: { id: 'cli_bot', idType: 'app_id', type: 'app' } },
      { ...userMsg(3, '已撤回', { mentions: [] }), deleted: true },
    ];
    const client = fakeClient({ oc_test: msgs });
    const ctx = { dir, client, projectRoot: sb.project, workflow: 'basic', type: 'feat', cliPath: CLI, botName: 'ddo-bot' };
    // 让 run start 失败一次（workflow 非法）→ undetermined → pollChat 抛错且 cursor 不动
    const badCtx = { ...ctx, workflow: '不存在的workflow' };
    await assert.rejects(() => listener.pollChat(badCtx, 'oc_test'), /未定论/);
    const cursor0 = mailbox.readCursor(dir).chats.oc_test;
    assert.equal(cursor0, undefined, '失败轮 cursor 不前移');
    // 修好 workflow 重试 → 创建成功；应用/撤回消息不落盘
    await listener.pollChat(ctx, 'oc_test');
    const rows = mailbox.listMessages(dir);
    assert.deepEqual(rows.map((r) => r.messageId), ['om_1']);
    assert.equal(mailbox.readCursor(dir).chats.oc_test.lastMessageId, 'om_1');
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

test('收到确认表情（R3）：@ 到机器人的消息先 addReaction，未 @ 不打，失败不阻断', async () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    fs.mkdirSync(sb.project, { recursive: true });
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    const reactions = [];
    const base = fakeClient({
      oc_test: [
        userMsg(1, '普通闲聊（未 @）', { mentions: [] }),
        userMsg(2, '@_user_1 /ddo-code-flow 表情确认需求', { mentions: [mention(1)] }),
        userMsg(3, '@_user_1 提问模式也打表情', { mentions: [mention(1)] }),
      ],
    });
    const client = { ...base, addReaction: async (mid, emoji) => { reactions.push({ mid, emoji }); return 'reaction_1'; } };
    const ctx = { dir, client, projectRoot: sb.project, workflow: 'basic', type: 'feat', cliPath: CLI, botName: 'ddo-bot', ackEmoji: 'THUMBSUP' };
    await listener.pollChat(ctx, 'oc_test');
    assert.deepEqual(reactions, [{ mid: 'om_2', emoji: 'THUMBSUP' }, { mid: 'om_3', emoji: 'THUMBSUP' }]); // 触发与提问都打，未 @ 不打
    assert.equal(mailbox.listMessages(dir).find((r) => r.messageId === 'om_2').handling, 'triggered'); // 处理未被打断
    // 表情失败不阻断处理
    const reactions2 = [];
    const client2 = {
      ...fakeClient({ oc_test: [userMsg(9, '@_user_1 /ddo-code-flow 再次触发', { mentions: [mention(1)] })] }),
      addReaction: async () => { reactions2.push(1); throw new Error('reaction API down'); },
    };
    const dir2 = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project + '-2'));
    const ctx2 = { dir: dir2, client: client2, projectRoot: sb.project + '-2', workflow: 'basic', type: 'feat', cliPath: CLI, botName: 'ddo-bot' };
    fs.mkdirSync(sb.project + '-2', { recursive: true });
    await listener.pollChat(ctx2, 'oc_test');
    assert.equal(reactions2.length, 1);
    assert.equal(mailbox.listMessages(dir2)[0].handling, 'triggered');
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

test('问答与决议（R3）：@ 无命令只回复不执行；通过/提问经既有 CLI 通道执行', async () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    fs.mkdirSync(sb.project, { recursive: true });
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    const ctx = { dir, client: fakeClient({}), projectRoot: sb.project, workflow: 'basic', type: 'feat', cliPath: CLI, botName: 'ddo-bot' };
    // ① 无 run 时提问 → 用法回复，不建 run
    const q = session.handleMessage({ ...ctx, msg: { chatId: 'oc_1', messageId: 'om_q1', text: '@_user_1 这是个问题', mentions: [mention(1)] } });
    assert.equal(q.handling, 'ignored');
    assert.ok(q.replies[0].text.includes('用法'));
    assert.ok(!fs.existsSync(path.join(sb.project, '.ddo')), '提问不创建 run');
    // ② 命令触发 → 建 run
    const t = session.handleMessage({ ...ctx, msg: { chatId: 'oc_1', messageId: 'om_t1', text: '@_user_1 /ddo-code-flow 决议测试需求', mentions: [mention(1)] } });
    assert.equal(t.handling, 'triggered');
    const binding = mailbox.readBinding(dir);
    // ③ 有 run 时提问 → 入 run inbox（kind=question），不执行流水
    const q2 = session.handleMessage({ ...ctx, msg: { chatId: 'oc_1', messageId: 'om_q2', text: '@_user_1 流程里下一步是什么', mentions: [mention(1)] } });
    assert.equal(q2.handling, 'recovered');
    const inboxRows = fs.readFileSync(path.join(t.runDir, 'im', 'inbox.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(inboxRows.find((r) => r.id === 'om_q2').kind, 'question');
    // ④ 决议「同意」：先 validate 再 next —— requirement:01 是 action 位且产物未生成 → 校验不通过，不推进
    const d1 = session.handleMessage({ ...ctx, msg: { chatId: 'oc_1', messageId: 'om_d1', text: '@_user_1 通过', mentions: [mention(1)] } });
    assert.equal(d1.handling, 'decision');
    assert.ok(d1.replies[0].text.includes('校验未通过') || d1.replies[0].text.includes('推进失败'), d1.replies[0].text);
    // ⑤ 决议「提问：内容」→ gate interact 记录（requirement 阶段无开门 → 记录失败但行为受控）
    const d2 = session.handleMessage({ ...ctx, msg: { chatId: 'oc_1', messageId: 'om_d2', text: '@_user_1 提问：这个流程多久跑完', mentions: [mention(1)] } });
    assert.equal(d2.handling, 'decision');
    assert.ok(/已记录|失败/.test(d2.replies[0].text));
    // ⑥ 驳回 → 不经 IM 执行的受控回复
    const d3 = session.handleMessage({ ...ctx, msg: { chatId: 'oc_1', messageId: 'om_d3', text: '@_user_1 驳回', mentions: [mention(1)] } });
    assert.ok(d3.replies[0].text.includes('宿主会话'));
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});

// ---------------------------------------------------------------- CLI 行为（API-1 / VA-1 / VA-6）

test('im listen：无 config exit 1 附模板；白名单越界 exit 1；无 chat exit 2；--help 渲染', () => {
  const sb = sandbox();
  try {
    const noCfg = cli(['im', 'listen', '--project', sb.project], sb);
    assert.equal(noCfg.status, 1);
    assert.ok(noCfg.stderr.includes('IM 配置缺失'));
    assert.ok(noCfg.stderr.includes('chmod 600'));

    // 沙箱路径不在缺省白名单（~/work_area）内 → 白名单拒绝；把沙箱加入白名单后通过
    writeConfig(sb, { appId: 'cli_x', appSecret: 's', chatIds: [] });
    const blocked = cli(['im', 'listen', '--project', sb.project], sb);
    assert.equal(blocked.status, 1);
    assert.ok(blocked.stderr.includes('白名单'));

    fs.writeFileSync(path.join(sb.ddoHome, 'im', 'config.json'), JSON.stringify({
      version: 1,
      projectWhitelist: [sb.dir],
      lark: { appId: 'cli_x', appSecret: 's', chatIds: [] },
    }));
    const noChat = cli(['im', 'listen', '--project', sb.project], sb);
    assert.equal(noChat.status, 2);
    assert.ok(noChat.stderr.includes('--chat-id'));

    const help = cli(['im', 'listen', '--help'], sb);
    assert.equal(help.status, 0);
    assert.ok(help.stdout.includes('im listen'));
    assert.ok(help.stdout.includes('--once'));

    const globalHelp = cli(['--help'], sb);
    assert.ok(globalHelp.stdout.includes('im listen'));
  } finally {
    cleanup(sb);
  }
});

test('im listen --once（stub client）：预检→单轮→summary→锁释放（VA-1 正路径）', async () => {
  const sb = sandbox();
  try {
    process.env.DDO_HOME = sb.ddoHome;
    fs.mkdirSync(sb.project, { recursive: true });
    const dir = mailbox.ensureMailbox(mailbox.mailboxDir(sb.project));
    const msgs = [userMsg(1, '@_user_1 /ddo-code-flow 预检需求', { mentions: [mention(1)] })];
    const summary = await listener.start({
      projectRoot: sb.project,
      workflow: 'basic',
      type: 'feat',
      chatIds: ['oc_test'],
      intervalMs: 5000,
      once: true,
      cliPath: CLI,
      botName: 'ddo-bot',
      appId: 'cli_x',
      appSecret: 's',
      dir, // 已初始化的 mailbox（start 内部 ensureMailbox 幂等）
      client: fakeClient({ oc_test: msgs }),
    });
    assert.equal(summary.status, 'completed');
    assert.equal(summary.chats, 1);
    assert.equal(summary.handled, 1);
    assert.equal(mailbox.listMessages(dir)[0].handling, 'triggered');
    const lj = JSON.parse(fs.readFileSync(path.join(dir, 'listener.json'), 'utf8'));
    assert.equal(lj.status, 'stopping');
    assert.ok(!fs.existsSync(path.join(dir, 'listener.lock')), 'once 结束后锁已释放');
  } finally {
    delete process.env.DDO_HOME;
    cleanup(sb);
  }
});
