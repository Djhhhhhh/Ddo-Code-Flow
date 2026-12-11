'use strict';
// git-delivery 的 ctx 引擎：
// 注入生效 workdir、当前分支、remote URL、git status --short、git log <base>..HEAD --oneline、
// state.git.multiRepo 列表、自动探测的目标仓库 PR/MR 模板路径、存在的 execution-report.md 与 6 个合并后的旋钮值。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveWorkdir } = require('../../tools/lib/workdir');

const OPTION_DEFAULTS = {
  mode: 'pr',
  baseBranch: '',
  draft: false,
  pushCommand: '',
  prCommand: '',
  cleanupWorktree: false,
};

function runGit(args, cwd) {
  try {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    return r.status === 0 ? String(r.stdout).trim() : '';
  } catch {
    return '';
  }
}

function detectPrTemplate(repoDir) {
  const directCandidates = [
    '.github/pull_request_template.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '.gitlab/merge_request_templates/Default.md',
  ];
  for (const rel of directCandidates) {
    const abs = path.join(repoDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return rel;
  }
  for (const dirRel of ['.github/PULL_REQUEST_TEMPLATE', '.gitlab/merge_request_templates']) {
    const absDir = path.join(repoDir, dirRel);
    if (fs.existsSync(absDir) && fs.statSync(absDir).isDirectory()) {
      const mds = fs.readdirSync(absDir).filter((f) => f.toLowerCase().endsWith('.md')).sort();
      if (mds.length) return `${dirRel}/${mds[0]}`;
    }
  }
  for (const docRel of ['AGENTS.md', 'CONTRIBUTING.md']) {
    const abs = path.join(repoDir, docRel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const text = fs.readFileSync(abs, 'utf8');
      if (/\b(pull request|PR|merge request|MR)\b/i.test(text)) return `${docRel}（仓库约定参考）`;
    }
  }
  return null;
}

function inspectRepo(repoDir, fallbackBase, nameLabel) {
  const branch = runGit(['branch', '--show-current'], repoDir) || '(detached)';
  const remoteUrl = runGit(['remote', 'get-url', 'origin'], repoDir) || '(无 origin remote)';
  const base = fallbackBase || runGit(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], repoDir).replace(/^origin\//, '') || 'main';
  const statusShort = runGit(['status', '--short'], repoDir);
  const commits = runGit(['log', `${base}..HEAD`, '--oneline'], repoDir);
  const template = detectPrTemplate(repoDir);
  return [
    `### 仓库：${nameLabel || path.basename(repoDir)}（\`${repoDir}\`）`,
    `- 当前分支：\`${branch}\` → 基分支：\`${base}\``,
    `- Remote (origin)：${remoteUrl}`,
    `- 探测到 PR/MR 模板：${template ? `\`${template}\`（**存在仓库模板，须严格按其字段填写**）` : '无（回退简洁 3 段式：变更背景 / 核心改动 / 验证结果）'}`,
    `- \`git status --short\`：${statusShort ? `\n\`\`\`text\n${statusShort}\n\`\`\`` : '干净'}`,
    `- 待交付提交（\`${base}..HEAD\`）：${commits ? `\n\`\`\`text\n${commits}\n\`\`\`` : '无新增提交（多仓模式下可标 skipped）'}`,
  ].join('\n');
}

module.exports = {
  assemble({ phase, state, statePath, sections }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const wd = resolveWorkdir(state, statePath);
    const ctxParts = [wd.ctx];

    const opts = {
      ...OPTION_DEFAULTS,
      ...((state && state.atomTasks && state.atomTasks['git-delivery']) || {}),
    };
    ctxParts.push([
      '## Context: 交付旋钮配置（git-delivery）',
      `- \`mode\`: \`${opts.mode}\``,
      `- \`baseBranch\`: \`${opts.baseBranch || '(自动探测)'}\``,
      `- \`draft\`: \`${Boolean(opts.draft)}\``,
      `- \`pushCommand\`: \`${opts.pushCommand || '(默认 git push -u origin <branch>)'}\``,
      `- \`prCommand\`: \`${opts.prCommand || '(默认按 remote 选择 gh pr create 或提供手工链接)'}\``,
      `- \`cleanupWorktree\`: \`${Boolean(opts.cleanupWorktree)}\``,
    ].join('\n'));

    const g = state && state.git;
    if (g && g.multiRepo === true && Array.isArray(g.repos) && g.repos.length) {
      const blocks = g.repos.map((r) =>
        inspectRepo(r.worktreePath, opts.baseBranch || r.mainBranch, `${r.name} [${r.role}]`),
      );
      ctxParts.push(`## Context: 多仓库交付现状（multiRepo）\n\n${blocks.join('\n\n')}`);
    } else {
      const base = opts.baseBranch || (g && g.mainBranch) || '';
      ctxParts.push(`## Context: 仓库交付现状\n\n${inspectRepo(wd.dir, base)}`);
    }

    const reportPath = path.join(runDir, 'execution-report.md');
    if (fs.existsSync(reportPath) && fs.statSync(reportPath).isFile()) {
      ctxParts.push(`## Context: Execution Report（提取 PR 正文事实）\n\n${fs.readFileSync(reportPath, 'utf8').trim()}`);
    }

    if (phase === '02') {
      const infoPath = path.join(runDir, 'delivery-info.md');
      if (!fs.existsSync(infoPath)) {
        throw new Error(`必需上下文缺失: ${infoPath}`);
      }
      ctxParts.push(`## Context: Delivery Info（待确认）\n\n${fs.readFileSync(infoPath, 'utf8').trim()}`);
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
