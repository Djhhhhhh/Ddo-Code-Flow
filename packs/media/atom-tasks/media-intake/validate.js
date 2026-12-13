'use strict';
// media-intake/validate.js — 同步校验 evidence-pack.json（硬错拦截缺失/越界/符号链接逃逸/假溯源，软提示提醒缺口与纯观点）。

const fs = require('node:fs');
const path = require('node:path');
const {
  readJsonSafe,
  safeRelPath,
  isRealpathWithin,
  VALID_EVIDENCE_TYPES,
  VALID_SOURCE_MODES,
} = require('../../shared/validate-common');

module.exports = function validateMediaIntake({ runDir }) {
  const errors = [];
  const warnings = [];
  const filePath = path.join(runDir, 'evidence-pack.json');
  const res = readJsonSafe(filePath);
  if (!res.ok) return { ok: false, errors: [`evidence-pack.json 解析失败: ${res.error}`], warnings };

  const data = res.data;
  if (!Array.isArray(data.sourceModes) || !data.sourceModes.length) {
    errors.push('sourceModes 必须为非空数组');
  } else {
    for (const m of data.sourceModes) {
      if (!VALID_SOURCE_MODES.includes(m)) {
        errors.push(`sourceModes 含非法模式: ${JSON.stringify(m)}（可选: ${VALID_SOURCE_MODES.join(', ')}）`);
      }
    }
  }

  if (!Array.isArray(data.facts) || !data.facts.length) {
    errors.push('facts 必须为非空数组，至少包含 1 条事实或观点条目');
  } else {
    const seenFact = new Set();
    let nonUserClaimCount = 0;
    for (const f of data.facts) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) { errors.push('facts 含非法条目'); continue; }
      if (typeof f.id !== 'string' || !f.id.trim()) errors.push('facts 条目缺少 id');
      else if (seenFact.has(f.id)) errors.push(`facts 存在重复 id: ${f.id}`);
      else seenFact.add(f.id);

      if (typeof f.claim !== 'string' || !f.claim.trim()) errors.push(`事实 ${f.id || '?'} 缺少非空 claim`);
      if (!VALID_EVIDENCE_TYPES.includes(f.evidenceType)) {
        errors.push(`事实 ${f.id || '?'} 的 evidenceType 非法: ${JSON.stringify(f.evidenceType)}`);
      } else {
        if (f.evidenceType !== 'user_claim') nonUserClaimCount++;
        if ((f.evidenceType === 'verified_local' || f.evidenceType === 'verified_web')
          && (typeof f.sourceRef !== 'string' || !f.sourceRef.trim())) {
          errors.push(`事实 ${f.id || '?'}（${f.evidenceType}）缺少必填 sourceRef`);
        }
        if (f.evidenceType === 'verified_web' && !f.retrievedAt) {
          warnings.push(`网络事实 ${f.id} 未记录 retrievedAt 检索日期`);
        }
      }
    }
    if (nonUserClaimCount === 0) {
      warnings.push('当前 facts 全部为 user_claim（纯主观观点），下游写作请注意明确第一人称边界，勿包装为客观实测');
    }
  }

  if (Array.isArray(data.metricsTables)) {
    const seenM = new Set();
    for (const m of data.metricsTables) {
      if (!m || typeof m !== 'object' || Array.isArray(m)) { errors.push('metricsTables 含非法条目'); continue; }
      if (typeof m.id !== 'string' || !m.id.trim()) errors.push('metricsTables 条目缺少 id');
      else if (seenM.has(m.id)) errors.push(`metricsTables 存在重复 id: ${m.id}`);
      else seenM.add(m.id);
      if (!Array.isArray(m.columns) || !m.columns.length) errors.push(`指标表 ${m.id || '?'} 缺少 columns`);
      if (!Array.isArray(m.rows) || !m.rows.length) errors.push(`指标表 ${m.id || '?'} 缺少 rows`);
    }
  }

  if (Array.isArray(data.visualAssets)) {
    const seenV = new Set();
    for (const v of data.visualAssets) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) { errors.push('visualAssets 含非法条目'); continue; }
      if (typeof v.id !== 'string' || !v.id.trim()) errors.push('visualAssets 条目缺少 id');
      else if (seenV.has(v.id)) errors.push(`visualAssets 存在重复 id: ${v.id}`);
      else seenV.add(v.id);
      const abs = safeRelPath(runDir, v.path);
      if (!abs) {
        errors.push(`视觉资产 ${v.id || '?'} 路径非法或逃逸 runDir: ${JSON.stringify(v.path)}`);
      } else if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        errors.push(`视觉资产 ${v.id || '?'} 文件不存在: ${v.path}`);
      } else if (!isRealpathWithin(runDir, abs)) {
        errors.push(`视觉资产 ${v.id || '?'} 符号链接逃逸 runDir: ${v.path}`);
      }
    }
  }

  let mandatoryCount = 0;
  if (Array.isArray(data.disclaimers)) {
    const seenD = new Set();
    for (const d of data.disclaimers) {
      if (!d || typeof d !== 'object' || Array.isArray(d)) { errors.push('disclaimers 含非法条目'); continue; }
      if (typeof d.id !== 'string' || !d.id.trim()) errors.push('disclaimers 条目缺少 id');
      else if (seenD.has(d.id)) errors.push(`disclaimers 存在重复 id: ${d.id}`);
      else seenD.add(d.id);
      if (typeof d.text !== 'string' || !d.text.trim()) errors.push(`声明 ${d.id || '?'} 缺少 text`);
      if (d.mandatory === true) mandatoryCount++;
    }
  }

  if (Array.isArray(data.sourceModes) && data.sourceModes.includes('eval-dataset') && mandatoryCount === 0) {
    warnings.push('sourceModes 包含 eval-dataset 但未登记 mandatory: true 诚实边界声明（如来自 eval/bench 请务必透传三段固定声明）');
  }

  if (Array.isArray(data.gaps) && data.gaps.length) {
    warnings.push(`存在 ${data.gaps.length} 项待补素材缺口: ${data.gaps.join('；')}`);
  }

  return { ok: errors.length === 0, errors, warnings };
};
