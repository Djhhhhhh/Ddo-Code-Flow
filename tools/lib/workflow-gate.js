'use strict';
// tools/lib/workflow-gate.js — 确认门构建、标准兜底选项与 action 白名单校验（07 plan §3）。

const { readTaskConfig } = require('./sources');

// 决议名 = 用户词汇（07 v1.4）：ASCII 词字符 + CJK 基本区，无空格——名字即用户嘴里的词
const DECISION_RE = /^[\w一-鿿][\w一-鿿-]*$/;
// action 四类（07 v1.4）：
//   推进型  next --decision <name>（name 须与本选项 name 一致）
//   转移型  rollback --stage <id> / run finish --status <s>
//   相位内  in-phase（无 CLI 命令，按该相位 prompt 的行为定义处理，不触推进命令）
const NEXT_ACTION_RE = /^next --decision (\S+)$/;
const ROLLBACK_ACTION_RE = /^rollback --stage ([A-Za-z0-9][A-Za-z0-9._-]*)$/;
const FINISH_ACTION_RE = /^run finish --status (done|aborted|failed)$/;
const isLegalAction = (a) =>
  a === 'in-phase' || NEXT_ACTION_RE.test(a) || ROLLBACK_ACTION_RE.test(a) || FINISH_ACTION_RE.test(a);
const isAdvancing = (a) => a.startsWith('next ');

/** 直接后继（兜底 options 的 desc 需要：确认通过后会点亮谁）。 */
function successors(stages, id) {
  return Object.keys(stages).filter((s) => (stages[s].dependOn || []).includes(id));
}

/**
 * 标准二元兜底（任务未声明 gate.options 时）：同意 + 驳回（回滚自身）。
 * 同意的 desc 按真实下一步现算（07 v1.3）：同阶段还有下一相位 →「进入 X（摘要）」；
 * 否则按 DAG →「收尾并点亮 后继」；无后继 →「收尾（run 将完成）」。
 */
function standardOptions(stages, stageId, phase, tasksDir, overlayTasksDir) {
  const cfg = readTaskConfig(tasksDir, stageId, overlayTasksDir);
  const phases = Array.isArray(cfg.phases) ? cfg.phases : [];
  const i = phases.findIndex((p) => String(p.id).padStart(2, '0') === phase);
  let approveDesc;
  if (i !== -1 && i + 1 < phases.length) {
    const np = String(phases[i + 1].id).padStart(2, '0');
    approveDesc = `确认通过：进入 ${stageId}:${np}（${phases[i + 1].summary || np}）`;
  } else {
    const succ = successors(stages, stageId);
    approveDesc = succ.length
      ? `确认通过：${stageId} 收尾并点亮 ${succ.join('、')}`
      : `确认通过：${stageId} 收尾（run 将完成）`;
  }
  return [
    { name: '同意', desc: approveDesc, action: 'next --decision 同意' },
    { name: '驳回', desc: `回滚 ${stageId} 阶段重做`, action: `rollback --stage ${stageId}` },
  ];
}

/**
 * 构建门实例（07 plan §3）：phase 为 human 相位时返回 { phase, openedAt, options }，否则 null。
 * options 来源：任务声明 gate.options 三元组逐字注册（action 白名单 fail fast）／未声明 → 标准二元兜底。
 */
function buildGate(stages, stageId, phase, tasksDir, at, overlayTasksDir) {
  const cfg = readTaskConfig(tasksDir, stageId, overlayTasksDir);
  const phases = Array.isArray(cfg.phases) ? cfg.phases : [];
  const entry = phases.find((p) => String(p.id).padStart(2, '0') === phase);
  if (!entry || entry.type !== 'human') return null;

  const declared = entry.gate && Array.isArray(entry.gate.options) ? entry.gate.options : null;
  let options;
  if (declared && declared.length) {
    const seen = new Set();
    for (const t of declared) {
      const where = `任务 ${stageId} 相位 ${phase} 的 gate.options`;
      if (!t || typeof t.name !== 'string' || !DECISION_RE.test(t.name)) {
        throw new Error(`${where}非法: name=${JSON.stringify(t && t.name)}（须为无空格的用户词汇：字母/数字/下划线/连字符/CJK）`);
      }
      if (seen.has(t.name)) throw new Error(`${where}决议重复: ${t.name}`);
      seen.add(t.name);
      if (typeof t.desc !== 'string' || !t.desc) throw new Error(`${where}决议 ${t.name} 缺少 desc`);
      if (typeof t.action !== 'string' || !isLegalAction(t.action)) {
        throw new Error(
          `${where}决议 ${t.name} 的 action 非法: ${t.action}（须为 next --decision <name> / rollback --stage <id> / run finish --status <s> / in-phase）`
        );
      }
      const m = t.action.match(NEXT_ACTION_RE);
      if (m && m[1] !== t.name) throw new Error(`${where}决议 ${t.name} 的 action 指向其他决议: ${m[1]}`);
    }
    options = declared.map(({ name, desc, action }) => ({ name, desc, action }));
  } else {
    options = standardOptions(stages, stageId, phase, tasksDir, overlayTasksDir);
  }
  return { phase, openedAt: at, options };
}

module.exports = { DECISION_RE, isLegalAction, isAdvancing, standardOptions, buildGate };
