'use strict';
// workflow 预设：加载校验 + stages 物化 + 相位推进依据（06 plan §2/§4）。
// 预设只是预设（D11）——物化进 .state.json 后状态自包含，不再回指本文件。
// stageId = 任务名（06 §2.1）：currentStage / rollback / exec 三处命名对齐。

const fs = require('fs');
const path = require('path');
const { validate } = require('./jsonschema');
const { findTaskDir, readTaskConfig, resolveWorkflowFile } = require('./sources');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// 旋钮引用（DEC-B）：`<task>.<key>`，task 段允许点号（NAME_RE 同源），key 段不允许——
// 解析按「最后一个点」切分（任务名本身含点时唯一确定性切法）
const CONFIG_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * 任务 config 结构校验（07 v1.4）：`atom-tasks/_schema/task-config.schema.json` 驱动。
 * 增量兼容：additionalProperties 放行（新字段不炸旧内核），已知字段严格。
 * 语义级约束（action 与 name 一致性）由 buildGate 在门注册时校验。
 */
function validateTaskConfig(cfg, taskName) {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'atom-tasks', '_schema', 'task-config.schema.json'), 'utf8'));
  const { valid, errors } = validate(schema, cfg);
  if (!valid) throw new Error(`任务 ${taskName} 的 config.json 不符合标准格式: ${errors.join('；')}`);
  if (cfg.name !== taskName) throw new Error(`任务 ${taskName} 的 config.name 不一致: ${cfg.name}`);
  if (cfg.output !== undefined) safeOutputFiles(cfg.output, `任务 ${taskName}`);
  for (const ph of Array.isArray(cfg.phases) ? cfg.phases : []) {
    if (ph.output !== undefined) safeOutputFiles(ph.output, `任务 ${taskName} 相位 ${ph.id}`);
  }
  return true;
}

/** output 声明防逃逸（11 §4 / STATE-SPEC §4.3.2 第三形态）：文件与目录均须为
 *  runDir 内相对路径，禁绝对路径与 .. 段。三形态：string / {updates} / {files,dirs}。 */
function safeOutputFiles(decl, where) {
  const files = typeof decl === 'string'
    ? [decl]
    : decl && Array.isArray(decl.updates) ? decl.updates
      : decl && Array.isArray(decl.files) ? [...decl.files, ...((Array.isArray(decl.dirs) && decl.dirs) || [])]
        : [];
  for (const f of files) {
    if (
      typeof f !== 'string' || !f ||
      path.isAbsolute(f) || f.split('/').includes('..') || f.split(path.sep).includes('..')
    ) {
      throw new Error(`${where} 的 output 声明非法: ${JSON.stringify(f)}（须为 runDir 内相对路径，禁绝对路径与 ..）`);
    }
  }
  if (decl && typeof decl === 'object' && Array.isArray(decl.files) && !decl.files.length) {
    throw new Error(`${where} 的 output 声明非法: files 须为非空数组（第三形态 files 必填）`);
  }
}

/** DAG 无环校验（Kahn）：loadWorkflow 与 pruneStages 共用（测试工作流 DEC-B：裁剪后复检）。 */
function assertAcyclic(stages, where) {
  const indeg = new Map(stages.map((s) => [s.task, 0]));
  for (const s of stages) indeg.set(s.task, s.dependOn.length);
  const queue = [...indeg.entries()].filter(([, n]) => n === 0).map(([t]) => t);
  let popped = 0;
  while (queue.length) {
    const t = queue.shift();
    popped++;
    for (const s of stages) {
      if (!s.dependOn.includes(t)) continue;
      indeg.set(s.task, indeg.get(s.task) - 1);
      if (indeg.get(s.task) === 0) queue.push(s.task);
    }
  }
  if (popped !== stages.length) throw new Error(`${where} 的 DAG 存在环`);
}

/** when 条件声明校验（DEC-B）：{config, includes}；config 引用的 stage 须在预设内。 */
function validateWhen(when, stageNames, where) {
  if (!when || typeof when !== 'object' || Array.isArray(when)) {
    throw new Error(`${where} 非法: ${JSON.stringify(when)}（须为对象 {config, includes}）`);
  }
  if (typeof when.config !== 'string' || !CONFIG_REF_RE.test(when.config)) {
    throw new Error(`${where}.config 非法: ${JSON.stringify(when && when.config)}（须为 <task>.<key> 旋钮引用）`);
  }
  if (when.includes === undefined || when.includes === null || typeof when.includes === 'object') {
    throw new Error(`${where}.includes 非法: ${JSON.stringify(when && when.includes)}（须为标量）`);
  }
  const refTask = when.config.slice(0, when.config.lastIndexOf('.'));
  if (!stageNames.has(refTask)) throw new Error(`${where}.config 引用不存在的 stage: ${refTask}`);
  return true;
}

/** startup 启动追问声明校验（DEC-D）：{question, multiSelect?, options[], mapToConfig}。 */
function validateStartup(startup, stageNames, where) {
  if (!startup || typeof startup !== 'object' || Array.isArray(startup)) {
    throw new Error(`${where} 非法: ${JSON.stringify(startup)}（须为对象 {question, options, mapToConfig}）`);
  }
  if (typeof startup.question !== 'string' || !startup.question) {
    throw new Error(`${where}.question 缺失或为空`);
  }
  if (startup.multiSelect !== undefined && typeof startup.multiSelect !== 'boolean') {
    throw new Error(`${where}.multiSelect 须为布尔`);
  }
  if (!Array.isArray(startup.options) || !startup.options.length) {
    throw new Error(`${where}.options 须为非空数组`);
  }
  const seen = new Set();
  for (const o of startup.options) {
    if (!o || typeof o.name !== 'string' || !NAME_RE.test(o.name)) throw new Error(`${where}.options[].name 非法: ${JSON.stringify(o && o.name)}`);
    if (seen.has(o.name)) throw new Error(`${where}.options[] 选项重名: ${o.name}`);
    seen.add(o.name);
    if (typeof o.desc !== 'string' || !o.desc) throw new Error(`${where}.options[${o.name}] 缺少 desc`);
  }
  if (typeof startup.mapToConfig !== 'string' || !CONFIG_REF_RE.test(startup.mapToConfig)) {
    throw new Error(`${where}.mapToConfig 非法: ${JSON.stringify(startup.mapToConfig)}（须为 <task>.<key> 旋钮引用）`);
  }
  const refTask = startup.mapToConfig.slice(0, startup.mapToConfig.lastIndexOf('.'));
  if (!stageNames.has(refTask)) throw new Error(`${where}.mapToConfig 引用不存在的 stage: ${refTask}`);
  return true;
}

/**
 * 加载并校验预设（fail fast，02 §7——启动报错不产生半截 run）：
 * 结构完整 / name 与文件名一致 / 无重复任务 / dependOn 引用存在 / DAG 无环（Kahn）/
 * when·startup 声明合法（测试工作流 DEC-B/D）。
 */
function loadWorkflow(workflowsDir, name) {
  if (!NAME_RE.test(name)) throw new Error(`预设名非法: ${name}`);
  const file = path.join(workflowsDir, `${name}.json`);
  let preset;
  try {
    preset = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') {
      const existing = fs.existsSync(workflowsDir)
        ? fs.readdirSync(workflowsDir).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5)).join(', ')
        : '';
      throw new Error(`workflow 预设不存在: ${file}${existing ? `（现有: ${existing}——完整清单用 list workflows）` : '（预设目录为空）'}`);
    }
    throw new Error(`workflow 预设解析失败: ${file}: ${e.message}`);
  }
  if (preset.name !== name) throw new Error(`预设 name 与文件名不一致: ${preset.name} vs ${name}`);
  if (typeof preset.version !== 'string' || !preset.version) throw new Error(`预设 ${name} 缺少 version`);
  if (!Array.isArray(preset.stages) || !preset.stages.length) throw new Error(`预设 ${name} 的 stages 必须为非空数组`);

  const seen = new Set();
  for (const s of preset.stages) {
    if (!s || typeof s.task !== 'string' || !NAME_RE.test(s.task)) {
      throw new Error(`stages[].task 非法: ${JSON.stringify(s && s.task)}`);
    }
    if (!Array.isArray(s.dependOn)) throw new Error(`stages[${s.task}].dependOn 必须为数组`);
    if (seen.has(s.task)) throw new Error(`任务重复出现: ${s.task}（同一任务多 stage 属后续扩展）`);
    seen.add(s.task);
  }
  for (const s of preset.stages) {
    if (s.when !== undefined) validateWhen(s.when, seen, `stages[${s.task}].when`);
    for (const d of s.dependOn) {
      if (!seen.has(d)) throw new Error(`stages[${s.task}].dependOn 引用不存在的 stage: ${d}`);
    }
  }
  if (preset.startup !== undefined) validateStartup(preset.startup, seen, `预设 ${name} 的 startup`);

  assertAcyclic(preset.stages, `预设 ${name}`);

  return preset;
}

/** 合并源预设加载：由 workflow.js 单向调用 sources.resolveWorkflowFile，彻底消除循环依赖。 */
function loadWorkflowMerged(explicitDir, name) {
  if (explicitDir) return loadWorkflow(explicitDir, name);
  const { dir } = resolveWorkflowFile(null, name);
  return loadWorkflow(dir, name);
}

/**
 * 条件裁剪 + 依赖重接（DEC-B，run start 物化前调用）：
 * - when 求值：旋钮值数组→判 includes，标量→判相等；引用的旋钮未生效（预填/覆盖后仍缺失）→ 抛错 fail fast；
 * - 重接：保留阶段 dependOn 中被裁者递归解析为其「最近存活祖先」（紧替换，保持偏序与链形态）；
 * - 复检：裁剪后 Kahn 无环。返回保留 when/startup 等原字段的预设 + prunedStages 清单。
 */
function pruneStages(preset, atomTasks) {
  const depsOf = Object.fromEntries(preset.stages.map((s) => [s.task, [...s.dependOn]]));
  const keptNames = new Set(preset.stages.filter((s) => {
    if (!s.when) return true;
    const ref = s.when.config;
    const task = ref.slice(0, ref.lastIndexOf('.'));
    const key = ref.slice(ref.lastIndexOf('.') + 1);
    const val = atomTasks && atomTasks[task] && atomTasks[task][key];
    if (val === undefined) {
      throw new Error(`when 引用的旋钮未生效: ${ref}（run start 预填/覆盖后仍缺失——给该 configurable 配 default 或用 --config 提供）`);
    }
    return Array.isArray(val) ? val.includes(s.when.includes) : val === s.when.includes;
  }).map((s) => s.task));

  // resolve(name)：name 若保留则为其自身；被裁则为其存活依赖集（递归至最近存活祖先，memo 防重复展开）
  const memo = new Map();
  const resolve = (name) => {
    if (keptNames.has(name)) return [name];
    if (memo.has(name)) return memo.get(name);
    memo.set(name, []); // 先占位防环（预设已校验无环，双保险）
    const out = [];
    for (const d of depsOf[name] || []) {
      for (const r of resolve(d)) if (!out.includes(r)) out.push(r);
    }
    memo.set(name, out);
    return out;
  };

  const stages = preset.stages.filter((s) => keptNames.has(s.task)).map((s) => {
    if (s.dependOn.every((d) => keptNames.has(d))) return { ...s };
    const deps = [];
    for (const d of s.dependOn) for (const r of resolve(d)) if (r !== s.task && !deps.includes(r)) deps.push(r);
    return { ...s, dependOn: deps };
  });
  assertAcyclic(stages, `预设 ${preset.name} 裁剪后`);
  return {
    ...preset,
    stages,
    prunedStages: preset.stages.filter((s) => !keptNames.has(s.task)).map((s) => s.task),
  };
}

/**
 * 物化 stages（02 §5.4）：预设逐项展开为 pending 条目；任务存在性在此核验。
 * 返回后由调用方按相位类型点亮起点（run start）。
 */
function expandStages(preset, tasksDir, at) {
  const stages = {};
  for (const s of preset.stages) {
    // 任务解析经 sources 合并层（run 20261125-221045-c6ec DEC-1）：primary→user fallback，同名冲突拦截
    const taskDir = findTaskDir(tasksDir, s.task);
    if (!taskDir) readTaskConfig(tasksDir, s.task); // null → 抛统一「原子任务不存在」（含查找范围）
    if (!fs.existsSync(path.join(taskDir, 'prompt.md')) || !fs.existsSync(path.join(taskDir, 'config.json'))) {
      throw new Error(`原子任务不存在或结构不完整: ${taskDir}（需含 prompt.md + config.json）`);
    }
    validateTaskConfig(JSON.parse(fs.readFileSync(path.join(taskDir, 'config.json'), 'utf8')), s.task); // 标准格式 fail fast（07 v1.4）
    stages[s.task] = { status: 'pending', dependOn: [...s.dependOn], at };
  }
  return stages;
}

/** 相位类型（D4：推进依据全在任务 config；未声明 phases = 单相位 01 且视为 action）。 */
function phaseType(tasksDir, taskName, phase) {
  const cfg = readTaskConfig(tasksDir, taskName);
  const phases = Array.isArray(cfg.phases) ? cfg.phases : [];
  const entry = phases.find((p) => String(p.id).padStart(2, '0') === phase);
  return entry && entry.type === 'human' ? 'human' : 'action';
}

/** 下一相位：无声明 = ['01']；返回 null 表示相位耗尽（阶段收尾）。 */
function nextPhase(tasksDir, taskName, phase) {
  const cfg = readTaskConfig(tasksDir, taskName);
  const ids = (Array.isArray(cfg.phases) ? cfg.phases : [{ id: '01' }]).map((p) => String(p.id).padStart(2, '0'));
  const i = ids.indexOf(phase);
  if (i === -1) throw new Error(`相位 ${phase} 未在任务 ${taskName} 声明（已声明: ${ids.join(', ')}）`);
  return i + 1 < ids.length ? ids[i + 1] : null;
}

/** DAG 就绪集：pending 且 dependOn 全 done。 */
function readyStages(stages) {
  return Object.keys(stages).filter(
    (id) => stages[id].status === 'pending' && (stages[id].dependOn || []).every((d) => stages[d] && stages[d].status === 'done')
  );
}

/** 相位类型 → 阶段状态（06 P2：数据先行；07 起配合 gate 拦截）。 */
const statusForPhase = (type) => (type === 'human' ? 'waiting-human' : 'running');

/**
 * 起点点亮（run start 与 subflow start 共用，06 §4 / 子流程编排 DEC-2）：
 * dependOn 为空的阶段全部激活，status 按各自首相位类型；首相位 human → 开门。
 * 就地更新 stages，返回 { currentStage, openedGates }。
 */
function activateStarts(stages, tasksDir, at) {
  const openedGates = [];
  const currentStage = Object.keys(stages)
    .filter((id) => !(stages[id].dependOn || []).length)
    .map((id) => {
      stages[id] = { ...stages[id], status: statusForPhase(phaseType(tasksDir, id, '01')) };
      const gate = buildGate(stages, id, '01', tasksDir, at);
      if (gate) {
        stages[id] = { ...stages[id], gate };
        openedGates.push({ stage: id, phase: '01', options: gate.options });
      }
      return `${id}:01`;
    });
  return { currentStage, openedGates };
}

// ---------------------------------------------------------------- 确认门（07 plan §3）

// 决议名 = 用户词汇（07 v1.4）：ASCII 词字符 + CJK 基本区，无空格——名字即用户嘴里的词
const DECISION_RE = /^[\w一-鿿][\w一-鿿-]*$/;
// action 四类（07 v1.4）：
//   推进型  next --decision <name>（name 须与本选项 name 一致）
//   转移型  rollback --stage <id> / run finish --status <s>
//   相位内  in-phase（无 CLI 命令，按该相位 prompt 的行为定义处理，不触推进命令）
const NEXT_ACTION_RE = /^next --decision (\S+)$/;
const ROLLBACK_ACTION_RE = /^rollback --stage ([A-Za-z0-9][A-Za-z0-9._-]*)$/;
const FINISH_ACTION_RE = /^run finish --status (done|aborted|failed)$/;
const isLegalAction = (a) =>
  a === 'in-phase' || NEXT_ACTION_RE.test(a) || ROLLBACK_ACTION_RE.test(a) || FINISH_ACTION_RE.test(a);
const isAdvancing = (a) => a.startsWith('next ');

/** 直接后继（兜底 options 的 desc 需要：确认通过后会点亮谁）。 */
function successors(stages, id) {
  return Object.keys(stages).filter((s) => (stages[s].dependOn || []).includes(id));
}

/**
 * 标准二元兜底（任务未声明 gate.options 时）：同意 + 驳回（回滚自身）。
 * 同意的 desc 按真实下一步现算（07 v1.3）：同阶段还有下一相位 →「进入 X（摘要）」；
 * 否则按 DAG →「收尾并点亮 后继」；无后继 →「收尾（run 将完成）」。
 */
function standardOptions(stages, stageId, phase, tasksDir) {
  const cfg = readTaskConfig(tasksDir, stageId);
  const phases = Array.isArray(cfg.phases) ? cfg.phases : [];
  const i = phases.findIndex((p) => String(p.id).padStart(2, '0') === phase);
  let approveDesc;
  if (i !== -1 && i + 1 < phases.length) {
    const np = String(phases[i + 1].id).padStart(2, '0');
    approveDesc = `确认通过：进入 ${stageId}:${np}（${phases[i + 1].summary || np}）`;
  } else {
    const succ = successors(stages, stageId);
    approveDesc = succ.length
      ? `确认通过：${stageId} 收尾并点亮 ${succ.join('、')}`
      : `确认通过：${stageId} 收尾（run 将完成）`;
  }
  return [
    { name: '同意', desc: approveDesc, action: 'next --decision 同意' },
    { name: '驳回', desc: `回滚 ${stageId} 阶段重做`, action: `rollback --stage ${stageId}` },
  ];
}

/**
 * 构建门实例（07 plan §3）：phase 为 human 相位时返回 { phase, openedAt, options }，否则 null。
 * options 来源：任务声明 gate.options 三元组逐字注册（action 白名单 fail fast）／未声明 → 标准二元兜底。
 */
function buildGate(stages, stageId, phase, tasksDir, at) {
  const cfg = readTaskConfig(tasksDir, stageId);
  const phases = Array.isArray(cfg.phases) ? cfg.phases : [];
  const entry = phases.find((p) => String(p.id).padStart(2, '0') === phase);
  if (!entry || entry.type !== 'human') return null;

  const declared = entry.gate && Array.isArray(entry.gate.options) ? entry.gate.options : null;
  let options;
  if (declared && declared.length) {
    const seen = new Set();
    for (const t of declared) {
      const where = `任务 ${stageId} 相位 ${phase} 的 gate.options`;
      if (!t || typeof t.name !== 'string' || !DECISION_RE.test(t.name)) {
        throw new Error(`${where}非法: name=${JSON.stringify(t && t.name)}（须为无空格的用户词汇：字母/数字/下划线/连字符/CJK）`);
      }
      if (seen.has(t.name)) throw new Error(`${where}决议重复: ${t.name}`);
      seen.add(t.name);
      if (typeof t.desc !== 'string' || !t.desc) throw new Error(`${where}决议 ${t.name} 缺少 desc`);
      if (typeof t.action !== 'string' || !isLegalAction(t.action)) {
        throw new Error(
          `${where}决议 ${t.name} 的 action 非法: ${t.action}（须为 next --decision <name> / rollback --stage <id> / run finish --status <s> / in-phase）`
        );
      }
      const m = t.action.match(NEXT_ACTION_RE);
      if (m && m[1] !== t.name) throw new Error(`${where}决议 ${t.name} 的 action 指向其他决议: ${m[1]}`);
    }
    options = declared.map(({ name, desc, action }) => ({ name, desc, action }));
  } else {
    options = standardOptions(stages, stageId, phase, tasksDir);
  }
  return { phase, openedAt: at, options };
}

module.exports = {
  loadWorkflow, loadWorkflowMerged, expandStages, validateTaskConfig, phaseType, nextPhase, readyStages, statusForPhase,
  standardOptions, buildGate, isAdvancing, DECISION_RE, pruneStages, activateStarts,
};
