'use strict';
// tools/commands/doctor.js — 只读环境自检与宿主 Skill 安装状态诊断（WS-7）。
// 严格只读：不创建目录、不写任何文件。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const registry = require('../lib/index-registry');
const sources = require('../lib/sources');
const { tryLoadState } = require('../lib/status-view');

function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(dir)) return { exists: false, files: 0, bytes: 0 };
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          files++;
        } catch { /* ignore transient stat failure */ }
      }
    }
  }
  return { exists: true, files, bytes };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function checkWritableReadOnly(targetPath) {
  let cur = path.resolve(targetPath);
  while (cur) {
    if (fs.existsSync(cur)) {
      try {
        fs.accessSync(cur, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
  return false;
}

function checkGit() {
  const r = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return { available: false, version: null };
  return { available: true, version: String(r.stdout || '').trim() };
}

function checkIndex() {
  const idxPath = path.join(registry.ddoHome(), 'index.json');
  if (!fs.existsSync(idxPath)) {
    return {
      path: idxPath, exists: false, totalEntries: 0, activeRuns: 0,
      staleRuns: 0, staleRunIds: [], corruptedRuns: 0, corruptedRunIds: [],
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  } catch (e) {
    return {
      path: idxPath, exists: true, totalEntries: 0, activeRuns: 0,
      staleRuns: 0, staleRunIds: [], corruptedRuns: 0, corruptedRunIds: [], parseError: e.message,
    };
  }
  const entries = Object.entries(parsed && typeof parsed === 'object' ? parsed : {});
  const staleRunIds = [];
  const corruptedRunIds = [];
  let activeRuns = 0;
  for (const [runId, entry] of entries) {
    const sp = entry && entry.statePath;
    if (!sp || !fs.existsSync(sp)) {
      staleRunIds.push(runId);
      continue;
    }
    const st = tryLoadState(sp);
    if (!st) corruptedRunIds.push(runId);
    else activeRuns++;
  }
  return {
    path: idxPath,
    exists: true,
    totalEntries: entries.length,
    activeRuns,
    staleRuns: staleRunIds.length,
    staleRunIds,
    corruptedRuns: corruptedRunIds.length,
    corruptedRunIds,
  };
}

function checkSourceConflicts() {
  const conflicts = [];
  const wfSeen = new Map();
  for (const src of sources.workflowSources(null)) {
    let files = [];
    try { files = fs.readdirSync(src.dir).filter((f) => f.endsWith('.json')).sort(); } catch { continue; }
    for (const file of files) {
      const name = file.slice(0, -5);
      const full = path.join(src.dir, file);
      if (wfSeen.has(name)) {
        const prev = wfSeen.get(name);
        conflicts.push({ type: 'workflow', name, sources: [`${prev.kind}: ${prev.path}`, `${src.kind}: ${full}`] });
      } else {
        wfSeen.set(name, { kind: src.kind, path: full });
      }
    }
  }
  const taskDirs = typeof sources.taskSources === 'function'
    ? sources.taskSources(null)
    : [
        { kind: 'builtin', dir: sources.BUILTIN_TASKS_DIR },
        { kind: 'user', dir: sources.userTasksDir() },
      ];
  const taskSeen = new Map();
  for (const src of taskDirs) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(src.dir, { withFileTypes: true })
        .filter((d) => !d.name.startsWith('_') && sources.hasTask(src.dir, d.name))
        .map((d) => d.name)
        .sort();
    } catch { continue; }
    for (const name of dirs) {
      const full = path.join(src.dir, name);
      if (taskSeen.has(name)) {
        const prev = taskSeen.get(name);
        conflicts.push({ type: 'atom-task', name, sources: [`${prev.kind}: ${prev.path}`, `${src.kind}: ${full}`] });
      } else {
        taskSeen.set(name, { kind: src.kind, path: full });
      }
    }
  }
  return { ok: conflicts.length === 0, conflicts };
}

function probeHosts(projectRoot) {
  const home = os.homedir();
  const candidates = [
    {
      host: 'Claude Code',
      paths: [
        path.join(home, '.claude', 'skills', 'ddo-code-flow', 'SKILL.md'),
        path.join(home, '.claude', 'skills', 'Ddo-Code-Flow', 'SKILL.md'),
        path.join(projectRoot, '.claude', 'skills', 'ddo-code-flow', 'SKILL.md'),
      ],
    },
    {
      host: 'Codex',
      paths: [
        path.join(home, '.codex', 'skills', 'ddo-code-flow', 'SKILL.md'),
        path.join(home, '.codex', 'skills', 'Ddo-Code-Flow', 'SKILL.md'),
      ],
    },
    {
      host: 'Antigravity',
      paths: [
        path.join(home, '.gemini', 'config', 'skills', 'Ddo-Code-Flow', 'SKILL.md'),
        path.join(home, '.gemini', 'config', 'skills', 'ddo-code-flow', 'SKILL.md'),
        path.join(home, '.gemini', 'antigravity', 'skills', 'ddo-code-flow', 'SKILL.md'),
      ],
    },
    {
      host: 'Cursor',
      paths: [
        path.join(home, '.cursor', 'skills', 'ddo-code-flow', 'SKILL.md'),
        path.join(home, '.cursor', 'skills', 'Ddo-Code-Flow', 'SKILL.md'),
      ],
    },
  ];
  return candidates.map(({ host, paths }) => {
    const found = paths.filter((p) => fs.existsSync(p));
    return { host, installed: found.length > 0, paths: found };
  });
}

function runDoctor(f) {
  const projectRoot = f.project ? path.resolve(f.project) : process.cwd();
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeCheck = { version: process.version, major: nodeMajor, ok: nodeMajor >= 18 };
  const gitCheck = checkGit();
  const homePath = registry.ddoHome();
  const ddoHomeCheck = {
    path: homePath,
    exists: fs.existsSync(homePath),
    writable: checkWritableReadOnly(homePath),
  };
  const indexCheck = checkIndex();
  const sourceCheck = checkSourceConflicts();
  const discoveredPacks = sources.discoverPacks({ includeDisabled: true, tolerant: true });
  const invalidPacks = discoveredPacks
    .filter((p) => !p.valid)
    .map((p) => ({ dirName: p.dirName, dir: p.dir, disabled: p.disabled, error: p.error }));
  const workspaceDdoDir = path.join(projectRoot, '.ddo');
  const wsStats = dirStats(workspaceDdoDir);
  const workspaceDdo = {
    projectRoot,
    path: workspaceDdoDir,
    ...wsStats,
    humanSize: formatBytes(wsStats.bytes),
  };
  const hosts = probeHosts(projectRoot);

  const issues = [];
  const warnings = [];
  if (!nodeCheck.ok) issues.push(`Node.js 版本过低 (${nodeCheck.version})，需要 >= 18.0.0`);
  if (!gitCheck.available) issues.push('未检测到可用 git 命令');
  if (!ddoHomeCheck.writable) issues.push(`DDO_HOME 不可写: ${ddoHomeCheck.path}`);
  if (indexCheck.parseError) issues.push(`index.json 解析失败: ${indexCheck.parseError}`);
  if (!sourceCheck.ok) issues.push(`检测到 ${sourceCheck.conflicts.length} 处本地源同名冲突`);
  if (indexCheck.staleRuns > 0) warnings.push(`index.json 存在 ${indexCheck.staleRuns} 条失效/僵尸指针，可运行 gc --apply 清理`);
  if (indexCheck.corruptedRuns > 0) warnings.push(`index.json 存在 ${indexCheck.corruptedRuns} 条损坏状态文件（${indexCheck.corruptedRunIds.join(', ')}），请人工核查后决定修复或清理`);
  if (invalidPacks.length > 0) warnings.push(`~/.ddo/packs/ 存在 ${invalidPacks.length} 个异常 Pack（${invalidPacks.map((p) => p.dirName).join(', ')}），已跳过加载，运行 pack list 查看详情`);
  if (workspaceDdo.bytes > 100 * 1024 * 1024) warnings.push(`工作区 .ddo/ 占用 ${workspaceDdo.humanSize}，可运行 gc --dry-run 评估回收空间`);

  const ok = issues.length === 0;
  return {
    ok,
    node: nodeCheck,
    git: gitCheck,
    ddoHome: ddoHomeCheck,
    index: indexCheck,
    sources: sourceCheck,
    ...(invalidPacks.length ? { invalidPacks } : {}),
    workspaceDdo,
    hosts,
    issues,
    warnings,
    hint: ok
      ? (warnings.length ? '核心环境健康，存在可优化提示（见 warnings）' : '环境诊断全部通过')
      : '存在阻断性环境问题（见 issues），请先修复后再启动流程',
  };
}

const commands = [
  {
    name: 'doctor',
    summary: '只读环境诊断：检查 Node/Git、DDO_HOME 权限、index 僵尸指针、本地源冲突、工作区 .ddo 体积与宿主 Skill 注册状态',
    usage: 'doctor [--project <path>]',
    options: [
      { flag: '--project', desc: '检查工作区 .ddo/ 占用的项目根目录（缺省 cwd）' },
    ],
    run: runDoctor,
  },
];

module.exports = { commands, runDoctor };
