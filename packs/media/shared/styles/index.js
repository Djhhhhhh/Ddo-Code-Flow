'use strict';
// packs/media/shared/styles/index.js — 声明式样式加载器：内置预设 + 兼容别名 + ~/.ddo/media-styles/<name>.json 增量合并。

const fs = require('node:fs');
const path = require('node:path');
const { resolveDdoHome, isWithinDir, isRealpathWithin } = require('../validate-common');

const PRESETS_DIR = path.join(__dirname, 'presets');
const DEFAULT_STYLE = 'terminal-dark';
const BUILTIN_STYLES = ['terminal-dark', 'clean-paper', 'editorial-warm'];
const STYLE_ALIASES = { 'tech-dark': 'terminal-dark' };

function mergeDeep(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = mergeDeep(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function loadBuiltinStyle(name) {
  const canonical = STYLE_ALIASES[name] || name;
  if (!BUILTIN_STYLES.includes(canonical)) return null;
  const file = path.join(PRESETS_DIR, `${canonical}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function listAvailableStyles(ddoHome) {
  const list = BUILTIN_STYLES.map((name) => {
    const s = loadBuiltinStyle(name);
    return { name: s.name, label: s.label, source: 'builtin' };
  });
  const userDir = path.join(ddoHome || resolveDdoHome(), 'media-styles');
  if (fs.existsSync(userDir) && fs.statSync(userDir).isDirectory()) {
    for (const file of fs.readdirSync(userDir).filter((f) => f.endsWith('.json')).sort()) {
      const full = path.join(userDir, file);
      if (!isRealpathWithin(userDir, full)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
        const name = file.slice(0, -5);
        list.push({ name, label: (raw && raw.label) || `自定义样式 (${name})`, source: 'user' });
      } catch { /* 忽略损坏 JSON */ }
    }
  }
  return list;
}

/**
 * 解析样式包（支持内置名、别名 tech-dark -> terminal-dark、以及 ~/.ddo/media-styles/<name>.json 增量继承）。
 * 返回 { ok, name, source, style, error? }
 */
function resolveStyle(styleName, ddoHome) {
  const requested = typeof styleName === 'string' && styleName.trim() ? styleName.trim() : DEFAULT_STYLE;
  const builtin = loadBuiltinStyle(requested);
  if (builtin) {
    return { ok: true, name: builtin.name, source: 'builtin', style: builtin };
  }

  if (/^[A-Za-z0-9._-]+$/.test(requested)) {
    const userDir = path.join(ddoHome || resolveDdoHome(), 'media-styles');
    const candidate = path.join(userDir, requested.endsWith('.json') ? requested : `${requested}.json`);
    if (
      isWithinDir(userDir, candidate)
      && fs.existsSync(candidate)
      && fs.statSync(candidate).isFile()
      && isRealpathWithin(userDir, candidate)
    ) {
      try {
        const override = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (!override || typeof override !== 'object' || Array.isArray(override)) {
          return { ok: false, error: `自定义样式文件必须为 JSON 对象: ${candidate}` };
        }
        const parentName = typeof override.extends === 'string' ? override.extends : DEFAULT_STYLE;
        const base = loadBuiltinStyle(parentName) || loadBuiltinStyle(DEFAULT_STYLE);
        const merged = mergeDeep(base, override);
        merged.name = requested.replace(/\.json$/, '');
        return { ok: true, name: merged.name, source: 'user', style: merged };
      } catch (e) {
        return { ok: false, error: `自定义样式解析失败 (${requested}): ${e.message}` };
      }
    }
  }

  return {
    ok: false,
    error: `未知样式 "${requested}"（内置可选: ${BUILTIN_STYLES.join(', ')}；或置于 ~/.ddo/media-styles/<name>.json）`,
  };
}

module.exports = {
  DEFAULT_STYLE,
  BUILTIN_STYLES,
  STYLE_ALIASES,
  listAvailableStyles,
  resolveStyle,
};
