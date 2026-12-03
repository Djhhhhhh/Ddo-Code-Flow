'use strict';
// hybrid-v1 完整规格复核 agent runner（单臂评测支持，plan Part 01 §4）。
// 机制：复用 driver 的 headless spawn（runHeadlessSession），对 hybrid 题的交付臂起 2 次
// 独立复核会话——pass1 产 manual-review.pass1.json + visual-row.json（第一行）；
// pass2 独立判定产 manual-review.json（单源判定）并聚合 visual-review.json（≥2 独立行，
// 满足 finalize 既有证据契约，不放宽判定口径）。
// 复核者身份如实标注 agent:<model>#<pass>；输入只读注入，不注入其他臂数据。
// 契约权威 = 题包 acceptance/finalize.js（本模块只组织会话与落盘，不做判定）。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { runHeadlessSession } = require('../driver');

const REVIEW_TIMEOUT_MIN = 15;

/** 生成本轮该臂的匿名评审 ID（finalize 契约：6–64 位 [A-Za-z0-9_-]，不得含 baseline/ddo/factory）。 */
function makeAnonymousId(qName, arm) {
  for (;;) {
    const id = crypto.randomBytes(8).toString('base64url').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 10) + 'rv';
    if (id.length >= 6 && !/baseline|ddo|factory/i.test(id)) return id;
  }
}

/** 复核提示词组装。只读注入：题面 + 判据 + 证据契约 + 探针产物 + 截图 + 候选交付目录。 */
function buildReviewPrompt({ qName, arm, packDir, roundDir, reportDir, anonymousId, pass }) {
  const candidateDir = path.join(roundDir, qName, arm);
  const abs = (...seg) => seg.join('/');
  const manualChecksNote = pass === 1
    ? `写出复核产物一：<${abs(reportDir, 'manual-review.pass1.json')}>`
    : `写出复核产物一：<${abs(reportDir, 'manual-review.json')}>（你本会话的独立判定，两轮判定差异不合并、不平均）`;
  const visualNote = pass === 1
    ? `写出复核产物二：<${abs(reportDir, 'visual-row.json')}>——只含你这一行的视觉复核（schema 见下）`
    : `写出复核产物二：<${abs(reportDir, 'visual-review.json')}>——聚合两行视觉复核：第一行原样取自 <${abs(reportDir, 'visual-row.json')}>，第二行为你本会话独立评分；disagreement 如实描述两行轴分差异（无差异写「两行轴分一致」）`;
  return [
    `你是独立复核 agent（pass ${pass}/2），对 model-quick-eval 题 ${qName} 的 ${arm} 臂交付物做完整规格复核。`,
    '',
    '## 输入（全部只读，不得修改）',
    `- 题面：<${abs(packDir, 'prompt.md')}>`,
    `- 判据总纲（复核标准唯一来源）：<${abs(packDir, 'acceptance', 'CHECKS.md')}>`,
    `- 证据契约（checks/slots 定义）：<${abs(packDir, 'acceptance', 'evidence.json')}>`,
    `- 机器探针产物（含 shots 摘要与 initialSha256）：<${abs(reportDir, 'probe.json')}>`,
    `- 截图目录：<${abs(reportDir, 'shots')}>`,
    `- 候选交付目录（被复核交付物）：<${candidateDir}>`,
    '',
    '## 复核任务',
    '1. 逐项复核 evidence.json 中 manual:true 的检查项：每项给 state（pass | fail | not-observed）+ reason（一句话依据）+ evidence 数组。',
    '   - shot 证据：{ "kind": "shot", "id": "<机位id>", "sha256": "<probe.json hybrid.shots 中该机位的 sha256>" }；',
    '   - 源码证据：{ "kind": "source", "file": "<候选目录内相对路径>", "line": <行号> }；',
    '   - 判 pass/fail 的项：证据必须覆盖该项全部 slots（evidence.json 每项的 slots 字段），涉及源码实现的项至少含一条 source 证据；not-observed 允许空证据。',
    `2. ${manualChecksNote}——JSON schema：`,
    '   { "version": 1, "caseId": <evidence.json 同目录 case.json 的 caseId>, "probeSha256": <probe.json 文件的 sha256 hex>,',
    `     "roundId": "<round.json 的 roundId>", "qName": "${qName}", "arm": "${arm}", "reviewer": "agent:<你的模型名>#${pass}",`,
    '     "items": [ { "id": "<M..>", "state": "...", "reason": "...", "evidence": [...] } ] }',
    `3. 视觉复核（对 initial 机位截图按四轴评分 0–3 分并给理由）：${visualNote}。行 schema：`,
    '   { "reviewer": "agent:<你的模型名>#<pass>", "axes": { "composition": {"score":0-3,"reason":"..."}, "space": {...}, "material": {...}, "detail": {...} } }',
    pass === 2 ? `   聚合文件完整 schema（文档头与 manual 一致）：{ "version": 1, "caseId": ..., "probeSha256": ..., "roundId": ..., "qName": "${qName}", "arm": "${arm}", "anonymousId": "${anonymousId}", "initialSha256": <probe.json hybrid.shots 中 initial 的 sha256>, "reviews": [<第一行（原样）>, <你的行>], "disagreement": "..." }` : '',
    '',
    '## 约束',
    '- 只在上述两个输出文件写盘（都在 report 目录内），不得改动候选交付目录、probe.json 与截图。',
    '- 不确定/未观察到的项如实标 not-observed，不推断、不美化。',
    '- 完成后输出一行总结（判定分布 + 是否有 not-observed）。',
  ].filter(Boolean).join('\n');
}

/** 会话后校验产物存在且可解析；不可解析改存 *.invalid.json 保留审计痕迹（finalize 按缺失处理 → pending）。 */
function quarantineIfInvalid(file) {
  if (!fs.existsSync(file)) return { ok: false, reason: '未产出' };
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ok: true };
  } catch {
    try { fs.renameSync(file, `${file}.invalid.json`); } catch { /* 尽力而为 */ }
    return { ok: false, reason: 'JSON 不可解析（已改名 *.invalid.json 保留审计）' };
  }
}

/** 对一道 hybrid 题的一个臂执行完整复核（2 次独立会话）。幂等：终态产物已存在则跳过。
 *  返回 { status: 'ok' | 'skipped' | 'failed', reason?, sessions? }。 */
async function runArmReview({ qName, arm, packDir, roundDir, model }) {
  const reportDir = path.join(roundDir, qName, 'report', arm);
  const manualFinal = path.join(reportDir, 'manual-review.json');
  const visualFinal = path.join(reportDir, 'visual-review.json');
  if (fs.existsSync(manualFinal) && fs.existsSync(visualFinal)) {
    return { status: 'skipped', reason: '复核产物已存在（幂等跳过）' };
  }
  fs.mkdirSync(reportDir, { recursive: true });
  const anonymousId = makeAnonymousId(qName, arm);
  const sessions = [];
  for (const pass of [1, 2]) {
    const sessionId = crypto.randomUUID();
    const streamPath = path.join(reportDir, `review-pass${pass}-stream.jsonl`);
    const r = await runHeadlessSession({
      sessionId,
      cwd: reportDir,
      promptText: buildReviewPrompt({ qName, arm, packDir, roundDir, reportDir, anonymousId, pass }),
      model,
      timeoutMin: REVIEW_TIMEOUT_MIN,
      streamPath,
    });
    sessions.push({ pass, sessionId, status: r.status, exitCode: r.exitCode, resolvedModel: r.resolvedModel, streamPath });
    if (r.status !== 'completed') {
      return { status: 'failed', reason: `pass${pass} 会话 ${r.status}（exit ${r.exitCode}）`, sessions };
    }
  }
  const checks = [
    quarantineIfInvalid(manualFinal),
    quarantineIfInvalid(visualFinal),
    quarantineIfInvalid(path.join(reportDir, 'manual-review.pass1.json')),
    quarantineIfInvalid(path.join(reportDir, 'visual-row.json')),
  ];
  const bad = checks.find((c) => !c.ok);
  if (bad) return { status: 'failed', reason: `复核产物校验失败：${bad.reason}（finalize 将按缺失处理→pending）`, sessions };
  return { status: 'ok', sessions };
}

module.exports = { runArmReview, buildReviewPrompt, makeAnonymousId, REVIEW_TIMEOUT_MIN };
