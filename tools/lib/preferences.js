'use strict';
// tools/lib/preferences.js — 用户级启动偏好读写（~/.ddo/preferences.json，WS-9）。
// 严格只读默认项：存在偏好时为 guide 提供快选提示，绝不绕过显式调用与人工确认。

const fs = require('node:fs');
const path = require('node:path');
const { ddoHome } = require('./index-registry');
const { atomicWrite, withLock } = require('./fsutil');

const WORKTREE_OPTIONS = new Set(['none', 'single', 'release-dev', 'multi']);
const HOME_OPTIONS = new Set(['正常', '临时']);
const DELIVERY_MODES = new Set(['pr', 'push-only']);
const UNIT_MODES = new Set(['parallel', 'serial']);
const TEST_CAPABILITIES = new Set(['unit', 'api', 'e2e']);
const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function sanitizeTaskPreferences(rawTasks, { strict = false } = {}) {
  if (!rawTasks || typeof rawTasks !== 'object' || Array.isArray(rawTasks)) {
    if (strict) throw new Error('preferences.atomTasks 必须是 JSON 对象');
    return null;
  }
  const cleanTasks = {};
  for (const [taskName, cfg] of Object.entries(rawTasks)) {
    if (!SAFE_NAME_RE.test(taskName) || !cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
      if (strict) throw new Error(`preferences.atomTasks.${taskName} 非法（须为对象）`);
      continue;
    }
    const clean = {};
    if (taskName === 'git-delivery') {
      const allowed = new Set(['mode', 'baseBranch', 'draft', 'pushCommand', 'prCommand', 'cleanupWorktree']);
      for (const [k, v] of Object.entries(cfg)) {
        if (!allowed.has(k)) {
          if (strict) throw new Error(`preferences.atomTasks.git-delivery 含未知键: ${k}`);
          continue;
        }
        if (k === 'mode') {
          if (DELIVERY_MODES.has(v)) clean.mode = v;
          else if (strict) throw new Error(`git-delivery.mode 非法: ${v}（合法: pr | push-only）`);
        } else if (k === 'draft' || k === 'cleanupWorktree') {
          if (typeof v === 'boolean') clean[k] = v;
          else if (strict) throw new Error(`git-delivery.${k} 须为布尔值`);
        } else if (typeof v === 'string') {
          clean[k] = v;
        } else if (strict) {
          throw new Error(`git-delivery.${k} 须为字符串`);
        }
      }
    } else if (taskName === 'test-design') {
      for (const [k, v] of Object.entries(cfg)) {
        if (k === 'unitMode') {
          if (UNIT_MODES.has(v)) clean.unitMode = v;
          else if (strict) throw new Error(`test-design.unitMode 非法: ${v}（合法: parallel | serial）`);
        } else if (k === 'capabilities') {
          if (Array.isArray(v) && v.every((c) => TEST_CAPABILITIES.has(c))) clean.capabilities = [...new Set(v)];
          else if (strict) throw new Error('test-design.capabilities 须为 unit|api|e2e 数组');
        } else if (strict) {
          throw new Error(`preferences.atomTasks.test-design 含未知键: ${k}`);
        }
      }
    } else if (taskName === 'review') {
      for (const [k, v] of Object.entries(cfg)) {
        if (k === 'models') {
          if (Array.isArray(v) && v.every((m) => typeof m === 'string' && m.trim().length > 0)) {
            clean.models = v.map((m) => m.trim());
          } else if (strict) {
            throw new Error('review.models 须为非空字符串数组');
          }
        } else if (strict) {
          throw new Error(`preferences.atomTasks.review 含未知键: ${k}`);
        }
      }
    } else if (taskName === 'plan') {
      for (const [k, v] of Object.entries(cfg)) {
        if (k === 'profile') {
          if (typeof v === 'string' && SAFE_NAME_RE.test(v)) clean.profile = v;
          else if (strict) throw new Error(`plan.profile 非法: ${v}`);
        } else if (strict) {
          throw new Error(`preferences.atomTasks.plan 含未知键: ${k}`);
        }
      }
    } else {
      Object.assign(clean, cfg);
    }
    if (Object.keys(clean).length) cleanTasks[taskName] = clean;
  }
  return Object.keys(cleanTasks).length ? cleanTasks : null;
}

function preferencesPath() {
  return path.join(ddoHome(), 'preferences.json');
}

/** 校验偏好对象，返回规范化子集；strict=true 时非法取值抛错，false 时忽略非法字段（不阻断 guide）。 */
function sanitizePreferences(raw, { strict = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) throw new Error('preferences.json 必须是 JSON 对象');
    return null;
  }
  const out = {};
  if (raw.worktree !== undefined) {
    if (WORKTREE_OPTIONS.has(raw.worktree)) out.worktree = raw.worktree;
    else if (strict) throw new Error(`preferences.worktree 非法: ${raw.worktree}（合法: none | single | release-dev | multi）`);
  }
  if (raw.workflow !== undefined) {
    if (typeof raw.workflow === 'string' && SAFE_NAME_RE.test(raw.workflow)) out.workflow = raw.workflow;
    else if (strict) throw new Error(`preferences.workflow 非法: ${raw.workflow}`);
  }
  if (raw.type !== undefined) {
    if (typeof raw.type === 'string' && SAFE_NAME_RE.test(raw.type)) out.type = raw.type;
    else if (strict) throw new Error(`preferences.type 非法: ${raw.type}`);
  }
  if (raw.home !== undefined) {
    if (HOME_OPTIONS.has(raw.home)) out.home = raw.home;
    else if (strict) throw new Error(`preferences.home 非法: ${raw.home}（合法: 正常 | 临时）`);
  }
  if (raw.atomTasks !== undefined) {
    const cleanTasks = sanitizeTaskPreferences(raw.atomTasks, { strict });
    if (cleanTasks) out.atomTasks = cleanTasks;
  }
  return Object.keys(out).length ? out : null;
}

/** 只读加载用户偏好；缺失、空对象或 JSON 损坏时返回 null（绝不阻断 guide）。 */
function readPreferences() {
  const file = preferencesPath();
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return sanitizePreferences(raw, { strict: false });
  } catch {
    return null;
  }
}

/** 原子写入用户偏好（严格校验 + 文件锁）。 */
function writePreferences(prefs) {
  const clean = sanitizePreferences(prefs, { strict: true });
  if (!clean) throw new Error('preferences 至少需要包含一个有效字段（worktree / workflow / type / home / atomTasks）');
  const file = preferencesPath();
  const lockFile = path.join(path.dirname(file), '.preferences.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(lockFile, () => {
    atomicWrite(file, `${JSON.stringify(clean, null, 2)}\n`);
    return clean;
  });
}

function clearPreferences() {
  const file = preferencesPath();
  if (!fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

module.exports = {
  preferencesPath,
  sanitizePreferences,
  readPreferences,
  writePreferences,
  clearPreferences,
};
