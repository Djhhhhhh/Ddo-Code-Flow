'use strict';
// media-xiaohongshu/validate.js — 同步分层校验（硬错拦截 20 字硬限/页码唯一/证据溯源/HTML 强制声明/标签安全；软提示提醒 AI 腔/过密/跳过 PNG）。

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

const VALID_BLOCKS = ['cover', 'compare', 'flow', 'bento', 'insight', 'checklist', 'metric_table', 'visual_proof', 'boundary_cta'];

module.exports = function validateMediaXiaohongshu({ runDir, projectRoot, state }) {
  const errors = [];
  const warnings = [];

  const evRes = readJsonSafe(path.join(runDir, 'evidence-pack.json'));
  if (!evRes.ok) return { ok: false, errors: [`上游 evidence-pack.json 缺失或非法: ${evRes.error}`], warnings };
  const briefRes = readJsonSafe(path.join(runDir, 'content-brief.json'));
  const brief = briefRes.ok ? briefRes.data : {};

  const contentRes = readJsonSafe(path.join(runDir, 'xhs-content.json'));
  if (!contentRes.ok) return { ok: false, errors: [`xhs-content.json 解析失败: ${contentRes.error}`], warnings };
  const c = contentRes.data;

  const notePath = path.join(runDir, 'note.md');
  const noteText = fs.existsSync(notePath) ? fs.readFileSync(notePath, 'utf8') : '';
  if (!noteText.trim()) errors.push('note.md 为空');

  // 1. 标题硬限 <= 20 字符
  const titleLen = charLen(c.title);
  if (titleLen === 0) errors.push('xhs-content.json 缺少非空 title');
  else if (titleLen > 20) errors.push(`小红书主标题超过 20 字符硬限（当前 ${titleLen} 字）: "${c.title}"`);

  if (!Array.isArray(c.altTitles) || c.altTitles.length < 3) {
    warnings.push(`备选标题少于 3 个（当前 ${Array.isArray(c.altTitles) ? c.altTitles.length : 0} 个），建议补充以方便发布测试`);
  } else {
    for (const alt of c.altTitles) {
      if (charLen(alt) > 20) warnings.push(`备选标题超过 20 字: "${alt}"（${charLen(alt)} 字）`);
    }
  }

  // 2. 卡片数量、页码唯一性与引用溯源
  const factIds = Array.isArray(c.citedFactIds) ? [...c.citedFactIds] : [];
  const metricIds = [];
  const visualIds = [];
  const allDisclaimerIds = Array.isArray(c.includedDisclaimerIds) ? [...c.includedDisclaimerIds] : [];

  const cards = Array.isArray(c.cards) ? c.cards : [];
  if (cards.length < 2 || cards.length > 12) {
    errors.push(`小红书卡片数量须在 2~12 张之间（当前 ${cards.length} 张）`);
  }

  const seenPageNos = new Set();
  const textPool = [c.title || '', noteText];
  let repeatRun = 1;
  let prevBlock = '';
  let monotonyWarned = false;
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!card || typeof card !== 'object' || Array.isArray(card)) { errors.push(`cards[${i}] 含非法条目`); continue; }
    const pageNo = card.pageNo === undefined || card.pageNo === null ? i + 1 : card.pageNo;
    if (typeof pageNo !== 'number' || !Number.isInteger(pageNo) || pageNo < 1 || pageNo > 99) {
      errors.push(`cards[${i}].pageNo 非法（须为 1~99 正整数）: ${JSON.stringify(card.pageNo)}`);
    } else if (seenPageNos.has(pageNo)) {
      errors.push(`cards 存在重复 pageNo: ${pageNo}`);
    } else {
      seenPageNos.add(pageNo);
    }

    if (!VALID_BLOCKS.includes(card.blockType)) {
      errors.push(`卡片 ${pageNo} 的 blockType 非法: ${JSON.stringify(card.blockType)}`);
    } else if (card.blockType !== 'visual_proof') {
      if (card.blockType === prevBlock) {
        repeatRun++;
        if (repeatRun >= 3 && !monotonyWarned) {
          warnings.push(`连续 ${repeatRun} 张卡片重复使用同一版式 "${card.blockType}"，建议穿插 compare / flow / bento / metric_table / insight 保持翻页节奏`);
          monotonyWarned = true;
        }
      } else {
        prevBlock = card.blockType;
        repeatRun = 1;
      }
    }
    if (card.metricId) metricIds.push(card.metricId);
    if (card.visualId) visualIds.push(card.visualId);
    if (Array.isArray(card.disclaimerIds)) allDisclaimerIds.push(...card.disclaimerIds);

    if (card.blockType === 'cover') {
      const hasLowerContent = (Array.isArray(card.bento) && card.bento.length > 0)
        || (Array.isArray(card.items) && card.items.length > 0)
        || Boolean(String(card.body || '').trim());
      if (!hasLowerContent) {
        warnings.push(`第 ${pageNo} 张封面缺少下半屏内容（建议补充 bento[] 用户价值贴片），容易出现半屏空洞`);
      }
      if (Array.isArray(card.stats) && card.stats.length) {
        const statText = card.stats.map((s) => `${s && s.value || ''} ${s && s.label || ''}`).join(' ');
        if (/净减|净删|commits?|提交数?|重构行|代码行|删除\s*\d+/i.test(statText)) {
          warnings.push(`第 ${pageNo} 张封面 stats[] 疑似包含作者视角重构统计，建议撤出首屏、改放至 metric_table 演进对照页`);
        }
      }
    }

    const extraTexts = [];
    if (card.quote) extraTexts.push(card.quote);
    if (card.takeaway) extraTexts.push(card.takeaway);
    if (card.compare && typeof card.compare === 'object') {
      if (card.compare.left && Array.isArray(card.compare.left.items)) extraTexts.push(...card.compare.left.items);
      if (card.compare.right && Array.isArray(card.compare.right.items)) extraTexts.push(...card.compare.right.items);
    }
    if (Array.isArray(card.steps)) {
      for (const st of card.steps) extraTexts.push(typeof st === 'string' ? st : `${st && st.title || ''} ${st && st.detail || ''}`);
    }
    if (Array.isArray(card.tiles)) {
      for (const t of card.tiles) extraTexts.push(typeof t === 'string' ? t : `${t && t.title || ''} ${t && t.detail || ''}`);
    }

    const cardBodyLen = charLen(card.body)
      + (Array.isArray(card.items) ? card.items.reduce((acc, s) => acc + charLen(s), 0) : 0);
    if (cardBodyLen > 140) {
      warnings.push(`第 ${pageNo} 张卡片文字偏密（${cardBodyLen} 字 > 140 字），建议精简以防视觉拥挤`);
    }
    textPool.push(card.heading || '', card.subtitle || '', card.body || '', ...(Array.isArray(card.items) ? card.items : []), ...extraTexts);
  }

  errors.push(...checkEvidenceRefs(evRes.data, { factIds, metricIds, visualIds, disclaimerIds: allDisclaimerIds }));

  // 3. 校验渲染留痕与实际 HTML 卡片产物（去重核对数量，且仅收集渲染 HTML 用于强制声明落盘核查）
  const metaRes = readJsonSafe(path.join(runDir, 'render-meta-xiaohongshu.json'));
  const renderedHtmlTexts = [];
  if (!metaRes.ok) {
    errors.push(`render-meta-xiaohongshu.json 解析失败: ${metaRes.error}`);
  } else {
    const meta = metaRes.data;
    const htmlFiles = Array.isArray(meta.htmlFiles) ? meta.htmlFiles : [];
    const uniqueHtmlFiles = new Set(htmlFiles);
    if (cards.length && (htmlFiles.length !== cards.length || uniqueHtmlFiles.size !== cards.length)) {
      errors.push(`渲染 HTML 卡片数（唯一 ${uniqueHtmlFiles.size} / 列表 ${htmlFiles.length}）与 xhs-content.json cards 数（${cards.length}）不一致`);
    }
    for (const rel of uniqueHtmlFiles) {
      const abs = safeRelPath(runDir, rel);
      if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        errors.push(`渲染卡片文件缺失或路径逃逸: ${rel}`);
        continue;
      }
      const html = fs.readFileSync(abs, 'utf8');
      if (!html.trim()) errors.push(`渲染卡片为空: ${rel}`);
      errors.push(...checkUnsafeHtml(html, rel));
      renderedHtmlTexts.push(html);
    }
    if (meta.screenshotSkipped) {
      warnings.push(`小红书卡片 PNG 导出已跳过（${meta.skipReason || '未知原因'}），已保留 HTML 卡片`);
    }
    if (Array.isArray(meta.warnings)) {
      for (const w of meta.warnings) {
        if (!warnings.includes(w) && !String(w).includes('已跳过 PNG 导出')) warnings.push(w);
      }
    }
  }

  // 4. 强制诚实边界声明核查（顶层 includedDisclaimerIds 必须完整登记且真实渲染进卡片 HTML）
  errors.push(...checkMandatoryDisclaimers(evRes.data, c.includedDisclaimerIds, renderedHtmlTexts));

  // 5. 启发式反 AI 味检测 & 人设回退提醒
  const cliches = scanAiCliches(textPool.join('\n'));
  if (cliches.length) {
    warnings.push(`命中反 AI 味高频词: ${cliches.map((h) => `「${h.phrase}」×${h.count}`).join('、')}`);
  }
  const voiceInfo = resolveVoice(brief.voice, resolveWorkdir(state, projectRoot), resolveDdoHome());
  if (voiceInfo.warning) warnings.push(voiceInfo.warning);

  return { ok: errors.length === 0, errors, warnings };
};
