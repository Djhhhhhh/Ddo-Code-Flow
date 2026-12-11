'use strict';
// reporting 的 ctx 引擎（彻底清理 v1 残留，仅预组装 5 类轻量客观事实，绝不重喂长文）：
// 1. .state.json 现行 v2 字段；
// 2. .usage.jsonl 汇总统计（不贴原始 JSONL 行）；
// 3. runDir 真实非隐藏产物清单（相对路径 + 字节数）；
// 4. git diff --stat（仅 git 仓库且存在改动时）；
// 5. 轻量摘要上游：requirement.md / review-report.md / unit|api|e2e-test-report.md / delivery-info.md；
//    硬禁令：绝不读取 spec.md / plan.md / plans/*.md / research.md 全文！

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveWorkdir } = require('../../tools/lib/workdir');

const LIGHTWEIGHT_UPSTREAM = [
  ['Requirement（目标摘要参考）', 'requirement.md'],
  ['Review Report', 'review-report.md'],
  ['Unit Test Report', 'unit-test-report.md'],
  ['API Test Report', 'api-test-report.md'],
  ['E2E Test Report', 'e2e-test-report.md'],
  ['Delivery Info', 'delivery-info.md'],
];

function collectUsageSummary(runDir) {
  const file = path.join(runDir, '.usage.jsonl');
  if (!fs.existsSync(file)) return null;
  const counts = {};
  let total = 0;
  let firstAt = null;
  let lastAt = null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      total++;
      const evt = obj.event || 'unknown';
      counts[evt] = (counts[evt] || 0) + 1;
      if (obj.at) {
        if (!firstAt) firstAt = obj.at;
        lastAt = obj.at;
      }
    } catch { /* ignore broken line */ }
  }
  if (!total) return null;
  const elapsedSec = firstAt && lastAt && !Number.isNaN(Date.parse(firstAt)) && !Number.isNaN(Date.parse(lastAt))
    ? Math.max(0, Math.round((Date.parse(lastAt) - Date.parse(firstAt)) / 1000))
    : null;
  const evtSummary = Object.entries(counts).map(([k, v]) => `${k}=${v}`).join('，');
  return `- 审计事件总数：${total}（${evtSummary}）${elapsedSec !== null ? `\n- 记录跨度：约 ${elapsedSec}s` : ''}`;
}

function listRealArtifacts(runDir) {
  const out = [];
  const walk = (dir, prefix) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name === '_del') continue;
      const full = path.join(dir, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(full, rel);
      else if (ent.isFile()) {
        try {
          out.push({ rel, bytes: fs.statSync(full).size });
        } catch { /* ignore */ }
      }
    }
  };
  walk(runDir, '');
  return out;
}

function collectGitDiffStat(dir) {
  try {
    const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8' });
    if (inside.status !== 0 || String(inside.stdout).trim() !== 'true') return null;
    const r = spawnSync('git', ['diff', '--stat', 'HEAD'], { cwd: dir, encoding: 'utf8' });
    const out = r.status === 0 ? String(r.stdout).trim() : '';
    if (out) return out;
    const st = spawnSync('git', ['status', '--short'], { cwd: dir, encoding: 'utf8' });
    return st.status === 0 && String(st.stdout).trim() ? String(st.stdout).trim() : null;
  } catch {
    return null;
  }
}

module.exports = {
  assemble({ state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [wd.ctx];

    // 1. .state.json 现行 v2 字段
    const stageLines = Object.entries((state && state.stages) || {}).map(
      ([name, info]) => `  - \`${name}\`: ${info.status}${info.at ? ` (${info.at})` : ''}`,
    );
    const sfLines = Array.isArray(state && state.subflows) && state.subflows.length
      ? state.subflows.map((sf) => `  - \`${sf.id}\` (${sf.workflow}, status=${sf.status}, atStage=${sf.atStage})`)
      : [];
    const gitDesc = state && state.git
      ? (state.git.multiRepo
        ? `multiRepo (${(state.git.repos || []).map((r) => `${r.name}:${r.branch}`).join(', ')})`
        : `${state.git.branch || state.git.mainBranch || '(non-git)'}`)
      : '(unknown)';
    ctxParts.push([
      '## Context: 运行事实摘要（state）',
      `- Run ID：\`${(state && state.runId) || ''}\``,
      ...(state && state.subflow ? [`- 父 Run：\`${state.subflow.parentRunId}\``] : []),
      `- Workflow：\`${(state && state.workflow) || ''}\``,
      `- Title：${(state && state.title) || ''}`,
      `- Started At：${(state && state.startedAt) || ''}`,
      `- Workdir：\`${wd.dir}\``,
      `- Git：${gitDesc}`,
      '- 阶段状态：',
      ...stageLines,
      ...(sfLines.length ? ['- 子流程：', ...sfLines] : []),
    ].join('\n'));

    // 2. .usage.jsonl 汇总
    const usage = collectUsageSummary(runDir);
    if (usage) ctxParts.push(`## Context: 运行审计汇总（.usage.jsonl）\n\n${usage}`);

    // 3. runDir 真实产物清单
    const artifacts = listRealArtifacts(runDir);
    ctxParts.push(
      '## Context: runDir 真实产物清单\n\n' +
      (artifacts.length
        ? artifacts.map((a) => `- \`${a.rel}\` (${a.bytes} bytes)`).join('\n')
        : '- （当前尚无非隐藏产物文件）'),
    );

    // 4. git diff --stat
    const diffStat = collectGitDiffStat(wd.dir);
    if (diffStat) {
      ctxParts.push(`## Context: 工作区 Git 变更统计\n\n\`\`\`text\n${diffStat}\n\`\`\``);
    }

    // 5. 轻量摘要上游（绝不读取 spec.md / plan.md / plans/*.md / research.md 全文）
    for (const [title, file] of LIGHTWEIGHT_UPSTREAM) {
      const p = path.join(runDir, file);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        ctxParts.push(`## Context: ${title}\n\n${fs.readFileSync(p, 'utf8').trim()}`);
      }
    }

    const parts = [];
    if (sections.preamble) parts.push(sections.preamble);
    if (sections.instruction) parts.push(sections.instruction);
    if (ctxParts.length) parts.push(ctxParts.join('\n\n'));
    if (sections.extraCtx) parts.push(`## Extra Context\n\n${sections.extraCtx}`);
    if (sections.rules.length) parts.push(`## Rules\n\n${sections.rules.map((r) => `- ${r}`).join('\n')}`);
    return parts.join('\n\n---\n\n');
  },
};
