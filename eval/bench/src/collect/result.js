'use strict';
// 结果层归一化（plan Part 03 §4，FR-7/AC-7）：执行题包 acceptance/verify.js（隐藏验收，
// 编排器调用、沙箱为参）+ 页面题探针产物 → result.json（两臂对照 + Δ）。

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/** 跑题包隐藏验收（代码题）。返回 verify JSON 或 { error }。 */
function runAcceptance({ packDir, sandboxDir }) {
  const verify = path.join(packDir, 'acceptance', 'verify.js');
  if (!fs.existsSync(verify)) return { notApplicable: true, reason: '题包无 acceptance/verify.js' };
  try {
    const stdout = execFileSync(process.execPath, [verify, sandboxDir, packDir], { encoding: 'utf8', timeout: 120000 });
    return JSON.parse(stdout);
  } catch (e) {
    return { error: String((e && e.message) || e), stdout: String(e.stdout || '').slice(0, 400) };
  }
}

/** 页面题：读取探针产物 probe.json（编排器已跑探针）。 */
function readProbe(reportDir) {
  const p = path.join(reportDir, 'probe.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : { error: 'probe.json 缺失（探针未跑或失败）' };
}

/** 结果层总装：两臂对照 + 按题 Δ（不做加权总分）。
 *  ddoOut 为 undefined 时进入单臂形态（arms=['baseline']）：结果 JSON 不写 ddo 键，
 *  delta 为 baseline 读数本身（无对照语义），双臂路径的字符串与结构逐字保持现状。 */
function buildResult({ kind, baselineOut, ddoOut, pageEvidence, dryRun }) {
  const singleArm = ddoOut === undefined;
  if (kind === 'page' && pageEvidence === 'hybrid-v1') {
    const pick = (o) => {
      const complete = o?.hybrid?.version === 1 && o.hybrid.machineComplete === true && !o.error &&
        Number.isInteger(o.total) && o.total > 0 && Number.isInteger(o.pass) && o.pass >= 0 && o.pass <= o.total;
      return complete ? { ok: true, pass: o.pass, total: o.total, status: 'machine-only' }
        : { ok: false, status: o?.hybrid?.status || o?.status || 'not-observed', reason: o?.error };
    };
    const b = pick(baselineOut);
    if (singleArm) {
      return {
        kind, scope: 'machine-only', dryRun: !!dryRun, baseline: b,
        delta: { 结果层: `${dryRun ? '测试桩链路；' : ''}${b.ok ? `自动子集 ${b.pass}/${b.total}（单臂）；完整规格待复核` : '自动子集未完成取证（单臂）；完整规格待复核'}` },
        raw: { baseline: baselineOut },
      };
    }
    const d = pick(ddoOut);
    const comparable = b.ok && d.ok && b.total === d.total && baselineOut.hybrid.environment &&
      JSON.stringify(baselineOut.hybrid.environment) === JSON.stringify(ddoOut.hybrid.environment);
    return {
      kind, scope: 'machine-only', dryRun: !!dryRun, baseline: b, ddo: d,
      delta: { 结果层: `${dryRun ? '测试桩链路；' : ''}${comparable ? `自动子集 ${b.pass}/${b.total} → ${d.pass}/${d.total}；完整规格待复核` : '自动子集不可比（证据或环境不齐）；完整规格待复核'}` },
      raw: { baseline: baselineOut, ddo: ddoOut },
    };
  }
  const pick = (o) => {
    if (!o || o.error || o.notApplicable) return { ok: false, raw: o };
    if (kind === 'page') {
      return { ok: true, pass: o.pass, total: o.total, rate: `${o.pass}/${o.total}`, fps: o.reference && o.reference.fps };
    }
    return {
      ok: true,
      acceptance: `${o.acceptance.pass}/${o.acceptance.total}`,
      acceptancePass: o.acceptance.pass, acceptanceTotal: o.acceptance.total,
      regression: `${o.regression.pass}/${o.regression.total}`,
      regressionBroken: o.regression.broken,
      outOfScopeFiles: o.changeScope ? o.changeScope.outOfScopeFiles : undefined,
      changedFiles: o.changeScope ? o.changeScope.changedFiles : undefined,
    };
  };
  const b = pick(baselineOut);
  if (singleArm) {
    return {
      kind,
      baseline: b,
      delta: {
        结果层: b.ok ? (kind === 'page' ? `${b.pass}/${b.total}（单臂）` : `验收 ${b.acceptance}；回归 ${b.regression}（单臂）`) : '结果层失败（baseline 臂，单臂）',
        note: '单臂轮次：结果层为 baseline 读数本身，无对照 Δ',
      },
      raw: { baseline: baselineOut },
    };
  }
  const d = pick(ddoOut);
  return {
    kind,
    baseline: b, ddo: d,
    delta: {
      结果层: b.ok && d.ok ? (kind === 'page' ? `${b.pass}/${b.total} → ${d.pass}/${d.total}` : `${b.acceptance} → ${d.acceptance}；回归 ${b.regression} → ${d.regression}`) : '不可比（存在失败臂）',
      note: '结果层不做加权总分；Δ 按题按指标呈现',
    },
    raw: { baseline: baselineOut, ddo: ddoOut },
  };
}

module.exports = { runAcceptance, readProbe, buildResult };
