'use strict';
// tools/commands/inspect.js — 只读检查与引导命令（status / resume / guide / list tasks / list workflows / deps check）。

const fs = require('node:fs');
const path = require('node:path');
const { readState, assertState } = require('../lib/state');
const registry = require('../lib/index-registry');
const sources = require('../lib/sources');
const { readDependencies, checkDependencies } = require('../lib/deps');
const { statusView, runMeta, tryLoadState, resumeRow } = require('../lib/status-view');
const { readPreferences } = require('../lib/preferences');
const { ATOM_TASKS_DIR, NAME_RE, UsageError, tasksDirFor } = require('../lib/cli-helpers');

function runStatus(f) {
  const statePath = f.state;
  const state = readState(statePath);
  assertState(state);
  return statusView(state, statePath, tasksDirFor(f, state));
}

function runResume(f) {
  const index = registry.readAll();
  const proj = f.project ? path.resolve(f.project) : null;

  if (f['run-id'] !== undefined) {
    const entry = index[f['run-id']];
    if (!entry) throw new Error(`未知 runId: ${f['run-id']}（运行中: ${Object.keys(index).join(', ') || '无'}）`);
    const state = tryLoadState(entry.statePath);
    if (!state) throw new Error(`run ${f['run-id']} 的 statePath 已失效: ${entry.statePath}`);
    const meta = runMeta(state, entry.statePath);
    return {
      ...statusView(state, entry.statePath, tasksDirFor(f, state)),
      ...(meta.projectRoot ? { projectRoot: meta.projectRoot, type: meta.type } : {}),
      startedAt: state.startedAt,
      statePath: entry.statePath,
    };
  }

  const runs = [];
  let staleCount = 0;
  for (const [runId, entry] of Object.entries(index)) {
    if (proj && !entry.statePath.startsWith(proj + path.sep)) {
      const st = tryLoadState(entry.statePath);
      if (!st) continue;
      const root = st.dirs && st.dirs.projectRoot;
      if (!root || path.resolve(root) !== proj) continue;
      runs.push(resumeRow(f, runId, entry, st));
      continue;
    }
    const state = tryLoadState(entry.statePath);
    if (!state) { staleCount++; continue; }
    runs.push(resumeRow(f, runId, entry, state));
  }
  return {
    runs,
    staleCount,
    hint: runs.length
      ? '用 resume --run-id <runId> 加载选定 run 的完整状态（含门选项与可执行命令）'
      : '无运行中的 run：新起用 run start；历史见 ~/.ddo/history/runs.jsonl',
  };
}

function listTasks(f) {
  const primary = f['tasks-dir'] ? path.resolve(f['tasks-dir']) : ATOM_TASKS_DIR;
  const srcList = sources.taskSources(primary);
  const tasks = [];
  const seen = new Map();
  const conflicts = new Map();
  const byCategory = {};

  for (const src of srcList) {
    let entries = [];
    try { entries = fs.readdirSync(src.dir).sort(); } catch { continue; }
    for (const name of entries) {
      const cfgFile = path.join(src.dir, name, 'config.json');
      if (!fs.existsSync(cfgFile)) continue;
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      const taskKey = cfg.name || name;
      const prev = seen.get(taskKey);
      if (prev && prev.kind !== src.kind && !conflicts.has(taskKey)) {
        conflicts.set(taskKey, `${prev.kind}: ${prev.dir}；${src.kind}: ${path.join(src.dir, name)}`);
      }
      if (!prev) seen.set(taskKey, { kind: src.kind, dir: path.join(src.dir, name) });
      const category = cfg.category || 'uncategorized';
      (byCategory[category] = byCategory[category] || []).push(cfg.name);
      tasks.push({
        name: cfg.name,
        version: cfg.version,
        ...(cfg.category ? { category: cfg.category } : {}),
        ...(cfg.desc ? { desc: cfg.desc } : {}),
        phases: (Array.isArray(cfg.phases) ? cfg.phases : [{ id: '01', type: 'action' }]).map((ph) => ({
          id: String(ph.id).padStart(2, '0'),
          ...(ph.summary ? { summary: ph.summary } : {}),
          type: ph.type === 'human' ? 'human' : 'action',
        })),
        ...(Array.isArray(cfg.configurable) && cfg.configurable.length ? { configurable: cfg.configurable } : {}),
        ...(src.kind !== 'builtin' && src.kind !== 'explicit' ? { source: src.kind } : {}),
      });
    }
  }
  if (conflicts.size) {
    const detail = [...conflicts.entries()].map(([name, where]) => `${name}（${where}）`).join('，');
    throw new Error(`原子任务同名冲突: ${detail}——重命名或移除冲突源，内置任务不被遮蔽`);
  }
  return { tasks, byCategory };
}

function listWorkflows(f) {
  const explicit = f['workflows-dir'] ? path.resolve(f['workflows-dir']) : null;
  const srcList = sources.workflowSources(explicit);
  const workflows = [];
  const seen = new Map();
  const conflicts = new Map();
  for (const src of srcList) {
    let files = [];
    try { files = fs.readdirSync(src.dir).sort(); } catch { continue; }
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const wf = JSON.parse(fs.readFileSync(path.join(src.dir, file), 'utf8'));
        const prev = seen.get(wf.name);
        if (prev && prev.kind !== src.kind && !conflicts.has(wf.name)) {
          conflicts.set(wf.name, `${prev.kind}: ${prev.file}；${src.kind}: ${path.join(src.dir, file)}`);
        }
        if (!prev) seen.set(wf.name, { kind: src.kind, file: path.join(src.dir, file) });
        workflows.push({
          name: wf.name,
          version: wf.version,
          ...(wf.description ? { description: wf.description } : {}),
          stages: (Array.isArray(wf.stages) ? wf.stages : []).map((s) => s.task),
          ...(wf.startup ? { startup: wf.startup } : {}),
          ...(src.kind !== 'builtin' && src.kind !== 'explicit' ? { source: src.kind } : {}),
        });
      } catch { /* 发现层忽略坏 JSON，run start 加载时 fail fast */ }
    }
  }
  if (conflicts.size) {
    const detail = [...conflicts.entries()].map(([name, where]) => `${name}（${where}）`).join('，');
    throw new Error(`workflow 预设同名冲突: ${detail}——重命名或删除其一，内置预设不被遮蔽`);
  }
  return { workflows };
}

function guideWorktreeQuestion(tasksDir) {
  let modeNote = '';
  let def = 'none';
  try {
    const cfg = sources.readTaskConfig(tasksDir, 'git-worktree');
    const mode = (cfg.configurable || []).find((c) => c.key === 'mode');
    if (mode) {
      if (typeof mode.desc === 'string') modeNote = mode.desc;
      if (mode.default) def = mode.default;
    }
  } catch { /* config 不可读时固定文案兜底 */ }
  const mark = (name) => (name === def ? '（缺省）' : '');
  const releaseDevFollowUp = { whenOption: 'release-dev', question: '基线（发布）分支名？（对应 base_branch 旋钮）', freeText: true };
  const multiFollowUp = {
    whenOption: 'multi',
    question: '涉及哪些仓库？（主检出绝对路径，逗号分隔，首位=主仓库；agent 依需求分析提出候选清单，经用户确认/修订后生效）',
    freeText: true,
  };
  return {
    id: 'worktree',
    question: 'worktree 场景？（决定启动形态与分支基线）',
    ...(modeNote ? { note: modeNote } : {}),
    options: [
      { name: 'none', desc: `不使用：主检出/当前目录直接 run start${mark('none')}` },
      { name: 'single', desc: `单分支：前置建分支与工作树（基线=仓库主分支）→ run start --project <工作树>${mark('single')}` },
      { name: 'release-dev', desc: `发布+开发：同 single，基线=发布分支（追问基线名）${mark('release-dev')}` },
      { name: 'multi', desc: `多仓库隔离：前置建隔离容器目录（根含 .ddo，内并列各仓库 worktree）→ run start --project <容器> --multi-repos <主检出列表>${mark('multi')}` },
    ],
    followUp: releaseDevFollowUp,
    followUps: [releaseDevFollowUp, multiFollowUp],
  };
}

function runGuide(f) {
  const wf = listWorkflows(f);
  const tasksDir = f['tasks-dir'] ? path.resolve(f['tasks-dir']) : ATOM_TASKS_DIR;
  const startupFollowUps = wf.workflows.filter((w) => w.startup).map((w) => ({
    whenOption: w.name,
    question: w.startup.question,
    multiSelect: w.startup.multiSelect !== false,
    options: w.startup.options.map((o) => ({ name: o.name, desc: o.desc })),
    mapToConfig: w.startup.mapToConfig,
  }));
  const discovered = runResume(f);
  const running = discovered.runs.map((r) => ({ ...r, resumeCommand: `resume --run-id ${r.runId}` }));
  const savedDefaults = readPreferences();
  return {
    startupCheck: {
      running,
      staleCount: discovered.staleCount,
      hint: running.length
        ? '存在运行中的 run：先向用户呈现「继续（各行 resumeCommand）/ 新开（按 questions 引导）」，选定后代跑对应命令；继续则跑 resumeCommand 后按其 availableCommands 接续'
        : '无运行中的 run：直接按 questions 逐问引导',
    },
    ...(savedDefaults ? {
      savedDefaults,
      quickSelect: {
        summary: [
          savedDefaults.worktree ? `worktree=${savedDefaults.worktree}` : null,
          savedDefaults.workflow ? `workflow=${savedDefaults.workflow}` : null,
          savedDefaults.type ? `type=${savedDefaults.type}` : null,
          savedDefaults.home ? `home=${savedDefaults.home}` : null,
        ].filter(Boolean).join(' · '),
        hint: '检测到 ~/.ddo/preferences.json 已保存用户偏好：可在收集 goal 后提供「沿用默认配置」快选，但仍须获得用户显式确认启动配置，不得跳过确认直接 run start',
      },
    } : {}),
    questions: [
      { id: 'goal', question: '本次要做什么？一句话即为 --title（worktree 场景下同时是分支名的语义来源）', freeText: true },
      guideWorktreeQuestion(tasksDir),
      {
        id: 'mode',
        question: '用哪个工作流模式？',
        options: [
          ...wf.workflows.map((w) => ({ name: w.name, desc: `${w.description}（阶段链: ${w.stages.join(' → ')}）` })),
          { name: '自定义', desc: '与用户商定阶段链：先跑 list tasks 看任务清单，写临时预设 JSON 后 run start --workflows-dir <临时目录> --workflow <名>' },
        ],
        ...(startupFollowUps.length ? { followUps: startupFollowUps } : {}),
      },
      {
        id: 'type',
        question: 'run 类型？（runDir 第一段）',
        options: [
          { name: 'feat', desc: '新能力（缺省）' },
          { name: 'fix', desc: '缺陷修复' },
          { name: 'docs', desc: '文档' },
          { name: 'chore', desc: '杂务' },
        ],
        freeText: '其他单段安全字符亦可（字母/数字/._-，如 refactor）',
      },
      {
        id: 'home',
        question: '运行材料居所？',
        options: [
          { name: '正常', desc: '缺省：项目内 .ddo/runs/<type>/<runId>/ 创建 runId 目录，产物与 state 同址随项目版控' },
          { name: '临时', desc: '项目内不创建 runId 目录，运行材料落 ~/.ddo/tmp/<type>/<runId>/，run finish 后直接删除（--ephemeral；适合过程信息无需保留的流程型 run，如 PR 交付链；与 worktree 组合时产物不入分支）' },
        ],
      },
    ],
    hint: '逐问呈现给用户（优先宿主提问工具；检测不到该工具能力时降级为文本一问一答，答复同等效力），答案依次对应：--title / worktree 前置动作（single·release-dev 先建分支与工作树，分支名取自 goal 答案，再 run start --project <工作树绝对路径>）/ --workflow（或自定义流程）/ --type；居所选「临时」时附加 --ephemeral；mode 问带 followUps[].mapToConfig 时，所选答案集合以 --config <task>.<key>=\'<JSON 数组>\' 传入 run start',
  };
}

function depsCheck(f) {
  const state = readState(f.state);
  assertState(state);
  const tasksDir = tasksDirFor(f, state);
  let taskNames;
  if (f.task !== undefined) {
    if (!NAME_RE.test(f.task)) throw new UsageError(`--task 非法: ${f.task}`);
    if (!sources.findTaskDir(tasksDir, f.task)) {
      throw new Error(`原子任务不存在: ${f.task}（目录 ${tasksDir}/${f.task}；可用任务见 list tasks）`);
    }
    taskNames = [f.task];
  } else {
    taskNames = Object.keys(state.stages);
  }
  const checks = [];
  for (const t of taskNames) {
    const deps = readDependencies(tasksDir, t);
    if (deps === null) continue;
    checks.push(...checkDependencies(tasksDir, t, deps));
  }
  const missing = checks.filter((c) => !c.supported);
  return {
    checks,
    summary: {
      total: checks.length,
      supported: checks.length - missing.length,
      missing: missing.length,
      missingRequired: missing.filter((c) => c.required).length,
    },
    hint: missing.length
      ? '存在不支持项：required 缺失 → 经宿主提问工具（检测不到该工具能力时降级为文本一问一答）询问用户是否按 install 指引安装三方依赖后启用该能力；非强制缺失 → 提示用户可不安装、使用基础能力（或降级形态）'
      : '全部依赖检查通过',
  };
}

const commands = [
  {
    name: 'list tasks',
    summary: '原子任务注册表：全部任务的 desc/相位概要/可配置项（10 冷启动引导数据面）',
    usage: 'list tasks [--tasks-dir <path>]',
    options: [{ flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' }],
    run: listTasks,
  },
  {
    name: 'list workflows',
    summary: '预设工作流清单：name/version/description/阶段链（10 冷启动引导数据面）',
    usage: 'list workflows [--workflows-dir <path>]',
    options: [{ flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' }],
    run: listWorkflows,
  },
  {
    name: 'resume',
    summary: '断点重续入口：发现运行中的 run（全局 index，惰性校验）→ 概要清单 → --run-id 加载完整状态（08）',
    usage: 'resume [--run-id <id>] [--project <path>] [--tasks-dir <path>]',
    options: [
      { flag: '--run-id', desc: '选定 runId，输出其完整状态视图（与 status 同构，另含 projectRoot/type/startedAt）' },
      { flag: '--project', desc: '项目根过滤（statePath 前缀匹配 + state.dirs.projectRoot 归属——临时模式 run 的 statePath 在项目外；缺省不过滤，全局清单）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: runResume,
  },
  {
    name: 'status',
    summary: '中断恢复定位：当前位置 + 开着的确认门选项 + 派生的可执行命令清单（07）',
    usage: 'status --state <path> [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: runStatus,
  },
  {
    name: 'deps check',
    summary: '依赖检查：枚举原子任务声明的 dependencies 并逐项本机执行（exit 0=支持），输出支持情况报告（结果型，不写 state）',
    usage: 'deps check --state <path> [--task <name>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '.state.json 绝对路径', required: true },
      { flag: '--task', desc: '指定检查的任务名（可为链外任务，如启用前预检）；缺省检查当前链全部声明了 dependencies 的任务' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；测试用）' },
    ],
    run: depsCheck,
  },
  {
    name: 'guide',
    summary: '启动检查唯一数据源：startupCheck（运行中 run 清单 + resume 指引）+ 五问引导 payload（goal/worktree/mode/type/home，顺序定版）；无 state、无副作用',
    usage: 'guide [--workflows-dir <path>] [--tasks-dir <path>]',
    options: [
      { flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省仓库 atom-tasks/；自定义模式时配套 list tasks）' },
    ],
    run: runGuide,
  },
];

module.exports = { commands, runStatus, runResume, runGuide, listTasks, listWorkflows, depsCheck };
