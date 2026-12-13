'use strict';
// media-brief/validate.js — 校验 content-brief.json 与 evidence-pack.json 的溯源映射、平台/主题枚举与人设可用性。

const path = require('node:path');
const {
  readJsonSafe,
  checkEvidenceRefs,
  resolveVoice,
  resolveDdoHome,
  resolveWorkdir,
  VALID_PLATFORMS,
} = require('../../shared/validate-common');
const { resolveStyle } = require('../../shared/styles');

module.exports = function validateMediaBrief({ runDir, projectRoot, state }) {
  const errors = [];
  const warnings = [];

  const evRes = readJsonSafe(path.join(runDir, 'evidence-pack.json'));
  if (!evRes.ok) return { ok: false, errors: [`上游 evidence-pack.json 缺失或非法: ${evRes.error}`], warnings };
  const briefRes = readJsonSafe(path.join(runDir, 'content-brief.json'));
  if (!briefRes.ok) return { ok: false, errors: [`content-brief.json 解析失败: ${briefRes.error}`], warnings };

  const b = briefRes.data;
  if (!Array.isArray(b.candidateAngles) || b.candidateAngles.length < 1) {
    errors.push('candidateAngles 必须包含至少 1 个切入角度');
  }
  if (!b.selectedAngle || typeof b.selectedAngle !== 'object' || Array.isArray(b.selectedAngle) || !String(b.selectedAngle.title || '').trim()) {
    errors.push('selectedAngle 必须包含非空 title');
  }
  if (typeof b.thesis !== 'string' || !b.thesis.trim()) errors.push('thesis 必须为非空字符串');
  if (typeof b.strangerPitch !== 'string' || !b.strangerPitch.trim()) {
    warnings.push('建议补充 strangerPitch（面向陌生读者的一句话人话定位），避免下游成稿陷入维护者自说自话');
  }
  if (typeof b.audience !== 'string' || !b.audience.trim()) errors.push('audience 必须为非空字符串');
  const styleRes = resolveStyle(b.visualTheme, resolveDdoHome());
  if (!styleRes.ok) {
    errors.push(`visualTheme 非法: ${styleRes.error}`);
  }
  if (!Array.isArray(b.platforms) || !b.platforms.length) {
    errors.push('platforms 必须为非空数组');
  } else {
    for (const p of b.platforms) {
      if (!VALID_PLATFORMS.includes(p)) {
        errors.push(`platforms 含非法平台: ${JSON.stringify(p)}（可选: ${VALID_PLATFORMS.join(', ')}）`);
      }
    }
  }

  if (!Array.isArray(b.storyBeats) || b.storyBeats.length < 2 || b.storyBeats.length > 8) {
    errors.push('storyBeats 数量须在 2~8 条之间');
  } else {
    const factIds = [];
    const metricIds = [];
    const visualIds = [];
    for (const beat of b.storyBeats) {
      if (!beat || typeof beat !== 'object' || Array.isArray(beat)) { errors.push('storyBeats 含非法对象'); continue; }
      if (!String(beat.title || '').trim()) errors.push(`节拍 ${beat.id || '?'} 缺少 title`);
      if (Array.isArray(beat.factIds)) factIds.push(...beat.factIds);
      if (Array.isArray(beat.metricIds)) metricIds.push(...beat.metricIds);
      if (Array.isArray(beat.visualIds)) visualIds.push(...beat.visualIds);
    }
    errors.push(...checkEvidenceRefs(evRes.data, { factIds, metricIds, visualIds }));
  }

  const workdir = resolveWorkdir(state, projectRoot);
  const voiceInfo = resolveVoice(b.voice, workdir, resolveDdoHome());
  if (voiceInfo.warning) warnings.push(voiceInfo.warning);

  const mandatory = (Array.isArray(evRes.data.disclaimers) ? evRes.data.disclaimers : [])
    .filter((d) => d && d.mandatory === true);
  if (mandatory.length) {
    warnings.push(`上游包含 ${mandatory.length} 条强制诚实边界声明（${mandatory.map((d) => d.id).join(', ')}），下游平台成品必须完整呈现`);
  }

  return { ok: errors.length === 0, errors, warnings };
};
