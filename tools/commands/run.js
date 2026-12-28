'use strict';
// tools/commands/run.js — run 生命周期命令（run start / run finish / buildMultiGit）。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readState, writeState, assertState, withStateLock } = require('../lib/state');
const registry = require('../lib/index-registry');
const history = require('../lib/history');
const { applyConfigOverrides } = require('../lib/assemble');
const { loadWorkflowMerged, expandStages, pruneStages, activateStarts } = require('../lib/workflow');
const sources = require('../lib/sources');
const { activeSubflows } = require('../lib/subflow');
const journal = require('../lib/journal');
const { gitInfo, inferMainBranch } = require('../lib/git-info');
const { createWorktree, assertCleanupSafe, cleanupWorktree } = require('../lib/worktree');
const { readPreferences } = require('../lib/preferences');
const {
  ATOM_TASKS_DIR, WORKFLOWS_DIR, NAME_RE, UsageError, nowIso, stageIdOf, phaseOf, artifactPath,
} = require('../lib/cli-helpers');

/** 多仓库注册（--multi-repos）：校验全或无，组装 state.git 多仓库形态。 */
function buildMultiGit(list, container) {
  const repoPaths = String(list).split(',').map((s) => s.trim()).filter(Boolean);
  if (!repoPaths.length) throw new UsageError('--multi-repos 至少需要一个主检出路径（首位=主仓库）');
  const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const norm = (r) => String((r && r.stdout) || '').trim().replace(/\/+$/, '');
  const taken = new Set();
  const entries = repoPaths.map((repoPath, i) => {
    const base = path.basename(repoPath);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    return {
      role: i === 0 ? 'primary' : 'member',
      name,
      repoPath: path.resolve(repoPath),
      worktreePath: path.join(container, name),
    };
  });
  const errors = [];
  const enriched = entries.map((e) => {
    const inside = git(['rev-parse', '--is-inside-work-tree'], e.repoPath);
    if (inside.status !== 0 || String(inside.stdout).trim() !== 'true') {
      errors.push(`${e.repoPath}: 不是 git 工作树（rev-parse 失败）`);
      return e;
    }
    if (!fs.existsSync(e.worktreePath) || !fs.statSync(e.worktreePath).isDirectory()) {
      errors.push(`${e.worktreePath}: 容器内 worktree 不存在（先按 git-worktree multi 前置创建）`);
      return e;
    }
    const cdRepo = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], e.repoPath);
    const cdWt = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], e.worktreePath);
    if (cdRepo.status !== 0 || cdWt.status !== 0 || norm(cdRepo) !== norm(cdWt)) {
      errors.push(`${e.worktreePath}: 不属于仓库 ${e.repoPath}（git-common-dir 不一致）`);
      return e;
    }
    const br = git(['branch', '--show-current'], e.worktreePath);
    const branch = br.status === 0 ? String(br.stdout).trim() : '';
    if (!branch) {
      errors.push(`${e.worktreePath}: 分支为空（detached HEAD？）`);
      return e;
    }
    return { ...e, branch, mainBranch: inferMainBranch((args) => git(args, e.repoPath)) };
  });
  if (errors.length) {
    throw new Error(`多仓库校验失败（--multi-repos，全或无，未写 state）:\n  ${errors.join('\n  ')}`);
  }
  return {
    multiRepo: true,
    container,
    repos: enriched,
    mainBranch: enriched[0].mainBranch,
    branch: enriched[0].branch,
    worktreePath: enriched[0].worktreePath,
  };
}

function runStart(f) {
  const workflowName = f.workflow === undefined ? 'basic' : f.workflow;
  const type = f.type === undefined ? 'feat' : f.type;
  let project = f.project ? path.resolve(f.project) : process.cwd();
  const workflowsDir = f['workflows-dir'] ? path.resolve(f['workflows-dir']) : WORKFLOWS_DIR;
  const tasksDir = f['tasks-dir'] ? path.resolve(f['tasks-dir']) : ATOM_TASKS_DIR;
  if (!NAME_RE.test(type)) throw new UsageError(`--type 非法: ${type}`);
  if (f['dir-name'] !== undefined && !NAME_RE.test(f['dir-name'])) {
    throw new UsageError(`--dir-name 非法: ${f['dir-name']}（仅限单段安全字符）`);
  }
  const ephemeral = f.ephemeral === true;
  if (ephemeral && f['dir-name'] !== undefined) {
    throw new UsageError('--dir-name 与 --ephemeral 互斥：临时模式运行材料即删，语义目录名无意义');
  }

  // 先完成预设与旋钮校验（fail-fast，避免参数非法时留下已创建的 worktree）
  const preset = loadWorkflowMerged(f['workflows-dir'] ? workflowsDir : null, workflowName);
  const startedAt = nowIso();
  const runId = registry.freshRunId();

  const explicitOverlay = f['overlay-tasks-dir'] !== undefined ? path.resolve(f['overlay-tasks-dir']) : null;
  const atomTasks = {};
  const userPrefs = readPreferences();
  const prefTasks = (userPrefs && userPrefs.atomTasks) || {};
  for (const s of preset.stages) {
    try {
      const cfg = sources.readTaskConfig(tasksDir, s.task, explicitOverlay);
      for (const c of Array.isArray(cfg.configurable) ? cfg.configurable : []) {
        if (c && c.key && c.default !== undefined) {
          atomTasks[s.task] = { ...(atomTasks[s.task] || {}), [c.key]: c.default };
        }
        if (c && c.key && prefTasks[s.task] && prefTasks[s.task][c.key] !== undefined) {
          atomTasks[s.task] = { ...(atomTasks[s.task] || {}), [c.key]: prefTasks[s.task][c.key] };
        }
      }
    } catch { /* expandStages 统一校验 */ }
  }
  if (f.config !== undefined) applyConfigOverrides(f.config, preset, tasksDir, atomTasks, explicitOverlay);

  let effectivePreset = preset;
  let prunedStages;
  if (preset.stages.some((s) => s.when)) {
    effectivePreset = pruneStages(preset, atomTasks);
    prunedStages = effectivePreset.prunedStages;
  }

  const stages = expandStages(effectivePreset, tasksDir, startedAt, explicitOverlay);
  const { currentStage, openedGates } = activateStarts(stages, tasksDir, startedAt, explicitOverlay);

  // 引擎原生 worktree 生命周期（--worktree single|release-dev|multi）
  const wtMode = f.worktree === undefined ? 'none' : f.worktree;
  let createdWt = null;
  if (wtMode !== 'none') {
    createdWt = createWorktree({
      mode: wtMode,
      projectRoot: project,
      title: f.title,
      type,
      branch: f.branch,
      baseBranch: f['base-branch'],
      worktreeDir: f['worktree-dir'],
      multiRepos: f['multi-repos'],
    });
    if (createdWt && createdWt.projectRoot) project = createdWt.projectRoot;
  }

  let multiGit = null;
  if (f['multi-repos'] !== undefined) {
    if (!f.project && !createdWt) throw new UsageError('--multi-repos 需与 --project <容器绝对路径> 或 --worktree multi 同用');
    multiGit = buildMultiGit(f['multi-repos'], project);
  }

  const dirName = f['dir-name'] || runId;
  const runDir = ephemeral
    ? path.join(registry.tmpRunsHome(), type, runId)
    : path.join(project, '.ddo', 'runs', type, dirName);
  const statePath = path.join(runDir, '.state.json');
  if (fs.existsSync(statePath)) throw new Error(`运行目录已存在: ${runDir}`);
  fs.mkdirSync(runDir, { recursive: true });

  const overlayTasksDir = explicitOverlay || (preset.overlayTasksDir ? artifactPath(runDir, preset.overlayTasksDir) : null);

  const state = {
    runId,
    title: f.title,
    startedAt,
    schemaVersion: 2,
    ...(ephemeral ? { ephemeral: true } : {}),
    workflow: preset.name,
    git: multiGit || gitInfo(project),
    dirs: {
      projectRoot: project,
      runDir,
      tasksDir,
      ...(overlayTasksDir ? { overlayTasksDir } : {}),
      ...(multiGit ? { projects: multiGit.repos.map((r) => r.worktreePath) } : {}),
    },
    currentStage,
    stages,
    atomTasks,
  };
  assertState(state);
  writeState(statePath, state);
  registry.register(runId, { statePath, startedAt });
  journal.appendAudit(runDir, {
    event: 'run-started', command: 'run start', at: startedAt,
    ...(currentStage.length ? { stage: stageIdOf(currentStage[0]), phase: phaseOf(currentStage[0]) } : {}),
  });
  return {
    runId, title: state.title, statePath, workflow: preset.name, currentStage, openedGates,
    atomTasks,
    ...(overlayTasksDir ? { overlayTasksDir } : {}),
    ...(createdWt ? { worktree: createdWt } : {}),
    ...(prunedStages && prunedStages.length ? { prunedStages } : {}),
  };
}

function runFinish(f) {
  const statePath = path.resolve(f.state);
  const finalStatus = f.status;
  if (!['done', 'aborted', 'failed'].includes(finalStatus)) {
    throw new UsageError('--status 必须是 done | aborted | failed');
  }
  const noArchive = f['no-archive'] === true;
  const doCleanupWt = f['cleanup-worktree'] === true;
  const forceCleanup = f.force === true;

  // 在 withStateLock 内完成全 RMW 状态读→校验→归档/写回；出锁后再删 ephemeral runDir 或清理 worktree（避免 Windows 锁文件占用父目录）
  const locked = withStateLock(statePath, () => {
    const state = readState(statePath);
    assertState(state);
    if (state.subflow) {
      throw new Error(
        `这是子流程 state（depth=${state.subflow.depth}，父 run ${state.subflow.parentRunId}）——` +
        `用 subflow close --state ${state.subflow.parentStatePath} --id <sf-n> 收口，不走 run finish`
      );
    }
    const activeSf = activeSubflows(state);
    if (activeSf.length) {
      process.stderr.write(
        `[子流程未收口] ${activeSf.map((s) => `${s.id}（挂靠 ${s.atStage}）active`).join('；')}——finish 前须全部收口\n` +
        activeSf.map((s) => `  subflow close --state ${statePath} --id ${s.id}（放弃加 --abandon）`).join('\n') +
        '\n'
      );
      process.exitCode = 1;
      return { blocked: { blocked: 'subflow-active', subflows: activeSf } };
    }
    if (doCleanupWt) assertCleanupSafe({ state, force: forceCleanup });
    const runDir = (state.dirs && state.dirs.runDir) || path.dirname(statePath);
    if (state.ephemeral === true) {
      return { state, runDir, ephemeral: true };
    }
    journal.appendAudit(runDir, { event: 'finished', command: 'run finish', detail: finalStatus, at: nowIso() });
    if (!noArchive) {
      history.archiveRunZip(state.runId, runDir);
      history.append({
        runId: state.runId,
        title: state.title,
        git: state.git,
        startedAt: state.startedAt,
        endedAt: nowIso(),
        finalStatus,
        statePath,
      });
    }
    registry.unregister(state.runId);
    if (state.currentStage.length > 0) {
      state.currentStage = [];
      writeState(statePath, state);
    }
    return { state, runDir, ephemeral: false };
  });

  if (locked.blocked) return locked.blocked;
  const { state, runDir, ephemeral } = locked;
  if (ephemeral) {
    try {
      fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      const tmpRoot = registry.tmpRunsHome();
      for (let dir = path.dirname(runDir); dir === tmpRoot || dir.startsWith(tmpRoot + path.sep); dir = path.dirname(dir)) {
        try { fs.rmdirSync(dir); } catch { break; }
      }
    } catch (e) {
      process.stderr.write(`[finish] 临时 run 材料删除失败: ${runDir}（可手动清理后重跑 run finish）\n${e.message}\n`);
      throw e;
    }
    registry.unregister(state.runId);
    const worktreeCleanup = doCleanupWt ? cleanupWorktree({ state, force: forceCleanup }) : undefined;
    return {
      finished: state.runId, finalStatus, ephemeral: true, deleted: true,
      ...(worktreeCleanup ? { worktreeCleanup } : {}),
    };
  }
  const worktreeCleanup = doCleanupWt ? cleanupWorktree({ state, force: forceCleanup }) : undefined;
  return {
    finished: state.runId, finalStatus, archived: !noArchive,
    ...(worktreeCleanup ? { worktreeCleanup } : {}),
  };
}

const commands = [
  {
    name: 'run start',
    summary: '按预设装配启动 run：物化 .state.json + 注册 index；--worktree 原生建分支与隔离工作树；--ephemeral 临时模式材料落 ~/.ddo/tmp',
    usage: 'run start --title <text> [--workflow basic] [--type feat] [--worktree none|single|release-dev|multi] [--branch <name>] [--base-branch <name>] [--worktree-dir <absDir>] [--dir-name <name>] [--ephemeral] [--project <path>] [--multi-repos <path[,path...]>] [--config <task>.<key>=<JSON>] [--workflows-dir <path>] [--tasks-dir <path>] [--overlay-tasks-dir <path>]',
    options: [
      { flag: '--title', desc: 'run 标题（一句话描述，进 state 与 history）', required: true },
      { flag: '--workflow', desc: 'workflow 预设名（workflows/<name>.json，缺省 basic）' },
      { flag: '--type', desc: 'run 类型（目录第一段，缺省 feat）' },
      { flag: '--worktree', desc: '隔离工作树模式：none（缺省）| single | release-dev | multi' },
      { flag: '--branch', desc: '指定分支名（--worktree 非 none 时使用；非 ASCII 标题须传此项）' },
      { flag: '--base-branch', desc: '基线分支名（--worktree release-dev 时必填）' },
      { flag: '--worktree-dir', desc: '工作树/容器父目录（缺省主仓库上一级目录）' },
      { flag: '--dir-name', desc: '运行目录名（目录第二段，缺省 runId；与 --ephemeral 互斥）' },
      { flag: '--config', desc: '运行级旋钮覆盖：<task>.<key>=<JSON>，可重复' },
      { flag: '--ephemeral', desc: '布尔旗标：临时模式——材料落 ~/.ddo/tmp/<type>/<runId>/，run finish 后删除' },
      { flag: '--project', desc: '项目根（缺省 cwd）；multi 模式下为隔离容器根' },
      { flag: '--multi-repos', desc: '多仓库主检出路径逗号分隔（首位=主仓库），与 --project <容器> 或 --worktree multi 同用' },
      { flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
      { flag: '--overlay-tasks-dir', desc: '运行级加性任务目录（缺省按预设 overlayTasksDir 声明相对 runDir 预绑定）' },
    ],
    booleanFlags: ['ephemeral'],
    run: runStart,
  },
  {
    name: 'run finish',
    summary: '结束迁移：runDir 整目录 zip 归档 → history 追加 → index 移除（--cleanup-worktree 可选清理隔离 worktree）',
    usage: 'run finish --state <path> --status <done|aborted|failed> [--no-archive] [--cleanup-worktree] [--force]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--status', desc: '终态：done（完成）| aborted（用户中止）| failed（失败终止）', required: true },
      { flag: '--no-archive', desc: '布尔旗标：跳过用户级 history 归档；index 移除与 currentStage 清空照旧' },
      { flag: '--cleanup-worktree', desc: '布尔旗标：收口后安全清理对应的隔离 worktree（保留本地分支，拒绝删除脏工作区除非加 --force）' },
      { flag: '--force', desc: '布尔旗标：配合 --cleanup-worktree 强制移除含未提交改动的 worktree' },
    ],
    booleanFlags: ['no-archive', 'cleanup-worktree', 'force'],
    run: runFinish,
  },
];

module.exports = { commands, buildMultiGit, runStart, runFinish };
