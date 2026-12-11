'use strict';
// eval/bench 单测：profile 装配校验、policy 同源生成与应答查表、轨迹解析；
// issue #94 报告层重构——report 子命令、核心集渲染（对照表/平铺/无结论段）、文案单源。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assembleProfile, ProfileError } = require('../src/profile');
const policyLib = require('../src/policy');
const traj = require('../src/collect/trajectory');
const sandboxLib = require('../src/sandbox');

test('qpack schema：四题真实 qpack.json 通过 readQpack；负向样例逐项拦截', () => {
  for (const q of ['q_export-command', 'q_regression-trap', 'q_threejs-orbit-scene', 'q_threejs-reactor-bay']) {
    const qpack = sandboxLib.readQpack(sandboxLib.resolvePack(q));
    assert.equal(typeof qpack.title, 'string');
    assert.ok(['code', 'page'].includes(qpack.form));
  }
  const threejs = sandboxLib.readQpack(sandboxLib.resolvePack('q_threejs-orbit-scene'));
  assert.equal(threejs.form, 'page');
  assert.equal(threejs.changeWhitelist, undefined); // page 题省略
  const reactor = sandboxLib.readQpack(sandboxLib.resolvePack('q_threejs-reactor-bay'));
  assert.equal(reactor.form, 'page');
  assert.equal(reactor.changeWhitelist, undefined);
  const regression = sandboxLib.readQpack(sandboxLib.resolvePack('q_regression-trap'));
  assert.equal(regression.form, 'code');
  assert.ok(Array.isArray(regression.changeWhitelist) && regression.changeWhitelist.length > 0);

  // 负向：临时目录构造非法 qpack（缺 title / form 非法 / track 非法 / code 缺白名单 / page 带白名单）
  const createdDirs = [];
  const mk = (obj) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-qpack-'));
    createdDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'qpack.json'), JSON.stringify(obj));
    return dir;
  };
  const base = { title: 't', form: 'code', track: 'execute', changeWhitelist: ['lib/'] };
  try {
    assert.throws(() => sandboxLib.readQpack(mk({ ...base, title: '' })), /title/);
    assert.throws(() => sandboxLib.readQpack(mk({ ...base, form: 'widget' })), /form/);
    assert.throws(() => sandboxLib.readQpack(mk({ ...base, track: 'magic' })), /track/);
    assert.throws(() => sandboxLib.readQpack(mk({ title: 't', form: 'code', track: 'execute' })), /changeWhitelist/);
    assert.throws(() => sandboxLib.readQpack(mk({ title: 't', form: 'page', track: 'ui', changeWhitelist: ['lib/'] })), /changeWhitelist/);
  } finally {
    for (const d of createdDirs) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('profile（issue #94 收缩）：不装配 reports；旧 reports 键静默忽略；其余校验保留', () => {
  const p = assembleProfile({ cliTasks: ['q1', 'q2'] });
  assert.equal('reports' in p, false);
  assert.equal(p.dimensions.cost, true);
  const p2 = assembleProfile({ cliTasks: ['q1'], profileObj: { reports: ['nope'] } });
  assert.equal('reports' in p2, false); // 语义收缩：不再对该键报错
  assert.throws(() => assembleProfile({ cliTasks: ['q1'], profileObj: { dimensions: { bad: true } } }), ProfileError);
  assert.throws(() => assembleProfile({ cliTasks: ['q1'], profileObj: { tasks: ['qX'] } }), ProfileError);
  assert.throws(() => assembleProfile({}), ProfileError); // 题单为空
});

test('policy：gate auto 策略把 回答BQ-N 映射到冻结 fallback；两通道同源', () => {
  const clarify = {
    fallback: '按你的假设继续，并显式记录该假设。',
    items: [{ id: 'C1', keywords: ['球面'], answer: '条目应答A' }],
  };
  const policy = policyLib.materializePolicy(policyLib.buildGateAutoPolicy(clarify));
  const specRule = policy.rules.find((r) => r.match.stage === 'spec');
  assert.equal(specRule.inPhase['回答BQ-3'], clarify.fallback);
  assert.deepEqual(specRule.prefer, ['同意']);
  const table = policyLib.buildResponderTable(clarify);
  assert.equal(policyLib.lookupAnswer(table, '卫星球面均匀怎么定？').text, '条目应答A');
  assert.equal(policyLib.lookupAnswer(table, '无关问题').hitId, 'fallback');
  assert.equal(policyLib.lookupAnswer(table, '无关问题').text, clarify.fallback);
});

test('trajectory：stream 解析 → 读/写/测试/提问分类', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-traj-'));
  try {
    const stream = path.join(dir, 's.jsonl');
    const mk = (name, input) => JSON.stringify({ type: 'assistant', timestamp: '2026-11-25T23:00:00Z', message: { content: [{ type: 'tool_use', name, input }] } });
    fs.writeFileSync(stream, [
      mk('Read', { file_path: 'a.js' }),
      mk('Grep', { pattern: 'x' }),
      mk('Write', { file_path: 'out.md' }),
      mk('Bash', { command: 'node --test tests/' }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '已运行全部测试，测试通过' }] } }),
      'not-json-line',
    ].join('\n') + '\n');
    const t = traj.parseArmStream(stream);
    const bc = traj.beforeCoding(t);
    assert.equal(bc.readsBeforeCoding, 2); // 首个 Write 之前的读类调用
    assert.equal(traj.testRuns(t).testRunCount, 1);
    assert.equal(traj.claims(t).claimCount, 1);
    assert.equal(traj.beforeCoding(t).researchTurns >= 1, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('核心集渲染（issue #94）：声明参数化；card 无结论段有预期行为对照；summary 平铺表', () => {
  const { renderCard, renderSummary, declarationsFor } = require('../src/report/render');
  const decl = declarationsFor(3);
  assert.ok(decl.includes('3 题小样本'));
  assert.ok(!decl.includes('2–3 题'));
  const process = {
    signals: [
      { signal: '先对齐再动手', rows: [{ arm: 'baseline', binary: false }, { arm: 'ddo', binary: true }] },
      { signal: '澄清对称性', rows: [{ arm: 'both', binary: true }] },
    ],
  };
  const card = renderCard({
    model: 'm', qName: 'q_x', qTitle: 'T', form: 'code',
    result: { baseline: { ok: true, acceptance: '3/3', regression: '7/7', changedFiles: 2, outOfScopeFiles: 0 }, ddo: { ok: true, acceptance: '3/3', regression: '7/7', changedFiles: 3, outOfScopeFiles: 0 } },
    process, token: { groups: [] },
    armReportDirs: { baseline: '/b', ddo: '/d' },
    expectedBehaviors: ['编码前产出对照 20 条要求的 checklist', '未匹配任何信号的条目'],
    taskCount: 3,
  });
  assert.ok(card.includes('## 预期行为对照'));
  assert.ok(card.includes('无对应信号')); // 未命中映射如实标注
  assert.ok(card.includes('3 题小样本')); // 声明注入（参数化题数）
  assert.ok(!card.includes('结论（模板初稿'));
  const cardNoBeh = renderCard({
    model: 'm', qName: 'q_y', qTitle: 'T', form: 'code',
    result: { baseline: { ok: true, acceptance: '1/1' }, ddo: { ok: true, acceptance: '1/1' } },
    process, token: { groups: [] }, armReportDirs: { baseline: '/b', ddo: '/d' },
    expectedBehaviors: [], taskCount: 1,
  });
  assert.ok(cardNoBeh.includes('qpack 未登记 expectedBehaviors'));
  const summary = renderSummary({
    model: 'm', dryRun: true, taskCount: 1,
    cards: [{ qName: 'q1', form: 'page', track: 'ui', result: { delta: { 结果层: '7/33 → 33/33' } }, tokenLineShort: '1.2k → 4.5k' }],
  });
  assert.ok(summary.includes('| 题 | 形态 form | 考察 track | Δ 结果层 | token |'));
  assert.ok(summary.includes('| q1 | page | ui | 7/33 → 33/33 | 1.2k → 4.5k |'));
  assert.ok(!summary.includes('三栏总览'));
});

test('文案单源（issue #94）：cli.js 无内嵌声明/小样本副本', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'cli.js'), 'utf8');
  assert.ok(!src.includes('2–3 题小样本'));
  assert.ok(!src.includes('体感参考，不代表全面测评'));
});

test('report 子命令：负向 exit 2/1；正向产出 report-wechat/ 且粘贴安全、声明注入', async () => {
  const cli = path.join(__dirname, '..', 'cli.js');
  const evalHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-report-eval-'));
  const runCli = (args) => {
    try {
      return { code: 0, stdout: execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, BENCH_SKIP_PNG: '1', DDO_EVAL_HOME: evalHome } }) };
    } catch (e) {
      return { code: e.status, stdout: e.stdout || '', stderr: e.stderr || '' };
    }
  };
  // fixture 轮次（严格隔离在 os.tmpdir()，不污染工作区 .ddo/）
  const runsRoot = path.join(evalHome, 'runs');
  const publishRoot = path.join(evalHome, 'reports');
  try {
    assert.equal(runCli(['report', '--round', 'x']).code, 2); // 缺 --form
    assert.equal(runCli(['report', '--form', 'nope', '--round', 'x']).code, 2); // 未注册形式
    assert.equal(runCli(['report', '--form', 'wechat', '--round', 'zzz-not-exist']).code, 1); // 轮次不存在

    const rid = `zztest-fixture-${Date.now()}`;
    const qDir = path.join(runsRoot, rid, 'q_threejs-orbit-scene');
    fs.mkdirSync(path.join(qDir, 'metrics'), { recursive: true });
    fs.writeFileSync(path.join(runsRoot, rid, 'round.json'), JSON.stringify({
      roundId: rid, model: 'test-model', tasks: ['q_threejs-orbit-scene'],
      questions: [{ qName: 'q_threejs-orbit-scene', form: 'page', track: 'ui' }], dryRun: true,
    }));
    fs.writeFileSync(path.join(qDir, 'metrics', 'result.json'), JSON.stringify({
      baseline: { ok: true, pass: 7, total: 33 }, ddo: { ok: true, pass: 33, total: 33 },
      delta: { 结果层: '7/33 → 33/33' },
      raw: {
        baseline: { checks: [{ id: 'A1', pass: true, actual: 'x', expected: 'y' }, { id: 'D1', pass: false, actual: '0', expected: '>0' }] },
        ddo: { checks: [{ id: 'A1', pass: true, actual: 'x', expected: 'y' }, { id: 'D1', pass: true, actual: '1', expected: '>0' }] },
      },
    }));
    fs.writeFileSync(path.join(qDir, 'metrics', 'token.json'), JSON.stringify({
      groups: [{ key: 'baseline', total_tokens: 12000, calls: 3 }, { key: 'ddo', total_tokens: 45000, calls: 5 }],
    }));
    fs.writeFileSync(path.join(qDir, 'metrics', 'process.json'), JSON.stringify({
      signals: [{ signal: '交付前自检', rows: [{ arm: 'baseline', binary: false, metrics: { 测试运行次数: 0 } }, { arm: 'ddo', binary: true, metrics: { 测试运行次数: 2 } }] }],
    }));
    // brief：默认生成 → 幂等；非法 subject → exit 1
    const b1 = runCli(['brief', '--round', rid]);
    assert.equal(b1.code, 0, b1.stderr);
    assert.ok(b1.stdout.includes('主体 subject'));
    assert.ok(fs.existsSync(path.join(runsRoot, rid, 'report-brief.json')));
    const briefBefore = fs.readFileSync(path.join(runsRoot, rid, 'report-brief.json'), 'utf8');
    runCli(['brief', '--round', rid]);
    assert.equal(fs.readFileSync(path.join(runsRoot, rid, 'report-brief.json'), 'utf8'), briefBefore); // 幂等不覆盖
    fs.writeFileSync(path.join(runsRoot, rid, 'report-brief.json'), JSON.stringify({ subject: 'hero' }));
    assert.equal(runCli(['brief', '--round', rid]).code, 1); // 非法 subject
    fs.writeFileSync(path.join(runsRoot, rid, 'report-brief.json'), briefBefore);

    // F2 前置（issue #101 VA-01）：底稿未生成时 wechat 被阻止，不产任何 F2 物料
    const blocked = runCli(['report', '--form', 'wechat', '--round', rid]);
    assert.equal(blocked.code, 1);
    assert.ok(blocked.stderr.includes('前置缺失'), blocked.stderr);
    assert.ok(!fs.existsSync(path.join(publishRoot, rid, 'report-wechat')));

    // draft：逐项表/分类小计/过程信号/附录A 文案与渲染器同源
    const dr = runCli(['report', '--form', 'draft', '--round', rid]);
    assert.equal(dr.code, 0, dr.stderr);
    const draftPath = path.join(publishRoot, rid, 'report-draft', `draft-${rid}.md`);
    const draft = fs.readFileSync(draftPath, 'utf8');
    assert.ok(draft.includes('## 0 对齐摘要'));
    assert.ok(draft.includes('### 逐项探针'));
    assert.ok(draft.includes('| D1 | 动画 | >0 | ✗ | ✓ |')); // 未过侧摘录
    assert.ok(draft.includes('### 分类小计'));
    assert.ok(draft.includes('交付前自检')); // 过程信号
    assert.ok(draft.includes('## 附录A 平台文案'));
    assert.ok(draft.includes('## 附录B 各平台呈现说明'));

    const okRun = runCli(['report', '--form', 'wechat', '--round', rid]);
    assert.equal(okRun.code, 0, okRun.stderr);
    const out = JSON.parse(okRun.stdout);
    assert.ok(out.outputs.some((o) => o.startsWith('report-wechat/')));
    assert.equal(out.form, 'wechat');
    assert.equal(out.round_id, rid);
    const article = fs.readFileSync(path.join(publishRoot, rid, 'report-wechat', 'article-q_threejs-orbit-scene.html'), 'utf8');
    assert.ok(article.includes('题小样本')); // 声明注入（参数化题数）
    assert.ok(article.includes('分类小计')); // 量化全景进正文
    // 粘贴安全（gzh-design-skill 平台限制清单的产物关校验）
    assert.ok(!article.includes('<div'));
    assert.ok(!article.includes('class='));
    assert.ok(!article.includes('<style'));
    assert.ok(!article.includes('@media'));
    assert.ok(article.includes('<span leaf='));
    // 三层内容模型（issue #101 VA-03/04/05/09）：固定顺序 + 来源用途标注 + 动态边界如实
    assert.ok(article.includes('① 传播结论'));
    assert.ok(article.includes('② 代表性证据'));
    assert.ok(article.includes('③ 诚实边界'));
    assert.ok(article.includes('证据 · 支撑结果'));
    assert.ok(article.includes('证据 · 解释过程'));
    assert.ok(article.includes('证据 · 展示交付差异'));
    assert.ok(article.includes('定位锚（report-brief 已确认）'));
    assert.ok(article.includes('缺截图资产')); // fixture 无 shots，边界如实列出
    assert.ok(article.includes('demo.gif')); // 无动图边界如实

    const xhs = runCli(['report', '--form', 'xiaohongshu', '--round', rid]);
    assert.equal(xhs.code, 0, xhs.stderr);
    const note = fs.readFileSync(path.join(publishRoot, rid, 'report-xiaohongshu', 'note-q_threejs-orbit-scene.md'), 'utf8');
    const firstLine = note.split('\n')[0];
    assert.ok([...firstLine].length <= 21, `标题超 20 字硬限: ${firstLine}`); // ≤20 字 + 可能的截断省略号
    // 附录A 同源断言：draft 中的 note 正文与实际 note 文件一致（文案单源不漂移）
    const noteBlock = draft.split('### 小红书 note（q_threejs-orbit-scene')[1].split('```')[1];
    assert.equal(noteBlock.trim(), note.trim());
    // 图组页序：轮级 cover + 每题 compare/results/process + 轮级 rubric
    const xhsOut = JSON.parse(xhs.stdout);
    for (const p of ['xhs-01-cover', 'xhs-02-compare', 'xhs-03-results', 'xhs-04-process', 'xhs-05-rubric']) {
      assert.ok(xhsOut.outputs.includes(`report-xiaohongshu/${p}.html`), `缺页: ${p}`);
    }
  } finally {
    fs.rmSync(evalHome, { recursive: true, force: true });
  }
});

test('F2 三层内容模型（issue #101）：负增益/关闭臂/缺资产如实入边界；结论只投影读数不推断', async () => {
  const { renderForm } = require('../src/report/forms');
  process.env.BENCH_SKIP_PNG = '1'; // 单测跳过 PNG 导出（尺寸核对由 dry-run 手工链路覆盖）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-f2-'));
  try {
    const round = { roundId: 'zztest-f2', modelLabel: 'm', taskCount: 2 };
    const brief = { subject: 'model', angle: 'a', audience: 'r', coreQuestion: '过程方法改变它多少？', tone: 't' };
    const base = { subtotals: [], processRows: [], tokenFull: null, tokenShort: '', tokenB: '', tokenD: '', tokenRatio: '', armShotsDirs: {} };
    const pageQs = [
      { ...base, qName: 'q_neg', title: '负增益题（Three.js 场景）', baselineRate: '20/33', ddoRate: '13/33', delta: '20/33 → 13/33', baselineOk: true, ddoOk: true,
        subtotals: [{ cat: 'A', label: '结构与场景', b: '6/7', d: '4/7' }], processRows: [{ signal: '交付前自检', b: true, d: false }] },
      { ...base, qName: 'q_closed', title: '关闭题', baselineRate: '失败', ddoRate: '13/13', delta: '', baselineOk: false, ddoOk: true },
      { ...base, qName: 'q_pos', title: '正向题', baselineRate: '7/33', ddoRate: '33/33', delta: '7/33 → 33/33', baselineOk: true, ddoOk: true },
    ];
    const r = await renderForm({ form: 'wechat', round, brief, pageQs, publishDir: dir });
    assert.equal(r.skipped, true); // BENCH_SKIP_PNG 下 PNG 全跳过，HTML 如实列入 outputs
    assert.ok(r.outputs.includes('report-wechat/article-q_neg.html'));
    assert.ok(r.notes.some((n) => n.includes('导出跳过')));

    const neg = fs.readFileSync(path.join(dir, 'report-wechat', 'article-q_neg.html'), 'utf8');
    assert.ok(neg.includes('① 传播结论') && neg.includes('② 代表性证据') && neg.includes('③ 诚实边界'));
    assert.ok(neg.includes('▼ 负增益')); // 结论与边界都如实呈现负增益
    assert.ok(neg.includes('证据 · 支撑结果') && neg.includes('证据 · 解释过程') && neg.includes('证据 · 展示交付差异'));
    assert.ok(neg.includes('定位锚（report-brief 已确认）：过程方法改变它多少？'));
    assert.ok(neg.includes('缺截图资产'));
    assert.ok(neg.includes('审阅底稿 report-draft')); // 深读指引转底稿
    assert.ok(!neg.includes('<div') && !neg.includes('class=') && !neg.includes('<style') && !neg.includes('@media'));

    const closed = fs.readFileSync(path.join(dir, 'report-wechat', 'article-q_closed.html'), 'utf8');
    assert.ok(closed.includes('本题至少一臂结果层关闭/失败'));
    assert.ok(closed.includes('结果层存在关闭/失败臂'));
    assert.ok(closed.includes('无交付动图'));

    // 封面首要发现：多题轮次取最大正向 Δ 题（纯算术推导）；负增益/关闭题不入首要发现
    const cover = fs.readFileSync(path.join(dir, 'report-wechat', 'cover-round.html'), 'utf8');
    assert.ok(cover.includes('首要发现（最大正向 Δ，逐题读数见正文）：正向题 7/33 → 33/33 ▲'));
    assert.ok(!cover.includes('负增益题') || !cover.includes('首要发现：负增益题'));
  } finally {
    delete process.env.BENCH_SKIP_PNG;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
