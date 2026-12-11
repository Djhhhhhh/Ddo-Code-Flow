'use strict';
// tools/commands/gc.js — 本地 .ddo/ 与 ~/.ddo/ 垃圾回收（WS-7）。
// 默认 --dry-run（零写入安全预览），显式传 --apply 才执行实际清理；绝不误删运行中的 run。

const fs = require('node:fs');
const path = require('node:path');
const registry = require('../lib/index-registry');
const { UsageError } = require('../lib/cli-helpers');

function measureTarget(targetPath) {
  let files = 0;
  let bytes = 0;
  let newestMtimeMs = 0;
  let st;
  try { st = fs.lstatSync(targetPath); } catch { return { files: 0, bytes: 0, newestMtimeMs: 0 }; }
  newestMtimeMs = st.mtimeMs;
  if (st.isFile() || st.isSymbolicLink()) return { files: 1, bytes: st.size, newestMtimeMs };
  if (!st.isDirectory()) return { files: 0, bytes: 0, newestMtimeMs };

  const stack = [targetPath];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      try {
        const s = fs.lstatSync(full);
        if (s.mtimeMs > newestMtimeMs) newestMtimeMs = s.mtimeMs;
        if (s.isDirectory() && !s.isSymbolicLink()) stack.push(full);
        else { files++; bytes += s.size; }
      } catch { /* ignore */ }
    }
  }
  return { files, bytes, newestMtimeMs };
}

function readStateSafe(statePath) {
  try {
    if (!fs.existsSync(statePath)) return null;
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}

function isRunActive(state) {
  return !!(state && Array.isArray(state.currentStage) && state.currentStage.length > 0);
}

function parseOlderThanDays(raw) {
  if (raw === undefined) return 30;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`--older-than-days 须为非负数字: ${raw}`);
  return n;
}

function scanProjectRuns(projectRoot, cutoffMs, candidates, skipped) {
  const runsRoot = path.join(projectRoot, '.ddo', 'runs');
  if (!fs.existsSync(runsRoot)) return;
  let types = [];
  try { types = fs.readdirSync(runsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return; }

  for (const type of types) {
    const typeDir = path.join(runsRoot, type);
    let runDirs = [];
    try { runDirs = fs.readdirSync(typeDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { continue; }

    for (const dirName of runDirs) {
      const runDir = path.join(typeDir, dirName);
      const statePath = path.join(runDir, '.state.json');
      const state = readStateSafe(statePath);
      if (!state) {
        skipped.push({ path: runDir, kind: 'project-run', reason: 'unreadable-state' });
        continue;
      }
      if (isRunActive(state)) {
        skipped.push({ path: runDir, kind: 'project-run', runId: state.runId, reason: 'active-run' });
        continue;
      }
      // 已收口 run（currentStage: []）：仅安全回收过期的 _del/ 与残留 .tmp-* 文件，保留核心定稿文档与 .state.json
      const delDir = path.join(runDir, '_del');
      if (fs.existsSync(delDir)) {
        const m = measureTarget(delDir);
        if (m.newestMtimeMs <= cutoffMs) {
          candidates.push({ kind: 'closed-run-del', runId: state.runId, path: delDir, files: m.files, bytes: m.bytes });
        } else {
          skipped.push({ path: delDir, kind: 'closed-run-del', runId: state.runId, reason: 'not-older-than-threshold' });
        }
      }
      let entries = [];
      try { entries = fs.readdirSync(runDir); } catch { continue; }
      for (const name of entries) {
        if (!name.startsWith('.tmp-')) continue;
        const full = path.join(runDir, name);
        const m = measureTarget(full);
        if (m.newestMtimeMs <= cutoffMs) {
          candidates.push({ kind: 'stale-tmp-file', runId: state.runId, path: full, files: m.files, bytes: m.bytes });
        }
      }
    }
  }
}

function scanTmpRuns(tmpRoot, activeIndexIds, activeIndexDirs, cutoffMs, candidates, skipped) {
  if (!fs.existsSync(tmpRoot)) return;
  let types = [];
  try { types = fs.readdirSync(tmpRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return; }

  for (const type of types) {
    const typeDir = path.join(tmpRoot, type);
    let dirs = [];
    try { dirs = fs.readdirSync(typeDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { continue; }

    for (const runName of dirs) {
      const runDir = path.join(typeDir, runName);
      const state = readStateSafe(path.join(runDir, '.state.json'));
      const runId = (state && state.runId) || runName;
      if (activeIndexIds.has(runId) || activeIndexDirs.has(path.resolve(runDir)) || isRunActive(state)) {
        skipped.push({ path: runDir, kind: 'tmp-run', runId, reason: 'active-run' });
        continue;
      }
      const m = measureTarget(runDir);
      if (m.newestMtimeMs <= cutoffMs) {
        candidates.push({ kind: 'expired-tmp-run', runId, path: runDir, files: m.files, bytes: m.bytes });
      } else {
        skipped.push({ path: runDir, kind: 'tmp-run', runId, reason: 'not-older-than-threshold' });
      }
    }
  }
}

function pruneEmptyParents(startDir, stopRoot) {
  for (let dir = path.dirname(startDir); dir === stopRoot || dir.startsWith(stopRoot + path.sep); dir = path.dirname(dir)) {
    try { fs.rmdirSync(dir); } catch { break; }
  }
}

function runGc(f) {
  if (f['dry-run'] === true && f.apply === true) {
    throw new UsageError('gc: --dry-run 与 --apply 互斥，请仅指定其一');
  }
  const apply = f.apply === true;
  const olderThanDays = parseOlderThanDays(f['older-than-days']);
  const projectRoot = f.project ? path.resolve(f.project) : process.cwd();
  const home = registry.ddoHome();
  const tmpRoot = registry.tmpRunsHome();
  const cutoffMs = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;

  // 1. 扫描 ~/.ddo/index.json 中的失效指针（statePath 物理不存在）
  const index = registry.readAll();
  const staleRunIds = [];
  const activeIndexIds = new Set();
  const activeIndexDirs = new Set();
  for (const [runId, entry] of Object.entries(index)) {
    const sp = entry && entry.statePath;
    if (!sp || !fs.existsSync(sp)) {
      staleRunIds.push(runId);
    } else {
      activeIndexIds.add(runId);
      activeIndexDirs.add(path.resolve(path.dirname(sp)));
    }
  }

  // 2. 扫描项目 .ddo/runs/（已收口 run 的过期 _del/ 与残留 .tmp-*）与 ~/.ddo/tmp/ 过期残留
  const candidates = [];
  const skipped = [];
  scanProjectRuns(projectRoot, cutoffMs, candidates, skipped);
  scanTmpRuns(tmpRoot, activeIndexIds, activeIndexDirs, cutoffMs, candidates, skipped);

  let removedIndex = 0;
  let reclaimedFiles = 0;
  let reclaimedBytes = 0;
  const removedPaths = [];

  if (apply) {
    for (const runId of staleRunIds) {
      registry.unregister(runId);
      removedIndex++;
    }
    for (const c of candidates) {
      fs.rmSync(c.path, { recursive: true, force: true });
      if (c.kind === 'expired-tmp-run') pruneEmptyParents(c.path, tmpRoot);
      reclaimedFiles += c.files;
      reclaimedBytes += c.bytes;
      removedPaths.push(c.path);
    }
  } else {
    for (const c of candidates) {
      reclaimedFiles += c.files;
      reclaimedBytes += c.bytes;
    }
  }

  return {
    mode: apply ? 'apply' : 'dry-run',
    olderThanDays,
    projectRoot,
    ddoHome: home,
    staleIndex: {
      count: staleRunIds.length,
      removed: removedIndex,
      runIds: staleRunIds,
    },
    candidates,
    ...(apply ? { removedPaths } : {}),
    skipped,
    reclaimed: {
      files: reclaimedFiles,
      bytes: reclaimedBytes,
    },
    hint: apply
      ? `已完成回收：清理 ${removedIndex} 条失效索引、释放 ${reclaimedFiles} 个文件（${reclaimedBytes} bytes）`
      : `当前为 --dry-run 预览（零写入）：发现 ${staleRunIds.length} 条失效索引与 ${candidates.length} 项可回收残留；确认后加 --apply 执行`,
  };
}

const commands = [
  {
    name: 'gc',
    summary: '安全垃圾回收：默认 --dry-run 预览，--apply 清理失效 index 指针与已收口/临时 run 过期残留（绝不触碰活跃 run）',
    usage: 'gc [--dry-run | --apply] [--older-than-days <N>] [--project <path>]',
    options: [
      { flag: '--dry-run', desc: '布尔旗标：只扫描预览不写入（默认行为）' },
      { flag: '--apply', desc: '布尔旗标：实际执行清理（清理失效索引与过期已收口残留，不触碰活跃 run）' },
      { flag: '--older-than-days', desc: '过期天数阈值（默认 30 天）' },
      { flag: '--project', desc: '扫描 .ddo/runs/ 的项目根目录（缺省 cwd）' },
    ],
    booleanFlags: ['dry-run', 'apply'],
    run: runGc,
  },
];

module.exports = { commands, runGc };
