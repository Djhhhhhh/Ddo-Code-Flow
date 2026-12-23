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
const { assertCleanupSafe, cleanupWorktree } = require('./worktree-cleanup');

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

module.exports = {
  WORKTREE_MODES,
  createWorktree,
  assertCleanupSafe,
  cleanupWorktree,
};
