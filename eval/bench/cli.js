#!/usr/bin/env node
'use strict';
// model-quick-eval 编排器入口（issue #94 报告层重构）。
// 用法：
//   node eval/bench/cli.js run [--model <名>] --tasks <q…> --baseline-sid <s> [--ddo-sid <s>]   # --model 缺省 = 本地 claude 已配置模型
//        [--arms baseline|baseline,ddo] [--profile <f>] [--ccswitch-db <p>] [--arm-timeout <min>] [--dry-run] [--keep-sandboxes]
//        # arms 缺省 = 双臂（行为不变）；--arms baseline 单臂：不要求 --ddo-sid、不运行 ddo 臂，
//        # hybrid 题在核心集发布后自动执行 agent 复核（2 次独立会话）并 finalize 结算
//        # run 恒产核心集报告（card+summary）；平台物料改经 report 子命令（report-* 原子任务装配）
//   node eval/bench/cli.js report --form <sheet|wechat|xiaohongshu> --round <轮次Id>          # 平台物料唯一渲染入口（确定性内核）
//   node eval/bench/cli.js review --round <轮次Id>                                            # hybrid 复核兜底重入（单臂轮次）
//   node eval/bench/cli.js clean --run <轮次Id>
// 输出对齐引擎四通道惯例：stdout JSON / stderr 人话 / exit 0·1·2。

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assembleProfile, ProfileError } = require('./src/profile');
const sandboxLib = require('./src/sandbox');
const policyLib = require('./src/policy');
const driver = require('./src/driver');
const collectResult = require('./src/collect/result');
const collectProcess = require('./src/collect/process');
const collectToken = require('./src/collect/token');
const { renderCard, renderSummary, fmtK } = require('./src/report/render');
const forms = require('./src/report/forms');
const briefLib = require('./src/report/brief');
const { subtotalsOf, processRowsOf } = require('./src/report/draft');
const { recordArmGif } = require('./src/report/gif');
const reviewRunner = require('./src/review/runner');
const { createProgress, createHeartbeat, renderRoundStart, renderRoundEnd } = require('./src/progress');

const BENCH_ROOT = __dirname;
const REPO_ROOT = path.join(BENCH_ROOT, '..', '..');
// 运行产物统一隔离在仓库 .ddo/eval/ 下（不落 eval/bench/ 源码树）：
//   .ddo/eval/runs/<roundId>/    沙箱、事件流、指标与每题报告（工作区，可 clean）
//   .ddo/eval/reports/<roundId>/ 发布产物（summary/卡片/sheet 等最终交付物）
const EVAL_ROOT = process.env.DDO_EVAL_HOME ? path.resolve(process.env.DDO_EVAL_HOME) : path.join(REPO_ROOT, '.ddo', 'eval');
const RUNS_ROOT = path.join(EVAL_ROOT, 'runs');
const PUBLISH_ROOT = path.join(EVAL_ROOT, 'reports');
const ENGINE_CLI = path.join(REPO_ROOT, 'tools', 'cli.js');
// 平台版本锁唯一声明源（原 meta.three_lock/cdns 已废除；题面 three@<版本> 由 preflight 校验一致性）。
const THREE_LOCK = '0.160.0';

function usageError(msg) { process.stderr.write(`[用法错误] ${msg}\n`); process.exit(2); }
function fail(msg) { process.stderr.write(`[失败] ${msg}\n`); process.exit(1); }
function outJson(obj) { process.stdout.write(JSON.stringify(obj, null, 2) + '\n'); }

const BOOL_FLAGS = new Set(['dry-run', 'keep-sandboxes']);

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) usageError(`未知位置参数: ${t}`);
    const key = t.slice(2);
    if (BOOL_FLAGS.has(key)) { flags[key] = true; continue; }
    if (i + 1 >= argv.length) usageError(`flag 缺少取值: ${t}`);
    flags[key] = argv[++i];
  }
  return flags;
}

/** 解析 --arms 取值 → 臂表（单源派生，贯穿 run 全流程）。缺省 = 双臂。
 *  仅放行 ['baseline']（单臂）与双臂全集；['ddo'] 拒绝（仅 ddo 臂不在语义范围）。 */
function parseArms(rawFlag) {
  if (rawFlag === undefined) return ['baseline', 'ddo'];
  const parts = String(rawFlag).split(',').map((s) => s.trim()).filter(Boolean);
  const uniq = [...new Set(parts)];
  if (!uniq.length || uniq.some((a) => !['baseline', 'ddo'].includes(a))) {
    usageError(`--arms 非法: ${rawFlag}（合法: baseline 或 baseline,ddo）`);
  }
  if (uniq.length === 1 && uniq[0] === 'ddo') usageError('--arms ddo 不在本次语义范围（仅支持 baseline 单臂或 baseline,ddo 双臂）');
  return uniq.includes('ddo') ? ['baseline', 'ddo'] : ['baseline'];
}

/** 前置硬校验（失败即 fail，不进入执行）。model 可缺省 = 两臂不带 --model，用本地 claude 已配置模型。
 *  arms=['baseline'] 单臂时只要求 --baseline-sid（--ddo-sid 忽略并提示）；双臂要求双 sid 且互异。
 *  qpack 必填字段由 sandbox.readQpack 在题包读取时校验（单源）；此处补 page 题题面平台版本一致性。
 *  题组组成自由化（issue #92 DEC-9）：数量/顺序/形态不做硬校验，题组策略由 profile/--tasks 承载。 */
function preflight({ model, baselineSid, ddoSid, arms, tasks, packs, ccswitchDb, dryRun, dims }) {
  const singleArm = !arms.includes('ddo');
  if (!baselineSid || (!singleArm && !ddoSid)) {
    usageError(singleArm ? '缺少 --baseline-sid' : '缺少 --baseline-sid / --ddo-sid');
  }
  if (singleArm && ddoSid) {
    process.stderr.write(`[提示] 单臂模式（--arms baseline）：--ddo-sid ${ddoSid} 已忽略，不运行 ddo 臂\n`);
  }
  if (!singleArm && baselineSid === ddoSid) fail(`baseline_sid 与 ddo_sid 相同（${baselineSid}）——token 会混合，硬性约束禁止（需求 §5.3）`);
  for (const q of tasks) {
    if (!packs[q]) fail(`题包不存在: ${q}（bank/core 与 bank/rotating 均未找到）`);
    const { qpack, dir } = packs[q];
    if (qpack.form === 'page') {
      const promptText = fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8');
      const versions = [...promptText.matchAll(/three@(\d+(?:\.\d+)*)/g)].map((m) => m[1]);
      const bad = versions.find((v) => v !== THREE_LOCK);
      if (bad) fail(`题 ${q} 题面 three 版本不符（prompt.md three@${bad} ≠ 平台锁 ${THREE_LOCK}）`);
    }
  }
  if (!dryRun && dims.cost) {
    try { collectToken.resolveDbPath(ccswitchDb); } catch (e) { fail(e.message); }
  }
}

/** dry-run 桩调度（issue #92 DEC-6）：题包自带 acceptance/stub.js（`async ({arm, sandboxDir, packDir})`）；
 *  无文件 = 无操作（合法形态）。题结构知识归题包，编排器不按题名分支。 */
async function runPackStub({ qName, arm, sandboxDir }) {
  const packDir = sandboxLib.resolvePack(qName);
  const stubPath = path.join(packDir, 'acceptance', 'stub.js');
  if (!fs.existsSync(stubPath)) return;
  await require(stubPath)({ arm, sandboxDir, packDir });
}

async function runCmd(flags) {
  const startedAt = new Date();
  const cliTasks = flags.tasks ? String(flags.tasks).split(',').map((s) => s.trim()).filter(Boolean) : null;
  let profile;
  try {
    profile = assembleProfile({ profileFile: flags.profile, cliTasks });
  } catch (e) {
    if (e instanceof ProfileError) usageError(e.message);
    throw e;
  }
  const dryRun = flags['dry-run'] === true;
  const armTimeout = Number(flags['arm-timeout'] || 30);
  const ARMS = parseArms(flags.arms);
  const singleArm = !ARMS.includes('ddo');
  const packs = {};
  for (const q of profile.tasks) {
    const packDir = sandboxLib.resolvePack(q);
    packs[q] = { dir: packDir, qpack: sandboxLib.readQpack(packDir), clarify: JSON.parse(fs.readFileSync(path.join(packDir, 'clarify.json'), 'utf8')) };
  }
  preflight({ model: flags.model, baselineSid: flags['baseline-sid'], ddoSid: flags['ddo-sid'], arms: ARMS, tasks: profile.tasks, packs, ccswitchDb: flags['ccswitch-db'], dryRun, dims: profile.dimensions });

  // 轮次目录 + round.json
  const roundId = `${startedAt.toISOString().replace(/[-:T]/g, '').slice(0, 13).replace('T', '')}-${String(flags.model || 'default').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 24)}`;
  const roundDir = path.join(RUNS_ROOT, roundId);
  fs.mkdirSync(roundDir, { recursive: true });
  // 执行进度双通道（issue #93 G1/G2）：stderr 人话公告/心跳/预警/轮末清单 + progress.jsonl 事件流
  const progress = createProgress({ roundDir });
  process.stderr.write(renderRoundStart({ roundId, roundDir, tasks: profile.tasks, armTimeoutMin: armTimeout, arms: ARMS }) + '\n');
  progress.emit('round-start', { detail: { roundId, roundDir, arms: ARMS, tasks: profile.tasks, armTimeoutMin: armTimeout } });
  const round = {
    roundId, model: flags.model || null, tasks: profile.tasks, profile,
    arms: ARMS,
    baselineSid: flags['baseline-sid'], ddoSid: singleArm ? null : flags['ddo-sid'],
    dryRun, startedAt: startedAt.toISOString(),
    fingerprint: sandboxLib.environmentFingerprint({ model: flags.model || 'local-default', threeLock: THREE_LOCK }),
    armSandboxDirs: {}, questions: [], // armSandboxDirs：每题各臂沙箱目录（原 arms 字段改名——arms 现为臂表，见 report-contract §1）
  };
  // 展示标签：显式 model > 会话回执解析的真实模型 > 占位（未解析时如实标注）
  let modelLabel = flags.model || '本地缺省模型';

  const ddoHome = path.join(roundDir, '.ddo-home'); // 每轮覆写（隔离全局 index/history）
  fs.mkdirSync(ddoHome, { recursive: true });

  for (const [qIdx, qName] of profile.tasks.entries()) {
    const { qpack, clarify } = packs[qName];
    const qDir = path.join(roundDir, qName);
    fs.mkdirSync(qDir, { recursive: true });
    // ① 沙箱 + policy（臂表派生：单臂不创建 ddo 沙箱——零痕迹不变量）
    const arms = {};
    for (const arm of ARMS) {
      arms[arm] = sandboxLib.prepareArmSandbox({ roundDir, qName, arm, qpack });
    }
    const { policyPath, table } = policyLib.writePolicyArtifacts({ roundQDir: qDir, clarify });
    const qStart = new Date().toISOString();
    round.armSandboxDirs[qName] = Object.fromEntries(ARMS.map((arm) => [arm, arms[arm].dir]));
    progress.emit('q-start', { q: qName, detail: { form: qpack.form } });
    // 心跳（DEC-P2/DEC-P3）：真实模式 60s 定时器增量扫描；dry-run 在桩流写盘后 tick() 同步驱动
    const heartbeat = createHeartbeat({
      progress, arms: Object.fromEntries(ARMS.map((arm) => [arm, path.join(qDir, `${arm}-stream.jsonl`)])),
      qLabel: qName, qIndex: qIdx + 1, qTotal: profile.tasks.length, timeoutMin: armTimeout, startedAtMs: Date.now(),
      armKeys: ARMS,
    });

    // ② 臂执行（并行；单臂仅 baseline）
    process.stderr.write(`[${qName}] ${singleArm ? '单臂执行' : '双臂执行'}${dryRun ? '（dry-run 桩）' : ''}…\n`);
    let armResults = {};
    if (dryRun) {
      for (const arm of ARMS) {
        await runPackStub({ qName, arm, sandboxDir: arms[arm].dir });
        const events = driver.stubArmEvents({ arm, startedAt: qStart, endedAt: new Date().toISOString() });
        const streamPath = path.join(qDir, `${arm}-stream.jsonl`);
        fs.writeFileSync(streamPath, events.join('\n') + '\n');
        armResults[arm] = { arm, status: 'completed', exitCode: 0, startedAt: qStart, endedAt: new Date().toISOString(), turns: [{ subtype: 'success' }], answers: [], streamPath };
      }
      heartbeat.tick(); // dry-run 桩事件同样驱动（DEC-P3）：同步扫描桩流 → arm-turn 事件 + 心跳行 + 预警评估
      for (const arm of ARMS) progress.emit('arm-done', { q: qName, arm, detail: { status: 'completed', exitCode: 0 } });
    } else {
      heartbeat.start();
      const taskPrompt = fs.readFileSync(path.join(packs[qName].dir, 'prompt.md'), 'utf8');
      const runSpecs = [
        driver.runArm({
          arm: 'baseline', sandboxDir: arms.baseline.dir, streamOutDir: qDir,
          promptText: driver.baselineArmPrompt({ taskPrompt }),
          model: flags.model, sessionId: round.baselineSid, timeoutMin: armTimeout,
          responderTable: profile.dimensions.symmetry ? table : null,
          env: { DDO_HOME: ddoHome }, // 每轮覆写（两臂一致；隔离全局 index/history）
        }),
      ];
      if (!singleArm) {
        runSpecs.push(driver.runArm({
          arm: 'ddo', sandboxDir: arms.ddo.dir, streamOutDir: qDir,
          promptText: driver.ddoArmPrompt({ taskPrompt, policyPath }),
          model: flags.model, sessionId: round.ddoSid, timeoutMin: armTimeout,
          env: { DDO_HOME: ddoHome },
        }));
      }
      const [rb, rd] = await Promise.all(runSpecs);
      armResults = { baseline: rb, ...(singleArm ? {} : { ddo: rd }) };
      heartbeat.stop();
      for (const arm of ARMS) progress.emit('arm-done', { q: qName, arm, detail: { status: armResults[arm].status, exitCode: armResults[arm].exitCode } });
      // 未显式指定 model 时，从会话回执解析实际模型（双臂应一致；不一致如实记录；单臂只看 baseline）
      if (!round.model) {
        const rbM = rb.resolvedModel || null; const rdM = singleArm ? null : (rd.resolvedModel || null);
        round.resolvedModel = round.resolvedModel || rbM || rdM;
        if (rbM && rdM && rbM !== rdM) {
          round.modelMismatch = true;
          process.stderr.write(`[警告] 两臂解析模型不一致（baseline=${rbM} ddo=${rdM}）——A/B 控变量存疑，已如实记录\n`);
        }
        if (round.resolvedModel) modelLabel = round.resolvedModel;
      }
    }
    const qEnd = new Date().toISOString();

    // ③ 收集与提取（维度按 profile）
    const metricsDir = path.join(qDir, 'metrics');
    fs.mkdirSync(metricsDir, { recursive: true });
    const reportDir = path.join(qDir, 'report');
    fs.mkdirSync(reportDir, { recursive: true });

    // 结果层
    let result;
    if (qpack.form === 'page') {
      const probeScript = path.join(packs[qName].dir, 'acceptance', 'probe.js'); // 固定路径约定（原 meta.probe）
      const runProbe = async (arm) => {
        const pageFile = path.join(arms[arm].dir, 'index.html');
        if (!fs.existsSync(pageFile)) return { error: 'index.html 未交付', ...(qpack.pageEvidence ? { status: 'not-delivered' } : {}) };
        try {
          const options = { encoding: 'utf8', timeout: 180000, stdio: 'pipe' };
          if (qpack.pageEvidence) options.env = { ...process.env, BENCH_PAGE_PROVENANCE: JSON.stringify({ roundId, qName, arm }) };
          execFileSync(process.execPath, [probeScript, pageFile, path.join(reportDir, arm)], options);
          return collectResult.readProbe(path.join(reportDir, arm));
        } catch (e) { return { error: String((e && e.message) || e), ...(qpack.pageEvidence ? { status: 'capture-interrupted' } : {}) }; }
      };
      const baselineOut = await runProbe('baseline');
      const ddoOut = singleArm ? undefined : await runProbe('ddo');
      result = collectResult.buildResult({ kind: 'page', baselineOut, ddoOut, pageEvidence: qpack.pageEvidence, dryRun });
    } else if (profile.dimensions.result) {
      const baselineOut = collectResult.runAcceptance({ packDir: packs[qName].dir, sandboxDir: arms.baseline.dir });
      const ddoOut = singleArm ? undefined : collectResult.runAcceptance({ packDir: packs[qName].dir, sandboxDir: arms.ddo.dir });
      result = collectResult.buildResult({ kind: 'code', baselineOut, ddoOut });
    } else {
      result = { skipped: 'profile.dimensions.result = false' };
    }

    // 过程层
    const processMetrics = profile.dimensions.process || profile.dimensions.symmetry
      ? collectProcess.buildProcess({
          baseline: { streamPath: armResults.baseline.streamPath, sandboxDir: arms.baseline.dir },
          ...(singleArm ? {} : { ddo: { streamPath: armResults.ddo.streamPath, sandboxDir: arms.ddo.dir } }),
          whitelist: qpack.changeWhitelist, questionRe: driver.QUESTION_RE,
          expectedAmbiguities: (clarify.items || []).length,
          responderAnswers: armResults.baseline.answers || [],
          clarifyItems: clarify.items || [],
        })
      : { skipped: 'dimensions.process/symmetry 均关闭' };

    // 成本层（题窗口；ddo 组按 .usage.jsonl 切阶段窗；单臂仅 baseline 窗口）
    let token = null;
    if (profile.dimensions.cost) {
      const usageEvents = [];
      if (!singleArm) {
        const walk = (d) => {
          if (!fs.existsSync(d)) return;
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name === '.usage.jsonl') for (const line of fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)) { try { usageEvents.push(JSON.parse(line)); } catch { /* skip */ } }
          }
        };
        walk(path.join(arms.ddo.dir, '.ddo', 'runs'));
      }
      token = collectToken.aggregateToken({
        dbPath: flags['ccswitch-db'], dryRun, singleArm,
        windows: [
          { key: 'baseline', sid: round.baselineSid, from: qStart, to: qEnd },
          ...(singleArm ? [] : [{ key: 'ddo', sid: round.ddoSid, from: qStart, to: qEnd, stages: collectToken.stageWindows(usageEvents, qStart, qEnd) }]),
        ],
      });
    }

    for (const [name, data] of [['result', result], ['process', processMetrics], ['token', token]]) {
      if (data) fs.writeFileSync(path.join(metricsDir, `${name}.json`), JSON.stringify(data, null, 2) + '\n');
    }
    progress.emit('q-collect', { q: qName, detail: { result: !(result && result.skipped), process: !(processMetrics && processMetrics.skipped), cost: token !== null } });

    // ④ 核心集报告（issue #94 DEC-1：card 恒产，不受 profile.reports 控制）
    {
      const md = renderCard({
        model: modelLabel, qName, qTitle: qpack.title, form: qpack.form,
        result, process: processMetrics, token: token || { groups: [] },
        armReportDirs: Object.fromEntries(ARMS.map((arm) => [arm, arms[arm].dir])),
        expectedBehaviors: (qpack.meta && qpack.meta.expectedBehaviors) || [],
        taskCount: profile.tasks.length,
        arms: ARMS,
      });
      fs.writeFileSync(path.join(reportDir, `card-${qName}.md`), md);
    }
    round.questions.push({
      qName, form: qpack.form, track: qpack.track, arms: armResults,
      ...(qpack.pageEvidence ? { pageEvidence: qpack.pageEvidence, armTimeout } : {}),
      reportDir, resultDelta: result && result.delta ? result.delta.结果层 : null,
      symmetry: processMetrics.signals ? (processMetrics.signals.find((s) => s.signal === '澄清对称性') || {}).detail : undefined,
    });
    process.stderr.write(`[${qName}] 完成：${result && result.delta ? result.delta.结果层 : '（结果层关闭）'}\n`);
    progress.emit('q-end', { q: qName, detail: { delta: result && result.delta ? result.delta.结果层 : null } });
  }

  // ⑤ 汇总 + 核心集发布（issue #94 DEC-1：summary 恒产；平台物料改经 report 子命令，run 不再内联渲染）
  const publishDir = path.join(PUBLISH_ROOT, roundId);
  fs.mkdirSync(publishDir, { recursive: true });
  const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return {}; } };
  const cards = round.questions.map((q) => {
    const token = readJson(path.join(roundDir, q.qName, 'metrics', 'token.json'));
    const g = (key) => (token.groups || []).find((x) => x.key === key) || {};
    return {
      qName: q.qName, form: q.form, track: q.track,
      result: readJson(path.join(roundDir, q.qName, 'metrics', 'result.json')),
      symmetry: q.symmetry && q.symmetry.结论,
      tokenLineShort: singleArm
        ? `${fmtK(g('baseline').total_tokens || 0)}`
        : `${fmtK(g('baseline').total_tokens || 0)} → ${fmtK(g('ddo').total_tokens || 0)}`,
    };
  });
  fs.writeFileSync(path.join(publishDir, 'summary.md'), renderSummary({ model: modelLabel, cards, dryRun, taskCount: profile.tasks.length, arms: ARMS }));
  for (const q of round.questions) {
    const card = path.join(roundDir, q.qName, 'report', `card-${q.qName}.md`);
    if (fs.existsSync(card)) fs.copyFileSync(card, path.join(publishDir, `card-${q.qName}.md`));
    if (q.form === 'page') {
      // 卡片图片相对链接为 <arm>/shots/...：按同结构复制（平台物料截图由 report 子命令在 report-<form>/ 内自管）
      for (const arm of ARMS) {
        const shots = path.join(roundDir, q.qName, 'report', arm, 'shots');
        if (fs.existsSync(shots)) {
          const target = q.pageEvidence ? path.join(publishDir, q.qName, arm, 'shots') : path.join(publishDir, arm, 'shots');
          fs.cpSync(shots, target, { recursive: true });
        }
      }
    }
  }

  round.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(roundDir, 'round.json'), JSON.stringify(round, null, 2) + '\n');

  // ⑥ hybrid 复核与结算（单臂评测支持）：轮次落盘后对 hybrid 题执行 agent 复核（2 次独立会话/臂）
  //    → 题包 finalize 结算（判据不动）。失败如实公告并记 notes，不阻塞核心集产物（finalize 按缺失→pending）。
  const reviewNotes = [];
  if (!dryRun) {
    for (const q of round.questions) {
      if (q.pageEvidence !== 'hybrid-v1') continue;
      const packDir = packs[q.qName].dir;
      const reviewOutDir = path.join(roundDir, q.qName, 'review');
      if (fs.existsSync(path.join(reviewOutDir, 'review-result.json'))) {
        reviewNotes.push(`${q.qName}：复核已结算（幂等跳过）`);
        continue;
      }
      process.stderr.write(`[复核] ${q.qName}：agent 复核开始（${ARMS.length} 臂 × 2 次独立会话，每会话上限 ${reviewRunner.REVIEW_TIMEOUT_MIN} 分钟）…\n`);
      progress.emit('review-start', { q: q.qName, detail: { arms: ARMS, passes: 2 } });
      for (const arm of ARMS) {
        const r = await reviewRunner.runArmReview({ qName: q.qName, arm, packDir, roundDir, model: flags.model });
        const tag = `${q.qName}/${arm}`;
        if (r.status === 'ok') reviewNotes.push(`${tag}：agent 复核完成（2 次独立会话，身份 agent 标注）`);
        else if (r.status === 'skipped') reviewNotes.push(`${tag}：复核产物已存在（${r.reason}）`);
        else {
          reviewNotes.push(`${tag}：复核失败——${r.reason}（finalize 按缺失处理→pending）`);
          process.stderr.write(`[复核] ${tag} 失败：${r.reason}\n`);
        }
      }
      try {
        const { finalize } = require(path.join(packDir, 'acceptance', 'finalize.js'));
        const fr = finalize(roundDir, reviewOutDir, { inRoundOutput: true });
        reviewNotes.push(`${q.qName}：finalize 结算 status=${fr.status}（comparison=${fr.comparison && fr.comparison.status}）`);
        process.stderr.write(`[复核] ${q.qName}：finalize 结算 ${fr.status}（${path.join(reviewOutDir, 'review-summary.md')}）\n`);
        progress.emit('review-end', { q: q.qName, detail: { status: fr.status, comparison: fr.comparison && fr.comparison.status } });
      } catch (e) {
        reviewNotes.push(`${q.qName}：finalize 结算失败——${String((e && e.message) || e).split('\n')[0]}`);
        process.stderr.write(`[复核] ${q.qName}：finalize 结算失败：${(e && e.message) || e}\n`);
      }
    }
  }
  // 产物位置一屏说清（可发现性：全部在 .ddo/eval/ 下，不进源码树）
  const summaryPath = path.join(publishDir, 'summary.md');
  process.stderr.write(renderRoundEnd({ questions: round.questions, summaryPath }) + '\n'); // 轮末清单（G1）
  process.stderr.write([
    '轮次完成。产物位置（均在 .ddo/eval/ 下，不进源码树）：',
    ...(fs.existsSync(summaryPath) ? [`  汇总页    ${summaryPath}`] : ['  汇总页    （本轮 reports 未含 summary）']),
    ...round.questions.map((q) => `  卡片      ${path.join(publishDir, `card-${q.qName}.md`)}`),
    `  每题详情  ${roundDir}/<题名>/{report,metrics}`,
    `  进度事件  ${path.join(roundDir, 'progress.jsonl')}`,
    `  沙箱根    ${roundDir}`,
    `（沙箱为工作区大目录；显式清理：cli.js clean --run ${roundId}，同时删除 runs/ 与 reports/ 下该轮次）`,
  ].join('\n') + '\n');
  progress.emit('round-end', {
    detail: {
      questions: round.questions.map((q) => ({ q: q.qName, delta: q.resultDelta === undefined ? null : q.resultDelta })),
      elapsedMin: Number(((Date.now() - startedAt.getTime()) / 60000).toFixed(1)),
    },
  });
  outJson({
    roundId, dryRun, arms: ARMS, model: modelLabel, tasks: round.tasks,
    questions: round.questions.map((q) => ({ q: q.qName, delta: q.resultDelta, reportDir: q.reportDir })),
    publishDir, summaryPath, runsDir: roundDir,
    ...(reviewNotes.length ? { review: reviewNotes } : {}),
  });
}

function cleanCmd(flags) {
  if (!flags.run) usageError('clean: 缺少 --run <轮次Id>');
  outJson(sandboxLib.cleanRound(RUNS_ROOT, flags.run, PUBLISH_ROOT));
}

/** report 子命令（issue #94 DEC-3：平台物料唯一渲染入口，确定性内核）。
 *  输入口径见 eval/bench/docs/report-contract.md：round.json + 逐题 metrics + qpack + shots；
 *  与 ddo run 的 runDir 解耦（eval-result.json 仅为任务侧定位/核对输入，此处不依赖）。
 *  幂等：同一轮次数据重跑产物一致；覆写 report-<form>/ 内同名文件，不触碰其他既有文件。 */
async function reportCmd(flags) {
  if (!flags.form) usageError(`report: 缺少 --form <${forms.FORMS.join('|')}>`);
  if (!flags.round) usageError('report: 缺少 --round <轮次Id>');
  if (!forms.FORMS.includes(flags.form)) usageError(`report: 未注册形式 ${flags.form}（注册表: ${forms.FORMS.join(' | ')}）`);
  const roundDir = path.join(RUNS_ROOT, flags.round);
  const roundJsonPath = path.join(roundDir, 'round.json');
  if (!fs.existsSync(roundJsonPath)) fail(`轮次不存在: ${roundJsonPath}`);
  const round = JSON.parse(fs.readFileSync(roundJsonPath, 'utf8'));
  const arms = Array.isArray(round.arms) && round.arms.length ? round.arms : ['baseline', 'ddo']; // 缺省双臂（旧轮次兼容）
  const singleArm = !arms.includes('ddo');
  const hybrid = (round.questions || []).filter((q) => q.pageEvidence === 'hybrid-v1');
  if (hybrid.length && !(singleArm && ['draft', 'wechat'].includes(flags.form))) {
    const names = hybrid.map((q) => q.qName).join(', ');
    if (singleArm) {
      fail(`本轮含混合取证题（${names}），单臂轮次目前仅支持 draft/wechat 渲染（--form ${flags.form} 不在支持列）。`);
    }
    fail(`本轮含混合取证题（${names}），现有平台模板不支持。先使用各题 acceptance/finalize.js <roundDir> <新输出目录> 取得待核验或结算摘要；不得作为旧格式静默漏题。`);
  }
  const publishDir = path.join(PUBLISH_ROOT, flags.round);
  fs.mkdirSync(publishDir, { recursive: true });
  // F2 前置（issue #101 VA-01）：同轮次审阅底稿必须已生成；对齐稿合法性由 ensureBrief/readBrief 把关，
  // 人工确认由工作流门链（report-align → report-draft → report-wechat）保证，此处校验产物存在性。
  if (flags.form === 'wechat') {
    const draftMd = path.join('report-draft', `draft-${flags.round}.md`);
    if (!fs.existsSync(path.join(publishDir, draftMd))) {
      fail(`F2 前置缺失：审阅底稿 ${draftMd} 不存在——先执行 report --form draft --round ${flags.round}（不渲染任何 F2 物料）`);
    }
  }
  const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
  const fmtRate = (o) => (o && o.ok ? `${o.pass}/${o.total}` : '失败');
  const roundCtx = {
    roundId: flags.round,
    modelLabel: round.model || round.resolvedModel || '本地缺省模型',
    taskCount: (round.tasks || []).length,
    dryRun: !!round.dryRun,
    arms,
  };

  // 对齐稿（#100 跟进）：缺省生成默认稿并提示审阅；不阻塞确定性渲染
  let brief; const briefNotes = [];
  try {
    const r = briefLib.ensureBrief(roundDir, { ...roundCtx, pageQCount: (round.questions || []).filter((x) => x.form === 'page').length });
    brief = r.brief;
    if (r.created) briefNotes.push('已生成默认对齐稿 report-brief.json（主体=模型能力，工作流=方法）；如需调整请编辑该文件后重跑（对齐流程：cli.js brief --round <rid>）');
  } catch (e) { fail(`report-brief.json 非法: ${e.message}`); }

  const pageQs = [];
  for (const q of round.questions || []) {
    if (q.form !== 'page') continue;
    const qDir = path.join(roundDir, q.qName);
    let result = {};
    try { result = readJson(path.join(qDir, 'metrics', 'result.json')); } catch { /* 如实标注：失败 */ }
    let tokenShort = ''; let tokenB = ''; let tokenD = ''; let tokenRatio = '';
    let tokenFull = null;
    try {
      const tk = readJson(path.join(qDir, 'metrics', 'token.json'));
      const g = (key) => (tk.groups || []).find((x) => x.key === key) || {};
      const pick = (x) => ({ calls: x.calls, input: x.input_tokens, output: x.output_tokens, total: x.total_tokens, cache: x.cache_fields && x.cache_fields.total });
      const gb = g('baseline'); const gd = singleArm ? {} : g('ddo');
      const bt = gb.total_tokens || 0; const dt = gd.total_tokens || 0;
      tokenShort = singleArm ? `${fmtK(bt)}` : `${fmtK(bt)} → ${fmtK(dt)}`;
      tokenB = fmtK(bt); tokenD = singleArm ? '' : fmtK(dt);
      if (!singleArm && bt > 0) tokenRatio = `×${(dt / bt).toFixed(1)}`;
      tokenFull = { b: pick(gb), ...(singleArm ? {} : { d: pick(gd) }) };
    } catch { tokenShort = ''; }
    let processRows = [];
    try { processRows = processRowsOf(readJson(path.join(qDir, 'metrics', 'process.json')), { singleArm }); } catch { /* 如实标注 */ }
    const checks = {
      baseline: (result.raw && result.raw.baseline && result.raw.baseline.checks) || [],
      ...(singleArm ? {} : { ddo: (result.raw && result.raw.ddo && result.raw.ddo.checks) || [] }),
    };
    const qpack = sandboxLib.readQpack(sandboxLib.resolvePack(q.qName));

    // hybrid 复核数据投影（单臂专用通路）：review-result 缺失时如实标「复核未结算」，不虚构读数
    let hybridCtx = null;
    if (q.pageEvidence === 'hybrid-v1') {
      let rr = null;
      try { rr = readJson(path.join(qDir, 'review', 'review-result.json')); } catch { /* 未结算 */ }
      const armRv = rr && rr.arms && rr.arms.baseline;
      const reviewerItem = armRv && (armRv.items || []).find((it) => it.manual && it.manual.reviewer);
      hybridCtx = {
        reviewStatus: rr ? rr.status : 'not-reviewed',
        reviewScore: armRv && armRv.score ? armRv.score : null,
        reviewCounts: armRv && armRv.counts ? armRv.counts : null,
        comparison: rr && rr.comparison ? rr.comparison.status : null,
        reviewer: reviewerItem ? reviewerItem.manual.reviewer : null,
      };
    }

    pageQs.push({
      qName: q.qName, title: qpack.title, form: 'page', track: q.track || q.trackHint, // 兼容旧轮次 trackHint
      singleArm,
      baselineRate: fmtRate(result.baseline), ddoRate: singleArm ? '' : fmtRate(result.ddo),
      baselineOk: !!(result.baseline && result.baseline.ok), ddoOk: singleArm ? false : !!(result.ddo && result.ddo.ok),
      delta: (result.delta && result.delta.结果层) || '',
      fps: { baseline: result.baseline && result.baseline.fps, ...(singleArm ? {} : { ddo: result.ddo && result.ddo.fps }) },
      checks, subtotals: subtotalsOf(checks, { singleArm }), processRows, tokenFull,
      tokenShort, tokenB, tokenD, tokenRatio,
      ...(hybridCtx ? { hybrid: hybridCtx, pageEvidence: q.pageEvidence } : {}),
      armPage: {
        baseline: (result.raw && result.raw.baseline && result.raw.baseline.page) || path.join(qDir, 'baseline', 'index.html'),
        ...(singleArm ? {} : { ddo: (result.raw && result.raw.ddo && result.raw.ddo.page) || path.join(qDir, 'ddo', 'index.html') }),
      },
      armShotsDirs: {
        baseline: path.join(qDir, 'report', 'baseline', 'shots'),
        ...(singleArm ? {} : { ddo: path.join(qDir, 'report', 'ddo', 'shots') }),
      },
    });
  }

  // 交付 GIF（展示素材；按轮次臂表；失败降级回退 PNG，不阻塞）
  const gifNotes = [];
  if (['wechat', 'xiaohongshu'].includes(flags.form)) {
    for (const q of pageQs) {
      for (const arm of arms) {
        const r = await recordArmGif({
          htmlPath: q.armPage[arm],
          outGif: path.join(q.armShotsDirs[arm], 'demo.gif'),
        });
        if (r.skipped && r.reason !== 'cache') gifNotes.push(`demo.gif(${q.qName}/${arm}) 跳过：${r.reason}（回退静态帧）`);
      }
    }
  }

  const result = await forms.renderForm({ form: flags.form, round: roundCtx, brief, pageQs, publishDir });
  const missing = result.outputs.filter((o) => !fs.existsSync(path.join(publishDir, o)));
  if (missing.length) fail(`渲染器声称的产物不存在: ${missing.join(', ')}（不虚构 outputs）`);
  outJson({
    form: flags.form, round_id: flags.round, publish_dir: publishDir,
    outputs: result.outputs, skipped: result.skipped, notes: [...briefNotes, ...gifNotes, ...result.notes],
  });
  process.stderr.write(`[report] ${flags.form} 物料完成：${result.outputs.length} 个产物（${path.join(publishDir, `report-${flags.form}`)}）${result.skipped ? '；主产物 PNG 全部跳过（原因见 notes）' : ''}\n`);
}

/** brief 子命令：报告对齐（#100 跟进）——生成/查看 report-brief.json，供确认门呈现与人工修改。 */
async function briefCmd(flags) {
  if (!flags.round) usageError('brief: 缺少 --round <轮次Id>');
  const roundDir = path.join(RUNS_ROOT, flags.round);
  const roundJsonPath = path.join(roundDir, 'round.json');
  if (!fs.existsSync(roundJsonPath)) fail(`轮次不存在: ${roundJsonPath}`);
  const round = JSON.parse(fs.readFileSync(roundJsonPath, 'utf8'));
  const roundCtx = {
    roundId: flags.round,
    modelLabel: round.model || round.resolvedModel || '本地缺省模型',
    taskCount: (round.tasks || []).length,
    arms: Array.isArray(round.arms) && round.arms.length ? round.arms : ['baseline', 'ddo'],
  };
  let ensured;
  try {
    ensured = briefLib.ensureBrief(roundDir, { ...roundCtx, pageQCount: (round.questions || []).filter((x) => x.form === 'page').length });
  } catch (e) { fail(`report-brief.json 非法: ${e.message}`); }
  process.stdout.write(`${briefLib.renderBriefText(ensured.brief, { created: ensured.created })}\n`);
  process.stdout.write(`文件：${path.join(roundDir, 'report-brief.json')}\n`);
}

/** review 子命令：hybrid 复核兜底重入。幂等：复核产物已存在的臂跳过会话；已结算轮次整体跳过。 */
async function reviewCmd(flags) {
  if (!flags.round) usageError('review: 缺少 --round <轮次Id>');
  const roundDir = path.join(RUNS_ROOT, flags.round);
  const roundJsonPath = path.join(roundDir, 'round.json');
  if (!fs.existsSync(roundJsonPath)) fail(`轮次不存在: ${roundJsonPath}`);
  const round = JSON.parse(fs.readFileSync(roundJsonPath, 'utf8'));
  const arms = Array.isArray(round.arms) && round.arms.length ? round.arms : ['baseline', 'ddo'];
  const hybridQs = (round.questions || []).filter((q) => q.pageEvidence === 'hybrid-v1');
  if (!hybridQs.length) fail(`本轮无 hybrid-v1 题，无需复核（${flags.round}）`);
  if (round.dryRun) fail('dry-run 轮次不执行 agent 复核（fixture 状态由 finalize 直接可得）');
  const notes = [];
  for (const q of hybridQs) {
    const packDir = sandboxLib.resolvePack(q.qName);
    const reviewOutDir = path.join(roundDir, q.qName, 'review');
    if (fs.existsSync(path.join(reviewOutDir, 'review-result.json'))) {
      notes.push(`${q.qName}：复核已结算（幂等跳过；如需重结算请删除 ${reviewOutDir} 后重跑）`);
      continue;
    }
    process.stderr.write(`[复核] ${q.qName}：重入 agent 复核（臂 ${arms.join(',')} × 2 次独立会话）…\n`);
    for (const arm of arms) {
      const r = await reviewRunner.runArmReview({ qName: q.qName, arm, packDir, roundDir, model: round.model || undefined });
      notes.push(`${q.qName}/${arm}：${r.status}${r.reason ? `（${r.reason}）` : ''}`);
    }
    const { finalize } = require(path.join(packDir, 'acceptance', 'finalize.js'));
    const fr = finalize(roundDir, reviewOutDir, { inRoundOutput: true });
    notes.push(`${q.qName}：finalize 结算 status=${fr.status}（comparison=${fr.comparison && fr.comparison.status}）`);
  }
  outJson({ form: 'review', round_id: flags.round, notes });
  process.stderr.write(`[review] 复核重入完成：${roundDir}\n`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = parseArgs(rest);
  if (cmd === 'run') return runCmd(flags);
  if (cmd === 'brief') return briefCmd(flags);
  if (cmd === 'report') return reportCmd(flags);
  if (cmd === 'review') return reviewCmd(flags);
  if (cmd === 'clean') return cleanCmd(flags);
  usageError(`未知子命令: ${cmd || '(空)'}（run | brief | report | review | clean）`);
}

main().catch((e) => fail(String((e && e.message) || e)));
