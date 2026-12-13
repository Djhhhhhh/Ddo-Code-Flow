'use strict';
// packs/media/shared/validate-common.js — 通用自媒体 Pack 校验、防逃逸、人设解析与 PNG IHDR 工具（零第三方依赖）。

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const PACK_ROOT = path.resolve(__dirname, '..');
const VOICES_DIR = path.join(__dirname, 'voices');

const BUILTIN_VOICES = ['tech-builder', 'data-analyst', 'trend-observer', 'story-retro'];
const VALID_THEMES = ['terminal-dark', 'tech-dark', 'clean-paper', 'editorial-warm'];
const VALID_PLATFORMS = ['xiaohongshu', 'wechat'];
const VALID_EVIDENCE_TYPES = ['verified_local', 'verified_web', 'user_claim'];
const VALID_SOURCE_MODES = ['repo-release', 'eval-dataset', 'web-hotspot', 'idea-or-doc'];

const AI_CLICHE_PHRASES = [
  '值得注意的是',
  '综上所述',
  '让我们一起探索',
  '不仅如此',
  '毫无疑问',
  '深度赋能',
  '颠覆性',
  '毋庸置疑',
  '总而言之',
  '开启新篇章',
  '不可否认的是',
  '由此可见',
  '互动钩子',
  '一文看懂',
  '痛点闭环',
];

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveDdoHome() {
  return process.env.DDO_HOME ? path.resolve(process.env.DDO_HOME) : path.join(os.homedir(), '.ddo');
}

function resolveWorkdir(state, fallback) {
  return (state && state.git && state.git.worktreePath)
    || (state && state.dirs && state.dirs.projectRoot)
    || fallback
    || null;
}

function charLen(text) {
  return [...String(text || '').trim()].length;
}

function isWithinDir(baseDir, targetPath) {
  const absBase = path.resolve(baseDir);
  const absTarget = path.resolve(targetPath);
  const diff = path.relative(absBase, absTarget);
  return diff === '' || (!diff.startsWith('..') && !path.isAbsolute(diff));
}

function isRealpathWithin(baseDir, targetPath) {
  try {
    const realBase = fs.realpathSync(baseDir);
    const realTarget = fs.realpathSync(targetPath);
    return isWithinDir(realBase, realTarget);
  } catch {
    return false;
  }
}

function safeRelPath(baseDir, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) return null;
  if (path.isAbsolute(relPath) || path.win32.isAbsolute(relPath)) return null;
  const parts = relPath.split(/[\\/]/);
  if (parts.includes('..')) return null;
  const absBase = path.resolve(baseDir);
  const absTarget = path.resolve(absBase, relPath);
  const diff = path.relative(absBase, absTarget);
  if (!diff || diff.startsWith('..') || path.isAbsolute(diff)) return null;
  return absTarget;
}

function readJsonSafe(filePath, { requireObject = true } = {}) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (requireObject && (!data || typeof data !== 'object' || Array.isArray(data))) {
      return { ok: false, error: 'JSON 顶层必须为对象' };
    }
    return { ok: true, data, raw };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function loadThemes() {
  const { listAvailableStyles } = require('./styles');
  const map = {};
  for (const s of listAvailableStyles()) map[s.name] = s;
  return map;
}

function loadAntiAiRules() {
  return fs.readFileSync(path.join(VOICES_DIR, 'anti-ai-rules.md'), 'utf8').trim();
}

function listBuiltinVoices() {
  return BUILTIN_VOICES.map((name) => {
    const p = path.join(VOICES_DIR, `${name}.md`);
    const firstLine = fs.existsSync(p)
      ? fs.readFileSync(p, 'utf8').split(/\r?\n/).find((l) => l.startsWith('#')) || name
      : name;
    return { name, label: firstLine.replace(/^#+\s*/, '') };
  });
}

/**
 * 解析人设档案：内置预设 → ~/.ddo/media-voices/<name>.md → projectRoot/ddoHome 内安全路径（含 realpath 符号链接校验）→ 回退 tech-builder。
 */
function resolveVoice(voiceSpec, projectRoot, ddoHome) {
  const home = ddoHome || resolveDdoHome();
  const userVoicesDir = path.join(home, 'media-voices');
  const spec = typeof voiceSpec === 'string' && voiceSpec.trim() ? voiceSpec.trim() : 'tech-builder';

  if (BUILTIN_VOICES.includes(spec)) {
    const file = path.join(VOICES_DIR, `${spec}.md`);
    return {
      name: spec,
      source: 'builtin',
      file,
      content: fs.readFileSync(file, 'utf8').trim(),
      fallback: false,
      warning: null,
    };
  }

  // 用户全局 ~/.ddo/media-voices/<name>.md
  if (/^[A-Za-z0-9._-]+$/.test(spec)) {
    const candidate = path.join(userVoicesDir, spec.endsWith('.md') ? spec : `${spec}.md`);
    if (
      isWithinDir(userVoicesDir, candidate)
      && fs.existsSync(candidate)
      && fs.statSync(candidate).isFile()
      && isRealpathWithin(userVoicesDir, candidate)
    ) {
      return {
        name: spec,
        source: 'user-global',
        file: candidate,
        content: fs.readFileSync(candidate, 'utf8').trim(),
        fallback: false,
        warning: null,
      };
    }
  }

  // 自定义路径（优先将 ~/.ddo/media-voices/ 映射至当前 DDO_HOME，且强制 realpath 复检防符号链接越权）
  let candidate = null;
  if (spec.startsWith('~/.ddo/media-voices/')) {
    candidate = path.resolve(userVoicesDir, spec.slice('~/.ddo/media-voices/'.length));
  } else if (spec.startsWith('~/')) {
    candidate = path.resolve(os.homedir(), spec.slice(2));
  } else if (path.isAbsolute(spec)) {
    candidate = path.resolve(spec);
  } else if (projectRoot) {
    candidate = path.resolve(projectRoot, spec);
  }
  const lexicalAllowed = candidate && (
    isWithinDir(userVoicesDir, candidate)
    || (projectRoot && isWithinDir(projectRoot, candidate))
  );
  if (lexicalAllowed && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    const realAllowed = isRealpathWithin(userVoicesDir, candidate)
      || (projectRoot && isRealpathWithin(projectRoot, candidate));
    if (realAllowed) {
      return {
        name: spec,
        source: 'custom-file',
        file: candidate,
        content: fs.readFileSync(candidate, 'utf8').trim(),
        fallback: false,
        warning: null,
      };
    }
  }

  const fallbackFile = path.join(VOICES_DIR, 'tech-builder.md');
  return {
    name: 'tech-builder',
    requested: spec,
    source: 'fallback-builtin',
    file: fallbackFile,
    content: fs.readFileSync(fallbackFile, 'utf8').trim(),
    fallback: true,
    warning: `自定义人设 "${spec}" 未找到或超出安全目录（仅允许 ~/.ddo/media-voices/ 或项目目录内真实文件），已安全回退内置人设 tech-builder`,
  };
}

function scanAiCliches(text) {
  const str = String(text || '');
  const hits = [];
  for (const phrase of AI_CLICHE_PHRASES) {
    const parts = str.split(phrase);
    if (parts.length > 1) hits.push({ phrase, count: parts.length - 1 });
  }
  return hits;
}

function evidenceIndex(evidencePack) {
  const facts = new Map();
  const metrics = new Map();
  const visuals = new Map();
  const disclaimers = new Map();
  for (const f of Array.isArray(evidencePack && evidencePack.facts) ? evidencePack.facts : []) {
    if (f && f.id) facts.set(f.id, f);
  }
  for (const m of Array.isArray(evidencePack && evidencePack.metricsTables) ? evidencePack.metricsTables : []) {
    if (m && m.id) metrics.set(m.id, m);
  }
  for (const v of Array.isArray(evidencePack && evidencePack.visualAssets) ? evidencePack.visualAssets : []) {
    if (v && v.id) visuals.set(v.id, v);
  }
  for (const d of Array.isArray(evidencePack && evidencePack.disclaimers) ? evidencePack.disclaimers : []) {
    if (d && d.id) disclaimers.set(d.id, d);
  }
  return { facts, metrics, visuals, disclaimers };
}

function checkEvidenceRefs(evidencePack, { factIds = [], metricIds = [], visualIds = [], disclaimerIds = [] }) {
  const idx = evidenceIndex(evidencePack);
  const errors = [];
  for (const id of factIds) {
    if (!idx.facts.has(id)) errors.push(`引用了未登记的事实 ID: ${id}`);
  }
  for (const id of metricIds) {
    if (!idx.metrics.has(id)) errors.push(`引用了未登记的指标表 ID: ${id}`);
  }
  for (const id of visualIds) {
    if (!idx.visuals.has(id)) errors.push(`引用了未登记的视觉资产 ID: ${id}`);
  }
  for (const id of disclaimerIds) {
    if (!idx.disclaimers.has(id)) errors.push(`引用了未登记的声明 ID: ${id}`);
  }
  return errors;
}

/**
 * 校验全部 mandatory: true 诚实边界声明：
 * 1) 必须在 includedIds 中完整登记；
 * 2) 必须真实落盘在渲染 HTML 产物集合（htmlTexts）中（同时兼容原文与 escapeHtml 实体转义），不得被 Markdown 掩盖漏渲染。
 */
function checkMandatoryDisclaimers(evidencePack, includedIds, renderedHtmlTexts) {
  const errors = [];
  const mandatory = (Array.isArray(evidencePack && evidencePack.disclaimers) ? evidencePack.disclaimers : [])
    .filter((d) => d && d.mandatory === true && d.id);
  if (!mandatory.length) return errors;

  const idSet = new Set(Array.isArray(includedIds) ? includedIds : []);
  const combinedHtml = Array.isArray(renderedHtmlTexts) ? renderedHtmlTexts.join('\n') : String(renderedHtmlTexts || '');
  const visibleHtmlText = combinedHtml.replace(/<[^>]+>/g, '');
  for (const d of mandatory) {
    if (!idSet.has(d.id)) {
      errors.push(`缺失强制诚实边界声明 ID: ${d.id}`);
      continue;
    }
    const anchor = String(d.text || '').trim().slice(0, 16);
    if (anchor) {
      const escapedAnchor = escapeHtml(anchor);
      if (!visibleHtmlText.includes(anchor) && !visibleHtmlText.includes(escapedAnchor)) {
        errors.push(`强制诚实边界声明 ${d.id} 未在最终渲染 HTML 中落盘呈现`);
      }
    }
  }
  return errors;
}

/**
 * 检查 HTML 安全性：全局拦截危险标签，仅在 HTML 标签内部检查内联事件 on*= 与 javascript: 协议属性（避免误杀正常技术正文）。
 */
function checkUnsafeHtml(html, label) {
  const errors = [];
  const s = String(html || '');
  if (/<\s*script\b/i.test(s)) errors.push(`${label} 含非法 <script> 标签`);
  if (/<\s*iframe\b/i.test(s)) errors.push(`${label} 含非法 <iframe> 标签`);
  if (/<\s*object\b/i.test(s)) errors.push(`${label} 含非法 <object> 标签`);

  const tags = s.match(/<[^>]+>/g) || [];
  let hasInlineHandler = false;
  let hasJsProto = false;
  for (const tag of tags) {
    if (/\son[a-z]+\s*=/i.test(tag)) hasInlineHandler = true;
    if (/\b(?:href|src|action|formaction|xlink:href)\s*=\s*(?:["']\s*)?javascript\s*:/i.test(tag)) hasJsProto = true;
  }
  if (hasInlineHandler) errors.push(`${label} 含非法内联事件属性 on*=`);
  if (hasJsProto) errors.push(`${label} 含非法 javascript: 协议属性`);
  return errors;
}

/** 纯 Node.js 读取 PNG IHDR 文件头真实宽高；非法 PNG 返回 null，finally 确保 fd 关闭。 */
function readPngDimensions(pngPath) {
  let fd = null;
  try {
    fd = fs.openSync(pngPath, 'r');
    const buf = Buffer.alloc(24);
    const bytes = fs.readSync(fd, buf, 0, 24, 0);
    if (bytes < 24) return null;
    const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < magic.length; i++) {
      if (buf[i] !== magic[i]) return null;
    }
    if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

module.exports = {
  PACK_ROOT,
  VOICES_DIR,
  BUILTIN_VOICES,
  VALID_THEMES,
  VALID_PLATFORMS,
  VALID_EVIDENCE_TYPES,
  VALID_SOURCE_MODES,
  AI_CLICHE_PHRASES,
  escapeHtml,
  resolveDdoHome,
  resolveWorkdir,
  charLen,
  safeRelPath,
  isWithinDir,
  isRealpathWithin,
  readJsonSafe,
  loadThemes,
  loadAntiAiRules,
  listBuiltinVoices,
  resolveVoice,
  scanAiCliches,
  evidenceIndex,
  checkEvidenceRefs,
  checkMandatoryDisclaimers,
  checkUnsafeHtml,
  readPngDimensions,
};
