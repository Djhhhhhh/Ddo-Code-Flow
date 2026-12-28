'use strict';
// tools/lib/workflow-splice.js — 主流程动态 DAG 缝合（spliceStages）与回滚自动卸载（unspliceStages）。
// 严格单向 DAG：依赖 sources / workflow-validate / preferences / cli-helpers，不依赖 workflow.js。

const fs = require('node:fs');
const path = require('node:path');
const { findTaskDir, readTaskConfig } = require('./sources');
const { validateTaskConfig, assertAcyclic } = require('./workflow-validate');
const { readPreferences } = require('./preferences');
const { artifactPath, moveToDel, stageOutputFiles, stageOutputDirs } = require('./cli-helpers');

/**
 * 动态 DAG 缝合：在 after → before 锚点之间原子插入 draftPreset 子图。
 * 前置校验全或无：任一不满足直接抛错，零改动 state。
 * 就地更新 state.stages 与 state.atomTasks，返回 { inserted, beforeDependOn }。
 */
function spliceStages(state, { after, before, draftPreset, tasksDir, overlayTasksDir, now }) {
  if (!state || !state.stages || typeof state.stages !== 'object') {
    throw new Error('stage splice: 非法 state（缺少 stages）');
  }
  if (!after || !(after in state.stages)) {
    throw new Error(`stage splice: 上游锚点 stage 不存在: ${after}（现有: ${Object.keys(state.stages).join(', ')}）`);
  }
  if (!before || !(before in state.stages)) {
    throw new Error(`stage splice: 下游锚点 stage 不存在: ${before}（现有: ${Object.keys(state.stages).join(', ')}）`);
  }
  if (after === before) {
    throw new Error(`stage splice: 上游锚点与下游锚点不能相同: ${after}`);
  }
  const beforeEntry = state.stages[before];
  if (beforeEntry.status !== 'pending') {
    throw new Error(`stage splice: 下游锚点 ${before} 状态须为 pending（当前: ${beforeEntry.status}）`);
  }
  if (beforeEntry.origDependOn !== undefined) {
    throw new Error(`stage splice: 下游锚点 ${before} 已被缝合过（origDependOn 已存在）——防重复缝合，如需重拆请先 rollback --stage ${after}`);
  }
  if (!Array.isArray(beforeEntry.dependOn) || !beforeEntry.dependOn.includes(after)) {
    throw new Error(`stage splice: 下游锚点 ${before}.dependOn 不包含 ${after}（当前: ${JSON.stringify(beforeEntry.dependOn || [])}）`);
  }
  if (!draftPreset || !Array.isArray(draftPreset.stages) || !draftPreset.stages.length) {
    throw new Error('stage splice: 草稿工作流预设的 stages 必须为非空数组');
  }

  // 1) 草稿子图合法性与无环校验
  assertAcyclic(draftPreset.stages, `草稿预设 ${draftPreset.name || '<draft>'}`);
  const draftSet = new Set();
  const resolvedConfigs = new Map();
  for (const s of draftPreset.stages) {
    if (s.when !== undefined) {
      throw new Error(`stage splice: 草稿任务 ${s.task} 包含 when 条件裁剪，动态缝合仅支持确定拓扑——请先在拆分阶段产出最终阶段链`);
    }
    if (draftSet.has(s.task)) {
      throw new Error(`stage splice: 草稿预设存在重复任务: ${s.task}`);
    }
    draftSet.add(s.task);
    if (s.task in state.stages) {
      throw new Error(`stage splice: 草稿任务 ${s.task} 与当前主流程 stage 重名`);
    }
    const taskDir = findTaskDir(tasksDir, s.task, overlayTasksDir);
    if (!taskDir) readTaskConfig(tasksDir, s.task, overlayTasksDir); // 抛统一「原子任务不存在」
    if (!fs.existsSync(path.join(taskDir, 'prompt.md')) || !fs.existsSync(path.join(taskDir, 'config.json'))) {
      throw new Error(`stage splice: 原子任务结构不完整: ${taskDir}（需含 prompt.md + config.json）`);
    }
    const cfg = JSON.parse(fs.readFileSync(path.join(taskDir, 'config.json'), 'utf8'));
    validateTaskConfig(cfg, s.task);
    resolvedConfigs.set(s.task, cfg);
  }

  // 2) 推导草稿子图入口集（dependOn 为空）与出口集（草稿内无后继节点）
  const entries = draftPreset.stages.filter((s) => !(s.dependOn && s.dependOn.length)).map((s) => s.task);
  if (!entries.length) {
    throw new Error('stage splice: 草稿预设无入口节点（dependOn 为空的节点）');
  }
  const hasSucc = new Set();
  for (const s of draftPreset.stages) {
    for (const d of s.dependOn || []) hasSucc.add(d);
  }
  const exits = draftPreset.stages.filter((s) => !hasSucc.has(s.task)).map((s) => s.task);
  if (!exits.length) {
    throw new Error('stage splice: 草稿预设无出口节点');
  }

  // 3) 试算合并后全图并复跑 Kahn 无环校验（零提前改 state）
  const origBeforeDeps = [...beforeEntry.dependOn];
  const newBeforeDeps = [];
  for (const d of origBeforeDeps) {
    if (d === after) {
      for (const ex of exits) if (!newBeforeDeps.includes(ex)) newBeforeDeps.push(ex);
    } else if (!newBeforeDeps.includes(d)) {
      newBeforeDeps.push(d);
    }
  }
  const newStageDeps = new Map();
  for (const s of draftPreset.stages) {
    const deps = (s.dependOn && s.dependOn.length) ? [...s.dependOn] : [after];
    newStageDeps.set(s.task, deps);
  }
  const mergedGraph = [
    ...Object.entries(state.stages).map(([id, st]) => ({
      task: id,
      dependOn: id === before ? newBeforeDeps : [...(st.dependOn || [])],
    })),
    ...draftPreset.stages.map((s) => ({
      task: s.task,
      dependOn: newStageDeps.get(s.task),
    })),
  ];
  assertAcyclic(mergedGraph, `缝合后主流程（${after} → ${before}）`);

  // 4) 全部校验通过后一次性提交 state.stages 与 state.atomTasks
  state.stages[before] = {
    ...beforeEntry,
    dependOn: newBeforeDeps,
    origDependOn: origBeforeDeps,
    at: now,
  };
  const inserted = [];
  const userPrefs = readPreferences();
  const prefTasks = (userPrefs && userPrefs.atomTasks) || {};
  state.atomTasks = state.atomTasks || {};
  for (const s of draftPreset.stages) {
    state.stages[s.task] = {
      status: 'pending',
      dependOn: newStageDeps.get(s.task),
      at: now,
      injectedBy: after,
    };
    inserted.push(s.task);
    const cfg = resolvedConfigs.get(s.task);
    for (const c of Array.isArray(cfg.configurable) ? cfg.configurable : []) {
      if (c && c.key && c.default !== undefined) {
        state.atomTasks[s.task] = { ...(state.atomTasks[s.task] || {}), [c.key]: c.default };
      }
      if (c && c.key && prefTasks[s.task] && prefTasks[s.task][c.key] !== undefined) {
        state.atomTasks[s.task] = { ...(state.atomTasks[s.task] || {}), [c.key]: prefTasks[s.task][c.key] };
      }
    }
  }

  return { inserted, beforeDependOn: newBeforeDeps };
}

/**
 * 回滚联动卸载动态缝合节点：
 * - 对 injectedBy 做不动点传递闭包收集所有受影响动态节点 toRemove（支持嵌套缝合）；
 * - 优先归档 toRemove 声明的产出文件/目录至 delDir（若 overlay 配置已被删改则降级读 state.artifacts 兜底）；
 * - 仅对当前 dependOn 实际引用了 removeSet 的下游锚点精确还原 dependOn = origDependOn 并删除 origDependOn；
 * - 从 state.stages 与 state.artifacts 同步删除 toRemove（严守 I-E3），并从 resetSet 剔除。
 */
function unspliceStages(state, resetSet, { runDir, delDir, tasksDir, overlayTasksDir }) {
  const stages = state.stages || {};
  const removeSet = new Set();
  let added = true;
  while (added) {
    added = false;
    for (const [id, st] of Object.entries(stages)) {
      if (removeSet.has(id) || !st || !st.injectedBy) continue;
      if (resetSet.has(st.injectedBy) || removeSet.has(st.injectedBy)) {
        removeSet.add(id);
        added = true;
      }
    }
  }
  const toRemove = [...removeSet];
  if (!toRemove.length) {
    return { removed: [], restoredBefore: [], archived: [], clearedArtifacts: [] };
  }

  const archived = [];

  for (const id of toRemove) {
    let archivedByConfig = false;
    try {
      const files = stageOutputFiles(tasksDir, id, overlayTasksDir);
      const dirs = stageOutputDirs(tasksDir, id, overlayTasksDir);
      archivedByConfig = true;
      for (const file of files) {
        const src = artifactPath(runDir, file);
        if (moveToDel(src, file, delDir, id)) archived.push(file);
      }
      for (const dir of dirs) {
        const src = artifactPath(runDir, dir);
        if (moveToDel(src, dir, delDir, id)) archived.push(`${dir}/`);
      }
    } catch {
      archivedByConfig = false;
    }
    if (!archivedByConfig && state.artifacts && Array.isArray(state.artifacts[id])) {
      const seen = new Set();
      for (const entry of state.artifacts[id]) {
        for (const f of Array.isArray(entry.files) ? entry.files : []) {
          if (!f || !f.path || seen.has(f.path)) continue;
          seen.add(f.path);
          try {
            const src = artifactPath(runDir, f.path);
            if (moveToDel(src, f.path, delDir, id)) archived.push(f.path);
          } catch { /* ignore invalid historical path */ }
        }
      }
    }
  }

  const restoredBefore = [];
  for (const [id, st] of Object.entries(stages)) {
    if (removeSet.has(id)) continue;
    if (!Array.isArray(st.origDependOn)) continue;
    const refsRemoved = (st.dependOn || []).some((d) => removeSet.has(d));
    if (refsRemoved) {
      const nextEntry = { ...st, dependOn: [...st.origDependOn] };
      delete nextEntry.origDependOn;
      state.stages[id] = nextEntry;
      restoredBefore.push(id);
    }
  }

  const clearedArtifacts = [];
  for (const id of toRemove) {
    delete state.stages[id];
    if (state.artifacts && state.artifacts[id]) {
      delete state.artifacts[id];
      clearedArtifacts.push(id);
    }
    resetSet.delete(id);
  }
  if (state.artifacts && !Object.keys(state.artifacts).length) delete state.artifacts;

  return { removed: toRemove, restoredBefore, archived, clearedArtifacts };
}

module.exports = { spliceStages, unspliceStages };
