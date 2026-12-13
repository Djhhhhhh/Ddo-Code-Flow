'use strict';
// media-wechat/validate.js — 同步分层校验（硬错拦截缺失/证据溯源/HTML 强制声明/内联安全；软提示提醒 AI 腔/长段/本地补传图/跳过 PNG）。

const fs = require('node:fs');
const path = require('node:path');
const {
  readJsonSafe,
  charLen,
  safeRelPath,
  scanAiCliches,
  checkEvidenceRefs,
  checkMandatoryDisclaimers,
  checkUnsafeHtml,
  resolveVoice,
  resolveDdoHome,
  resolveWorkdir,
} = require('../../shared/validate-common');

const VALID_BLOCKS = ['prose', 'compare', 'flow', 'bento', 'insight', 'checklist', 'metric_table', 'visual_proof', 'boundary_cta'];

module.exports = function validateMediaWechat({ runDir, projectRoot, state }) {
  const errors = [];
  const warnings = [];

  const evRes = readJsonSafe(path.join(runDir, 'evidence-pack.json'));
  if (!evRes.ok) return { ok: false, errors: [`上游 evidence-pack.json 缺失或非法: ${evRes.error}`], warnings };
  const briefRes = readJsonSafe(path.join(runDir, 'content-brief.json'));
  const brief = briefRes.ok ? briefRes.data : {};

  const contentRes = readJsonSafe(path.join(runDir, 'wechat-content.json'));
  if (!contentRes.ok) return { ok: false, errors: [`wechat-content.json 解析失败: ${contentRes.error}`], warnings };
  const c = contentRes.data;

  const articleMdPath = path.join(runDir, 'article.md');
  const articleMd = fs.existsSync(articleMdPath) ? fs.readFileSync(articleMdPath, 'utf8') : '';
  if (!articleMd.trim()) errors.push('article.md 为空');

  if (!String(c.title || '').trim()) errors.push('wechat-content.json 缺少非空 title');
  if (!Array.isArray(c.altTitles) || c.altTitles.length < 3) {
    warnings.push(`备选标题少于 3 个（当前 ${Array.isArray(c.altTitles) ? c.altTitles.length : 0} 个），建议补充以方便 A/B 挑选`);
  }
  if (!String(c.digest || '').trim()) {
    warnings.push('缺少 digest（公众号文章导语摘要）');
  }

  const factIds = Array.isArray(c.citedFactIds) ? [...c.citedFactIds] : [];
  const metricIds = [];
  const visualIds = [];
  const allDisclaimerIds = Array.isArray(c.includedDisclaimerIds) ? [...c.includedDisclaimerIds] : [];

  const sections = Array.isArray(c.sections) ? c.sections : [];
  if (!sections.length) errors.push('wechat-content.json 的 sections 必须为非空数组');

  const textPool = [c.title || '', c.digest || '', articleMd];
  let longParagraphs = 0;
  let scannableParagraphs = 0;
  let highlightedParagraphs = 0;
  let overBoldParagraphs = 0;
  for (const sec of sections) {
    if (!sec || typeof sec !== 'object' || Array.isArray(sec)) { errors.push('sections 含非法条目'); continue; }
    if (sec.blockType && !VALID_BLOCKS.includes(sec.blockType)) {
      errors.push(`小节 "${sec.heading || '?'}" 的 blockType 非法: ${JSON.stringify(sec.blockType)}`);
    }
    if (sec.metricId) metricIds.push(sec.metricId);
    if (sec.visualId) visualIds.push(sec.visualId);
    if (Array.isArray(sec.disclaimerIds)) allDisclaimerIds.push(...sec.disclaimerIds);
    if (Array.isArray(sec.paragraphs)) {
      for (const p of sec.paragraphs) {
        const pStr = String(p || '');
        const pLen = charLen(pStr);
        if (pLen > 350) longParagraphs++;
        if (pLen >= 80) scannableParagraphs++;
        const boldMatches = pStr.match(/\*\*[^*\n]+\*\*/g);
        if (boldMatches && boldMatches.length) {
          highlightedParagraphs++;
          const boldChars = boldMatches.reduce((acc, m) => acc + charLen(m.slice(2, -2)), 0);
          if (pLen >= 40 && boldChars / pLen > 0.55) overBoldParagraphs++;
        }
        textPool.push(p);
      }
    }
    if (sec.heading) textPool.push(sec.heading);
    if (sec.quote) textPool.push(sec.quote);
    if (Array.isArray(sec.items)) textPool.push(...sec.items);
    if (sec.compare && typeof sec.compare === 'object') {
      if (sec.compare.left && Array.isArray(sec.compare.left.items)) textPool.push(...sec.compare.left.items);
      if (sec.compare.right && Array.isArray(sec.compare.right.items)) textPool.push(...sec.compare.right.items);
    }
    if (Array.isArray(sec.steps)) {
      for (const st of sec.steps) textPool.push(typeof st === 'string' ? st : `${st && st.title || ''} ${st && st.detail || ''}`);
    }
    if (Array.isArray(sec.tiles)) {
      for (const t of sec.tiles) textPool.push(typeof t === 'string' ? t : `${t && t.title || ''} ${t && t.detail || ''}`);
    }
  }
  if (longParagraphs > 0) {
    warnings.push(`存在 ${longParagraphs} 个超过 350 字的纯文本长段落，建议拆分以提升公众号移动端阅读体验`);
  }
  if (scannableParagraphs >= 3 && highlightedParagraphs === 0) {
    warnings.push(`正文包含 ${scannableParagraphs} 段较长文字但未标注任何 **重点**，建议每段克制标出 1~2 处关键结论提升扫读性`);
  }
  if (overBoldParagraphs > 0) {
    warnings.push(`存在 ${overBoldParagraphs} 个段落加粗占比超过 55%，建议仅标记核心结论避免整段高亮`);
  }

  errors.push(...checkEvidenceRefs(evRes.data, { factIds, metricIds, visualIds, disclaimerIds: allDisclaimerIds }));

  // 校验渲染产物（wechat/article.html & wechat/cover-235x100.html），仅使用 HTML 产物验证强制声明落盘
  const renderedHtmlTexts = [];
  const requiredHtml = ['wechat/article.html', 'wechat/cover-235x100.html'];
  for (const rel of requiredHtml) {
    const abs = safeRelPath(runDir, rel);
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      errors.push(`缺少公众号渲染产物: ${rel}`);
      continue;
    }
    const html = fs.readFileSync(abs, 'utf8');
    if (!html.trim()) errors.push(`公众号渲染产物为空: ${rel}`);
    errors.push(...checkUnsafeHtml(html, rel));
    if (rel === 'wechat/article.html' && /<\s*style\b/i.test(html)) {
      errors.push('wechat/article.html 含有 <style> 标签（微信公众号编辑器会剥离外部/内部样式表，必须全内联样式）');
    }
    renderedHtmlTexts.push(html);
  }

  const metaRes = readJsonSafe(path.join(runDir, 'render-meta-wechat.json'));
  if (!metaRes.ok) {
    errors.push(`render-meta-wechat.json 解析失败: ${metaRes.error}`);
  } else {
    const meta = metaRes.data;
    if (meta.screenshotSkipped) {
      warnings.push(`公众号封面 PNG 导出已跳过（${meta.skipReason || '未知原因'}），已保留 cover-235x100.html`);
    }
    if (Array.isArray(meta.localImagesToUpload) && meta.localImagesToUpload.length) {
      warnings.push(`粘贴至微信公众平台后台时，请手动上传以下本地配图至素材库: ${meta.localImagesToUpload.join(', ')}`);
    }
    if (Array.isArray(meta.warnings)) {
      for (const w of meta.warnings) {
        if (!warnings.includes(w) && !String(w).includes('已跳过 PNG 导出') && !String(w).includes('手动补传素材库')) {
          warnings.push(w);
        }
      }
    }
  }

  errors.push(...checkMandatoryDisclaimers(evRes.data, c.includedDisclaimerIds, renderedHtmlTexts));

  const cliches = scanAiCliches(textPool.join('\n'));
  if (cliches.length) {
    warnings.push(`命中反 AI 味高频词: ${cliches.map((h) => `「${h.phrase}」×${h.count}`).join('、')}`);
  }
  const voiceInfo = resolveVoice(brief.voice, resolveWorkdir(state, projectRoot), resolveDdoHome());
  if (voiceInfo.warning) warnings.push(voiceInfo.warning);

  return { ok: errors.length === 0, errors, warnings };
};
