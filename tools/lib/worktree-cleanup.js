'use strict';
// tools/lib/worktree-cleanup.js — 隔离 worktree 安全清理与脏工作区检查（零本地依赖）。
// 分支保护不变量：本地分支默认保留、未合并分支永不自动删、远程分支永不删、绝不删除主检出。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function runGit(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

function sameOrInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveReal(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

function findMainCheckout(worktreePath) {
  const list = runGit(['worktree', 'list', '--porcelain'], worktreePath);
  if (list.status === 0) {
    for (const line of String(list.stdout).split(/\r?\n/)) {
      if (line.startsWith('worktree ')) return path.resolve(line.slice('worktree '.length).trim());
    }
  }
  const common = runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], worktreePath);
  if (common.status === 0 && String(common.stdout).trim()) {
    return path.dirname(path.resolve(String(common.stdout).trim()));
  }
  return null;
}

function checkDirtyLines(wtPath) {
  const st = runGit(['status', '--porcelain'], wtPath);
  if (st.status !== 0) return { dirty: [], onlyDdoUntracked: false };
  const lines = String(st.stdout).split(/\r?\n/).filter(Boolean);
  const nonDdo = lines.filter((line) => !/^\?\?\s+\.ddo(?:\/|$)/.test(line));
  return { dirty: nonDdo, onlyDdoUntracked: lines.length > 0 && nonDdo.length === 0 };
}

function removeSingleWorktree(mainCheckout, wtPath, force) {
  const absWt = path.resolve(wtPath);
  const absMain = path.resolve(mainCheckout);
  if (resolveReal(absWt) === resolveReal(absMain)) {
    throw new Error(`安全拦截：拒绝删除仓库主检出目录 ${absMain}`);
  }
  if (sameOrInside(resolveReal(process.cwd()), resolveReal(absWt))) {
    throw new Error(`当前工作目录位于待删 worktree 内（${absWt}），请先切回主检出目录（${absMain}）后再清理`);
  }
  if (!fs.existsSync(absWt)) {
    return { worktreePath: absWt, removed: false, reason: 'already-missing' };
  }
  // 再次核实确实是附着 worktree（git-dir != git-common-dir）
  const gd = runGit(['rev-parse', '--path-format=absolute', '--git-dir'], absWt);
  const cd = runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], absWt);
  const norm = (r) => String((r && r.stdout) || '').trim().replace(/\/+$/, '');
  if (gd.status === 0 && cd.status === 0 && norm(gd) === norm(cd)) {
    throw new Error(`安全拦截：${absWt} 是仓库主检出而非附属 worktree，拒绝删除`);
  }

  const { dirty, onlyDdoUntracked } = checkDirtyLines(absWt);
  if (dirty.length && !force) {
    throw new Error(
      `worktree 存在未提交改动，拒绝清理（请先提交/清理，或显式传 --force）: ${absWt}\n  ${dirty.slice(0, 10).join('\n  ')}`,
    );
  }
  const args = ['worktree', 'remove', ...(force || onlyDdoUntracked ? ['--force'] : []), absWt];
  const rm = runGit(args, absMain);
  if (rm.status !== 0) {
    throw new Error(`移除 worktree 失败（${absWt}）: ${(rm.stderr || rm.stdout || '').trim()}`);
  }
  return { worktreePath: absWt, mainCheckout: absMain, removed: true };
}

function assertCleanupSafe({ state, force = false }) {
  const g = state && state.git;
  if (!g) return;
  if (g.multiRepo === true && Array.isArray(g.repos) && g.repos.length) {
    for (const r of g.repos) {
      if (!r || !r.worktreePath || !r.repoPath) continue;
      if (resolveReal(r.worktreePath) === resolveReal(r.repoPath)) {
        throw new Error(`安全拦截：拒绝删除仓库主检出 ${r.repoPath}`);
      }
      if (sameOrInside(resolveReal(process.cwd()), resolveReal(r.worktreePath))) {
        throw new Error(`当前工作目录位于待删 worktree 内（${r.worktreePath}），请先切回主检出后再清理`);
      }
      if (fs.existsSync(r.worktreePath)) {
        const { dirty } = checkDirtyLines(r.worktreePath);
        if (dirty.length && !force) {
          throw new Error(`成员仓库 worktree 存在未提交改动，拒绝清理: ${r.worktreePath}`);
        }
      }
    }
    return;
  }
  if (typeof g.worktreePath === 'string' && g.worktreePath) {
    const absWt = path.resolve(g.worktreePath);
    if (!fs.existsSync(absWt)) return;
    const mainCheckout = findMainCheckout(absWt);
    if (!mainCheckout) throw new Error(`无法定位 worktree 对应的主检出仓库: ${absWt}`);
    if (resolveReal(absWt) === resolveReal(mainCheckout)) {
      throw new Error(`安全拦截：拒绝删除仓库主检出目录 ${mainCheckout}`);
    }
    if (sameOrInside(resolveReal(process.cwd()), resolveReal(absWt))) {
      throw new Error(`当前工作目录位于待删 worktree 内（${absWt}），请先切回主检出目录（${mainCheckout}）后再清理`);
    }
    const { dirty } = checkDirtyLines(absWt);
    if (dirty.length && !force) {
      throw new Error(
        `worktree 存在未提交改动，拒绝清理（请先提交/清理，或显式传 --force）: ${absWt}\n  ${dirty.slice(0, 10).join('\n  ')}`,
      );
    }
  }
}

/**
 * 安全清理隔离 worktree（供 run finish --cleanup-worktree 与 git-delivery 复用）。
 * 分支保护：不删任何本地分支、未合并分支或远程分支；多仓库容器目录默认保留。
 */
function cleanupWorktree({ state, force = false }) {
  const g = state && state.git;
  if (!g) return { cleaned: false, reason: 'no-worktree' };
  assertCleanupSafe({ state, force });

  if (g.multiRepo === true && Array.isArray(g.repos) && g.repos.length) {
    const removed = g.repos.map((r) => ({
      name: r.name,
      ...removeSingleWorktree(r.repoPath, r.worktreePath, force),
    }));
    return {
      cleaned: true,
      multiRepo: true,
      removed,
      containerPath: g.container,
      note: '本地分支均已保留；容器目录默认保留，可按需手动删除',
    };
  }

  if (typeof g.worktreePath === 'string' && g.worktreePath) {
    const absWt = path.resolve(g.worktreePath);
    if (!fs.existsSync(absWt)) {
      return { cleaned: false, worktreePath: absWt, reason: 'already-missing' };
    }
    const mainCheckout = findMainCheckout(absWt);
    if (!mainCheckout) {
      throw new Error(`无法定位 worktree 对应的主检出仓库: ${absWt}`);
    }
    const res = removeSingleWorktree(mainCheckout, absWt, force);
    return {
      cleaned: res.removed,
      multiRepo: false,
      ...res,
      note: '本地分支已保留（未自动删除任何本地或远程分支）',
    };
  }

  return { cleaned: false, reason: 'no-worktree' };
}

module.exports = { assertCleanupSafe, cleanupWorktree };
