'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');
const manifest = require('./evidence.json');
const sample = require('./case.json');

const qName = 'q_threejs-instruction-factory';
const states = ['pass', 'fail', 'not-observed'];
const axes = ['composition', 'space', 'material', 'detail'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const text = x => typeof x === 'string' && x.trim().length > 0;
const requireThat = (condition, message) => { if (!condition) throw Error(message); };
const json = bytes => JSON.parse(String(bytes));
const within = (root, target) => {
  const rel = path.relative(root, target);
  return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
};

function read(root, name, optional = false) {
  requireThat(typeof name === 'string' && name.split('/').every(s => s && !s.startsWith('.') && !/[:\\\x00-\x1f]/.test(s)), `Invalid relative evidence path: ${name}`);
  const file = path.resolve(root, name);
  requireThat(within(root, file), `Evidence path escaped: ${name}`);
  try {
    const real = fs.realpathSync(file);
    requireThat(within(root, real) && !path.relative(file, real) && fs.statSync(real).isFile(), `Evidence must be a local regular file: ${name}`);
    return fs.readFileSync(real);
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
}

function verifyBytes(root, ref) {
  requireThat(ref && /^[a-f0-9]{64}$/.test(ref.sha256), 'Invalid evidence digest');
  const bytes = read(root, ref.file);
  requireThat(hash(bytes) === ref.sha256, `Evidence digest mismatch: ${ref.file}`);
  return bytes;
}

function keyed(items, allowed, label) {
  requireThat(Array.isArray(items), `Invalid ${label}`);
  const map = new Map();
  for (const item of items) {
    requireThat(item && allowed.includes(item.id) && !map.has(item.id), `Unknown or duplicate ${label} ID: ${item?.id}`);
    map.set(item.id, item);
  }
  return map;
}

function finalizeArm(root, round, question, arm) {
  const prefix = `${qName}/report/${arm}`;
  const identity = { roundId: round.roundId, qName, arm };
  const bytes = read(root, `${prefix}/probe.json`, true);
  const manualBytes = read(root, `${prefix}/manual-review.json`, true);
  const visualBytes = read(root, `${prefix}/visual-review.json`, true);
  const probeSha256 = bytes && hash(bytes);
  const candidateRoot = path.join(root, qName, arm);
  const reportRoot = path.join(root, prefix);
  const machine = new Map(), shots = new Map(), reviews = new Map();
  let trace = [], environment = null, visual = { status: 'no-reviewable-frame' };
  const raw = read(root, `${qName}/metrics/result.json`, true);
  const rawArm = raw && json(raw).raw?.[arm];
  let capture = rawArm?.status || 'not-observed';
  if (bytes) {
    const probe = json(bytes), h = probe.hybrid;
    requireThat(h?.version === 1 && h.caseId === sample.caseId && equal(h.provenance, identity), `Probe provenance mismatch: ${arm}`);
    requireThat(['captured','capture-interrupted','environment-error'].includes(h.status) && Array.isArray(h.files), `Invalid probe status: ${arm}`);
    requireThat(!rawArm || (rawArm.hybrid && equal(probe, rawArm)), `Probe no longer matches raw result: ${arm}`);
    requireThat(h.trace?.file === 'observations.jsonl', 'Unexpected trace path');
    trace = String(verifyBytes(reportRoot, h.trace)).split('\n').filter(Boolean).map(JSON.parse);
    requireThat(trace.every((r, i) => r.step === i + 1), `Invalid trace order: ${arm}`);
    const capturedFiles = new Set();
    for (const ref of h.files) {
      verifyBytes(candidateRoot, ref);
      requireThat(!capturedFiles.has(ref.file), `Duplicate candidate file: ${ref.file}`);
      capturedFiles.add(ref.file);
    }
    capture = h.status;
    environment = h.environment;
    if (capture !== 'environment-error') {
      requireThat(capturedFiles.has('index.html') && environment?.threeSha256 === sample.three.sha256 && environment.playwright === '1.65.1' && text(environment.chromium) && environment.dpr === 1 && equal(environment.desktop, { width: 1440, height: 900 }) && equal(environment.narrow, { width: 375, height: 812 }), `Invalid environment fingerprint: ${arm}`);
    }
    for (const [id, shot] of keyed(h.shots, Object.keys(manifest.slots), 'shot')) {
      requireThat(shot.file === `shots/${id}.png` && equal(shot.viewport, id === 'narrow' ? environment?.narrow : environment?.desktop) && trace.some(r => r.shot === id && r.after?.view === shot.view), `Shot mismatch: ${id}`);
      const png = verifyBytes(reportRoot, shot);
      requireThat(png.length >= 24 && png.subarray(0,8).toString('hex') === '89504e470d0a1a0a' && png.readUInt32BE(16) === shot.viewport.width && png.readUInt32BE(20) === shot.viewport.height, `Invalid PNG dimensions: ${id}`);
      shots.set(id, shot);
    }
    const checks = keyed(h.checks, manifest.checks.map(x => x.id), 'probe check');
    requireThat(checks.size === manifest.checks.length, 'Incomplete probe check contract');
    for (const item of manifest.checks) {
      const record = checks.get(item.id).machine;
      requireThat(item.machine ? states.includes(record?.state) : record === null, `Invalid machine state: ${item.id}`);
      if (!item.machine) continue;
      if (record.state !== 'not-observed') {
        requireThat(capture !== 'environment-error' && Array.isArray(record.steps) && record.steps.length && record.steps.every(n => Number.isInteger(n) && trace[n-1]?.step === n), `Missing trace anchors: ${item.id}`);
      }
      machine.set(item.id, record);
    }
  }

  function reviewHeader(doc) {
    requireThat(probeSha256 && doc?.version === 1 && doc.caseId === sample.caseId && doc.probeSha256 === probeSha256 && Object.entries(identity).every(([k,v]) => doc[k] === v), `Review provenance mismatch: ${arm}`);
  }

  if (manualBytes) {
    const doc = json(manualBytes);
    reviewHeader(doc);
    requireThat(text(doc.reviewer), 'Missing reviewer');
    for (const [id, item] of keyed(doc.items, manifest.checks.filter(x => x.manual).map(x => x.id), 'manual check')) {
      const spec = manifest.checks.find(x => x.id === id);
      requireThat(states.includes(item.state) && text(item.reason) && Array.isArray(item.evidence), `Invalid manual decision: ${id}`);
      const seen = new Set();
      let hasSource = false;
      for (const ref of item.evidence) {
        if (ref?.kind === 'shot') {
          requireThat(spec.slots.includes(ref.id) && shots.get(ref.id)?.sha256 === ref.sha256 && shots.has(ref.id), `Invalid shot reference: ${id}`);
          seen.add(ref.id);
        } else if (ref?.kind === 'source') {
          requireThat(/\.(?:html?|[cm]?js|css|tsx?)$/i.test(ref.file || ''), `Invalid candidate source: ${id}`);
          const lines = String(verifyBytes(candidateRoot, ref)).split(/\r?\n/).length;
          requireThat(Number.isInteger(ref.line) && ref.line >= 1 && ref.line <= lines, `Invalid source line: ${id}`);
          hasSource = true;
        } else throw Error(`Invalid evidence reference: ${id}`);
      }
      if (item.state !== 'not-observed') {
        requireThat(capture !== 'environment-error' && item.evidence.length && spec.slots.every(slot => seen.has(slot)) && (id !== 'M14' || hasSource), `Incomplete manual evidence: ${id}`);
      }
      reviews.set(id, { ...item, reviewer: doc.reviewer });
    }
  }

  const initial = shots.get('initial');
  if (initial) visual = { status: 'pending', initialSha256: initial.sha256 };
  if (visualBytes) {
    requireThat(!round.dryRun && initial, 'Fixture or missing frame cannot receive visual review');
    const doc = json(visualBytes);
    reviewHeader(doc);
    const rows = doc.reviews;
    requireThat(/^[A-Za-z0-9_-]{6,64}$/.test(doc.anonymousId || '') && !/baseline|ddo|factory/i.test(doc.anonymousId) && doc.initialSha256 === initial.sha256 && Array.isArray(rows) && rows.length >= 2 && text(doc.disagreement), 'Incomplete independent visual review');
    const reviewers = new Set();
    for (const row of rows) {
      requireThat(text(row?.reviewer) && !reviewers.has(row.reviewer) && Object.keys(row.axes || {}).length === axes.length && axes.every(key => Number.isInteger(row.axes[key]?.score) && row.axes[key].score >= 0 && row.axes[key].score <= 3 && text(row.axes[key].reason)), 'Invalid visual review row');
      reviewers.add(row.reviewer);
    }
    visual = { status: 'reviewed', anonymousId: doc.anonymousId, initialSha256: initial.sha256, reviews: rows, disagreement: doc.disagreement };
  }

  const items = manifest.checks.map(spec => {
    const auto = spec.machine ? machine.get(spec.id) || { state: 'not-observed', actual: 'No matching probe' } : null;
    const manual = spec.manual ? reviews.get(spec.id) || { state: 'not-observed', reason: 'No matching review' } : null;
    const components = [auto, manual].filter(Boolean).map(x => x.state);
    const state = components.includes('not-observed') ? 'not-observed' : components.includes('fail') ? 'fail' : 'pass';
    return { id: spec.id, prompt: spec.prompt, machine: auto, manual, state };
  });
  const counts = Object.fromEntries(states.map(state => [state, items.filter(x => x.state === state).length]));
  const delivery = question.arms?.[arm]?.status || 'not-observed';
  return { probeSha256, capture, delivery, environment, items, shots: [...shots.values()],
    ...(round.dryRun ? { status: 'fixture', visual: { status: 'fixture-excluded' } } : {
      status: counts['not-observed'] ? 'pending' : 'complete', counts, visual,
      ...(counts['not-observed'] === 0 ? { score: `${counts.pass}/${items.length}` } : {}),
    }),
  };
}

function finalize(roundDir, outputDir, opts = {}) {
  const root = fs.realpathSync(roundDir);
  const round = json(read(root, 'round.json'));
  requireThat(text(round.roundId) && path.basename(root) === round.roundId && typeof round.dryRun === 'boolean' && round.finishedAt && Array.isArray(round.tasks) && round.tasks.includes(qName), 'Not a finished instruction-factory round');
  const questions = (round.questions || []).filter(q => q.qName === qName);
  requireThat(questions.length === 1 && questions[0].form === 'page' && questions[0].pageEvidence === 'hybrid-v1', 'Round question contract mismatch');
  const q = questions[0];
  // 臂表派生（单臂评测支持）：round.arms 缺省 = 双臂（旧轮次兼容）；仅放行 baseline 子集
  const armKeys = Array.isArray(round.arms) && round.arms.length ? round.arms : ['baseline', 'ddo'];
  requireThat(armKeys.includes('baseline') && (armKeys.length === 1 || armKeys.includes('ddo')), 'Unsupported arms contract');
  const singleArm = !armKeys.includes('ddo');
  const arms = Object.fromEntries(armKeys.map(arm => [arm, finalizeArm(root, round, q, arm)]));
  if (!singleArm) {
    requireThat(!arms.baseline.visual.anonymousId || arms.baseline.visual.anonymousId !== arms.ddo.visual.anonymousId, 'Anonymous frame IDs must be distinct');
  }
  const reasons = [];
  if (round.dryRun) reasons.push('fixture');
  if (Object.values(arms).some(x => x.delivery !== 'completed' || x.capture !== 'captured')) reasons.push('delivery-or-capture-incomplete');
  if (!singleArm) {
    if (!arms.baseline.environment || !equal(arms.baseline.environment, arms.ddo.environment)) reasons.push('environment-mismatch-or-unverified');
    const bModel = q.arms?.baseline?.resolvedModel, dModel = q.arms?.ddo?.resolvedModel;
    if (round.modelMismatch || !text(bModel) || bModel !== dModel) reasons.push('actual-model-mismatch-or-unverified');
    if (!round.profile?.dimensions?.symmetry || !q.symmetry?.结论?.startsWith('一致（')) reasons.push('clarification-asymmetry-or-unverified');
  }
  if (Object.values(arms).some(x => !x.score)) reasons.push('full-evidence-incomplete');
  const status = round.dryRun ? 'fixture' : Object.values(arms).every(x => x.score) ? 'complete' : 'pending';
  const result = { version:1, roundId:round.roundId, qName, caseId:sample.caseId, status, arms,
    singleArm,
    comparison: singleArm
      ? { status: 'single-arm-observation', reasons, causalGain: 'not-established' }
      : { status: reasons.length ? 'not-comparable' : 'single-observation', reasons, causalGain: 'not-established',
        ...(!reasons.length ? { observedDifference: arms.ddo.counts.pass - arms.baseline.counts.pass } : {}),
      },
  };
  const target = path.resolve(outputDir);
  const parent = fs.realpathSync(path.dirname(target));
  const resolved = path.join(parent, path.basename(target));
  if (opts.inRoundOutput) {
    // 编排器内聚调用（单臂评测支持）：结算落轮次内 <q>/review/（父目录须已存在，wx 幂等）
    requireThat(within(root, resolved), 'In-round review output must stay inside the raw round');
  } else {
    requireThat(!within(root, resolved) && !!path.relative(root, resolved), 'Review output must be outside the raw round');
  }
  fs.mkdirSync(resolved);
  fs.writeFileSync(path.join(resolved, 'review-result.json'), JSON.stringify(result,null,2)+'\n', { flag: 'wx' });
  const lines = ['# 指令工厂｜复核摘要', '', `- 轮次：${round.roundId}`, `- 状态：${status === 'fixture' ? '验证桩，不是正式模型成绩' : status}`, '', '| 臂 | 交付 / 取证 | 规格 | 静帧 |', '|---|---|---|---|'];
  for (const [arm,x] of Object.entries(arms)) lines.push(`| ${arm} | ${x.delivery} / ${x.capture} | ${x.score || (x.counts ? `通过 ${x.counts.pass} · 失败 ${x.counts.fail} · 未取证 ${x.counts['not-observed']}` : '验证桩，不计分')} | ${x.visual.status} |`);
  lines.push('', `比较边界：${reasons.length ? reasons.join('、') : '仅为本轮单次观察'}。任何单轮结果均不证明因果增益。`, '');
  fs.writeFileSync(path.join(resolved, 'review-summary.md'), lines.join('\n'), { flag: 'wx' });
  return result;
}

if (require.main === module) {
  try {
    requireThat(process.argv.length === 4, 'Usage: node finalize.js <roundDir> <newOutputDir>');
    const result = finalize(process.argv[2], process.argv[3]);
    process.stdout.write(`${result.roundId}: ${result.status}\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
module.exports = { finalize };
