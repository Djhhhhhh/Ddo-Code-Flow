'use strict';
// tools/lib/worktree.js — 引擎原生隔离 worktree 生命周期管理（DAG 单向依赖 git-info.js）。
// 承接原 git-worktree / cleanup-worktree 职责：
// - createWorktree: 供 run start --worktree <single|release-dev|multi> 确定性建分支与隔离工作树；
// - cleanupWorktree: 供 run finish --cleanup-worktree 与 git-delivery 收尾安全清理；
// 分支保护不变量：本地分支默认保留、未合并分支永不自动删、远程分支永不删、绝不删除主检出。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inferMainBranch } = require('./git-info');

const WORKTREE_MODES = [
  {
    name: 'none',
    default: true,
    desc: '不使用：主检出/当前目录直接 run start',
  },
  {
    name: 'single',
    desc: '单分支：由 run start --worktree single 前置建分支与工作树（基线=仓库主分支）',
  },
  {
    name: 'release-dev',
    desc: '发布+开发：同 single，通过 --base-branch 指定发布基线分支（追问基线名）',
  },
  {
    name: 'multi',
    desc: '多仓库隔离：由 run start --worktree multi --multi-repos <主检出列表> 建隔离容器与各仓库 worktree',
  },
];

const VALID_MODES = new Set(WORKTREE_MODES.map((m) => m.name));
const SAFE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function usageErr(msg) {
  const e = new Error(msg);
  e.usage = true;
  return e;
}

function runGit(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

function assertSafeBranch(name) {
  if (
    typeof name !== 'string' || !name ||
    !SAFE_BRANCH_RE.test(name) ||
    name.includes('..') || name.includes('//') || name.includes('@{') ||
    name.endsWith('/') || name.endsWith('.lock') || name.endsWith('.')
  ) {
    throw usageErr(`非法分支名: ${JSON.stringify(name)}（须为 ASCII 安全字符且不含 .. / 空格 / 尾部斜杠）`);
  }
  return name;
}

function slugFromTitle(title) {
  const slug = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return slug;
}

function branchExistsInAny(branchName, repoDirs) {
  for (const dir of repoDirs) {
    const r = runGit(['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], dir);
    if (r.status === 0) return true;
  }
  return false;
}

function resolveBranchName({ branch, title, type, repoDirs }) {
  let base;
  if (branch !== undefined && branch !== '') {
    assertSafeBranch(branch);
    base = branch.includes('/') ? branch : `${type || 'feat'}/${branch}`;
  } else {
    const slug = slugFromTitle(title);
    if (!slug) {
      throw usageErr(
        `无法从非 ASCII 标题自动推导英文分支 slug（title=${JSON.stringify(title)}）——请显式传 --branch <英文分支名>`,
      );
    }
    base = `${type || 'feat'}/${slug}`;
  }
  assertSafeBranch(base);
  let candidate = base;
  for (let n = 2; branchExistsInAny(candidate, repoDirs); n++) {
    candidate = `${base}-${n}`;
  }
  return candidate;
}

function assertGitRepo(repoPath) {
  if (!fs.existsSync(repoPath) || !fs.statSync(repoPath).isDirectory()) {
    throw new Error(`仓库目录不存在: ${repoPath}`);
  }
  const inside = runGit(['rev-parse', '--is-inside-work-tree'], repoPath);
  if (inside.status !== 0 || String(inside.stdout).trim() !== 'true') {
    throw new Error(`不是 git 仓库工作树: ${repoPath}`);
  }
}

function resolveStartPoint(repoPath, baseBranch) {
  const candidates = [baseBranch, `refs/heads/${baseBranch}`, `origin/${baseBranch}`];
  for (const ref of candidates) {
    const r = runGit(['rev-parse', '--verify', '--quiet', ref], repoPath);
    if (r.status === 0) return ref;
  }
  throw new Error(`基线分支不存在: ${baseBranch}（仓库: ${repoPath}）`);
}

function sameOrInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveReal(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

/**
 * 为 run start 创建隔离 worktree。
 * mode === 'none' 返回 null；否则返回创建结果（含生效 projectRoot）。
 */
function createWorktree({ mode, projectRoot, title, type = 'feat', branch, baseBranch, worktreeDir, multiRepos }) {
  const m = mode || 'none';
  if (!VALID_MODES.has(m)) {
    throw usageErr(`--worktree 非法: ${mode}（合法: none | single | release-dev | multi）`);
  }
  if (m === 'none') return null;

  if (m === 'release-dev' && (!baseBranch || !String(baseBranch).trim())) {
    throw usageErr('--worktree release-dev 必须同时指定 --base-branch <发布基线分支名>');
  }

  if (m === 'multi') {
    const rawList = Array.isArray(multiRepos)
      ? multiRepos
      : String(multiRepos || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!rawList.length) {
      throw usageErr('--worktree multi 必须同时指定 --multi-repos <主检出路径[,路径...]>（首位=主仓库）');
    }
    const repoPaths = rawList.map((p) => path.resolve(p));
    for (const rp of repoPaths) assertGitRepo(rp);

    const branchName = resolveBranchName({ branch, title, type, repoDirs: repoPaths });
    const primaryRepo = repoPaths[0];
    const baseParent = worktreeDir ? path.resolve(worktreeDir) : path.dirname(primaryRepo);
    const dirSlug = `${path.basename(primaryRepo)}-${branchName.replace(/\//g, '-')}`;
    const container = path.join(baseParent, dirSlug);
    if (fs.existsSync(container)) {
      throw new Error(`多仓库隔离容器目录已存在: ${container}`);
    }

    const taken = new Set();
    const specs = repoPaths.map((rp) => {
      const base = path.basename(rp);
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
      taken.add(name);
      return {
        name,
        repoPath: rp,
        worktreePath: path.join(container, name),
        baseBranch: baseBranch || inferMainBranch((args) => runGit(args, rp)),
      };
    });

    // 先校验全部仓库基线存在再开始创建，尽量避免半截状态
    for (const s of specs) s.startPoint = resolveStartPoint(s.repoPath, s.baseBranch);

    fs.mkdirSync(container, { recursive: true });
    const completed = [];
    for (let i = 0; i < specs.length; i++) {
      const s = specs[i];
      const r = runGit(['worktree', 'add', '-b', branchName, s.worktreePath, s.startPoint], s.repoPath);
      if (r.status !== 0) {
        const remaining = specs.slice(i).map((x) => `${x.name} (${x.repoPath})`);
        const doneList = completed.map((x) => `${x.name} → ${x.worktreePath}`);
        throw new Error(
          `多仓库 worktree 创建在 ${s.name} 失败: ${(r.stderr || r.stdout || '').trim()}\n` +
          `  已完成: ${doneList.length ? doneList.join('；') : '无'}\n` +
          `  未完成: ${remaining.join('；')}\n` +
          `  容器目录: ${container}（未生成 .state.json，请排查后清理再重试）`,
        );
      }
      completed.push(s);
    }
    return {
      mode: m,
      branch: branchName,
      projectRoot: container,
      container,
      multiRepos: repoPaths,
      repos: completed.map(({ name, repoPath, worktreePath, baseBranch: bb }) => ({
        name, repoPath, worktreePath, baseBranch: bb,
      })),
    };
  }

  // single / release-dev
  const absProject = path.resolve(projectRoot);
  assertGitRepo(absProject);
  const resolvedBase = baseBranch || inferMainBranch((args) => runGit(args, absProject));
  const startPoint = resolveStartPoint(absProject, resolvedBase);
  const branchName = resolveBranchName({ branch, title, type, repoDirs: [absProject] });
  const baseParent = worktreeDir ? path.resolve(worktreeDir) : path.dirname(absProject);
  const targetPath = path.join(baseParent, `${path.basename(absProject)}-${branchName.replace(/\//g, '-')}`);
  if (fs.existsSync(targetPath)) {
    throw new Error(`目标 worktree 目录已存在: ${targetPath}`);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const add = runGit(['worktree', 'add', '-b', branchName, targetPath, startPoint], absProject);
  if (add.status !== 0) {
    throw new Error(`创建 worktree 失败: ${(add.stderr || add.stdout || '').trim()}`);
  }
  return {
    mode: m,
    branch: branchName,
    baseBranch: resolvedBase,
    mainCheckout: absProject,
    worktreePath: targetPath,
    projectRoot: targetPath,
  };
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

module.exports = {
  WORKTREE_MODES,
  createWorktree,
  assertCleanupSafe,
  cleanupWorktree,
};
