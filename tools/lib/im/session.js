'use strict';
// IM session（issue #89 / plan R3 FILE-4、ALG-1、DEC-2/3/7）：
// 消息分类（命令触发 / 提问 / 决议关键词）、binding 隔离的恢复判定（R3：手工 run 不阻塞）、
// run start 子进程与决议执行（仅显式关键词，经既有 CLI 通道）。
// 对 state 只读（FR-9/AC-7）；一切写操作经既有 CLI 命令（run start / validate / next --decision / gate interact）。

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('node:child_process');
const { readState } = require('../state');
const mailbox = require('./mailbox');

// 触发命令（R3：保留命令前缀防误触发；匹配放宽——忽略大小写/全角斜杠/下划线连字符互换）
const COMMAND_RE = /^[\/／]\s*ddo[-_]code[-_]flow\b\s*([\s\S]*)$/i;

// 决议关键词（R3：阶段推进必须显式关键词；映射 gate 通用选项）
const DECISION_APPROVE_RE = /^(通过|同意|approve)\s*$/i;
const DECISION_REJECT_RE = /^(驳回|拒绝|reject)\s*$/i;
const DECISION_INPHASE_RE = /^(提问|修改|归档)(?:\s*[:：]\s*|\s+)([\s\S]*)$/;

const USAGE_TEXT = [
  'Ddo Bot 用法：',
  '- @Ddo Bot /ddo-code-flow <需求一句话> → 发起一条流水 run',
  '- @Ddo Bot <任意问题> → 提问模式（有运行中流水时转交宿主回答，只回复不执行流程）',
  '- 流水等待确认时：@Ddo Bot 通过（批准推进）/ 提问：<内容> / 修改：<反馈>',
  '阶段推进只在收到上述显式指令时发生；重复发起需求只恢复既有 IM 流水，不建第二条。',
].join('\n');

/** mention 名归一化：小写并去掉空格/连字符/下划线——「Ddo Bot」「ddo-bot」「ddo_bot」互认。 */
const normalizeName = (s) => String(s || '').toLowerCase().replace(/[\s_-]/g, '');

/**
 * 消息分类（ALG-1 步骤 2，R3 三类语义）：
 * none=未提及机器人；trigger=/ddo-code-flow 命令（demand 可空=用法）；
 * decision=决议关键词（option 同意|驳回|提问|修改|归档，note 为附文）；
 * question=其余 @ 消息（问答模式，只回复不执行流水）。
 */
function classify(msg, botName) {
  const wanted = normalizeName(botName);
  const mention = (msg.mentions || []).find((m) => m && m.name && wanted && normalizeName(m.name) === wanted);
  if (!mention) return { kind: 'none' };
  const stripped = String(msg.text || '').replace(/@_user_\d+/g, '').trim();
  const cmd = stripped.match(COMMAND_RE);
  if (cmd) return { kind: 'trigger', demand: cmd[1].trim() };
  if (DECISION_APPROVE_RE.test(stripped)) return { kind: 'decision', option: '同意', note: '' };
  if (DECISION_REJECT_RE.test(stripped)) return { kind: 'decision', option: '驳回', note: '' };
  const ip = stripped.match(DECISION_INPHASE_RE);
  if (ip) return { kind: 'decision', option: ip[1], note: ip[2].trim() };
  return { kind: 'question', text: stripped };
}

/** binding 存活判定（R3 隔离语义）：binding active 且其 state 仍 currentStage 非空。 */
function liveBinding(dir) {
  const binding = mailbox.readBinding(dir);
  if (!binding || binding.status !== 'active' || !binding.statePath) return null;
  try {
    const st = readState(binding.statePath);
    if (Array.isArray(st.currentStage) && st.currentStage.length) {
      return { ...binding, runDir: st.dirs && st.dirs.runDir, currentStage: st.currentStage };
    }
  } catch (_) { /* state 消失 = 已收口 */ }
  mailbox.writeBinding(dir, { ...binding, status: 'closed', closedAt: mailbox.nowIso() });
  process.stderr.write(`[im-session] binding 关闭（run 已收口）: ${binding.runId}\n`);
  return null;
}

/** binding 体检（ALG-4）：对外入口，返回当前存活 binding 或 null。 */
function reconcileBinding(dir) {
  return liveBinding(dir);
}

/** CLI 子进程调用底座（DEC-2：参数数组、不经 shell）。 */
function cliCall(cliPath, args, cwd) {
  const r = spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', cwd });
  let json = null;
  try { json = r.stdout ? JSON.parse(r.stdout) : null; } catch (_) { /* 非 JSON 输出按 null */ }
  return { code: r.status, json, stderr: String(r.stderr || '').trim() };
}

/** 经既有 run start 创建 run（DEC-2）。 */
function startRun({ title, workflow, type, projectRoot, cliPath }) {
  const r = cliCall(cliPath, ['run', 'start', '--title', title, '--workflow', workflow, '--type', type, '--project', projectRoot], projectRoot);
  if (r.code !== 0 || !r.json || !r.json.runId || !r.json.statePath) {
    return { ok: false, error: r.stderr.split('\n').pop() || `run start 退出码 ${r.code}` };
  }
  return { ok: true, out: r.json };
}

/**
 * 决议执行（R3 FR-DEC）：仅显式关键词，经既有 CLI 通道执行——
 * 同意：先对每个当前 action 位置 validate（未过不推进，与宿主同一纪律）→ next --decision 同意；
 * 提问/修改：gate interact 记录（宿主处理后经 outbox 回复）；驳回/归档：复杂语义不经 IM 执行。
 */
function executeDecision({ option, note, binding, cliPath }) {
  const statePath = binding.statePath;
  if (option === '同意') {
    let st;
    try { st = readState(statePath); } catch (e) { return { ok: false, reply: `读取流水状态失败：${e.message}` }; }
    for (const pos of st.currentStage || []) {
      const [task, phase] = String(pos).split(':');
      const v = cliCall(cliPath, ['validate', '--state', statePath, '--task', task, '--phase', phase || '01']);
      if (v.code !== 0) {
        return { ok: false, reply: `产物校验未通过（${pos}），未推进：${(v.stderr || '').split('\n').pop() || `validate 退出码 ${v.code}`}` };
      }
    }
    const n = cliCall(cliPath, ['next', '--state', statePath, '--decision', '同意']);
    if (n.code !== 0 || !n.json) {
      return { ok: false, reply: `推进失败：${(n.stderr || '').split('\n').pop() || `next 退出码 ${n.code}`}` };
    }
    const at = (n.json.currentStage || []).join('、') || '（已结束）';
    return { ok: true, reply: `已通过并推进。当前位置：${at}` };
  }
  if (option === '提问' || option === '修改') {
    if (!note) return { ok: false, reply: `「${option}」需要附内容，如：@Ddo Bot ${option}：<内容>` };
    const g = cliCall(cliPath, ['gate', 'interact', '--state', statePath, '--option', option, '--note', note]);
    if (g.code !== 0) {
      return { ok: false, reply: `记录${option}失败：${(g.stderr || '').split('\n').pop() || `gate interact 退出码 ${g.code}`}` };
    }
    return { ok: true, reply: `已记录「${option}：${note}」——宿主处理后将在此回复；如需批准请再发「通过」。` };
  }
  return { ok: false, reply: `「${option}」涉及回滚/归档等复杂语义，暂不经 IM 执行，请在宿主会话操作。` };
}

/**
 * 单消息处理（ALG-1，R3）。返回 {handling, replies:[{text, replyTo}]}；
 * handling ∈ ignored|triggered|recovered|decision|undetermined。
 * 不变量：run start 成功先于 binding 写入；决议仅经显式关键词与既有 CLI；state 除决议通道外只读。
 */
function handleMessage({ dir, projectRoot, msg, botName, workflow, type, cliPath }) {
  const key = { chatId: msg.chatId, messageId: msg.messageId };
  const existing = mailbox.listMessages(dir).find((r) => r.chatId === key.chatId && r.messageId === key.messageId);
  if (existing && existing.handling !== 'received') return { handling: existing.handling, replies: [] }; // 幂等：已定论
  const cls = classify(msg, botName);
  if (cls.kind === 'none') {
    mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'ignored');
    return { handling: 'ignored', replies: [] };
  }
  const live = liveBinding(dir); // R3 隔离：只看 IM 自己的 binding，手工 run 不阻塞

  if (cls.kind === 'question') {
    if (live) {
      // 问答模式：输入进 run inbox 由宿主经 outbox 回复（只回复不执行流程）
      mailbox.appendRunInbox(live.runDir, { id: key.messageId, runId: live.runId, messageId: key.messageId, text: cls.text, kind: 'question' });
      mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'recovered');
      return { handling: 'recovered', replies: [], runDir: live.runDir, runId: live.runId };
    }
    mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'ignored');
    return { handling: 'ignored', replies: [{ text: USAGE_TEXT, replyTo: key.messageId }] };
  }

  if (cls.kind === 'decision') {
    if (!live) {
      mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'ignored');
      return { handling: 'ignored', replies: [{ text: `当前无运行中的 IM 流水，无待决议事项。\n${USAGE_TEXT}`, replyTo: key.messageId }] };
    }
    const r = executeDecision({ option: cls.option, note: cls.note, binding: live, cliPath });
    mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'decision');
    return { handling: 'decision', replies: [{ text: r.reply, replyTo: key.messageId }], runDir: live.runDir, runId: live.runId };
  }

  // trigger：/ddo-code-flow 命令
  if (!cls.demand) {
    mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'triggered');
    return { handling: 'triggered', replies: [{ text: USAGE_TEXT, replyTo: key.messageId }] };
  }
  if (live) {
    mailbox.appendRunInbox(live.runDir, { id: key.messageId, runId: live.runId, messageId: key.messageId, text: cls.demand });
    mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'recovered');
    return {
      handling: 'recovered',
      replies: [{
        text: `已有运行中的 IM 流水（${live.runId}，当前阶段 ${live.currentStage.join('、')}），本次输入已进入该流水——重复触发只恢复，不创建第二条。`,
        replyTo: key.messageId,
      }],
      runDir: live.runDir,
      runId: live.runId,
    };
  }
  const r = startRun({ title: cls.demand, workflow, type, projectRoot, cliPath });
  if (!r.ok) {
    process.stderr.write(`[im-session] ${r.error}（消息保留，下轮重试）\n`);
    return { handling: 'undetermined', replies: [] }; // 不写 binding，可安全重试
  }
  // 依序：binding → run inbox → 触发确认（DEC-2/ALG-1 不变量）
  mailbox.writeBinding(dir, {
    status: 'active',
    runId: r.out.runId,
    statePath: r.out.statePath,
    projectRoot: path.resolve(projectRoot),
    triggerMessageId: key.messageId,
    chatId: key.chatId,
    boundAt: mailbox.nowIso(),
  });
  const runDir = path.dirname(r.out.statePath);
  mailbox.appendRunInbox(runDir, { id: key.messageId, runId: r.out.runId, messageId: key.messageId, text: cls.demand });
  mailbox.updateMessageHandling(dir, key.chatId, key.messageId, 'triggered');
  return {
    handling: 'triggered',
    replies: [{
      text: `已创建流水 run：${r.out.runId}\n标题：${cls.demand}\n工作流：${workflow}（当前阶段 ${Array.isArray(r.out.currentStage) ? r.out.currentStage.join('、') : '?'}）\n阶段推进需显式指令：通过 / 提问：<内容> / 修改：<反馈>。`,
      replyTo: key.messageId,
    }],
    runDir,
    runId: r.out.runId,
  };
}

module.exports = { classify, reconcileBinding, startRun, executeDecision, handleMessage, USAGE_TEXT, COMMAND_RE };
