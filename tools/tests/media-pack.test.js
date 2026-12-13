'use strict';
// tools/tests/media-pack.test.js — packs/media 通用自媒体 Workflow Pack 端到端沙箱验收测试。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validateTaskConfig } = require('../lib/workflow');

const ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');
const MEDIA_PACK_DIR = path.join(ROOT, 'packs', 'media');
const TASKING_PACK_DIR = path.join(ROOT, 'packs', 'tasking');
const EVAL_PACK_DIR = path.join(ROOT, 'eval', 'bench', 'ddo-pack');
const RENDER_CLI = path.join(MEDIA_PACK_DIR, 'scripts', 'render.js');
const { readPngDimensions, checkUnsafeHtml, resolveVoice } = require('../../packs/media/shared/validate-common');
const { withTimeout, toFileHref, exportBatchPng } = require('../../packs/media/shared/screenshot');

// 最小 1x1 合法 PNG（用于视觉资产占位与 IHDR 解析测试）
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-media-pack-'));
  const ddoHome = path.join(dir, 'ddo-home');
  const project = path.join(dir, 'project');
  fs.mkdirSync(ddoHome, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  return { dir, ddoHome, project };
}

function cli(args, sb, extraEnv = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DDO_HOME: sb.ddoHome, ...extraEnv },
  });
}

function runRender(args, extraEnv = {}) {
  return spawnSync(process.execPath, [RENDER_CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
}

function sampleEvidencePack(runDir) {
  const assetsDir = path.join(runDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'compare.png'), Buffer.from(TINY_PNG_B64, 'base64'));
  return {
    schemaVersion: '1.0',
    topic: '模型双臂评测与零依赖自媒体工作流实践',
    sourceModes: ['repo-release', 'eval-dataset'],
    facts: [
      {
        id: 'F01',
        claim: 'Workflow Pack 通过 builtin/user/packs 三源发现并在同名冲突时 fail-fast',
        evidenceType: 'verified_local',
        sourceRef: 'tools/lib/sources.js#L184-L197',
        confidence: 'high',
        quotable: true,
      },
      {
        id: 'F02',
        claim: '纯 Prompt 写长链内容容易出现风格漂移与数据编造',
        evidenceType: 'user_claim',
        sourceRef: '用户原述',
        confidence: 'opinion',
        quotable: true,
      },
    ],
    metricsTables: [
      {
        id: 'M01',
        title: '代表题双臂核心指标对照',
        sourceRef: '.ddo/eval/runs/r-demo/metrics/result.json',
        armMode: 'dual',
        columns: ['指标', 'Baseline', '+ Ddo', '变化'],
        rows: [
          ['页面达标项', '6/10', '9/10', '▲ +3'],
          ['Token 消耗', '12.0k', '28.5k', '◆ ×2.4'],
        ],
      },
    ],
    visualAssets: [
      {
        id: 'V01',
        path: 'assets/compare.png',
        caption: '双臂交付页面实拍对照',
        kind: 'screenshot',
        sourceRef: '.ddo/eval/reports/r-demo/shots/initial.png',
      },
    ],
    disclaimers: [
      { id: 'D01', text: '小样本声明：3 题小样本，体感参考，不代表全面测评。', mandatory: true },
      { id: 'D02', text: '诚实边界：简单单点任务裸模型直出更省，工作流不适用于过简任务。', mandatory: true },
      { id: 'D03', text: 'token 口径：仅同模型 A/B 对照，跨模型不可比。', mandatory: true },
    ],
    gaps: [],
  };
}

function sampleBrief(overrides = {}) {
  return {
    schemaVersion: '1.0',
    candidateAngles: [
      { title: '用零依赖工作流稳住多平台内容产出', hook: '为什么直接让 AI 写文章每次都像开盲盒', rationale: '工程实战向' },
      { title: '一次 3 题评测看清工作流增益与代价', hook: '达标率提升背后的 token 代价怎么看', rationale: '理性评测向' },
    ],
    selectedAngle: { title: '用零依赖工作流稳住多平台内容产出', hook: '为什么直接让 AI 写文章每次都像开盲盒', rationale: '工程实战向' },
    thesis: '用统一事实 IR 和组件化确定性模板，可在零内核污染下稳定产出多平台图文。',
    audience: '关注 AI 工作流与技术自媒体的开发者',
    voice: 'data-analyst',
    visualTheme: 'clean-paper',
    platforms: ['xiaohongshu', 'wechat'],
    storyBeats: [
      { id: 'B01', title: '问题根源', keyPoint: '异质输入与无事实锚点导致内容漂移', factIds: ['F02'] },
      { id: 'B02', title: '架构解法', keyPoint: '三源 Pack 发现与事实 IR 解耦', factIds: ['F01'] },
      { id: 'B03', title: '评测实证与边界', keyPoint: '展示双臂指标、实拍图与诚实边界', factIds: ['F01'], metricIds: ['M01'], visualIds: ['V01'] },
    ],
    platformDirectives: {
      xiaohongshu: '强反差封面 + 数据对比卡 + 实拍图卡',
      wechat: '深度长文拆解 + 表格 + 边界说明框',
    },
    redLines: ['禁止跨模型比较 token', '不得删减 3 条强制诚实边界声明'],
    ...overrides,
  };
}

function sampleXhsContent(overrides = {}) {
  return {
    title: '4步稳住AI自媒体图文产出',
    altTitles: [
      '别再用纯Prompt盲盒写文章了',
      '零依赖工作流搞定小红书与公众号',
      '3题实测：工作流到底值不值',
    ],
    tags: ['#AI工作流', '#独立开发', '#效率工具'],
    ctaQuestion: '你平时用 AI 写技术图文最容易翻车在哪一步？',
    citedFactIds: ['F01', 'F02'],
    includedDisclaimerIds: ['D01', 'D02', 'D03'],
    cards: [
      { pageNo: 1, blockType: 'cover', badge: '实战拆解', heading: '4步稳住AI自媒体图文', subtitle: '异质输入归一 + 组件化确定性模板', body: '含 <script>alert(1)</script> 转义测试' },
      { pageNo: 2, blockType: 'metric_table', badge: '双臂实测', heading: '结果与代价一次看清', metricId: 'M01' },
      { pageNo: 3, blockType: 'visual_proof', badge: '效果实拍', heading: '双臂交付画面对照', visualId: 'V01' },
      { pageNo: 4, blockType: 'boundary_cta', badge: '诚实边界', heading: '适用范围与讨论', disclaimerIds: ['D01', 'D02', 'D03'], items: ['你会在哪些场景用工作流？'] },
    ],
    ...overrides,
  };
}

function sampleWechatContent(overrides = {}) {
  return {
    title: '用窄内核与零依赖 Pack 稳住多平台技术自媒体产出',
    altTitles: [
      '如何用统一事实 IR 解决 AI 写稿漂移问题',
      '小红书与公众号一套流程稳出：架构拆解',
      '从评测数据到技术文章：零依赖内容 Pack 实践',
    ],
    digest: '拆解多源输入归一、轻中段骨架门与组件化全内联 HTML 排版的工程实践。',
    cover: { tag: '工程实践', heading: '窄内核如何承载自媒体工作流', subtitle: '事实 IR + 组件化确定性排版' },
    citedFactIds: ['F01', 'F02'],
    includedDisclaimerIds: ['D01', 'D02', 'D03'],
    sections: [
      {
        blockType: 'prose',
        heading: '一、问题根源：为什么直接写总是漂移',
        paragraphs: ['直接把零散想法丢给模型写多平台文章，缺少事实锚点与版式约束，质量必然波动。安全转义测试：<script>alert(1)</script>。'],
      },
      {
        blockType: 'checklist',
        heading: '二、三段式内容引擎核心设计',
        items: ['前端采集归一为 evidence-pack.json', '中段用叙事骨架确认门锁定论点与人设', '后端按平台原生语法并行产出与渲染'],
      },
      {
        blockType: 'metric_table',
        heading: '三、双臂评测实证数据',
        metricId: 'M01',
      },
      {
        blockType: 'visual_proof',
        heading: '四、页面实拍对照',
        visualId: 'V01',
      },
      {
        blockType: 'boundary_cta',
        heading: '五、诚实边界与适用前提',
        disclaimerIds: ['D01', 'D02', 'D03'],
      },
    ],
    ...overrides,
  };
}

test('packs/media 安装、与 tasking / eval/bench/ddo-pack 共存零冲突且 guide 呈现平台追问', () => {
  const sb = sandbox();
  try {
    // 校验 4 个原子任务 config.json 符合 schema 且全部声明 category=optional 与 positioning
    for (const taskName of ['media-intake', 'media-brief', 'media-xiaohongshu', 'media-wechat']) {
      const cfg = JSON.parse(fs.readFileSync(path.join(MEDIA_PACK_DIR, 'atom-tasks', taskName, 'config.json'), 'utf8'));
      assert.equal(validateTaskConfig(cfg, taskName), true);
      assert.equal(cfg.category, 'optional');
      assert.ok(typeof cfg.positioning === 'string' && cfg.positioning.length > 10);
    }

    // 同时安装 3 个 Pack（含 --copy 验证 media 包内自包含，不依赖相对 tools/ 路径）
    for (const [dir, extra] of [[MEDIA_PACK_DIR, ['--copy']], [TASKING_PACK_DIR, []], [EVAL_PACK_DIR, []]]) {
      const ins = cli(['pack', 'install', dir, ...extra], sb);
      assert.equal(ins.status, 0, ins.stderr);
    }

    const pl = JSON.parse(cli(['pack', 'list'], sb).stdout);
    assert.equal(pl.packs.length, 3);
    assert.ok(pl.packs.every((p) => p.valid === true));

    const lw = cli(['list', 'workflows'], sb);
    assert.equal(lw.status, 0, lw.stderr);
    const workflows = JSON.parse(lw.stdout).workflows;
    assert.ok(workflows.some((w) => w.name === 'media-publish' && w.source === 'pack:media'));

    const lt = cli(['list', 'tasks'], sb);
    assert.equal(lt.status, 0, lt.stderr);
    const tasks = JSON.parse(lt.stdout).tasks;
    for (const t of ['media-intake', 'media-brief', 'media-xiaohongshu', 'media-wechat']) {
      assert.ok(tasks.some((x) => x.name === t && x.source === 'pack:media'));
    }

    const gd = cli(['guide'], sb);
    assert.equal(gd.status, 0, gd.stderr);
    const modeQ = JSON.parse(gd.stdout).questions.find((q) => q.id === 'mode');
    assert.ok(modeQ.options.some((o) => o.name === 'media-publish'));
    const fu = modeQ.followUps.find((f) => f.whenOption === 'media-publish');
    assert.ok(fu, 'guide 应自动生成 media-publish 平台多选追问');
    assert.equal(fu.mapToConfig, 'media-brief.platforms');
    assert.deepEqual(fu.options.map((o) => o.name), ['xiaohongshu', 'wechat']);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('media-publish 支持 when 平台裁剪（仅小红书 / 仅公众号 / 双平台并行）', () => {
  const sb = sandbox();
  try {
    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);

    const onlyXhs = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '仅小红书测试',
      '--project', sb.project, '--config', 'media-brief.platforms=["xiaohongshu"]',
    ], sb);
    assert.equal(onlyXhs.status, 0, onlyXhs.stderr);
    const st1 = JSON.parse(fs.readFileSync(JSON.parse(onlyXhs.stdout).statePath, 'utf8'));
    assert.ok('media-xiaohongshu' in st1.stages);
    assert.equal('media-wechat' in st1.stages, false);
    assert.ok(st1.stages.reporting.dependOn.includes('media-xiaohongshu'));
    assert.equal(st1.stages.reporting.dependOn.includes('media-wechat'), false);

    const onlyWx = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '仅公众号测试',
      '--project', sb.project, '--config', 'media-brief.platforms=["wechat"]',
    ], sb);
    assert.equal(onlyWx.status, 0, onlyWx.stderr);
    const st2 = JSON.parse(fs.readFileSync(JSON.parse(onlyWx.stdout).statePath, 'utf8'));
    assert.equal('media-xiaohongshu' in st2.stages, false);
    assert.ok('media-wechat' in st2.stages);
    assert.ok(st2.stages.reporting.dependOn.includes('media-wechat'));
    assert.equal(st2.stages.reporting.dependOn.includes('media-xiaohongshu'), false);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('端到端全链路闭环（含 --copy 安装、评测数据透传、XSS 转义、内联 HTML 与 reporting 收口）', () => {
  const sb = sandbox();
  try {
    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR, '--copy'], sb).status, 0);
    const start = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '评测与工作流宣传端到端',
      '--project', sb.project,
      '--config', 'media-brief.platforms=["xiaohongshu","wechat"]',
      '--config', 'media-brief.voice="data-analyst"',
    ], sb);
    assert.equal(start.status, 0, start.stderr);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);

    // 1. media-intake:01
    const execIntake = cli(['exec', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb);
    assert.equal(execIntake.status, 0, execIntake.stderr);
    assert.match(execIntake.stdout, /eval-dataset/);
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(sampleEvidencePack(runDir), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // 2. media-brief:01 -> 02 gate
    const execBrief1 = cli(['exec', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb);
    assert.equal(execBrief1.status, 0, execBrief1.stderr);
    assert.match(execBrief1.stdout, /反 AI 八股写作红线/);
    assert.match(execBrief1.stdout, /理性评测数据派/);
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(sampleBrief(), null, 2));
    const valBrief = cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb);
    assert.equal(valBrief.status, 0, valBrief.stderr);
    assert.match(valBrief.stderr, /强制诚实边界声明/);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // media-brief:02 gate present -> 同意
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    const afterBrief = JSON.parse(cli(['next', '--state', statePath, '--decision', '同意'], sb).stdout);
    assert.deepEqual(afterBrief.currentStage.sort(), ['media-wechat:01', 'media-xiaohongshu:01']);

    // 3. 并行 media-xiaohongshu:01 & media-wechat:01
    const execXhs = cli(['exec', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(execXhs.status, 0, execXhs.stderr);
    assert.match(execXhs.stdout, /render\.js/);
    const execWx = cli(['exec', '--state', statePath, '--task', 'media-wechat', '--phase', '01'], sb);
    assert.equal(execWx.status, 0, execWx.stderr);
    assert.match(execWx.stdout, /render\.js/);

    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(sampleXhsContent(), null, 2));
    fs.writeFileSync(
      path.join(runDir, 'note.md'),
      '# 4步稳住AI自媒体图文产出\n\n小样本声明：3 题小样本。\n诚实边界：简单单点任务裸模型直出更省。\ntoken 口径：仅同模型 A/B 对照。\n#AI工作流',
    );
    const rXhs = runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']);
    assert.equal(rXhs.status, 0, rXhs.stderr);
    const rXhsJson = JSON.parse(rXhs.stdout);
    assert.equal(rXhsJson.htmlFiles.length, 4);
    assert.equal(rXhsJson.htmlFiles[0], 'xiaohongshu-cards/01-cover-3x4.html');
    const coverHtml = fs.readFileSync(path.join(runDir, rXhsJson.htmlFiles[0]), 'utf8');
    assert.equal(/<script/i.test(coverHtml), false, 'XSS <script> 必须被转义');
    assert.match(coverHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

    fs.writeFileSync(path.join(runDir, 'wechat-content.json'), JSON.stringify(sampleWechatContent(), null, 2));
    fs.writeFileSync(
      path.join(runDir, 'article.md'),
      '# 用窄内核与零依赖 Pack 稳住多平台技术自媒体产出\n\n正文内容。\n\n小样本声明：3 题小样本。\n诚实边界：简单单点任务裸模型直出更省。\ntoken 口径：仅同模型 A/B 对照。',
    );
    const rWx = runRender(['--platform', 'wechat', '--run-dir', runDir, '--skip-png']);
    assert.equal(rWx.status, 0, rWx.stderr);
    const rWxJson = JSON.parse(rWx.stdout);
    assert.deepEqual(rWxJson.localImagesToUpload, ['assets/compare.png']);
    const articleHtml = fs.readFileSync(path.join(runDir, 'wechat', 'article.html'), 'utf8');
    assert.equal(/<style/i.test(articleHtml), false, '公众号 article.html 不得含 <style> 标签');
    assert.equal(/<script/i.test(articleHtml), false, '公众号 article.html 必须转义 <script>');
    assert.match(articleHtml, /页面达标项/);
    assert.match(articleHtml, /▲ \+3/);

    const valXhs = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(valXhs.status, 0, valXhs.stderr);
    assert.match(valXhs.stderr, /\[校验提示\].*PNG 导出已跳过/);

    const valWx = cli(['validate', '--state', statePath, '--task', 'media-wechat', '--phase', '01'], sb);
    assert.equal(valWx.status, 0, valWx.stderr);
    assert.match(valWx.stderr, /\[校验提示\].*手动上传以下本地配图/);

    // 推进至并行 02 确认门 -> 呈现 -> 统一同意 -> 进入内置 reporting
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    const afterPlatforms = JSON.parse(cli(['next', '--state', statePath, '--decision', '同意'], sb).stdout);
    assert.deepEqual(afterPlatforms.currentStage, ['reporting:01']);

    const execRpt = cli(['exec', '--state', statePath, '--task', 'reporting', '--phase', '01'], sb);
    assert.equal(execRpt.status, 0, execRpt.stderr);
    assert.match(execRpt.stdout, /xiaohongshu-cards\/01-cover-3x4\.html/);
    assert.match(execRpt.stdout, /wechat\/article\.html/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('分层校验：硬错误 exit 1 拦截异常，软提示 exit 0 + [校验提示] 放行', () => {
  const sb = sandbox();
  try {
    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);
    const start = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '校验分层测试',
      '--project', sb.project, '--config', 'media-brief.platforms=["xiaohongshu"]',
    ], sb);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);

    // 1. 路径逃逸硬拦（media-intake）
    const badEv = sampleEvidencePack(runDir);
    badEv.visualAssets[0].path = '../escape.png';
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(badEv, null, 2));
    const vBadPath = cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb);
    assert.equal(vBadPath.status, 1);
    assert.match(vBadPath.stderr, /逃逸/);

    // 修正后推进到 media-xiaohongshu:01
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(sampleEvidencePack(runDir), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // 测试不存在自定义 Voice 回退警告（不硬拦）
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(sampleBrief({ voice: 'non-existent-voice', platforms: ['xiaohongshu'] }), null, 2));
    const vVoiceWarn = cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb);
    assert.equal(vVoiceWarn.status, 0, vVoiceWarn.stderr);
    assert.match(vVoiceWarn.stderr, /安全回退内置人设 tech-builder/);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath, '--decision', '同意'], sb).status, 0);

    // 2. 小红书硬错：标题 > 20 字 + 缺强制声明 + 假 factId
    const badXhs = sampleXhsContent({
      title: '这是一个故意超过二十个字符长度的小红书超长标题测试',
      citedFactIds: ['F999'],
      includedDisclaimerIds: ['D01'],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(badXhs, null, 2));
    fs.writeFileSync(path.join(runDir, 'note.md'), '短正文');
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 0);
    const vBadXhs = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(vBadXhs.status, 1);
    assert.match(vBadXhs.stderr, /超过 20 字符硬限/);
    assert.match(vBadXhs.stderr, /未登记的事实 ID: F999/);
    assert.match(vBadXhs.stderr, /缺失强制诚实边界声明 ID: D02/);

    // 3. 小红书软提示：命中 AI 腔高频词 + 单卡 > 140 字 + 缺 ctaQuestion（必须 exit 0 且输出 [校验提示]）
    const denseText = '值得注意的是，综上所述，这是一段故意写得特别长用于触发单张卡片文字密度提醒的测试内容。'.repeat(4);
    const warnXhs = sampleXhsContent({
      ctaQuestion: '',
      cards: [
        { pageNo: 1, blockType: 'cover', heading: '正常标题', body: denseText },
        { pageNo: 2, blockType: 'boundary_cta', heading: '边界', disclaimerIds: ['D01', 'D02', 'D03'] },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(warnXhs, null, 2));
    fs.writeFileSync(path.join(runDir, 'note.md'), '值得注意的是，小样本声明：3 题小样本。诚实边界：简单单点任务裸模型直出更省。token 口径：仅同模型 A/B 对照。');
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 0);
    const vWarnXhs = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(vWarnXhs.status, 0, vWarnXhs.stderr);
    assert.match(vWarnXhs.stderr, /\[校验提示\]/);
    assert.match(vWarnXhs.stderr, /命中反 AI 味高频词/);
    assert.match(vWarnXhs.stderr, /文字偏密/);
    assert.equal(vWarnXhs.stderr.includes('缺少 ctaQuestion'), false, '不催促模型自行编造反问句');
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('自定义外部 Voice 挂载（~/.ddo/media-voices/）、PNG IHDR 解析与 render CLI 退出码契约', () => {
  const sb = sandbox();
  try {
    // 1. 挂载自定义 Voice 档案并验证 exec 注入
    const voicesDir = path.join(sb.ddoHome, 'media-voices');
    fs.mkdirSync(voicesDir, { recursive: true });
    fs.writeFileSync(path.join(voicesDir, 'my-brand.md'), '# 自定义账号人设\n\n- 专属口头禅：工程落地不画大饼');

    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);
    const start = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '自定义人设挂载测试',
      '--project', sb.project, '--config', 'media-brief.voice="my-brand"',
    ], sb);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(sampleEvidencePack(runDir), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    const execBrief = cli(['exec', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb);
    assert.equal(execBrief.status, 0, execBrief.stderr);
    assert.match(execBrief.stdout, /工程落地不画大饼/);

    // 2. PNG IHDR 宽高解析验证
    const pngFile = path.join(sb.dir, 'tiny.png');
    fs.writeFileSync(pngFile, Buffer.from(TINY_PNG_B64, 'base64'));
    assert.deepEqual(readPngDimensions(pngFile), { width: 1, height: 1 });
    assert.equal(readPngDimensions(path.join(sb.dir, 'missing.png')), null);

    // 3. render.js exit 2（非法参数）与 exit 1（缺失输入文件）
    assert.equal(runRender(['--platform', 'invalid', '--run-dir', runDir]).status, 2);
    const emptyDir = path.join(sb.dir, 'empty-run');
    fs.mkdirSync(emptyDir, { recursive: true });
    assert.equal(runRender(['--platform', 'wechat', '--run-dir', emptyDir]).status, 1);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('P1 回归：pageNo 路径逃逸/重复拦截、技术正文防误杀、强制声明 HTML 独立核查与实体转义兼容', () => {
  const sb = sandbox();
  try {
    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);
    const start = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', 'P1 安全与防误杀回归',
      '--project', sb.project, '--config', 'media-brief.platforms=["xiaohongshu"]',
    ], sb);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);

    // 声明包含 & 与 < 字符，验证 HTML 实体转义后仍能正常通过强制声明核查
    const ev = sampleEvidencePack(runDir);
    ev.disclaimers = [
      { id: 'D01', text: 'A & B 小样本 (n < 5) 声明：仅作参考。', mandatory: true },
    ];
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(ev, null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(sampleBrief({ platforms: ['xiaohongshu'] }), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath, '--decision', '同意'], sb).status, 0);

    // 1. pageNo 路径逃逸与重复 pageNo 必须被 render.js 硬拦截（exit 1）且不在 runDir 外写文件
    const escapeXhs = sampleXhsContent({
      includedDisclaimerIds: ['D01'],
      cards: [
        { pageNo: '../../pwned', blockType: 'cover', heading: '逃逸测试' },
        { pageNo: 2, blockType: 'boundary_cta', heading: '边界', disclaimerIds: ['D01'] },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(escapeXhs, null, 2));
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 1);

    const dupXhs = sampleXhsContent({
      includedDisclaimerIds: ['D01'],
      cards: [
        { pageNo: 1, blockType: 'cover', heading: '重复页1' },
        { pageNo: 1, blockType: 'cover', heading: '重复页2' },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(dupXhs, null, 2));
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 1);

    // 2. 强制声明仅写在 note.md 而卡片 HTML 未渲染时必须硬拦（exit 1）
    const maskXhs = sampleXhsContent({
      includedDisclaimerIds: ['D01'],
      cards: [
        { pageNo: 1, blockType: 'cover', heading: '正常标题' },
        { pageNo: 2, blockType: 'insight', heading: '漏渲染边界卡', body: '未放 boundary_cta 声明' },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(maskXhs, null, 2));
    fs.writeFileSync(path.join(runDir, 'note.md'), 'A & B 小样本 (n < 5) 声明：仅作参考。');
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 0);
    const vMask = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(vMask.status, 1);
    assert.match(vMask.stderr, /未在最终渲染 HTML 中落盘呈现/);

    // 3. 正常技术正文含 JavaScript: / online=true / onClick=handleClick + HTML 实体转义声明必须零误报通过
    const techXhs = sampleXhsContent({
      includedDisclaimerIds: ['D01'],
      cards: [
        { pageNo: 1, blockType: 'cover', heading: '技术正文不误杀', body: 'JavaScript: ES2024 传 onClick=handleClick 且 online=true' },
        { pageNo: 2, blockType: 'boundary_cta', heading: '边界', disclaimerIds: ['D01'] },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(techXhs, null, 2));
    fs.writeFileSync(path.join(runDir, 'note.md'), '正文含 JavaScript: ES2024 和 online=true');
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 0);
    const vTech = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(vTech.status, 0, vTech.stderr);

    // 4. HTML 标签内部恶意事件属性仍被拦截
    assert.ok(checkUnsafeHtml('<a href="javascript:alert(1)" onclick="x()">hi</a>', 'test.html').length >= 2);
    assert.deepEqual(checkUnsafeHtml('<p>JavaScript: ES2024 online=true onClick=fn</p>', 'test.html'), []);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('P2 回归：wechat/brief 负向与软警告、重渲染清旧 PNG、符号链接越权拦截与 DDO_HOME 映射', () => {
  const sb = sandbox();
  try {
    // 1. 符号链接越权拦截（resolveVoice）与 ~/.ddo/media-voices/ 随 DDO_HOME 映射
    const secretFile = path.join(sb.dir, 'secret.txt');
    fs.writeFileSync(secretFile, 'TOP_SECRET');
    const voicesDir = path.join(sb.ddoHome, 'media-voices');
    fs.mkdirSync(voicesDir, { recursive: true });
    fs.writeFileSync(path.join(voicesDir, 'ok-voice.md'), '# 合法自定义人设');
    fs.symlinkSync(secretFile, path.join(voicesDir, 'evil-link.md'));

    const vEvil = resolveVoice('evil-link', sb.project, sb.ddoHome);
    assert.equal(vEvil.fallback, true, '指向外部的符号链接必须拒绝并回退默认人设');
    const vTilde = resolveVoice('~/.ddo/media-voices/ok-voice.md', sb.project, sb.ddoHome);
    assert.equal(vTilde.fallback, false, '~/.ddo/media-voices/ 应映射到当前 DDO_HOME');
    assert.match(vTilde.content, /合法自定义人设/);

    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);
    const start = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '公众号负向与幂等测试',
      '--project', sb.project, '--config', 'media-brief.platforms=["wechat"]',
    ], sb);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);

    // 2. media-intake 符号链接视觉资产逃逸拦截
    const ev = sampleEvidencePack(runDir);
    fs.symlinkSync(secretFile, path.join(runDir, 'assets', 'evil-shot.png'));
    ev.visualAssets.push({ id: 'V02', path: 'assets/evil-shot.png', caption: '逃逸图', kind: 'screenshot', sourceRef: 'x' });
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(ev, null, 2));
    const vSymIntake = cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb);
    assert.equal(vSymIntake.status, 1);
    assert.match(vSymIntake.stderr, /符号链接逃逸/);

    // 修正后推进并测 media-brief 非法平台/主题硬拦
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(sampleEvidencePack(runDir), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(sampleBrief({ visualTheme: 'bad-theme', platforms: ['douyin'] }), null, 2));
    const vBadBrief = cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb);
    assert.equal(vBadBrief.status, 1);
    assert.match(vBadBrief.stderr, /visualTheme 非法/);
    assert.match(vBadBrief.stderr, /platforms 含非法平台/);

    // 修正 brief 并推进至 media-wechat:01
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(sampleBrief({ platforms: ['wechat'], visualTheme: 'tech-dark' }), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath, '--decision', '同意'], sb).status, 0);

    // 3. media-wechat 省略 digest 与 altTitles 时应走软提示（exit 0 + [校验提示]）而非 schema 硬拦；重渲染清理旧封面 PNG
    const stalePng = path.join(runDir, 'wechat', 'cover-235x100.png');
    fs.mkdirSync(path.dirname(stalePng), { recursive: true });
    fs.writeFileSync(stalePng, Buffer.from(TINY_PNG_B64, 'base64'));

    const warnWx = sampleWechatContent();
    delete warnWx.digest;
    delete warnWx.altTitles;
    warnWx.sections[0].paragraphs = ['超长段落测试内容。'.repeat(50)];
    fs.writeFileSync(path.join(runDir, 'wechat-content.json'), JSON.stringify(warnWx, null, 2));
    fs.writeFileSync(path.join(runDir, 'article.md'), '# 公众号软提示测试\n\n正文');
    assert.equal(runRender(['--platform', 'wechat', '--run-dir', runDir, '--skip-png', '--theme', 'editorial-warm']).status, 0);
    assert.equal(fs.existsSync(stalePng), false, 'renderWechat 重渲染应清理旧封面 PNG');

    const vWarnWx = cli(['validate', '--state', statePath, '--task', 'media-wechat', '--phase', '01'], sb);
    assert.equal(vWarnWx.status, 0, vWarnWx.stderr);
    assert.match(vWarnWx.stderr, /\[校验提示\]/);
    assert.match(vWarnWx.stderr, /缺少 digest/);
    assert.match(vWarnWx.stderr, /备选标题少于 3 个/);
    assert.match(vWarnWx.stderr, /超过 350 字/);

    // 4. 注入 <style> 到 article.html 必须被硬拦（exit 1）
    const artHtmlPath = path.join(runDir, 'wechat', 'article.html');
    fs.writeFileSync(artHtmlPath, `<style>body{color:red}</style>${fs.readFileSync(artHtmlPath, 'utf8')}`);
    const vStyleWx = cli(['validate', '--state', statePath, '--task', 'media-wechat', '--phase', '01'], sb);
    assert.equal(vStyleWx.status, 1);
    assert.match(vStyleWx.stderr, /含有 <style> 标签/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('screenshot.js 单元测试：toFileHref 特殊字符编码、withTimeout 定时器清理与 MEDIA_SKIP_PNG 跳过', async () => {
  const href = toFileHref('/tmp/dir with space/card#1?v=2.html');
  assert.ok(href.startsWith('file://'));
  assert.match(href, /dir%20with%20space/);
  assert.match(href, /card%231%3Fv=2\.html/);

  const val = await withTimeout(Promise.resolve('fast-ok'), 10_000, 'fast-op');
  assert.equal(val, 'fast-ok');

  const prev = process.env.MEDIA_SKIP_PNG;
  process.env.MEDIA_SKIP_PNG = '1';
  try {
    const res = await exportBatchPng([{ htmlPath: '/tmp/a.html', pngPath: '/tmp/a.png', relPngPath: 'a.png', width: 100, height: 100 }]);
    assert.equal(res.skipped, true);
    assert.equal(res.engine, 'skipped');
    assert.match(res.reason, /MEDIA_SKIP_PNG=1/);
  } finally {
    if (prev === undefined) delete process.env.MEDIA_SKIP_PNG;
    else process.env.MEDIA_SKIP_PNG = prev;
  }
});

test('声明式样式抽象：terminal-dark 默认对齐终端美学、tech-dark 别名兼容、~/.ddo/media-styles 增量继承与去 AI 味模板检查', () => {
  const sb = sandbox();
  try {
    const stylesDir = path.join(sb.ddoHome, 'media-styles');
    fs.mkdirSync(stylesDir, { recursive: true });
    fs.writeFileSync(path.join(stylesDir, 'my-custom.json'), JSON.stringify({
      extends: 'terminal-dark',
      label: '个人定制暗黑样式',
      brand: 'MyStudio · custom.dev',
      colors: { accent: '#38BDF8' },
    }, null, 2));

    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);
    const start = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '声明式样式与去AI味检查',
      '--project', sb.project,
      '--config', 'media-brief.platforms=["xiaohongshu","wechat"]',
      '--config', 'media-brief.visualTheme="my-custom"',
    ], sb);
    assert.equal(start.status, 0, start.stderr);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);

    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(sampleEvidencePack(runDir), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // 验证自定义样式名 my-custom 通过 media-brief 校验
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(sampleBrief({ visualTheme: 'my-custom' }), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb).status, 0);

    // 渲染小红书与公众号（通过 DDO_HOME 加载 my-custom，验证品牌页脚/自定义主色/无硬编码AI味标题/<span leaf="">）
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(sampleXhsContent(), null, 2));
    fs.writeFileSync(path.join(runDir, 'wechat-content.json'), JSON.stringify(sampleWechatContent(), null, 2));

    const rXhs = runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png'], { DDO_HOME: sb.ddoHome });
    assert.equal(rXhs.status, 0, rXhs.stderr);
    const xhsCover = fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '01-cover-3x4.html'), 'utf8');
    const xhsLast = fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '04-boundary_cta-3x4.html'), 'utf8');
    assert.match(xhsCover, /#050810/);
    assert.match(xhsCover, /#38BDF8/);
    assert.match(xhsCover, /MyStudio · custom\.dev/);
    assert.equal(xhsLast.includes('诚实边界与口径说明'), false, '模板不得硬编码 AI 味标题');

    const rWx = runRender(['--platform', 'wechat', '--run-dir', runDir, '--skip-png'], { DDO_HOME: sb.ddoHome });
    assert.equal(rWx.status, 0, rWx.stderr);
    const wxArticle = fs.readFileSync(path.join(runDir, 'wechat', 'article.html'), 'utf8');
    assert.match(wxArticle, /<span leaf="">/);
    assert.match(wxArticle, /MyStudio · custom\.dev/);
    assert.equal(wxArticle.includes('诚实边界与适用说明'), false, '公众号模板不得硬编码 AI 味标题');
    assert.equal(wxArticle.includes('radial-gradient'), false, '公众号正文必须禁止点阵渐变以保粘贴安全');

    // 验证旧别名 tech-dark 向后兼容映射到 terminal-dark
    const rAlias = runRender(['--platform', 'wechat', '--run-dir', runDir, '--theme', 'tech-dark', '--skip-png'], { DDO_HOME: sb.ddoHome });
    assert.equal(rAlias.status, 0, rAlias.stderr);
    assert.equal(JSON.parse(rAlias.stdout).theme, 'terminal-dark');
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('多版式异化组件（Hero cover / compare / flow / bento / kpi+metric_table）双平台渲染与防单调软提示', () => {
  const sb = sandbox();
  try {
    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);
    const start = cli([
      'run', 'start', '--workflow', 'media-publish', '--title', '多版式异化渲染验证',
      '--project', sb.project, '--config', 'media-brief.platforms=["xiaohongshu","wechat"]',
    ], sb);
    assert.equal(start.status, 0, start.stderr);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);

    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(sampleEvidencePack(runDir), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(sampleBrief(), null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath, '--decision', '同意'], sb).status, 0);

    // 1. 小红书 6 种异化版式全覆盖
    const richXhs = {
      title: '外框稳内芯活的自媒体排版',
      altTitles: ['小红书卡片告别千篇一律', '把设计术语做成零依赖组件', '6种版式稳住技术内容产出'],
      tags: ['#工作流', '#版式设计'],
      ctaQuestion: '你平时最常用哪一种版式？',
      citedFactIds: ['F01', 'F02'],
      includedDisclaimerIds: ['D01', 'D02', 'D03'],
      cards: [
        {
          pageNo: 1,
          blockType: 'cover',
          kicker: 'HERO HOOK',
          heading: '外框稳，内芯活',
          subtitle: '同一深空底色，按表达意图切换版式',
          stats: [{ value: '0', label: '第三方依赖' }, { value: '8', label: '标准版式' }],
          flowNodes: ['media-intake', 'media-brief', 'XHS / WeChat'],
        },
        {
          pageNo: 2,
          blockType: 'compare',
          kicker: 'COMPARE',
          heading: '裸写 vs 异化组件',
          subtitle: 'Before / After 对照',
          compare: {
            left: { label: '旧方式', items: ['结构死板：每页都是 1/2/3 清单'] },
            right: { label: '异化组件', items: ['按意图选型：对比、流程、Bento 自由切换'] },
          },
        },
        {
          pageNo: 3,
          blockType: 'flow',
          kicker: 'FLOW',
          heading: '流水线节点',
          steps: [{ num: '01', title: 'media-intake', badge: 'INGEST', detail: '归一事实包' }],
        },
        {
          pageNo: 4,
          blockType: 'bento',
          kicker: 'BENTO',
          heading: '核心能力网格',
          tiles: [
            { tag: 'CORE', title: '声明式样式', stat: 'JSON', detail: '零代码改风格', span: 2 },
            { tag: 'VOICE', title: '人设外挂', detail: '支持自定义档案' },
            { tag: 'GATE', title: '双层校验', detail: '硬错与软提示分离' },
          ],
        },
        {
          pageNo: 5,
          blockType: 'metric_table',
          kicker: 'KPI + MATRIX',
          heading: '收益与代价',
          kpis: [{ value: '10/10', delta: '▲ +4', label: '规格达标' }],
          metricId: 'M01',
        },
        {
          pageNo: 6,
          blockType: 'boundary_cta',
          kicker: 'NOTES',
          heading: '前提与讨论',
          disclaimerIds: ['D01', 'D02', 'D03'],
          items: ['你平时最常用哪种版式？'],
        },
      ],
    };
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(richXhs, null, 2));
    fs.writeFileSync(path.join(runDir, 'note.md'), '外框稳内芯活。\n\n小样本声明 / 诚实边界 / token 口径。');
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 0);
    const vRichXhs = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(vRichXhs.status, 0, vRichXhs.stderr);
    assert.match(fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '02-compare-3x4.html'), 'utf8'), /Before|旧方式/);
    assert.match(fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '03-flow-3x4.html'), 'utf8'), /INGEST/);
    assert.match(fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '04-bento-3x4.html'), 'utf8'), /grid-column:span 2/);
    assert.match(fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '05-metric_table-3x4.html'), 'utf8'), /10\/10/);

    // 2. 微信公众号同源异化组件 + 严格零 <style>/零渐变/零 <svg> 粘贴安全
    const richWx = {
      ...sampleWechatContent(),
      sections: [
        {
          blockType: 'compare',
          tag: '对比',
          heading: '旧方式 vs 异化组件',
          compare: {
            left: { label: '单调清单', items: ['疲劳：满屏都是 01/02/03'] },
            right: { label: '异化组件', items: ['直觉：按信息形态选版式'] },
          },
        },
        {
          blockType: 'flow',
          tag: '流程',
          heading: '流水线拆解',
          steps: [{ num: '01', title: 'media-intake', badge: 'INGEST', detail: '产出事实包' }],
        },
        {
          blockType: 'bento',
          tag: '总览',
          heading: '核心能力',
          tiles: [
            { tag: 'STYLE', title: '声明式样式', detail: 'JSON 驱动', span: 2 },
            { tag: 'XHS', title: '小红书', detail: '3:4 卡片' },
            { tag: 'WX', title: '公众号', detail: '全内联表格' },
          ],
        },
        {
          blockType: 'metric_table',
          tag: '评测',
          heading: '收益与代价',
          paragraphs: ['使用 **挂载 `packs/media` 与 `<script>alert(1)</script>` 安全转义**，运行 `/ddo-code-flow` 即可。'],
          kpis: [{ value: '10/10', delta: '▲ +4', label: '规格达标' }],
          metricId: 'M01',
        },
        {
          blockType: 'boundary_cta',
          tag: '前提',
          heading: '先说前提',
          disclaimerIds: ['D01', 'D02', 'D03'],
        },
      ],
    };
    fs.writeFileSync(path.join(runDir, 'wechat-content.json'), JSON.stringify(richWx, null, 2));
    fs.writeFileSync(path.join(runDir, 'article.md'), '# 测试长文\n\n小样本声明 / 诚实边界 / token 口径。');
    assert.equal(runRender(['--platform', 'wechat', '--run-dir', runDir, '--skip-png']).status, 0);
    const vRichWx = cli(['validate', '--state', statePath, '--task', 'media-wechat', '--phase', '01'], sb);
    assert.equal(vRichWx.status, 0, vRichWx.stderr);
    const wxHtml = fs.readFileSync(path.join(runDir, 'wechat', 'article.html'), 'utf8');
    assert.equal(/<\s*style\b/i.test(wxHtml), false, '公众号正文严禁 <style>');
    assert.equal(/<\s*svg\b/i.test(wxHtml), false, '公众号正文严禁 <svg>');
    assert.equal(wxHtml.includes('gradient('), false, '公众号正文严禁 CSS 渐变');
    assert.match(wxHtml, /url\(data:image\/svg\+xml;base64,/, '公众号正文应叠加 Base64 SVG 同源网格/星云背景');
    assert.match(wxHtml, /<strong[^>]*>.*<code[^>]*><span leaf="">packs\/media<\/span><\/code>/, '加粗内嵌套行内代码应渲染为无框等宽胶囊且无残留反引号');
    assert.match(wxHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, '内联高亮内危险标签必须先 HTML 转义');
    assert.equal(wxHtml.includes('<script>'), false, '严禁未转义 <script>');
    assert.match(wxHtml, /colspan="3"/);
    assert.match(wxHtml, /10\/10/);
    assert.equal(runRender(['--platform', 'wechat', '--run-dir', runDir, '--theme', 'terminal-dark', '--skip-png']).status, 0);
    const darkWxHtml = fs.readFileSync(path.join(runDir, 'wechat', 'article.html'), 'utf8');
    assert.match(darkWxHtml, /<code[^>]*background:#142034[^>]*><span leaf="">packs\/media<\/span><\/code>/, '暗黑主题行内代码应渲染为深灰蓝无框等宽样式');

    // 3. 连续 3 页同版式触发防单调软提示（exit 0）
    const monotonousXhs = sampleXhsContent({
      cards: [
        { pageNo: 1, blockType: 'cover', heading: '封面' },
        { pageNo: 2, blockType: 'checklist', heading: '第2页', items: ['要点一'] },
        { pageNo: 3, blockType: 'checklist', heading: '第3页', items: ['要点二'] },
        { pageNo: 4, blockType: 'checklist', heading: '第4页', items: ['要点三'] },
        { pageNo: 5, blockType: 'boundary_cta', heading: '前提', disclaimerIds: ['D01', 'D02', 'D03'] },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(monotonousXhs, null, 2));
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--skip-png']).status, 0);
    const vMono = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(vMono.status, 0, vMono.stderr);
    assert.match(vMono.stderr, /连续 3 张卡片重复使用同一版式/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('确定性质量守卫：封面防空洞/去重构数字、公众号重点标记、strangerPitch、正向减负绿标、架构图自适应与精确高度探针', () => {
  const { injectHeightProbe } = require(path.join(ROOT, 'packs', 'media', 'shared', 'screenshot.js'));
  const { renderWechat, renderXiaohongshu } = require(path.join(ROOT, 'packs', 'media', 'shared', 'render-html.js'));

  // 1. screenshot.js 高度探针注入（不改原文件、精确注入 </body> 前）
  const probed = injectHeightProbe('<html><body><div>ok</div></body></html>');
  assert.match(probed, /data-ddo-scroll-h/);
  assert.match(probed, /<\/script><\/body>/);

  const sb = sandbox();
  try {
    assert.equal(cli(['pack', 'install', MEDIA_PACK_DIR], sb).status, 0);
    const start = cli([
      'run', 'start',
      '--workflow', 'media-publish',
      '--project', sb.project,
      '--title', '确定性守卫测试',
      '--config', 'media-intake.sourceMode="repo-release"',
      '--config', 'media-brief.platforms=["xiaohongshu","wechat"]',
    ], sb);
    assert.equal(start.status, 0, start.stderr);
    const { statePath } = JSON.parse(start.stdout);
    const runDir = path.dirname(statePath);

    const ev = sampleEvidencePack(runDir);
    ev.metricsTables[0].rows = [
      ['内置任务', '26 个', '14 个', '▼ -46%'],
      ['代码规模', '基线', '净减 5.7k', '▼ 更精炼'],
      ['回归指标', '100%', '80%', '▼ 恶化'],
    ];
    fs.mkdirSync(path.join(runDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(runDir, 'assets', 'arch.png'), Buffer.from([137, 80, 78, 71]));
    ev.visualAssets = [{ id: 'V01', path: 'assets/arch.png', caption: '完整架构图' }];
    fs.writeFileSync(path.join(runDir, 'evidence-pack.json'), JSON.stringify(ev, null, 2));
    assert.equal(cli(['validate', '--state', statePath, '--task', 'media-intake', '--phase', '01'], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath], sb).status, 0);

    // 2. media-brief 缺 strangerPitch 触发软提示（exit 0）
    const briefNoPitch = sampleBrief();
    delete briefNoPitch.strangerPitch;
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(briefNoPitch, null, 2));
    const vBrief = cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb);
    assert.equal(vBrief.status, 0, vBrief.stderr);
    assert.match(vBrief.stderr, /strangerPitch/);

    // 补全 strangerPitch 后软提示消失
    briefNoPitch.strangerPitch = '装进 Claude Code 的零依赖开源流程 Skill，先对齐需求再改代码。';
    fs.writeFileSync(path.join(runDir, 'content-brief.json'), JSON.stringify(briefNoPitch, null, 2));
    const vBriefOk = cli(['validate', '--state', statePath, '--task', 'media-brief', '--phase', '01'], sb);
    assert.equal(vBriefOk.status, 0, vBriefOk.stderr);
    assert.doesNotMatch(vBriefOk.stderr, /strangerPitch/);

    assert.equal(cli(['next', '--state', statePath], sb).status, 0);
    assert.equal(cli(['gate', 'present', '--state', statePath], sb).status, 0);
    assert.equal(cli(['next', '--state', statePath, '--decision', '同意'], sb).status, 0);

    // 3. 小红书：空下半屏封面 + 封面塞作者重构数字双告警；visual_proof 无 body 时 max-height:780px，有 body 时 640px
    const xhsBadCover = sampleXhsContent({
      cards: [
        {
          pageNo: 1,
          blockType: 'cover',
          heading: '封面',
          stats: [{ value: '-5,703', label: '77 次提交代码净减行数' }],
        },
        { pageNo: 2, blockType: 'visual_proof', heading: '架构图无正文', visualId: 'V01' },
        { pageNo: 3, blockType: 'visual_proof', heading: '架构图带正文', visualId: 'V01', body: '顶层规则\n中层闭环' },
        { pageNo: 4, blockType: 'metric_table', heading: '演进对照', metricId: 'M01' },
        { pageNo: 5, blockType: 'boundary_cta', heading: '先说前提', disclaimerIds: ['D01', 'D02', 'D03'] },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'xhs-content.json'), JSON.stringify(xhsBadCover, null, 2));
    fs.writeFileSync(path.join(runDir, 'note.md'), '小样本声明 / 诚实边界 / token 口径。');
    assert.equal(runRender(['--platform', 'xiaohongshu', '--run-dir', runDir, '--theme', 'terminal-dark', '--skip-png']).status, 0);
    const vXhs = cli(['validate', '--state', statePath, '--task', 'media-xiaohongshu', '--phase', '01'], sb);
    assert.equal(vXhs.status, 0, vXhs.stderr);
    assert.match(vXhs.stderr, /缺少下半屏内容/);
    assert.match(vXhs.stderr, /作者视角重构统计/);

    const archTallHtml = fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '02-visual_proof-3x4.html'), 'utf8');
    const archCompactHtml = fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '03-visual_proof-3x4.html'), 'utf8');
    assert.match(archTallHtml, /max-height:780px/);
    assert.match(archCompactHtml, /max-height:640px/);

    // dirColor 正向减负（▼ -46% / ▼ 更精炼）走绿标 #34D399，真实退步（▼ 恶化）仍走红标 #F87171
    const metricHtml = fs.readFileSync(path.join(runDir, 'xiaohongshu-cards', '04-metric_table-3x4.html'), 'utf8');
    assert.match(metricHtml, /color:#34D399;[^"]*">▼ -46%</);
    assert.match(metricHtml, /color:#34D399;[^"]*">▼ 更精炼</);
    assert.match(metricHtml, /color:#F87171;[^"]*">▼ 恶化</);

    // 4. 微信公众号：长段落零 **重点** 告警 + 过度加粗告警 + renderWechat 自动附带 autoHeight 正文预览项并清理旧 preview PNG
    const longPlain = '这是一段超过八十个字符的普通纯文本段落用于验证当文章连续多段全部没有任何加粗重点标记时校验器能够给出温和的可读性提示避免读者在手机屏幕上看到一整片难以抓住重点的灰色文字墙。';
    const wxNoBold = sampleWechatContent({
      sections: [
        { blockType: 'prose', heading: '一、背景', paragraphs: [longPlain, longPlain, longPlain] },
        { blockType: 'boundary_cta', heading: '先说前提', disclaimerIds: ['D01', 'D02', 'D03'] },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'wechat-content.json'), JSON.stringify(wxNoBold, null, 2));
    fs.writeFileSync(path.join(runDir, 'article.md'), '# 测试\n\n小样本声明 / 诚实边界 / token 口径。');
    const stalePreview = path.join(runDir, 'wechat', 'article-preview.png');
    fs.mkdirSync(path.dirname(stalePreview), { recursive: true });
    fs.writeFileSync(stalePreview, 'stale');
    const wxRenderRes = renderWechat({ content: wxNoBold, evidencePack: ev, themeName: 'terminal-dark', runDir });
    assert.equal(fs.existsSync(stalePreview), false, 'renderWechat 重渲染应清理旧 article-preview.png');
    const previewItem = wxRenderRes.screenshotItems.find((it) => it.relPngPath === 'wechat/article-preview.png');
    assert.ok(previewItem && previewItem.autoHeight === true, 'renderWechat 应自动包含 autoHeight 正文预览导出项');

    assert.equal(runRender(['--platform', 'wechat', '--run-dir', runDir, '--skip-png']).status, 0);
    const vWxNoBold = cli(['validate', '--state', statePath, '--task', 'media-wechat', '--phase', '01'], sb);
    assert.equal(vWxNoBold.status, 0, vWxNoBold.stderr);
    assert.match(vWxNoBold.stderr, /未标注任何 \*\*重点\*\*/);

    // 过度加粗（>55%）触发软提示
    const wxOverBold = sampleWechatContent({
      sections: [
        { blockType: 'prose', heading: '一、背景', paragraphs: [`**${longPlain}**`] },
        { blockType: 'boundary_cta', heading: '先说前提', disclaimerIds: ['D01', 'D02', 'D03'] },
      ],
    });
    fs.writeFileSync(path.join(runDir, 'wechat-content.json'), JSON.stringify(wxOverBold, null, 2));
    assert.equal(runRender(['--platform', 'wechat', '--run-dir', runDir, '--skip-png']).status, 0);
    const vWxOverBold = cli(['validate', '--state', statePath, '--task', 'media-wechat', '--phase', '01'], sb);
    assert.equal(vWxOverBold.status, 0, vWxOverBold.stderr);
    assert.match(vWxOverBold.stderr, /加粗占比超过 55%/);
    // 确认 renderXiaohongshu 依然正常
    assert.ok(renderXiaohongshu({ content: xhsBadCover, evidencePack: ev, themeName: 'terminal-dark', runDir }).htmlFiles.length === 5);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});
