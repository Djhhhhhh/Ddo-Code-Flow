'use strict';
// packs/media/shared/render-html.js — 声明式样式驱动的零依赖组件化 HTML 渲染引擎（对齐 docs/index.html v2.3 开放式编辑级暗黑终端美学）。

const fs = require('node:fs');
const path = require('node:path');
const {
  escapeHtml,
  safeRelPath,
  isRealpathWithin,
  evidenceIndex,
} = require('./validate-common');
const { resolveStyle, DEFAULT_STYLE } = require('./styles');

const DEFAULT_KICKER = {
  cover: 'OVERVIEW',
  compare: 'COMPARE',
  flow: 'PIPELINE',
  bento: 'HIGHLIGHTS',
  insight: 'INSIGHT',
  checklist: 'KEY POINTS',
  metric_table: 'METRICS',
  visual_proof: 'DELIVERABLES',
  boundary_cta: 'NOTES',
  prose: 'SECTION',
};

const DEFAULT_TYPO = {
  xhsKicker: '17px',
  xhsCoverTitle: '52px',
  xhsTitle: '38px',
  xhsSubtitle: '22px',
  xhsLead: '24px',
  xhsBody: '21px',
  xhsStatValue: '38px',
  xhsStatLabel: '16px',
  xhsTableHead: '17px',
  xhsTableCell: '20px',
  xhsFooter: '16px',
  wechatTitle: '23px',
  wechatHeading: '16.5px',
  wechatBody: '14.5px',
  wechatTable: '13.5px',
  wechatCoverTitle: '30px',
  wechatCoverSubtitle: '14.5px',
};

function loadStyleOrThrow(themeName) {
  const res = resolveStyle(themeName || DEFAULT_STYLE);
  if (!res.ok) throw new Error(res.error);
  return res;
}

function typoOf(style) {
  return { ...DEFAULT_TYPO, ...(style.typography || {}) };
}

function dirColor(cellText, c) {
  const s = String(cellText || '');
  if (s.includes('✓') || s.includes('▲')) return c.positive;
  if (s.includes('▼')) {
    if (/克制|精简|精炼|瘦身|减负|降本|提速|省时|减少|收缩|-\d+%/.test(s)) return c.positive;
    return c.negative;
  }
  if (s.includes('✗')) return c.negative;
  if (s.includes('◆')) return c.neutral;
  return c.ink;
}

function assertSafeAssetRelative(runDir, htmlRelDir, asset) {
  const absAsset = safeRelPath(runDir, asset && asset.path);
  if (!absAsset) {
    throw new Error(`视觉资产 ${asset && asset.id} 路径非法或逃逸 runDir: ${JSON.stringify(asset && asset.path)}`);
  }
  if (fs.existsSync(absAsset) && !isRealpathWithin(runDir, absAsset)) {
    throw new Error(`视觉资产 ${asset && asset.id} 符号链接逃逸 runDir: ${JSON.stringify(asset && asset.path)}`);
  }
  const fromDir = path.resolve(runDir, htmlRelDir);
  return path.relative(fromDir, absAsset).split(path.sep).join('/');
}

function leaf(text, useLeaf) {
  const escaped = escapeHtml(text);
  return useLeaf ? `<span leaf="">${escaped}</span>` : escaped;
}

/** 微信公众号轻量内联重点渲染：先全量 HTML 转义，再将 **重点**（兼容内部嵌套 `命令`）与 `命令` 渲染为高对比内联强调与克制深灰蓝无框等宽样式（粘贴安全）。 */
function richLeaf(text, useLeaf, style) {
  const c = (style && style.colors) || {};
  const f = (style && style.fonts) || {};
  const raw = String(text == null ? '' : text);
  if (!raw.includes('**') && !raw.includes('`')) return leaf(raw, useLeaf);
  const isDark = /^#0|^#1/.test(String(c.bg || ''));
  const codeBg = isDark ? '#142034' : (c.surface || '#F1F5F9');
  const codeCol = isDark ? '#DCE9FA' : (c.ink || '#0F172A');
  const renderCodeSpans = (segment) => {
    if (!segment.includes('`')) return leaf(segment, useLeaf);
    return segment.split(/(`[^`\n]+`)/g).filter(Boolean).map((sub) => {
      if (sub.startsWith('`') && sub.endsWith('`') && sub.length > 2) {
        const inner = sub.slice(1, -1);
        return `<code style="font-family:${f.mono || 'monospace'};font-size:12.5px;padding:1px 6px;margin:0 2px;background:${codeBg};border-radius:4px;color:${codeCol};">${leaf(inner, useLeaf)}</code>`;
      }
      return leaf(sub, useLeaf);
    }).join('');
  };
  return raw.split(/(\*\*[^*\n]+\*\*)/g).filter(Boolean).map((tok) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      const inner = tok.slice(2, -2);
      return `<strong style="color:${c.ink || '#EDF3FF'};font-weight:700;padding:0 2px;border-bottom:1px solid ${c.accentLine || '#195B55'};">${renderCodeSpans(inner)}</strong>`;
    }
    return renderCodeSpans(tok);
  }).join('');
}

/**
 * 将条目解析为「高亮主标签 + 次级说明」双层结构：
 * 支持对象 { title, detail }，也自动识别字符串中的中文/英文冒号（如 "media-intake：说明..."）。
 */
function splitStructuredItem(item) {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    return {
      lead: String(item.title || item.label || '').trim(),
      detail: String(item.detail || item.desc || item.body || '').trim(),
    };
  }
  const str = String(item == null ? '' : item).trim();
  const m = str.match(/^([^：:\n]{2,44})[：:]\s*([\s\S]+)$/);
  if (m) return { lead: m[1].trim(), detail: m[2].trim() };
  return { lead: '', detail: str };
}

function ambientCanvasStyle(style) {
  const c = style.colors;
  const d = style.decorations;
  const layers = [];
  const sizes = [];
  if (d.ambientGlow) {
    layers.push(`radial-gradient(960px 640px at 14% 4%, ${c.glowCyan}, transparent 64%)`);
    sizes.push('100% 100%');
    layers.push(`radial-gradient(920px 620px at 88% 96%, ${c.glowMagenta}, transparent 64%)`);
    sizes.push('100% 100%');
    if (c.glowBlue) {
      layers.push(`radial-gradient(680px 500px at 86% 18%, ${c.glowBlue}, transparent 66%)`);
      sizes.push('100% 100%');
    }
  }
  if (d.gridOverlay) {
    const gs = d.gridSize || '52px';
    layers.push(`linear-gradient(${c.gridLine} 1px, transparent 1px)`);
    sizes.push(`${gs} ${gs}`);
    layers.push(`linear-gradient(90deg, ${c.gridLine} 1px, transparent 1px)`);
    sizes.push(`${gs} ${gs}`);
  }
  if (!layers.length) return `background:${c.bg};`;
  return `background-color:${c.bg};background-image:${layers.join(',')};background-size:${sizes.join(',')};`;
}

/**
 * 纯声明式 SVG 景深背景层（零 JS / 零依赖），复刻 docs/index.html 的 3D 感贝塞尔 DAG 管线 + ASCII 字符波浪场。
 * 同画幅几何坐标完全锁定，翻页时背景 100% 稳定零抖动。
 */
function renderCosmicBackdropSvg(style, width, height) {
  const d = style.decorations || {};
  if (!d.dagBackdrop && !d.asciiField) return '';
  const c = style.colors;
  const f = style.fonts;
  const isLandscape = width > height;
  const uid = isLandscape ? 'bgl' : 'bgp';
  const pieces = [];

  pieces.push(
    `<defs>`
    + `<filter id="${uid}glow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
    + `<linearGradient id="${uid}cyan" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${c.accent}" stop-opacity="0"/><stop offset="22%" stop-color="${c.accent}" stop-opacity="0.34"/><stop offset="78%" stop-color="${c.accent}" stop-opacity="0.28"/><stop offset="100%" stop-color="${c.accent}" stop-opacity="0"/></linearGradient>`
    + `<linearGradient id="${uid}mag" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${c.state}" stop-opacity="0"/><stop offset="30%" stop-color="${c.state}" stop-opacity="0.26"/><stop offset="72%" stop-color="${c.state}" stop-opacity="0.22"/><stop offset="100%" stop-color="${c.state}" stop-opacity="0"/></linearGradient>`
    + `</defs>`,
  );

  // 1) ASCII 字符波浪场（坐标完全锁定，不随页码漂移）
  if (d.asciiField) {
    const glyphs = ['·', ':', '+', '#', '◆', '·', ':', '0', '1', '+'];
    const asciiNodes = [];
    if (isLandscape) {
      for (let gx = 460; gx <= 884; gx += 34) {
        for (let gy = 56; gy <= 350; gy += 34) {
          const wave = Math.sin(gx * 0.012) * Math.cos(gy * 0.018);
          if (wave < -0.22) continue;
          const idx = Math.abs(Math.round(gx * 0.13 + gy * 0.07)) % glyphs.length;
          const ch = glyphs[idx];
          const isAccent = ch === '◆' || (idx === 3 && wave > 0.45);
          const isState = ch === '#' && wave > 0.6;
          const color = isState ? c.state : (isAccent ? c.accent : c.dim);
          const op = Math.min(0.30, Math.max(0.06, ((gx - 420) / 480) * 0.21 + wave * 0.08)).toFixed(2);
          asciiNodes.push(`<text x="${gx}" y="${gy}" fill="${color}" opacity="${op}" font-size="13">${ch}</text>`);
        }
      }
    } else {
      // 底部平静地平线波浪带（锁定在 y=1110..1404，绝不侵入正文阅读区）
      for (let gx = 40; gx <= 1040; gx += 46) {
        for (let gy = 1110; gy <= 1404; gy += 42) {
          const depth = (gy - 1090) / 330;
          const wave = Math.sin(gx * 0.0085) * 0.5 + Math.cos(gy * 0.014) * 0.5;
          if (wave < -0.2 && depth < 0.45) continue;
          const idx = Math.abs(Math.round(gx * 0.09 + gy * 0.05)) % glyphs.length;
          const ch = glyphs[idx];
          const isAccent = ch === '◆' || (ch === '+' && wave > 0.42);
          const isState = ch === '#' && wave > 0.55 && gx > 540;
          const color = isState ? c.state : (isAccent ? c.accent : c.dim);
          const op = Math.min(0.26, Math.max(0.05, depth * 0.21 + wave * 0.06)).toFixed(2);
          asciiNodes.push(`<text x="${gx}" y="${gy}" fill="${color}" opacity="${op}" font-size="14">${ch}</text>`);
        }
      }
      // 右上留白区稀疏星尘（锁定在 x=720..1040, y=156..316）
      for (let gx = 720; gx <= 1040; gx += 52) {
        for (let gy = 156; gy <= 316; gy += 48) {
          const wave = Math.sin(gx * 0.015 + gy * 0.02);
          if (wave < 0.18) continue;
          const ch = glyphs[Math.abs(gx + gy) % 5];
          const color = ch === '◆' ? c.accent : c.dim;
          asciiNodes.push(`<text x="${gx}" y="${gy}" fill="${color}" opacity="${(0.06 + wave * 0.09).toFixed(2)}" font-size="13">${ch}</text>`);
        }
      }
    }
    pieces.push(`<g font-family="${escapeHtml(f.mono)}" text-anchor="middle">${asciiNodes.join('')}</g>`);
  }

  // 2) 全幅锁定贝塞尔 DAG 管线 + 青色节点 ● & 品红确认门 ◆
  if (d.dagBackdrop) {
    if (isLandscape) {
      pieces.push(
        `<g fill="none" stroke-linecap="round">`
        + `<path d="M 330 292 C 470 292, 510 124, 656 124 C 774 124, 824 190, 940 190" stroke="url(#${uid}cyan)" stroke-width="1.6"/>`
        + `<path d="M 390 338 C 525 338, 565 232, 704 232 C 804 232, 848 278, 940 278" stroke="url(#${uid}cyan)" stroke-width="1.2" opacity="0.78"/>`
        + `<path d="M 470 156 C 570 156, 616 232, 704 232 C 792 232, 838 124, 940 124" stroke="url(#${uid}mag)" stroke-width="1.3"/>`
        + `</g>`
        + `<g filter="url(#${uid}glow)">`
        + `<circle cx="656" cy="124" r="4.4" fill="${c.accent}" opacity="0.82"/>`
        + `<circle cx="656" cy="124" r="12" fill="${c.accent}" opacity="0.14"/>`
        + `<circle cx="824" cy="190" r="3.4" fill="${c.accent}" opacity="0.65"/>`
        + `<rect x="698" y="226" width="11" height="11" rx="1.5" transform="rotate(45 704 232)" fill="${c.state}" opacity="0.82"/>`
        + `<circle cx="704" cy="232" r="14" fill="${c.state}" opacity="0.13"/>`
        + `</g>`,
      );
    } else {
      const y1 = 212;
      const y2 = 1235;
      pieces.push(
        `<g fill="none" stroke-linecap="round">`
        // 上部右上留白区锁定弧线（不压左侧标题）
        + `<path d="M 220 ${y1 + 60} C 430 ${y1 + 60}, 580 ${y1 - 32}, 810 ${y1 - 32} C 930 ${y1 - 32}, 1010 ${y1 + 20}, 1120 ${y1 + 20}" stroke="url(#${uid}cyan)" stroke-width="1.4" opacity="0.82"/>`
        + `<path d="M 380 ${y1 + 8} C 560 ${y1 + 8}, 690 ${y1 + 62}, 895 ${y1 + 62} C 990 ${y1 + 62}, 1045 ${y1 + 10}, 1120 ${y1 + 10}" stroke="url(#${uid}mag)" stroke-width="1.15" opacity="0.75"/>`
        // 底部地平线宽幅锁定 DAG 流水线（固定在 y=1180..1330，与底部留白完美呼应）
        + `<path d="M -40 ${y2 + 52} C 180 ${y2 + 52}, 260 ${y2 - 52}, 460 ${y2 - 52} C 660 ${y2 - 52}, 740 ${y2 + 28}, 940 ${y2 + 28} C 1020 ${y2 + 28}, 1070 ${y2 - 12}, 1120 ${y2 - 12}" stroke="url(#${uid}cyan)" stroke-width="1.75"/>`
        + `<path d="M -40 ${y2 - 16} C 200 ${y2 - 16}, 300 ${y2 + 72}, 540 ${y2 + 72} C 740 ${y2 + 72}, 820 ${y2 - 34}, 1120 ${y2 - 34}" stroke="url(#${uid}cyan)" stroke-width="1.25" opacity="0.76"/>`
        + `<path d="M 120 ${y2 + 88} C 320 ${y2 + 88}, 410 ${y2 + 12}, 640 ${y2 + 12} C 820 ${y2 + 12}, 920 ${y2 + 78}, 1120 ${y2 + 78}" stroke="url(#${uid}mag)" stroke-width="1.35"/>`
        + `</g>`
        + `<g filter="url(#${uid}glow)">`
        // 右上留白节点
        + `<circle cx="810" cy="${y1 - 32}" r="4.2" fill="${c.accent}" opacity="0.72"/>`
        + `<circle cx="810" cy="${y1 - 32}" r="13" fill="${c.accent}" opacity="0.12"/>`
        + `<rect x="890" y="${y1 + 57}" width="10" height="10" rx="1.5" transform="rotate(45 895 ${y1 + 62})" fill="${c.state}" opacity="0.7"/>`
        + `<circle cx="895" cy="${y1 + 62}" r="12" fill="${c.state}" opacity="0.11"/>`
        // 底部地平线节点
        + `<circle cx="235" cy="${y2 + 12}" r="4.2" fill="${c.accent}" opacity="0.7"/>`
        + `<circle cx="460" cy="${y2 - 52}" r="5" fill="${c.accent}" opacity="0.82"/>`
        + `<circle cx="460" cy="${y2 - 52}" r="14" fill="${c.accent}" opacity="0.13"/>`
        + `<rect x="634" y="${y2 + 6}" width="12" height="12" rx="1.5" transform="rotate(45 640 ${y2 + 12})" fill="${c.state}" opacity="0.84"/>`
        + `<circle cx="640" cy="${y2 + 12}" r="15" fill="${c.state}" opacity="0.13"/>`
        + `<circle cx="940" cy="${y2 + 28}" r="4.6" fill="${c.accent}" opacity="0.76"/>`
        + `<circle cx="940" cy="${y2 + 28}" r="13" fill="${c.accent}" opacity="0.11"/>`
        + `<circle cx="540" cy="${y2 + 72}" r="3.4" fill="${c.accent}" opacity="0.56"/>`
        + `</g>`,
      );
    }
  }

  return `<svg aria-hidden="true" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;">${pieces.join('')}</svg>`;
}

function hairlineDivider(style, margin = '0') {
  const c = style.colors;
  const d = style.decorations;
  if (d.hairlineGradient) {
    return `<div style="height:1px;margin:${margin};background:linear-gradient(90deg,transparent,${c.lineAlpha || c.line} 20%,${c.accentLine} 50%,${c.lineAlpha || c.line} 80%,transparent);"></div>`;
  }
  return `<div style="height:1px;margin:${margin};background:${c.lineAlpha || c.line};"></div>`;
}

/** Ddo-Code-Flow 开放式发光星座徽标（直接对齐 docs/index.html Hero/Navbar 风格，无厚重方盒）。 */
function brandLogoLockup(style, { size = 46, wordmarkSize = 23, sub = '' } = {}) {
  const c = style.colors;
  const f = style.fonts;
  const name = style.brandName || 'Ddo-Code-Flow';
  const isDark = /^#0|^#1/.test(String(c.bg || ''));
  const svg = `<svg width="${size}" height="${size}" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" style="display:block;flex-shrink:0;${isDark ? 'filter:drop-shadow(0 0 12px rgba(46,230,197,0.42));' : ''}">`
    + `<g fill="${c.ink}"><circle cx="32" cy="60" r="8"/><circle cx="50" cy="43" r="8"/><circle cx="67" cy="56" r="4.8" opacity="0.9"/><circle cx="22" cy="45" r="2.8" opacity="0.55"/><circle cx="74" cy="36" r="2.6" opacity="0.5"/></g>`
    + `<g fill="none" stroke="${c.accent}" stroke-width="3.6" stroke-linecap="round" opacity="0.95"><path d="M37.5 55.5 C42 50.5 44.5 48.5 46 47"/><path d="M55 47.5 C60 51.5 62.5 53.5 64.5 54.5"/></g>`
    + `</svg>`;
  return `<div style="display:flex;align-items:center;gap:14px;">`
    + svg
    + `<div>`
    + `<div style="font-family:${f.sans};font-size:${wordmarkSize}px;font-weight:700;letter-spacing:-0.025em;color:${c.ink};line-height:1.1;${isDark ? 'text-shadow:0 0 28px rgba(46,230,197,0.22);' : ''}">${escapeHtml(name)}</div>`
    + (sub ? `<div style="margin-top:3px;font-family:${f.mono};font-size:11.5px;color:${c.dim};letter-spacing:0.12em;">${escapeHtml(sub)}</div>` : '')
    + `</div></div>`;
}

/** 精致 .mini-win 暗黑玻璃终端窗（对齐 docs/index.html 首屏终端窗；浅色主题自动降级为开放排版）。 */
function renderTerminalPanel(innerHtml, style, { title = 'session', badge = '', accentColor = '' } = {}) {
  const c = style.colors;
  const f = style.fonts;
  const d = style.decorations;
  const l = style.layout;
  if (!d.terminalPanel) {
    return `<div>${innerHtml}</div>`;
  }
  const borderCol = accentColor ? accentColor : (c.panelBorder || c.lineAlpha || c.line);
  const badgeCol = accentColor ? accentColor : c.accent;
  const head = d.showMacWindowChrome
    ? `<div style="display:flex;align-items:center;gap:12px;padding:13px 22px;background:${c.panelHeadBg || c.surface};border-bottom:1px solid ${c.lineAlpha || c.line};font-family:${f.mono};font-size:14px;color:${c.dim};">`
      + `<div style="display:flex;gap:8px;flex-shrink:0;"><span style="width:10px;height:10px;border-radius:50%;background:#F87171;opacity:0.88;"></span><span style="width:10px;height:10px;border-radius:50%;background:#F5B942;opacity:0.88;"></span><span style="width:10px;height:10px;border-radius:50%;background:#34D399;opacity:0.88;"></span></div>`
      + `<span style="margin-left:4px;color:${c.dim};">${escapeHtml(title)}</span>`
      + (badge ? `<span style="margin-left:auto;color:${badgeCol};font-weight:600;letter-spacing:0.06em;">${escapeHtml(badge)}</span>` : '')
      + `</div>`
    : '';
  return `<div style="background:${c.panelBg || c.surfaceDeep};border:1px solid ${borderCol};border-radius:${l.cardRadius || '14px'};box-shadow:0 24px 64px rgba(0,0,0,0.56);overflow:hidden;">`
    + head
    + `<div style="padding:24px 30px;">${innerHtml}</div>`
    + `</div>`;
}

function renderOpenStats(stats, style) {
  if (!Array.isArray(stats) || !stats.length) return '';
  const c = style.colors;
  const f = style.fonts;
  const ty = typoOf(style);
  const isDark = /^#0|^#1/.test(String(c.bg || ''));
  const cols = stats.map((st, idx) => (
    `<div style="flex:1;padding:4px 24px 4px ${idx === 0 ? '0' : '24px'};${idx === 0 ? '' : `border-left:1px solid ${c.lineAlpha || c.line};`}">`
    + `<div style="font-family:${f.mono};font-size:${ty.xhsStatValue};font-weight:700;line-height:1.05;color:${c.accent};${isDark ? 'text-shadow:0 0 22px rgba(46,230,197,0.34);' : ''}">${escapeHtml(st.value)}</div>`
    + `<div style="margin-top:8px;font-size:${ty.xhsStatLabel};color:${c.dim};letter-spacing:0.03em;">${escapeHtml(st.label)}</div>`
    + `</div>`
  )).join('');
  return `<div style="display:flex;align-items:stretch;padding:4px 0 24px;border-bottom:1px solid ${c.lineAlpha || c.line};">${cols}</div>`;
}

function renderMetricTableHtml(table, style, { compact = false, useLeaf = false } = {}) {
  const c = style.colors;
  const f = style.fonts;
  const ty = typoOf(style);
  const line = useLeaf ? c.line : (c.lineAlpha || c.line);
  const cellPad = compact ? '20px 16px' : '11px 12px';
  const fontSize = compact ? ty.xhsTableCell : ty.wechatTable;
  const headSize = compact ? ty.xhsTableHead : '12px';
  const cols = Array.isArray(table.columns) ? table.columns : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const headCells = cols.map((col, idx) => (
    `<th style="text-align:left;padding:${cellPad};${idx === 0 ? 'padding-left:0;' : ''}color:${c.dim};font-family:${f.mono};font-weight:600;font-size:${headSize};letter-spacing:0.05em;border-bottom:1px solid ${c.accentLine};">${leaf(col, useLeaf)}</th>`
  )).join('');
  const bodyRows = rows.map((row) => {
    const tds = (Array.isArray(row) ? row : []).map((cell, cIdx) => {
      const color = cIdx === 0 ? c.ink : dirColor(cell, c);
      const weight = cIdx === 0 || color === c.positive || color === c.negative ? '700' : '500';
      const font = cIdx === 0 ? f.sans : f.mono;
      return `<td style="padding:${cellPad};${cIdx === 0 ? 'padding-left:0;' : ''}color:${color};font-family:${font};font-weight:${weight};font-size:${fontSize};border-bottom:1px dashed ${line};word-break:break-word;">${leaf(cell, useLeaf)}</td>`;
    }).join('');
    return `<tr>${tds}</tr>`;
  }).join('');
  return `<table style="width:100%;border-collapse:collapse;margin:0;background:transparent;"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
}

function renderStructuredListXhs(items, style) {
  const c = style.colors;
  const f = style.fonts;
  const d = style.decorations;
  const ty = typoOf(style);
  const line = c.lineAlpha || c.line;
  const inPanel = !!d.terminalPanel;
  const rows = items.map((raw, i) => {
    const { lead, detail } = splitStructuredItem(raw);
    const num = String(i + 1).padStart(2, '0');
    const isLast = i === items.length - 1;
    const borderCss = inPanel && isLast ? '' : `border-bottom:1px dashed ${line};`;
    const padCss = i === 0 ? '4px 0 22px' : (isLast ? '22px 0 22px' : '22px 0');
    const content = lead
      ? `<div style="flex:1;"><div style="font-size:${ty.xhsLead};font-weight:700;line-height:1.38;color:${c.ink};">${escapeHtml(lead)}</div><div style="margin-top:6px;font-size:${ty.xhsBody};line-height:1.64;color:${c.body};">${escapeHtml(detail)}</div></div>`
      : `<div style="flex:1;font-size:${ty.xhsBody};line-height:1.66;color:${c.body};">${escapeHtml(detail)}</div>`;
    return `<div style="display:flex;align-items:flex-start;gap:18px;padding:${padCss};${borderCss}">`
      + `<span style="flex-shrink:0;font-family:${f.mono};font-size:18px;font-weight:700;line-height:1.5;color:${c.accent};padding-top:2px;">${num}</span>`
      + `${content}</div>`;
  }).join('\n');
  return `<div>${rows}</div>`;
}

function tileStyle(style, extra = '') {
  const c = style.colors;
  const r = (style.layout && style.layout.cardRadius) || '12px';
  return `background:${c.tileBg || c.surfaceAlpha || c.surface};border:1px solid ${c.tileBorder || c.lineAlpha || c.line};border-radius:${r};${extra}`;
}

/** Hero Hook 封面流程节点链（media-intake → media-brief → parallel XHS/WeChat）。 */
function renderFlowNodesStripXhs(nodes, style) {
  if (!Array.isArray(nodes) || !nodes.length) return '';
  const c = style.colors;
  const f = style.fonts;
  const chips = nodes.map((n, i) => {
    const isLast = i === nodes.length - 1;
    const chip = `<span style="display:inline-flex;align-items:center;gap:8px;padding:11px 18px;${tileStyle(style, `border-color:${isLast ? c.accentLine : (c.tileBorder || c.lineAlpha || c.line)};`)}font-family:${f.mono};font-size:16px;font-weight:600;color:${isLast ? c.accent : c.ink};">`
      + `<span style="color:${c.accent};font-size:13px;">${String(i + 1).padStart(2, '0')}</span>`
      + `<span>${escapeHtml(n)}</span></span>`;
    const arrow = isLast ? '' : `<span style="font-family:${f.mono};font-size:18px;color:${c.accent};opacity:0.75;">→</span>`;
    return chip + arrow;
  }).join('');
  return `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px;">${chips}</div>`;
}

/** Split Comparison（左右红青对照，超轻发丝玻璃贴片）。 */
function renderCompareXhs(compare, style) {
  if (!compare || typeof compare !== 'object') return '';
  const c = style.colors;
  const f = style.fonts;
  const ty = typoOf(style);
  const line = c.lineAlpha || c.line;
  const buildCol = (side, isRight) => {
    if (!side || typeof side !== 'object') return '';
    const accent = isRight ? c.accent : c.negative;
    const glyph = isRight ? '✓' : '✗';
    const topLine = isRight ? c.accent : (c.dangerLine || c.negative);
    const items = Array.isArray(side.items) ? side.items : [];
    const rows = items.map((raw, idx) => {
      const { lead, detail } = splitStructuredItem(raw);
      const sep = idx === items.length - 1 ? '' : `border-bottom:1px dashed ${line};`;
      const body = lead
        ? `<div style="font-size:20px;font-weight:700;line-height:1.38;color:${isRight ? c.ink : c.body};">${escapeHtml(lead)}</div><div style="margin-top:5px;font-size:18px;line-height:1.6;color:${isRight ? c.body : c.dim};">${escapeHtml(detail)}</div>`
        : `<div style="font-size:19px;line-height:1.62;color:${isRight ? c.body : c.dim};">${escapeHtml(detail)}</div>`;
      return `<div style="padding:18px 0;${sep}">${body}</div>`;
    }).join('');
    return `<div style="${tileStyle(style, `border-top:2px solid ${topLine};padding:24px 26px;display:flex;flex-direction:column;`)}">`
      + `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-bottom:16px;border-bottom:1px solid ${line};">`
      + `<div style="display:flex;align-items:center;gap:10px;font-family:${f.mono};font-size:17px;font-weight:700;color:${accent};letter-spacing:0.06em;"><span>${glyph}</span><span>${escapeHtml(side.label || (isRight ? 'AFTER' : 'BEFORE'))}</span></div>`
      + (side.badge ? `<span style="font-family:${f.mono};font-size:13px;color:${c.dim};">${escapeHtml(side.badge)}</span>` : '')
      + `</div>`
      + `<div style="flex:1;">${rows}</div>`
      + `</div>`;
  };
  return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:22px;align-items:stretch;">${buildCol(compare.left, false)}${buildCol(compare.right, true)}</div>`;
}

/** Step Flow / Timeline（纵向青色轴线串联编号节点 + 超轻发丝玻璃贴片步骤卡）。 */
function renderFlowXhs(rawSteps, style) {
  const c = style.colors;
  const f = style.fonts;
  const ty = typoOf(style);
  const steps = (Array.isArray(rawSteps) ? rawSteps : []).map((s, i) => {
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      return {
        num: s.num || String(i + 1).padStart(2, '0'),
        title: String(s.title || s.label || '').trim(),
        badge: String(s.badge || s.tag || '').trim(),
        detail: String(s.detail || s.desc || '').trim(),
        accent: s.accent === 'magenta' ? c.state : c.accent,
      };
    }
    const { lead, detail } = splitStructuredItem(s);
    return {
      num: String(i + 1).padStart(2, '0'),
      title: lead || `Step ${i + 1}`,
      badge: '',
      detail,
      accent: c.accent,
    };
  });
  if (!steps.length) return '';

  const rows = steps.map((st, i) => {
    const isLast = i === steps.length - 1;
    const isMag = st.accent === c.state;
    const nodeRing = isMag ? c.stateLine : c.accentLine;
    const nodeBg = isMag ? (c.stateAlpha || c.stateTint) : (c.accentAlpha || c.accentTint);
    const axis = isLast
      ? ''
      : `<div style="width:2px;flex:1;margin:8px 0;background:linear-gradient(180deg,${c.accentLine},${c.lineAlpha || c.line});"></div>`;
    return `<div style="display:flex;align-items:stretch;gap:22px;">`
      + `<div style="width:48px;display:flex;flex-direction:column;align-items:center;flex-shrink:0;">`
      + `<div style="width:44px;height:44px;border-radius:50%;background:${nodeBg};border:1.5px solid ${nodeRing};display:flex;align-items:center;justify-content:center;font-family:${f.mono};font-size:16px;font-weight:700;color:${st.accent};flex-shrink:0;">${escapeHtml(st.num)}</div>`
      + axis
      + `</div>`
      + `<div style="flex:1;margin-bottom:${isLast ? '0' : '20px'};${tileStyle(style, `padding:22px 26px;border-left:2px solid ${st.accent};`)}">`
      + `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">`
      + `<div style="font-size:${ty.xhsLead};font-weight:700;line-height:1.34;color:${c.ink};">${escapeHtml(st.title)}</div>`
      + (st.badge ? `<span style="font-family:${f.mono};font-size:13.5px;font-weight:600;color:${st.accent};letter-spacing:0.08em;text-transform:uppercase;flex-shrink:0;">${escapeHtml(st.badge)}</span>` : '')
      + `</div>`
      + (st.detail ? `<div style="margin-top:8px;font-size:${ty.xhsBody};line-height:1.62;color:${c.body};">${escapeHtml(st.detail)}</div>` : '')
      + `</div></div>`;
  }).join('\n');
  return `<div>${rows}</div>`;
}

/** Bento Grid（便当盒非对称 / 2×2 网格贴片，支持 span: 2 宽主格）。 */
function renderBentoXhs(rawTiles, style) {
  const c = style.colors;
  const f = style.fonts;
  const ty = typoOf(style);
  const isDark = /^#0|^#1/.test(String(c.bg || ''));
  const tiles = (Array.isArray(rawTiles) ? rawTiles : []).map((t, i) => {
    if (t && typeof t === 'object' && !Array.isArray(t)) return t;
    const { lead, detail } = splitStructuredItem(t);
    return { tag: String(i + 1).padStart(2, '0'), title: lead || detail, detail: lead ? detail : '' };
  });
  if (!tiles.length) return '';

  const cells = tiles.map((t) => {
    const isHero = Number(t.span) === 2;
    const accent = t.accent === 'magenta' ? c.state : c.accent;
    const borderExtra = isHero ? `grid-column:span 2;border-top:2px solid ${accent};` : '';
    return `<div style="${tileStyle(style, `${borderExtra}padding:${isHero ? '26px 28px' : '24px 24px'};display:flex;flex-direction:column;justify-content:space-between;gap:12px;`)}">`
      + `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;">`
      + (t.tag ? `<span style="font-family:${f.mono};font-size:14px;font-weight:600;letter-spacing:0.1em;color:${accent};text-transform:uppercase;">${escapeHtml(t.tag)}</span>` : '<span></span>')
      + (t.stat ? `<span style="font-family:${f.mono};font-size:24px;font-weight:700;color:${accent};${isDark ? 'text-shadow:0 0 18px rgba(46,230,197,0.3);' : ''}">${escapeHtml(t.stat)}</span>` : '')
      + `</div>`
      + `<div>`
      + (t.title ? `<div style="font-size:${isHero ? '25px' : '22px'};font-weight:700;line-height:1.35;color:${c.ink};">${escapeHtml(t.title)}</div>` : '')
      + (t.detail ? `<div style="margin-top:8px;font-size:${isHero ? '20px' : '18.5px'};line-height:1.62;color:${c.body};">${escapeHtml(t.detail)}</div>` : '')
      + `</div></div>`;
  }).join('\n');
  return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:20px;">${cells}</div>`;
}

/** 原子 KPI 贴片行（搭配 metric_table 上方抓焦点）。 */
function renderKpiRowXhs(kpis, style) {
  if (!Array.isArray(kpis) || !kpis.length) return '';
  const c = style.colors;
  const f = style.fonts;
  const isDark = /^#0|^#1/.test(String(c.bg || ''));
  const cells = kpis.map((k) => {
    const toneColor = k.tone === 'negative' ? c.negative : (k.tone === 'neutral' ? c.dim : c.accent);
    const deltaColor = dirColor(k.delta || '', c);
    return `<div style="flex:1;${tileStyle(style, 'padding:20px 22px;display:flex;flex-direction:column;gap:8px;')}">`
      + `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">`
      + `<span style="font-family:${f.mono};font-size:32px;font-weight:700;line-height:1.05;color:${toneColor};${isDark && toneColor === c.accent ? 'text-shadow:0 0 18px rgba(46,230,197,0.3);' : ''}">${escapeHtml(k.value || '')}</span>`
      + (k.delta ? `<span style="font-family:${f.mono};font-size:15px;font-weight:700;color:${deltaColor};">${escapeHtml(k.delta)}</span>` : '')
      + `</div>`
      + `<div style="font-size:16px;color:${c.dim};line-height:1.4;">${escapeHtml(k.label || '')}</div>`
      + `</div>`;
  }).join('');
  return `<div style="display:flex;gap:18px;align-items:stretch;">${cells}</div>`;
}

/** 普通页克制尾注（紧贴主内容下方，无悬浮绿底框）；末页显式收尾提示复用同质超轻发丝玻璃贴片（不硬编码反问/DISCUSS 标题）。 */
function renderBottomCalloutXhs(lines, style, { asCta = false, label = '' } = {}) {
  const c = style.colors;
  const f = style.fonts;
  const line = c.lineAlpha || c.line;
  const items = Array.isArray(lines) ? lines.filter(Boolean) : [lines].filter(Boolean);
  if (!items.length) return '';
  if (asCta) {
    const inner = items.map((q) => (
      `<p style="margin:0;font-size:21px;line-height:1.58;color:${c.ink};font-weight:600;">${escapeHtml(q)}</p>`
    )).join('<div style="height:10px;"></div>');
    const head = label
      ? `<div style="margin-bottom:10px;font-family:${f.mono};font-size:13.5px;font-weight:600;letter-spacing:0.14em;color:${c.accent};text-transform:uppercase;">${escapeHtml(label)}</div>`
      : '';
    return `<div style="margin-top:8px;${tileStyle(style, `padding:24px 28px;border-left:2px solid ${c.accent};`)}">${head}${inner}</div>`;
  }
  const inner = items.map((q) => (
    `<p style="margin:0;font-size:18.5px;line-height:1.62;color:${c.dim};"><span style="font-family:${f.mono};color:${c.accent};margin-right:10px;">→</span>${escapeHtml(q)}</p>`
  )).join('<div style="height:8px;"></div>');
  return `<div style="margin-top:4px;padding-top:18px;border-top:1px dashed ${line};">${inner}</div>`;
}

function renderXhsCardBody(card, idx, style, runDir) {
  const c = style.colors;
  const f = style.fonts;
  const d = style.decorations;
  const l = style.layout;
  const ty = typoOf(style);
  const line = c.lineAlpha || c.line;
  const isDark = /^#0|^#1/.test(String(c.bg || ''));
  const type = card.blockType || 'insight';
  const bullet = escapeHtml(d.bulletGlyph || '◆');
  const contentParts = [];
  let bottomCallout = '';

  // Hero Cover（纯粹英雄钩子页：超大主标 + 导语 + 3 列发光 KPI + 紧凑流程标签带，不堆长清单）
  if (type === 'cover') {
    const heroHead = `<div style="padding-top:34px;padding-bottom:32px;border-bottom:1px solid ${line};">`
      + (card.eyebrow ? `<p style="margin:0 0 18px;font-family:${f.mono};font-size:16px;font-weight:600;letter-spacing:0.16em;color:${c.accent};text-transform:uppercase;">${escapeHtml(card.eyebrow)}</p>` : '')
      + `<h1 style="margin:0;font-size:60px;line-height:1.18;font-weight:700;letter-spacing:-0.03em;color:${c.ink};word-break:break-word;white-space:pre-line;${isDark ? 'text-shadow:0 0 42px rgba(46,230,197,0.2);' : ''}">${escapeHtml(card.heading || '')}</h1>`
      + (card.subtitle ? `<p style="margin:24px 0 0;font-size:24px;line-height:1.62;color:${c.body};max-width:860px;">${escapeHtml(card.subtitle)}</p>` : '')
      + `</div>`;
    if (Array.isArray(card.stats) && card.stats.length) {
      contentParts.push(renderOpenStats(card.stats, style));
    }
    if (Array.isArray(card.flowNodes) && card.flowNodes.length) {
      contentParts.push(
        `<div>`
        + `<div style="margin-bottom:14px;font-family:${f.mono};font-size:14px;color:${c.dim};letter-spacing:0.12em;text-transform:uppercase;">PIPELINE</div>`
        + renderFlowNodesStripXhs(card.flowNodes, style)
        + `</div>`,
      );
    }
    if (Array.isArray(card.bento) && card.bento.length) {
      contentParts.push(renderBentoXhs(card.bento, style));
    } else if (Array.isArray(card.items) && card.items.length && !(Array.isArray(card.flowNodes) && card.flowNodes.length)) {
      contentParts.push(renderStructuredListXhs(card.items, style));
    }
    if (card.body) {
      contentParts.push(`<div style="padding:20px 26px;border-left:3px solid ${c.accent};background:${c.accentAlpha || 'transparent'};border-radius:0 10px 10px 0;font-size:21px;line-height:1.7;color:${c.body};white-space:pre-line;">${escapeHtml(card.body)}</div>`);
    }
    if (card.takeaway) bottomCallout = renderBottomCalloutXhs(card.takeaway, style);
    return `${heroHead}\n<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-start;gap:34px;padding-top:32px;">\n${contentParts.join('\n')}\n${bottomCallout}\n</div>`;
  }

  // 内页统一 Band 2：固定高度标题与导语锚点区 + 统一底发丝基准线（翻页零跳动）
  const titleBand = `<div style="height:152px;box-sizing:border-box;padding-bottom:22px;border-bottom:1px solid ${line};display:flex;flex-direction:column;justify-content:flex-start;flex-shrink:0;">`
    + (card.heading ? `<h2 style="margin:0;font-size:${ty.xhsTitle};line-height:1.24;font-weight:700;letter-spacing:-0.025em;color:${c.ink};word-break:break-word;${isDark ? 'text-shadow:0 0 34px rgba(46,230,197,0.14);' : ''}">${escapeHtml(card.heading)}</h2>` : '')
    + (card.subtitle ? `<p style="margin:14px 0 0;font-size:${ty.xhsSubtitle};line-height:1.58;color:${c.body};">${escapeHtml(card.subtitle)}</p>` : '')
    + `</div>`;

  // Band 3：按 blockType 渲染对应异化结构
  if (type === 'compare' && card.compare) {
    contentParts.push(renderCompareXhs(card.compare, style));
  }

  if (type === 'flow' && (Array.isArray(card.steps) || Array.isArray(card.items))) {
    contentParts.push(renderFlowXhs(card.steps || card.items, style));
  }

  if (type === 'bento' && (Array.isArray(card.tiles) || Array.isArray(card.items))) {
    contentParts.push(renderBentoXhs(card.tiles || card.items, style));
  }

  if (type === 'insight') {
    const focusQuote = card.quote || card.body || '';
    if (focusQuote) {
      contentParts.push(
        `<div style="${tileStyle(style, `border-left:3px solid ${c.accent};padding:32px 32px;`)}">`
        + `<div style="font-family:${f.mono};font-size:28px;line-height:1;color:${c.accent};margin-bottom:14px;">“</div>`
        + `<div style="font-size:28px;font-weight:700;line-height:1.48;color:${c.ink};white-space:pre-line;">${escapeHtml(focusQuote)}</div>`
        + `</div>`,
      );
    }
    if (Array.isArray(card.items) && card.items.length) {
      contentParts.push(renderStructuredListXhs(card.items, style));
    }
  }

  if (type === 'checklist' && Array.isArray(card.items) && card.items.length) {
    contentParts.push(renderStructuredListXhs(card.items, style));
  }

  if (type === 'metric_table') {
    if (Array.isArray(card.kpis) && card.kpis.length) {
      contentParts.push(renderKpiRowXhs(card.kpis, style));
    }
    if (card.metricId && idx.metrics.has(card.metricId)) {
      const table = idx.metrics.get(card.metricId);
      contentParts.push(
        `<div>`
        + (table.title ? `<div style="margin-bottom:14px;font-family:${f.mono};font-size:15px;color:${c.dim};letter-spacing:0.05em;">${escapeHtml(table.title)}</div>` : '')
        + renderMetricTableHtml(table, style, { compact: true })
        + (table.sourceRef ? `<p style="margin:18px 0 0;font-family:${f.mono};font-size:14.5px;color:${c.faint};">${escapeHtml(table.sourceRef)}</p>` : '')
        + `</div>`,
      );
    }
  }

  if (type === 'visual_proof' && card.visualId && idx.visuals.has(card.visualId)) {
    const asset = idx.visuals.get(card.visualId);
    const relSrc = assertSafeAssetRelative(runDir, 'xiaohongshu-cards', asset);
    const imgMaxH = (card.body || card.takeaway) ? 640 : 780;
    const chromeBar = d.showMacWindowChrome
      ? `<div style="display:flex;align-items:center;gap:10px;padding:12px 20px;background:${c.panelHeadBg || c.surface};border-bottom:1px solid ${line};font-family:${f.mono};font-size:14px;color:${c.dim};"><span style="width:10px;height:10px;border-radius:50%;background:#F87171;"></span><span style="width:10px;height:10px;border-radius:50%;background:#F5B942;"></span><span style="width:10px;height:10px;border-radius:50%;background:#34D399;"></span><span style="margin-left:8px;">${escapeHtml(asset.caption || asset.path)}</span></div>`
      : '';
    contentParts.push(`<div style="background:${c.panelBg || c.surfaceDeep};border:1px solid ${c.panelBorder || line};border-radius:${l.cardRadius || '14px'};box-shadow:0 24px 64px rgba(0,0,0,0.45);overflow:hidden;">${chromeBar}<div style="padding:18px;text-align:center;"><img src="${escapeHtml(relSrc)}" alt="${escapeHtml(asset.caption || asset.id)}" style="max-width:100%;max-height:${imgMaxH}px;border-radius:8px;display:block;margin:0 auto;" /></div></div>`);
  }

  if (card.body && type !== 'insight') {
    contentParts.push(`<div style="padding:20px 24px;border-left:3px solid ${c.accent};background:${c.accentAlpha || 'transparent'};border-radius:0 10px 10px 0;font-size:${ty.xhsBody};line-height:1.72;color:${c.body};white-space:pre-line;">${escapeHtml(card.body)}</div>`);
  }

  if (type === 'boundary_cta') {
    const ids = Array.isArray(card.disclaimerIds) ? card.disclaimerIds : [];
    const declLines = ids.filter((id) => idx.disclaimers.has(id)).map((id) => idx.disclaimers.get(id).text);
    if (declLines.length) {
      const noteHead = card.noteTitle
        ? `<div style="margin-bottom:10px;font-family:${f.mono};font-size:15px;font-weight:600;color:${c.state};letter-spacing:0.12em;text-transform:uppercase;">${escapeHtml(card.noteTitle)}</div>`
        : '';
      const rows = declLines.map((lineText, idxLine) => {
        const { lead, detail } = splitStructuredItem(lineText);
        const content = lead
          ? `<div style="flex:1;"><div style="font-size:${ty.xhsLead};font-weight:700;line-height:1.38;color:${c.ink};">${escapeHtml(lead)}<span style="color:${c.faint};font-weight:400;">：</span></div><div style="margin-top:6px;font-size:${ty.xhsBody};line-height:1.64;color:${c.body};">${escapeHtml(detail)}</div></div>`
          : `<div style="flex:1;font-size:${ty.xhsBody};line-height:1.66;color:${c.body};">${escapeHtml(detail)}</div>`;
        return `<div style="display:flex;align-items:flex-start;gap:18px;padding:${idxLine === 0 ? '8px 0 22px' : '22px 0'};border-bottom:1px dashed ${line};">`
          + `<span style="flex-shrink:0;font-size:18px;line-height:1.5;color:${c.state};padding-top:2px;">${bullet}</span>`
          + `${content}</div>`;
      }).join('\n');
      contentParts.push(`<div>${noteHead}${rows}</div>`);
    }
    if (Array.isArray(card.items) && card.items.length) {
      bottomCallout = renderBottomCalloutXhs(card.items, style, { asCta: true, label: card.ctaLabel || '' });
    }
  }

  if (card.takeaway && !bottomCallout) {
    bottomCallout = renderBottomCalloutXhs(card.takeaway, style);
  }

  return `${titleBand}\n<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-start;gap:28px;padding-top:28px;">\n${contentParts.join('\n')}\n${bottomCallout}\n</div>`;
}

function buildXhsCardDoc({ card, total, idx, style, runDir, docTitle }) {
  const c = style.colors;
  const f = style.fonts;
  const d = style.decorations;
  const l = style.layout;
  const ty = typoOf(style);
  const w = l.xhsWidth || 1080;
  const h = l.xhsHeight || 1440;
  const pageNoStr = String(card.pageNo).padStart(2, '0');
  const pageTag = `${pageNoStr} / ${String(total).padStart(2, '0')}`;
  const rawKicker = card.kicker || card.badge || DEFAULT_KICKER[card.blockType] || 'NOTE';
  const kickerText = `${pageNoStr} · ${rawKicker}`;
  const bodyHtml = renderXhsCardBody(card, idx, style, runDir);
  const brandLeft = card.footnote ? escapeHtml(card.footnote) : escapeHtml(style.brand || docTitle);
  const backdropSvg = renderCosmicBackdropSvg(style, w, h);

  const headerBrand = d.showBrandGlyph
    ? brandLogoLockup(style, { size: 46, wordmarkSize: 23 })
    : `<span style="font-family:${f.sans};font-size:22px;font-weight:700;color:${c.ink};">${escapeHtml(style.brandName || '')}</span>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=${w}, initial-scale=1.0" />
  <title>${escapeHtml(docTitle)} - ${pageTag}</title>
</head>
<body style="margin:0;padding:0;width:${w}px;height:${h}px;overflow:hidden;background:${c.bg};font-family:${f.sans};-webkit-font-smoothing:antialiased;box-sizing:border-box;">
  <section style="position:relative;width:${w}px;height:${h}px;padding:${l.xhsPadding};box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;${ambientCanvasStyle(style)}">
    ${backdropSvg}
    <header style="position:relative;z-index:1;height:54px;display:flex;align-items:center;justify-content:space-between;gap:20px;flex-shrink:0;">
      ${headerBrand}
      <p style="margin:0;font-family:${f.mono};font-size:${ty.xhsKicker};font-weight:600;letter-spacing:0.16em;color:${c.accent};text-transform:uppercase;text-align:right;">${escapeHtml(kickerText)}</p>
    </header>
    <div style="position:relative;z-index:1;">${hairlineDivider(style, '20px 0 0 0')}</div>
    <main style="position:relative;z-index:1;flex:1;display:flex;flex-direction:column;justify-content:flex-start;padding:42px 0 0;">
      ${bodyHtml}
    </main>
    <footer style="position:relative;z-index:1;margin-top:auto;flex-shrink:0;">
      ${hairlineDivider(style, '0 0 18px 0')}
      <div style="display:flex;justify-content:space-between;align-items:center;font-family:${f.mono};font-size:${ty.xhsFooter};color:${c.faint};">
        <span>${brandLeft}</span>
        <span>${pageTag}</span>
      </div>
    </footer>
  </section>
</body>
</html>`;
}

function renderXiaohongshu({ content, evidencePack, themeName, runDir }) {
  const { name: theme, style } = loadStyleOrThrow(themeName);
  const idx = evidenceIndex(evidencePack);
  const outDir = path.join(runDir, 'xiaohongshu-cards');
  fs.mkdirSync(outDir, { recursive: true });

  const cards = Array.isArray(content && content.cards) ? content.cards : [];
  const prepared = [];
  const seenPageNos = new Set();

  for (let i = 0; i < cards.length; i++) {
    const rawCard = cards[i];
    if (!rawCard || typeof rawCard !== 'object' || Array.isArray(rawCard)) {
      throw new Error(`xhs-content.json cards[${i}] 必须为对象`);
    }
    let pageNo;
    if (rawCard.pageNo === undefined || rawCard.pageNo === null) {
      pageNo = i + 1;
    } else if (typeof rawCard.pageNo === 'number' && Number.isInteger(rawCard.pageNo) && rawCard.pageNo >= 1 && rawCard.pageNo <= 99) {
      pageNo = rawCard.pageNo;
    } else {
      throw new Error(`cards[${i}].pageNo 非法（须为 1~99 正整数）: ${JSON.stringify(rawCard.pageNo)}`);
    }
    if (seenPageNos.has(pageNo)) {
      throw new Error(`xhs-content.json 存在重复的卡片 pageNo: ${pageNo}`);
    }
    seenPageNos.add(pageNo);

    const card = { ...rawCard, pageNo };
    const slug = String(card.blockType || 'insight').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'card';
    const baseName = `${String(pageNo).padStart(2, '0')}-${slug}-3x4`;
    const relHtml = `xiaohongshu-cards/${baseName}.html`;
    const relPng = `xiaohongshu-cards/${baseName}.png`;
    const htmlPath = safeRelPath(runDir, relHtml);
    const pngPath = safeRelPath(runDir, relPng);
    if (!htmlPath || !pngPath || !safeRelPath(outDir, `${baseName}.html`)) {
      throw new Error(`卡片输出路径越界: ${relHtml}`);
    }
    const html = buildXhsCardDoc({ card, total: cards.length, idx, style, runDir, docTitle: (content && content.title) || '' });
    prepared.push({ relHtml, relPng, htmlPath, pngPath, html });
  }

  for (const ent of fs.readdirSync(outDir)) {
    if (/\.(html|png)$/.test(ent)) fs.unlinkSync(path.join(outDir, ent));
  }

  const htmlFiles = [];
  const screenshotItems = [];
  for (const item of prepared) {
    fs.writeFileSync(item.htmlPath, item.html, 'utf8');
    htmlFiles.push(item.relHtml);
    screenshotItems.push({
      htmlPath: item.htmlPath,
      pngPath: item.pngPath,
      relPngPath: item.relPng,
      width: style.layout.xhsWidth || 1080,
      height: style.layout.xhsHeight || 1440,
    });
  }

  return { theme, htmlFiles, screenshotItems, localImagesToUpload: [] };
}

function buildWechatCoverDoc(cover, docTitle, style) {
  const c = style.colors;
  const f = style.fonts;
  const d = style.decorations;
  const l = style.layout;
  const ty = typoOf(style);
  const w = l.wechatCoverWidth || 900;
  const h = l.wechatCoverHeight || 383;
  const isDark = /^#0|^#1/.test(String(c.bg || ''));
  const useLeaf = l.wechatUseLeafSpan !== false;
  const heading = (cover && cover.heading) || docTitle || '';
  const subtitle = (cover && cover.subtitle) || '';
  const kicker = (cover && (cover.kicker || cover.tag)) || 'ENGINEERING NOTES';
  const backdropSvg = renderCosmicBackdropSvg(style, w, h);
  const brandLock = d.showBrandGlyph
    ? brandLogoLockup(style, { size: 40, wordmarkSize: 20 })
    : `<p style="margin:0;font-size:20px;font-weight:700;color:${c.ink};">${leaf(style.brandName || '', useLeaf)}</p>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=${w}, initial-scale=1.0" />
  <title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;font-family:${f.sans};background:${c.bg};-webkit-font-smoothing:antialiased;">
<section style="position:relative;width:${w}px;height:${h}px;box-sizing:border-box;padding:34px 48px 30px;overflow:hidden;${ambientCanvasStyle(style)}display:flex;flex-direction:column;justify-content:space-between;">
${backdropSvg}
<section style="position:relative;z-index:1;">
<section style="display:flex;align-items:center;justify-content:space-between;">
${brandLock}
<p style="margin:0;font-family:${f.mono};font-size:12px;font-weight:600;letter-spacing:2.4px;color:${c.accent};text-transform:uppercase;">${leaf(kicker, useLeaf)}</p>
</section>
${hairlineDivider(style, '14px 0 0 0')}
</section>
<section style="position:relative;z-index:1;padding:8px 0;max-width:650px;">
<p style="margin:0 0 10px;font-size:${ty.wechatCoverTitle};line-height:1.26;font-weight:700;letter-spacing:-0.025em;color:${c.ink};word-break:break-word;${isDark ? 'text-shadow:0 0 32px rgba(46,230,197,0.18);' : ''}">${leaf(heading, useLeaf)}</p>
${subtitle ? `<p style="margin:0;font-size:${ty.wechatCoverSubtitle};line-height:1.65;color:${c.body};">${leaf(subtitle, useLeaf)}</p>` : ''}
</section>
<section style="position:relative;z-index:1;">
${hairlineDivider(style, '0 0 12px 0')}
<section style="display:flex;align-items:center;justify-content:space-between;font-family:${f.mono};font-size:11.5px;color:${c.faint};">
<span>${leaf(style.brand || '', useLeaf)}</span>
<span style="color:${c.accent};opacity:0.85;">${leaf('COVER · 2.35:1', useLeaf)}</span>
</section>
</section>
</section>
</body>
</html>`;
}

/** 微信公众号粘贴安全版 Split Comparison（轻柔双列对照，去掉厚重四边框）。 */
function renderCompareWechat(compare, style, useLeaf) {
  if (!compare || typeof compare !== 'object') return '';
  const c = style.colors;
  const f = style.fonts;
  const tileBg = c.tileBgSolid || c.surface;
  const buildTd = (side, isRight) => {
    const accent = isRight ? c.accent : c.negative;
    const glyph = isRight ? '✓' : '✗';
    const items = Array.isArray(side && side.items) ? side.items : [];
    const rows = items.map((raw, i) => {
      const { lead, detail } = splitStructuredItem(raw);
      const sep = i === items.length - 1 ? '' : `border-bottom:1px dashed ${c.line};`;
      return lead
        ? `<section style="padding:10px 0;${sep}"><p style="margin:0;font-size:13.5px;font-weight:700;line-height:1.45;color:${isRight ? c.ink : c.body};">${leaf(lead, useLeaf)}</p><p style="margin:3px 0 0;font-size:12.5px;line-height:1.72;color:${isRight ? c.body : c.dim};">${leaf(detail, useLeaf)}</p></section>`
        : `<p style="margin:0;padding:8px 0;${sep}font-size:13px;line-height:1.72;color:${isRight ? c.body : c.dim};">${leaf(detail, useLeaf)}</p>`;
    }).join('');
    return `<td style="width:48.5%;vertical-align:top;background:${tileBg};border-top:2px solid ${accent};border-bottom:1px solid ${c.line};padding:14px 16px;">`
      + `<p style="margin:0 0 8px;padding-bottom:8px;border-bottom:1px solid ${c.line};font-family:${f.mono};font-size:12px;font-weight:700;color:${accent};letter-spacing:1px;">${leaf(`${glyph} ${(side && side.label) || (isRight ? 'AFTER' : 'BEFORE')}`, useLeaf)}</p>`
      + rows
      + `</td>`;
  };
  return `<table style="width:100%;border-collapse:separate;border-spacing:0;margin:14px 0 18px;"><tr>`
    + buildTd(compare.left, false)
    + `<td style="width:3%;"></td>`
    + buildTd(compare.right, true)
    + `</tr></table>`;
}

/** 微信公众号粘贴安全版 Step Flow（无框开放轴线步骤，告别逐条套盒）。 */
function renderFlowWechat(rawSteps, style, useLeaf) {
  const c = style.colors;
  const f = style.fonts;
  const steps = (Array.isArray(rawSteps) ? rawSteps : []).map((s, i) => {
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      return {
        num: s.num || String(i + 1).padStart(2, '0'),
        title: String(s.title || s.label || '').trim(),
        badge: String(s.badge || s.tag || '').trim(),
        detail: String(s.detail || s.desc || '').trim(),
        accent: s.accent === 'magenta' ? c.state : c.accent,
      };
    }
    const { lead, detail } = splitStructuredItem(s);
    return { num: String(i + 1).padStart(2, '0'), title: lead || `Step ${i + 1}`, badge: '', detail, accent: c.accent };
  });
  if (!steps.length) return '';
  const rows = steps.map((st, i) => {
    const isLast = i === steps.length - 1;
    const sep = isLast ? '' : `border-bottom:1px dashed ${c.line};`;
    return `<tr>`
      + `<td style="width:38px;vertical-align:top;padding:13px 12px 13px 0;${sep}">`
      + `<span style="font-family:${f.mono};font-size:13px;font-weight:700;color:${st.accent};">${leaf(st.num, useLeaf)}</span>`
      + `</td>`
      + `<td style="vertical-align:top;padding:13px 0;${sep}">`
      + `<p style="margin:0;font-size:14.5px;font-weight:700;line-height:1.45;color:${c.ink};">${leaf(st.title, useLeaf)}${st.badge ? `　<span style="font-family:${f.mono};font-size:11px;color:${st.accent};font-weight:600;letter-spacing:0.5px;">${leaf(st.badge.toUpperCase(), useLeaf)}</span>` : ''}</p>`
      + (st.detail ? `<p style="margin:5px 0 0;font-size:13.5px;line-height:1.78;color:${c.body};">${richLeaf(st.detail, useLeaf, style)}</p>` : '')
      + `</td></tr>`;
  }).join('');
  return `<table style="width:100%;border-collapse:collapse;margin:10px 0 16px;border-top:1px solid ${c.line};">${rows}</table>`;
}

/** 微信公众号粘贴安全版 Bento Grid（克制轻量 2 列 / span:2 宽格 <table>）。 */
function renderBentoWechat(rawTiles, style, useLeaf) {
  const c = style.colors;
  const f = style.fonts;
  const tileBg = c.tileBgSolid || c.surface;
  const tiles = (Array.isArray(rawTiles) ? rawTiles : []).map((t, i) => {
    if (t && typeof t === 'object' && !Array.isArray(t)) return t;
    const { lead, detail } = splitStructuredItem(t);
    return { tag: String(i + 1).padStart(2, '0'), title: lead || detail, detail: lead ? detail : '' };
  });
  if (!tiles.length) return '';
  const cellInner = (t, isHero) => {
    const accent = t.accent === 'magenta' ? c.state : c.accent;
    return `<section style="background:${tileBg};border:1px solid ${c.line};${isHero ? `border-top:2px solid ${accent};` : ''}padding:15px 17px;">`
      + (t.tag || t.stat
        ? `<p style="margin:0 0 6px;font-family:${f.mono};font-size:11px;font-weight:600;color:${accent};letter-spacing:1px;">${leaf(t.tag || '', useLeaf)}${t.stat ? `　<span style="font-size:14px;font-weight:700;">${leaf(t.stat, useLeaf)}</span>` : ''}</p>`
        : '')
      + (t.title ? `<p style="margin:0;font-size:14.5px;font-weight:700;line-height:1.45;color:${c.ink};">${leaf(t.title, useLeaf)}</p>` : '')
      + (t.detail ? `<p style="margin:5px 0 0;font-size:13px;line-height:1.75;color:${c.body};">${leaf(t.detail, useLeaf)}</p>` : '')
      + `</section>`;
  };
  const trs = [];
  let buf = [];
  for (const t of tiles) {
    if (Number(t.span) === 2) {
      if (buf.length) {
        trs.push(`<tr><td style="width:48.5%;vertical-align:top;padding:0 0 12px;">${cellInner(buf[0], false)}</td><td style="width:3%;"></td><td style="width:48.5%;vertical-align:top;padding:0 0 12px;"></td></tr>`);
        buf = [];
      }
      trs.push(`<tr><td colspan="3" style="vertical-align:top;padding:0 0 12px;">${cellInner(t, true)}</td></tr>`);
    } else {
      buf.push(t);
      if (buf.length === 2) {
        trs.push(`<tr><td style="width:48.5%;vertical-align:top;padding:0 0 12px;">${cellInner(buf[0], false)}</td><td style="width:3%;"></td><td style="width:48.5%;vertical-align:top;padding:0 0 12px;">${cellInner(buf[1], false)}</td></tr>`);
        buf = [];
      }
    }
  }
  if (buf.length) {
    trs.push(`<tr><td style="width:48.5%;vertical-align:top;padding:0 0 12px;">${cellInner(buf[0], false)}</td><td style="width:3%;"></td><td style="width:48.5%;vertical-align:top;padding:0 0 12px;"></td></tr>`);
  }
  return `<table style="width:100%;border-collapse:collapse;margin:12px 0 8px;">${trs.join('')}</table>`;
}

/** 微信公众号粘贴安全版去框 KPI 数字带（对齐 docs/index.html .hero-stats：竖发丝分隔，零套盒）。 */
function renderKpiRowWechat(kpis, style, useLeaf) {
  if (!Array.isArray(kpis) || !kpis.length) return '';
  const c = style.colors;
  const f = style.fonts;
  const pct = Math.floor(100 / kpis.length);
  const tds = kpis.map((k, i) => {
    const toneColor = k.tone === 'negative' ? c.negative : (k.tone === 'neutral' ? c.dim : c.accent);
    const deltaColor = dirColor(k.delta || '', c);
    const leftSep = i === 0 ? 'padding:4px 16px 4px 0;' : `padding:4px 16px;border-left:1px solid ${c.line};`;
    return `<td style="width:${pct}%;vertical-align:top;${leftSep}">`
      + `<p style="margin:0;font-family:${f.mono};font-size:21px;font-weight:700;line-height:1.1;color:${toneColor};">${leaf(k.value || '', useLeaf)}${k.delta ? `　<span style="font-size:12px;color:${deltaColor};">${leaf(k.delta, useLeaf)}</span>` : ''}</p>`
      + `<p style="margin:6px 0 0;font-size:12px;color:${c.dim};line-height:1.4;">${leaf(k.label || '', useLeaf)}</p>`
      + `</td>`;
  }).join('');
  return `<table style="width:100%;border-collapse:collapse;margin:14px 0 18px;border-top:1px solid ${c.line};border-bottom:1px solid ${c.line};"><tr><td colspan="${kpis.length}" style="height:10px;padding:0;"></td></tr><tr>${tds}</tr><tr><td colspan="${kpis.length}" style="height:10px;padding:0;"></td></tr></table>`;
}

/**
 * 公众号专用：将与小红书同源的暗空网格、顶部/底部青洋红环境光晕与贝塞尔 DAG 波浪打包为内联 Base64 SVG 背景图（
 * 无 <svg> HTML 标签、无 CSS gradient()、无 <style>，保留纯色 background-color 降级兜底，兼容微信编辑器）。
 */
function buildWechatCosmicBackdrops(style) {
  const d = style.decorations || {};
  const c = style.colors || {};
  const f = style.fonts || {};
  if (!d.ambientGlow && !d.gridOverlay && !d.dagBackdrop) {
    return { canvasBgStyle: `background-color:${c.bg};`, heroBgStyle: '', footerBgStyle: '' };
  }
  const toDataUri = (svg) => `url(data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')})`;
  const gs = parseInt(String(d.gridSize || '52'), 10) || 52;

  // 1) 全文纵向无缝循环暗空画布（900×780：52px 蓝图网格 + 交替柔和青/洋红光晕 + 边缘轻 DAG 曲线与稀疏星尘，让中段阅读不再发素）
  const midTileH = 780;
  const gridLines = [];
  if (d.gridOverlay) {
    for (let x = 0; x <= 900; x += gs) {
      gridLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${midTileH}" stroke="${c.gridLine || 'rgba(148,179,224,0.045)'}" stroke-width="1"/>`);
    }
    for (let y = 0; y <= midTileH; y += gs) {
      gridLines.push(`<line x1="0" y1="${y}" x2="900" y2="${y}" stroke="${c.gridLine || 'rgba(148,179,224,0.045)'}" stroke-width="1"/>`);
    }
    for (let x = gs; x < 900; x += gs * 2) {
      for (let y = gs; y < midTileH; y += gs * 2) {
        gridLines.push(`<circle cx="${x}" cy="${y}" r="1.15" fill="${c.accent}" opacity="0.16"/>`);
      }
    }
  }
  const midAscii = [];
  if (d.asciiField) {
    const glyphs = ['·', ':', '+', '◆'];
    const edgeCoords = [
      [22, 110], [872, 150], [34, 310], [856, 380], [26, 540], [876, 610], [840, 210], [48, 690],
    ];
    edgeCoords.forEach(([ax, ay], idx) => {
      const ch = glyphs[idx % glyphs.length];
      const col = ch === '◆' ? c.accent : (idx % 3 === 1 ? c.state : c.dim);
      midAscii.push(`<text x="${ax}" y="${ay}" fill="${col}" opacity="0.18" font-size="12">${ch}</text>`);
    });
  }
  const midTileSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${midTileH}" viewBox="0 0 900 ${midTileH}">`
    + `<defs>`
    + `<radialGradient id="mgl" cx="8%" cy="28%" r="46%"><stop offset="0%" stop-color="${c.accent}" stop-opacity="0.11"/><stop offset="60%" stop-color="${c.accent}" stop-opacity="0.025"/><stop offset="100%" stop-color="${c.accent}" stop-opacity="0"/></radialGradient>`
    + `<radialGradient id="mgr" cx="92%" cy="74%" r="46%"><stop offset="0%" stop-color="${c.state}" stop-opacity="0.10"/><stop offset="60%" stop-color="${c.state}" stop-opacity="0.02"/><stop offset="100%" stop-color="${c.state}" stop-opacity="0"/></radialGradient>`
    + `<linearGradient id="md1" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${c.accent}" stop-opacity="0"/><stop offset="50%" stop-color="${c.accent}" stop-opacity="0.18"/><stop offset="100%" stop-color="${c.accent}" stop-opacity="0"/></linearGradient>`
    + `<linearGradient id="md2" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${c.state}" stop-opacity="0"/><stop offset="50%" stop-color="${c.state}" stop-opacity="0.16"/><stop offset="100%" stop-color="${c.state}" stop-opacity="0"/></linearGradient>`
    + `</defs>`
    + (d.ambientGlow ? `<rect width="900" height="${midTileH}" fill="url(#mgl)"/><rect width="900" height="${midTileH}" fill="url(#mgr)"/>` : '')
    + (gridLines.length ? `<g>${gridLines.join('')}</g>` : '')
    + (d.dagBackdrop
      ? `<g fill="none" stroke-linecap="round">`
        + `<path d="M -20 190 C 120 190, 180 120, 310 120 C 480 120, 620 260, 920 260" stroke="url(#md1)" stroke-width="1.2"/>`
        + `<path d="M -20 610 C 210 610, 360 510, 560 510 C 710 510, 790 580, 920 580" stroke="url(#md2)" stroke-width="1.15"/>`
        + `<circle cx="310" cy="120" r="3" fill="${c.accent}" opacity="0.34"/>`
        + `<rect x="556" y="506" width="8" height="8" rx="1" transform="rotate(45 560 510)" fill="${c.state}" opacity="0.32"/>`
        + `</g>`
      : '')
    + (midAscii.length ? `<g font-family="${escapeHtml(f.mono || 'monospace')}" text-anchor="middle">${midAscii.join('')}</g>` : '')
    + `</svg>`;
  const canvasBgStyle = (d.gridOverlay || d.ambientGlow)
    ? `background-color:${c.bg};background-image:${toDataUri(midTileSvg)};background-repeat:repeat-y;background-position:top center;background-size:100% ${midTileH}px;`
    : `background-color:${c.bg};`;

  // 2) 首屏顶部：左上青光晕 + 右侧洋红/蓝光晕 + 右侧锁定位 DAG 弧线与发光节点（与小红书 Page 1 顶部同源）
  const heroAscii = [];
  if (d.asciiField) {
    const glyphs = ['·', ':', '+', '#', '◆'];
    for (let gx = 540; gx <= 876; gx += 42) {
      for (let gy = 26; gy <= 270; gy += 38) {
        const wave = Math.sin(gx * 0.015 + gy * 0.02);
        if (wave < 0.08) continue;
        const ch = glyphs[Math.abs(gx + gy) % glyphs.length];
        const col = ch === '◆' ? c.accent : (ch === '#' ? c.state : c.dim);
        heroAscii.push(`<text x="${gx}" y="${gy}" fill="${col}" opacity="${(0.08 + wave * 0.12).toFixed(2)}" font-size="12">${ch}</text>`);
      }
    }
  }
  const heroSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="320" viewBox="0 0 900 320">`
    + `<defs>`
    + `<radialGradient id="hcg" cx="14%" cy="6%" r="58%"><stop offset="0%" stop-color="${c.accent}" stop-opacity="0.22"/><stop offset="55%" stop-color="${c.accent}" stop-opacity="0.06"/><stop offset="100%" stop-color="${c.accent}" stop-opacity="0"/></radialGradient>`
    + `<radialGradient id="hmg" cx="88%" cy="48%" r="44%"><stop offset="0%" stop-color="${c.state}" stop-opacity="0.16"/><stop offset="60%" stop-color="${c.state}" stop-opacity="0.04"/><stop offset="100%" stop-color="${c.state}" stop-opacity="0"/></radialGradient>`
    + `<linearGradient id="hc1" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${c.accent}" stop-opacity="0"/><stop offset="30%" stop-color="${c.accent}" stop-opacity="0.38"/><stop offset="85%" stop-color="${c.accent}" stop-opacity="0.28"/><stop offset="100%" stop-color="${c.accent}" stop-opacity="0"/></linearGradient>`
    + `<linearGradient id="hm1" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${c.state}" stop-opacity="0"/><stop offset="35%" stop-color="${c.state}" stop-opacity="0.30"/><stop offset="85%" stop-color="${c.state}" stop-opacity="0.22"/><stop offset="100%" stop-color="${c.state}" stop-opacity="0"/></linearGradient>`
    + `<filter id="hgl" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="4.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
    + `</defs>`
    + (d.ambientGlow ? `<rect width="900" height="320" fill="url(#hcg)"/><rect width="900" height="320" fill="url(#hmg)"/>` : '')
    + (heroAscii.length ? `<g font-family="${escapeHtml(f.mono || 'monospace')}" text-anchor="middle">${heroAscii.join('')}</g>` : '')
    + (d.dagBackdrop
      ? `<g fill="none" stroke-linecap="round">`
        + `<path d="M 320 236 C 470 236, 540 88, 690 88 C 790 88, 840 144, 920 144" stroke="url(#hc1)" stroke-width="1.5"/>`
        + `<path d="M 420 132 C 540 132, 625 202, 748 202 C 825 202, 865 128, 920 128" stroke="url(#hm1)" stroke-width="1.25"/>`
        + `</g>`
        + `<g filter="url(#hgl)">`
        + `<circle cx="690" cy="88" r="4.2" fill="${c.accent}" opacity="0.86"/>`
        + `<circle cx="690" cy="88" r="13" fill="${c.accent}" opacity="0.16"/>`
        + `<rect x="742" y="196" width="11" height="11" rx="1.5" transform="rotate(45 748 202)" fill="${c.state}" opacity="0.84"/>`
        + `<circle cx="748" cy="202" r="14" fill="${c.state}" opacity="0.14"/>`
        + `</g>`
      : '')
    + `</svg>`;

  // 3) 底部地平线：与小红书底部同源的青/洋红双波浪 DAG + 发光节点 + ASCII 星尘地平线
  const footAscii = [];
  if (d.asciiField) {
    const glyphs = ['·', ':', '+', '#', '◆', '0', '1'];
    for (let gx = 32; gx <= 868; gx += 44) {
      for (let gy = 54; gy <= 228; gy += 36) {
        const depth = (gy - 40) / 200;
        const wave = Math.sin(gx * 0.01) * 0.5 + Math.cos(gy * 0.016) * 0.5;
        if (wave < -0.15 && depth < 0.5) continue;
        const idx = Math.abs(Math.round(gx * 0.09 + gy * 0.05)) % glyphs.length;
        const ch = glyphs[idx];
        const col = ch === '#' && gx > 420 ? c.state : (ch === '◆' || (ch === '+' && wave > 0.4) ? c.accent : c.dim);
        footAscii.push(`<text x="${gx}" y="${gy}" fill="${col}" opacity="${Math.min(0.26, Math.max(0.05, depth * 0.2 + wave * 0.06)).toFixed(2)}" font-size="12">${ch}</text>`);
      }
    }
  }
  const footerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="240" viewBox="0 0 900 240">`
    + `<defs>`
    + `<radialGradient id="fcg" cx="22%" cy="88%" r="54%"><stop offset="0%" stop-color="${c.accent}" stop-opacity="0.16"/><stop offset="65%" stop-color="${c.accent}" stop-opacity="0.03"/><stop offset="100%" stop-color="${c.accent}" stop-opacity="0"/></radialGradient>`
    + `<radialGradient id="fmg" cx="84%" cy="86%" r="54%"><stop offset="0%" stop-color="${c.state}" stop-opacity="0.19"/><stop offset="62%" stop-color="${c.state}" stop-opacity="0.04"/><stop offset="100%" stop-color="${c.state}" stop-opacity="0"/></radialGradient>`
    + `<linearGradient id="fc1" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${c.accent}" stop-opacity="0"/><stop offset="22%" stop-color="${c.accent}" stop-opacity="0.38"/><stop offset="78%" stop-color="${c.accent}" stop-opacity="0.32"/><stop offset="100%" stop-color="${c.accent}" stop-opacity="0"/></linearGradient>`
    + `<linearGradient id="fm1" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${c.state}" stop-opacity="0"/><stop offset="28%" stop-color="${c.state}" stop-opacity="0.32"/><stop offset="76%" stop-color="${c.state}" stop-opacity="0.26"/><stop offset="100%" stop-color="${c.state}" stop-opacity="0"/></linearGradient>`
    + `<filter id="fgl" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="4.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`
    + `</defs>`
    + (d.ambientGlow ? `<rect width="900" height="240" fill="url(#fcg)"/><rect width="900" height="240" fill="url(#fmg)"/>` : '')
    + (footAscii.length ? `<g font-family="${escapeHtml(f.mono || 'monospace')}" text-anchor="middle">${footAscii.join('')}</g>` : '')
    + (d.dagBackdrop
      ? `<g fill="none" stroke-linecap="round">`
        + `<path d="M -20 162 C 150 162, 220 74, 390 74 C 555 74, 620 144, 790 144 C 850 144, 885 114, 920 114" stroke="url(#fc1)" stroke-width="1.65"/>`
        + `<path d="M -20 108 C 165 108, 255 186, 460 186 C 630 186, 705 94, 920 94" stroke="url(#fc1)" stroke-width="1.2" opacity="0.78"/>`
        + `<path d="M 90 198 C 260 198, 345 130, 540 130 C 700 130, 780 186, 920 186" stroke="url(#fm1)" stroke-width="1.35"/>`
        + `</g>`
        + `<g filter="url(#fgl)">`
        + `<circle cx="195" cy="134" r="3.8" fill="${c.accent}" opacity="0.74"/>`
        + `<circle cx="390" cy="74" r="4.8" fill="${c.accent}" opacity="0.86"/>`
        + `<circle cx="390" cy="74" r="14" fill="${c.accent}" opacity="0.15"/>`
        + `<rect x="534" y="124" width="11" height="11" rx="1.5" transform="rotate(45 540 130)" fill="${c.state}" opacity="0.86"/>`
        + `<circle cx="540" cy="130" r="15" fill="${c.state}" opacity="0.15"/>`
        + `<circle cx="790" cy="144" r="4.4" fill="${c.accent}" opacity="0.8"/>`
        + `<circle cx="790" cy="144" r="12" fill="${c.accent}" opacity="0.13"/>`
        + `</g>`
      : '')
    + `</svg>`;

  const heroBgStyle = `background-image:${toDataUri(heroSvg)};background-repeat:no-repeat;background-position:top center;background-size:100% 320px;`;
  const footerBgStyle = `background-image:${toDataUri(footerSvg)};background-repeat:no-repeat;background-position:bottom center;background-size:100% 240px;`;
  return { canvasBgStyle, heroBgStyle, footerBgStyle };
}

/**
 * 微信公众号全内联样式文章 HTML（与小红书异化组件库 100% 同源：compare / flow / bento / kpi+table / insight / checklist / boundary_cta；全内联零 <style>/零渐变/零 <svg>/<span leaf=""> 粘贴安全）。
 */
function buildWechatArticleDoc({ content, idx, style, runDir }) {
  const c = style.colors;
  const f = style.fonts;
  const d = style.decorations;
  const l = style.layout;
  const ty = typoOf(style);
  const useLeaf = l.wechatUseLeafSpan !== false;
  const bullet = escapeHtml(d.bulletGlyph || '◆');
  const backdrops = buildWechatCosmicBackdrops(style);
  const localImagesToUpload = [];
  const blocks = [];

  const topKicker = (content && content.cover && (content.cover.kicker || content.cover.tag)) || 'ENGINEERING NOTES';
  blocks.push(
    `<section style="margin:-44px -40px 0;padding:44px 40px 26px;${backdrops.heroBgStyle}border-bottom:1px solid ${c.line};">`
    + `<table style="width:100%;border-collapse:collapse;margin:0;border-bottom:1px solid ${c.accentLine};"><tr>`
    + `<td style="padding:0 0 14px;text-align:left;vertical-align:middle;"><span style="color:${c.accent};font-size:14px;padding-right:8px;">${bullet}</span><span style="font-family:${f.sans};font-size:15px;font-weight:700;letter-spacing:-0.02em;color:${c.ink};">${leaf(style.brandName || '', useLeaf)}</span></td>`
    + `<td style="padding:0 0 14px;text-align:right;vertical-align:middle;font-family:${f.mono};font-size:11.5px;font-weight:600;letter-spacing:2px;color:${c.accent};">${leaf(topKicker.toUpperCase(), useLeaf)}</td>`
    + `</tr></table>`
    + `<section style="padding:26px 0 4px;">`
    + `<h1 style="margin:0;font-size:${ty.wechatTitle};line-height:1.34;font-weight:700;letter-spacing:-0.02em;color:${c.ink};">${leaf((content && content.title) || '', useLeaf)}</h1>`
    + (content && content.digest ? `<p style="margin:12px 0 0;font-size:14px;line-height:1.8;color:${c.body};">${richLeaf(content.digest, useLeaf, style)}</p>` : '')
    + `</section></section>`,
  );

  const sections = Array.isArray(content && content.sections) ? content.sections : [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec || typeof sec !== 'object' || Array.isArray(sec)) {
      throw new Error(`wechat-content.json sections[${i}] 必须为对象`);
    }
    const inner = [];
    const secNo = String(i + 1).padStart(2, '0');
    const secEyebrow = sec.tag ? `${secNo} · ${sec.tag}` : `${secNo} · SECTION`;
    const isDisclaimerOnly = Array.isArray(sec.disclaimerIds) && sec.disclaimerIds.length
      && !(Array.isArray(sec.paragraphs) && sec.paragraphs.length)
      && !(Array.isArray(sec.items) && sec.items.length)
      && !sec.compare && !Array.isArray(sec.steps) && !Array.isArray(sec.tiles)
      && !sec.metricId && !sec.visualId;

    if (sec.heading) {
      const topGap = i === 0 ? 'padding-top:26px;' : `margin-top:28px;padding-top:26px;border-top:1px solid ${c.line};`;
      inner.push(
        `<section style="${topGap}">`
        + `<p style="margin:0 0 6px;font-family:${f.mono};font-size:11.5px;font-weight:600;letter-spacing:2px;color:${isDisclaimerOnly ? c.state : c.accent};">${leaf(secEyebrow.toUpperCase(), useLeaf)}</p>`
        + `<p style="margin:0 0 14px;font-size:${ty.wechatHeading};line-height:1.38;font-weight:700;letter-spacing:-0.015em;color:${c.ink};">${leaf(sec.heading, useLeaf)}</p>`
        + `</section>`,
      );
    }
    if (sec.quote) {
      inner.push(
        `<section style="margin:6px 0 16px;padding:4px 0 4px 16px;border-left:2px solid ${c.accent};">`
        + `<p style="margin:0;font-size:${ty.wechatBody};line-height:1.82;color:${c.ink};font-weight:600;">${leaf(sec.quote, useLeaf)}</p>`
        + `</section>`,
      );
    }
    if (Array.isArray(sec.paragraphs)) {
      for (const p of sec.paragraphs) {
        inner.push(`<p style="margin:0;padding:7px 0;font-size:${ty.wechatBody};line-height:1.88;color:${c.body};">${richLeaf(p, useLeaf, style)}</p>`);
      }
    }
    // 异化组件：Split Comparison / Step Flow / Bento Grid / KPI Row
    if (sec.compare) {
      inner.push(renderCompareWechat(sec.compare, style, useLeaf));
    }
    if (Array.isArray(sec.steps) && sec.steps.length) {
      inner.push(renderFlowWechat(sec.steps, style, useLeaf));
    }
    if (Array.isArray(sec.tiles) && sec.tiles.length) {
      inner.push(renderBentoWechat(sec.tiles, style, useLeaf));
    }
    if (Array.isArray(sec.kpis) && sec.kpis.length) {
      inner.push(renderKpiRowWechat(sec.kpis, style, useLeaf));
    }
    // 开放式双层结构化条目（与小红书虚线双层条目同源）
    if (Array.isArray(sec.items) && sec.items.length) {
      const rows = sec.items.map((item, k) => {
        const { lead, detail } = splitStructuredItem(item);
        const num = `<span style="font-family:${f.mono};font-size:12px;color:${c.accent};font-weight:700;padding-right:10px;">${String(k + 1).padStart(2, '0')}</span>`;
        if (lead) {
          return `<section style="padding:12px 0;border-bottom:1px dashed ${c.line};">`
            + `<p style="margin:0;font-size:${ty.wechatBody};line-height:1.48;font-weight:700;color:${c.ink};">${num}${leaf(lead, useLeaf)}</p>`
            + `<p style="margin:4px 0 0;padding-left:26px;font-size:13.5px;line-height:1.78;color:${c.body};">${richLeaf(detail, useLeaf, style)}</p>`
            + `</section>`;
        }
        return `<p style="margin:0;padding:11px 0;border-bottom:1px dashed ${c.line};font-size:${ty.wechatBody};line-height:1.8;color:${c.body};">${num}${richLeaf(detail, useLeaf, style)}</p>`;
      }).join('');
      inner.push(`<section style="margin:6px 0 12px;border-top:1px solid ${c.line};">${rows}</section>`);
    }
    if (sec.metricId && idx.metrics.has(sec.metricId)) {
      const table = idx.metrics.get(sec.metricId);
      if (table.title) {
        inner.push(`<p style="margin:8px 0 6px;font-family:${f.mono};font-size:12px;color:${c.dim};letter-spacing:0.5px;">${leaf(table.title, useLeaf)}</p>`);
      }
      inner.push(`<section style="padding:4px 0 6px;">${renderMetricTableHtml(table, style, { compact: false, useLeaf })}</section>`);
      if (table.sourceRef) {
        inner.push(`<p style="margin:0;padding:4px 0 8px;font-family:${f.mono};font-size:11.5px;line-height:1.5;color:${c.faint};">${leaf(table.sourceRef, useLeaf)}</p>`);
      }
    }
    if (sec.visualId && idx.visuals.has(sec.visualId)) {
      const asset = idx.visuals.get(sec.visualId);
      const relSrc = assertSafeAssetRelative(runDir, 'wechat', asset);
      localImagesToUpload.push(asset.path);
      inner.push(
        `<section style="padding:12px 0;text-align:center;">`
        + `<img src="${escapeHtml(relSrc)}" alt="${escapeHtml(asset.caption || asset.id)}" style="max-width:100%;height:auto;border:1px solid ${c.line};border-radius:10px;display:block;margin:0 auto;" />`
        + (asset.caption ? `<p style="margin:0;padding:8px 0 0;font-family:${f.mono};font-size:12px;line-height:1.5;color:${c.dim};">${leaf(asset.caption, useLeaf)}</p>` : '')
        + `</section>`,
      );
    }
    if (Array.isArray(sec.disclaimerIds) && sec.disclaimerIds.length) {
      const lines = sec.disclaimerIds.filter((id) => idx.disclaimers.has(id)).map((id) => idx.disclaimers.get(id).text);
      if (lines.length) {
        const noteTitle = sec.noteTitle
          ? `<p style="margin:0 0 8px;font-family:${f.mono};font-size:11.5px;font-weight:600;letter-spacing:1.5px;color:${c.state};">${leaf(sec.noteTitle, useLeaf)}</p>`
          : '';
        const declHtml = lines.map((lineText) => {
          const { lead, detail } = splitStructuredItem(lineText);
          if (lead) {
            return `<section style="padding:10px 0;border-bottom:1px dashed ${c.line};">`
              + `<p style="margin:0;font-size:13.5px;line-height:1.5;font-weight:700;color:${c.ink};"><span style="color:${c.state};padding-right:8px;">${bullet}</span>${leaf(lead, useLeaf)}<span style="color:${c.faint};font-weight:400;">${leaf('：', useLeaf)}</span></p>`
              + `<p style="margin:4px 0 0;padding-left:20px;font-size:13px;line-height:1.78;color:${c.body};">${leaf(detail, useLeaf)}</p>`
              + `</section>`;
          }
          return `<p style="margin:0;padding:8px 0;border-bottom:1px dashed ${c.line};font-size:13px;line-height:1.78;color:${c.body};"><span style="color:${c.state};padding-right:8px;">${bullet}</span>${leaf(detail, useLeaf)}</p>`;
        }).join('');
        inner.push(`<section style="margin:8px 0 0;border-top:1px solid ${c.line};padding-top:10px;">${noteTitle}${declHtml}</section>`);
      }
    }
    blocks.push(`<section style="padding:2px 0;">${inner.join('\n')}</section>`);
  }

  if (style.brand) {
    blocks.push(
      `<section style="margin:18px -40px -40px;padding:72px 40px 36px;${backdrops.footerBgStyle}">`
      + `<table style="width:100%;border-collapse:collapse;margin:0;border-top:1px solid ${c.accentLine};"><tr>`
      + `<td style="padding:14px 0 0;text-align:left;font-family:${f.mono};font-size:11.5px;color:${c.faint};">${leaf(style.brand, useLeaf)}</td>`
      + `<td style="padding:14px 0 0;text-align:right;font-family:${f.mono};font-size:11.5px;color:${c.faint};">${leaf(`${String(sections.length).padStart(2, '0')} SECTIONS`, useLeaf)}</td>`
      + `</tr></table></section>`,
    );
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=${l.wechatWidth}, initial-scale=1.0" />
  <title>${escapeHtml((content && content.title) || '')}</title>
</head>
<body style="margin:0;padding:0;font-family:${f.sans};background:${c.bg};color:${c.body};-webkit-font-smoothing:antialiased;">
<section style="max-width:${l.wechatWidth}px;margin:0 auto;box-sizing:border-box;padding:${l.wechatPadding};${backdrops.canvasBgStyle}word-break:break-word;overflow:hidden;">
${blocks.join('\n')}
</section>
</body>
</html>`;

  return { html, localImagesToUpload: [...new Set(localImagesToUpload)] };
}

function renderWechat({ content, evidencePack, themeName, runDir }) {
  const { name: theme, style } = loadStyleOrThrow(themeName);
  const idx = evidenceIndex(evidencePack);
  const outDir = path.join(runDir, 'wechat');
  fs.mkdirSync(outDir, { recursive: true });

  const relCoverHtml = 'wechat/cover-235x100.html';
  const relCoverPng = 'wechat/cover-235x100.png';
  const relArticleHtml = 'wechat/article.html';
  const relArticlePreviewPng = 'wechat/article-preview.png';

  const coverHtmlPath = path.join(runDir, relCoverHtml);
  const coverPngPath = path.join(runDir, relCoverPng);
  const articleHtmlPath = path.join(runDir, relArticleHtml);
  const articlePreviewPngPath = path.join(runDir, relArticlePreviewPng);

  const coverHtml = buildWechatCoverDoc(content && content.cover, content && content.title, style);
  const { html: articleHtml, localImagesToUpload } = buildWechatArticleDoc({ content, idx, style, runDir });

  if (fs.existsSync(coverPngPath)) fs.unlinkSync(coverPngPath);
  if (fs.existsSync(articlePreviewPngPath)) fs.unlinkSync(articlePreviewPngPath);
  fs.writeFileSync(coverHtmlPath, coverHtml, 'utf8');
  fs.writeFileSync(articleHtmlPath, articleHtml, 'utf8');

  return {
    theme,
    htmlFiles: [relArticleHtml, relCoverHtml],
    screenshotItems: [
      {
        htmlPath: coverHtmlPath,
        pngPath: coverPngPath,
        relPngPath: relCoverPng,
        width: style.layout.wechatCoverWidth || 900,
        height: style.layout.wechatCoverHeight || 383,
      },
      {
        htmlPath: articleHtmlPath,
        pngPath: articlePreviewPngPath,
        relPngPath: relArticlePreviewPng,
        width: style.layout.wechatWidth || 900,
        height: 0,
        autoHeight: true,
      },
    ],
    localImagesToUpload,
  };
}

module.exports = {
  escapeHtml,
  loadStyleOrThrow,
  renderXiaohongshu,
  renderWechat,
};
