'use strict';
// tools/lib/state-strict.js — R-3 字段级写白名单与路径级深比对守卫（STATE-SPEC §4.4）。
// 纯无状态函数，零本地依赖（严格 DAG 叶子节点）。
// 内部统一以段数组 string[][] 表达路径，避免含点号的合法 stage/task 名（NAME_RE 允许 '.'）被 split('.') 拆分误判。

/** 写入方白名单（R-3 / STATE-SPEC §4.4）：每命令只准写其声明字段集；
 *  未列出者（exec/validate/status/resume/list/guide/deps check/pack/doctor/gc）= 纯读，白名单为空集。
 *  模式语义：
 *   - '*create*' / '*create*child*'：仅在 before === null（新建 state）时放行；
 *   - 分段路径（支持 '*' 单段通配与前缀子树放行，如 'stages.*.gate.lastInteractedAt' / 'stages'）。 */
const WRITER_ALLOWLIST = {
  'run start':      ['*create*'],                                  // 全量创建（A/B/C/E 空骨架）
  'next':           ['currentStage', 'stages', 'artifacts'],
  'stage splice':   ['stages', 'atomTasks'],                       // 动态 DAG 缝合 + 补填新节点默认旋钮
  'gate present':   ['stages.*.gate.presentedAt', 'stages.*.gate'],// 隐式门物化限 gate 整对象
  'gate auto':      ['stages.*.gate.presentedAt', 'stages.*.gate.lastInteractedAt', 'currentStage', 'stages', 'artifacts'],
  'gate interact':  ['stages.*.gate.lastInteractedAt'],
  'rollback':       ['currentStage', 'stages', 'artifacts'],
  'subflow start':  ['*create*child*', 'subflows'],                // 子创建+父注册
  'subflow close':  ['subflows'],
  'run finish':     ['currentStage'],
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function collectSubtreeSegs(obj, prefixSegs, out) {
  const keys = Object.keys(obj);
  if (!keys.length) {
    if (prefixSegs.length) out.push(prefixSegs);
    return;
  }
  for (const k of keys) {
    const next = [...prefixSegs, k];
    const val = obj[k];
    if (isPlainObject(val)) collectSubtreeSegs(val, next, out);
    else out.push(next);
  }
}

/** 递归提取 before 与 after 之间所有发生变更的段数组路径 string[][]。 */
function collectDiffSegs(before, after, prefixSegs = [], out = []) {
  if (Object.is(before, after)) return out;
  if (before === undefined && isPlainObject(after)) {
    collectSubtreeSegs(after, prefixSegs, out);
    return out;
  }
  if (after === undefined && isPlainObject(before)) {
    collectSubtreeSegs(before, prefixSegs, out);
    return out;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const k of keys) {
      collectDiffSegs(before[k], after[k], [...prefixSegs, k], out);
    }
    return out;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    if (prefixSegs.length) out.push(prefixSegs);
  }
  return out;
}

/** 兼容导出：点分字符串形式变更路径数组。 */
function collectDiffPaths(before, after) {
  return collectDiffSegs(before, after).map((segs) => segs.join('.'));
}

/** 分段匹配白名单模式：支持 '*' 单段通配与前缀子树放行（跳过 *create* 占位模式）。 */
function matchAllowPattern(pathOrSegs, pattern) {
  if (pattern.startsWith('*create')) return false;
  const pSegs = Array.isArray(pathOrSegs) ? pathOrSegs : String(pathOrSegs).split('.');
  const wSegs = pattern.split('.');
  if (pSegs.length < wSegs.length) return false;
  for (let i = 0; i < wSegs.length; i++) {
    if (wSegs[i] !== '*' && wSegs[i] !== pSegs[i]) return false;
  }
  return true;
}

/** R-3 守卫（DDO_STATE_STRICT=1 时由 cli 挂点调用）：命令前后 state 路径级深比对，
 *  返回越白名单的变更路径数组（空 = 合规）。before=null 表示命令前文件不存在（创建场景）。 */
function strictViolations(before, after, command) {
  const patterns = WRITER_ALLOWLIST[command] || [];
  if (before == null) {
    if (patterns.some((p) => p.startsWith('*create'))) return [];
    const created = isPlainObject(after) ? collectDiffPaths({}, after) : ['*create*'];
    return created.length ? created : ['*create*'];
  }
  if (after == null) return ['*delete*'];
  const changedSegs = collectDiffSegs(before, after);
  const violations = [];
  for (const segs of changedSegs) {
    if (!patterns.some((pat) => matchAllowPattern(segs, pat))) {
      violations.push(segs.join('.'));
    }
  }
  return violations;
}

module.exports = { WRITER_ALLOWLIST, collectDiffSegs, collectDiffPaths, matchAllowPattern, strictViolations };
