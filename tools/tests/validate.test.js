'use strict';
// tools/tests/validate.test.js — validate 产出规范化与分层语义校验测试（v3）。

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');
const REPO = path.join(__dirname, '..', '..');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-validate-test-'));
  return {
    dir,
    ddoHome: path.join(dir, 'ddo-home'),
    statePath: path.join(dir, 'run', '.state.json'),
    runDir: path.join(dir, 'run'),
  };
}

function cleanup(sb) {
  fs.rmSync(sb.dir, { recursive: true, force: true });
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, DDO_HOME: sb.ddoHome },
    encoding: 'utf8',
  });
}

function writeState(sb, extra = {}) {
  fs.mkdirSync(sb.runDir, { recursive: true });
  fs.writeFileSync(sb.statePath, `${JSON.stringify({
    runId: '20260922-130000-v001',
    title: 'validate 测试',
    startedAt: '2026-09-22T13:00:00+08:00',
    git: { mainBranch: 'main' },
    currentStage: ['spec:01'],
    stages: { spec: { status: 'running', dependOn: [], at: 'x' } },
    atomTasks: {},
    ...extra,
  }, null, 2)}\n`);
}

const SPEC_OK = [
  '# 暗色模式 Spec',
  '## 目标与范围',
  '- **目标**：支持暗色模式切换。',
  '- **In Scope**：暗色配色与偏好持久化。',
  '- **Non-goals**：不涉及主题编辑器。',
  '## 需求与验收',
  '- **支持暗色模式**（来源：用户原话）',
  '  - **要求**：提供暗色主题配色。',
  '  - **验收**：启用后核心界面切换为暗色。',
].join('\n');

const PLAN_OK = [
  '# 示例技术方案（Plan）',
  '## 一、背景与设计目标',
  '- 现状与目标说明。',
  '## 二、整体架构与核心流程',
  '```mermaid\nflowchart LR\n  A --> B\n```',
  '## 三、详细设计',
  '- 接口与数据结构设计。',
  '## 四、文件变更与验证锚点',
  '| 文件路径 | 变更类型 | 变更职责 |',
  '|---|---|---|',
  '| `tools/cli.js` | 变更 | 入口适配 |',
].join('\n');

const RESEARCH_OK = [
  '# 检索方案调研（Research）',
  '## 执行摘要',
  '- 对比纯 JS BM25 与外置插件。',
  '## 一、调研目标、范围与评估标尺',
  '- 评估标尺：零依赖 50% / 召回 50%。',
  '## 二、多源实证发现',
  '- 本地 200 条记录实测 <15ms。[来源-1]',
  '## 五、信息来源与置信度清单',
  '| 编号 | 来源与路径 / 链接 | 类型 / 获取方式 | 时效 | 置信度 |',
  '|---|---|---|---|---|',
  '| 来源-1 | `plugins/core/historySearch.js` | 一手实证 | 2026-12 | 高 |',
].join('\n');

test('validate spec :01：2 必填节合规（可选节省略）→ exit 0 true；缺必填节/占位填充 → exit 1', () => {
  const sb = sandbox();
  try {
    writeState(sb);
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), SPEC_OK);
    const r = cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { validated: true });

    // 缺必填 section
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), '# Spec\n## 目标与范围\n- x\n');
    const rMissing = cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(rMissing.status, 1);
    assert.ok(JSON.parse(rMissing.stdout).errors.some((e) => e.includes('需求与验收')));

    // 占位填充（待定）
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), SPEC_OK.replace('- **目标**：支持暗色模式切换。\n- **In Scope**：暗色配色与偏好持久化。\n- **Non-goals**：不涉及主题编辑器。', '待定'));
    const rLazy = cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(rLazy.status, 1);
    assert.ok(JSON.parse(rLazy.stdout).errors.some((e) => e.includes('占位')));
  } finally {
    cleanup(sb);
  }
});

test('validate spec：BQ-{N} 格式校验 + 行内反引号/代码块不误报 + 代码外占位符仅走 warnings（exit 0 + stderr [校验提示]）', () => {
  const sb = sandbox();
  try {
    writeState(sb);
    // 1. BQ-1 合法 / Q-1 拦截
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), `${SPEC_OK}\n## 需要用户确认\n- **BQ-1**：仅手动还是跟随系统？\n`);
    assert.equal(cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb).status, 0);

    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), `${SPEC_OK}\n## 需要用户确认\n- Q-1 非法前缀\n`);
    const rBadBq = cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(rBadBq.status, 1);
    assert.ok(JSON.parse(rBadBq.stdout).errors.some((e) => e.includes('BQ-{N}')));

    // 2. 行内反引号与围栏代码块中的 {{ var }} 不误报
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), `${SPEC_OK}\n讨论模板变量 \`{{ user_name }}\`：\n\`\`\`js\nconst tpl = "{{ example }}";\n\`\`\`\n`);
    const rInline = cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(rInline.status, 0, rInline.stderr);
    assert.deepEqual(JSON.parse(rInline.stdout), { validated: true });

    // 3. 代码外残留 {{ 占位 }} 仅 warning（exit 0 + stderr [校验提示]）
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), `${SPEC_OK}\n待补充 {{ 未替换字段 }}\n`);
    const rWarn = cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb);
    assert.equal(rWarn.status, 0, rWarn.stderr);
    const out = JSON.parse(rWarn.stdout);
    assert.equal(out.validated, true);
    assert.ok(out.warnings.some((w) => w.includes('未替换占位符')));
    assert.match(rWarn.stderr, /\[校验提示\]/);
  } finally {
    cleanup(sb);
  }
});

test('validate plan：单文件直过 + 代码内 plans/xxx.md 不误报 + 仅硬拦引用分册缺失/为空 + 未登记分册降级 warning', () => {
  const sb = sandbox();
  try {
    writeState(sb, { currentStage: ['plan:01'], stages: { plan: { status: 'running', dependOn: [], at: 'x' } } });

    // 1. 纯单文件 plan.md（含行内反引号与代码块中提及 plans/fake.md）→ exit 0 且无误报
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), `${PLAN_OK}\n示例中提到的 \`plans/fake.md\` 与 \`{{ var }}\`：\n\`\`\`md\n[link](plans/also-fake.md)\n\`\`\`\n`);
    const rSingle = cli(['validate', '--state', sb.statePath, '--task', 'plan'], sb);
    assert.equal(rSingle.status, 0, rSingle.stderr);
    assert.deepEqual(JSON.parse(rSingle.stdout), { validated: true });

    // 2. 显式引用真实存在的非空分册（不计字符数误差）→ exit 0
    const plansDir = path.join(sb.runDir, 'plans');
    fs.mkdirSync(plansDir, { recursive: true });
    fs.writeFileSync(path.join(plansDir, '01-api.md'), '# 分册 01\n简短真实内容。\n');
    const withLink = `${PLAN_OK}\n详见 [接口分册](plans/01-api.md) 与表：\n| 文档 | 字符数 | 状态 |\n|---|---|---|\n| plans/01-api.md | 99999 | current |\n| plans/00-old.md | 100 | stale |\n`;
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), withLink);
    const rOk = cli(['validate', '--state', sb.statePath, '--task', 'plan'], sb);
    assert.equal(rOk.status, 0, rOk.stderr);
    assert.deepEqual(JSON.parse(rOk.stdout), { validated: true });

    // 3. 磁盘存在未在 plan.md 登记的分册 → warning（exit 0 + stderr [校验提示]）
    fs.writeFileSync(path.join(plansDir, '02-extra.md'), '# 未链接分册\n');
    const rWarn = cli(['validate', '--state', sb.statePath, '--task', 'plan'], sb);
    assert.equal(rWarn.status, 0, rWarn.stderr);
    assert.ok(JSON.parse(rWarn.stdout).warnings.some((w) => w.includes('plans/02-extra.md')));
    assert.match(rWarn.stderr, /\[校验提示\]/);

    // 4. 显式引用不存在分册 → 硬拦 exit 1
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), `${PLAN_OK}\n详见 [缺失分册](plans/99-missing.md)\n`);
    const rMiss = cli(['validate', '--state', sb.statePath, '--task', 'plan'], sb);
    assert.equal(rMiss.status, 1);
    assert.ok(JSON.parse(rMiss.stdout).errors.some((e) => e.includes('split 分册缺失') && e.includes('plans/99-missing.md')));

    // 5. 显式引用空分册 → 硬拦 exit 1
    fs.writeFileSync(path.join(plansDir, '03-empty.md'), '   \n');
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), `${PLAN_OK}\n详见 [空分册](plans/03-empty.md)\n`);
    const rEmpty = cli(['validate', '--state', sb.statePath, '--task', 'plan'], sb);
    assert.equal(rEmpty.status, 1);
    assert.ok(JSON.parse(rEmpty.stdout).errors.some((e) => e.includes('split 分册为空') && e.includes('plans/03-empty.md')));
  } finally {
    cleanup(sb);
  }
});

test('validate research：4 必填节校验 + 双宿主兼容 HTML 分层校验（缺失放行 / 为空硬拦 / 反模式仅 warning）', () => {
  const sb = sandbox();
  try {
    writeState(sb, { currentStage: ['research:01'], stages: { research: { status: 'running', dependOn: [], at: 'x' } } });
    // 1. 仅存在合规 research.md（兼容 Antigravity 落盘到 Artifact 目录）→ exit 0 且无 warning
    fs.writeFileSync(path.join(sb.runDir, 'research.md'), RESEARCH_OK);
    const ok = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(JSON.parse(ok.stdout), { validated: true });

    // 2. 同时存在合法非空 research-visual.html → exit 0 且无 warning
    const visualPath = path.join(sb.runDir, 'research-visual.html');
    fs.writeFileSync(visualPath, '<!DOCTYPE html><html lang="zh-CN"><body><main><svg></svg></main></body></html>');
    const okHtml = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(okHtml.status, 0, okHtml.stderr);
    assert.deepEqual(JSON.parse(okHtml.stdout), { validated: true });

    // 3. 存在空 research-visual.html → 硬拦 exit 1
    fs.writeFileSync(visualPath, '   \n\t  ');
    const badEmptyHtml = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(badEmptyHtml.status, 1);
    assert.ok(JSON.parse(badEmptyHtml.stdout).errors.some((e) => e.includes('research-visual.html 为空')));

    // 4. HTML 命中高信噪比反模式（role="tablist" / aria-modal="true"）→ 仅 warning（exit 0 + stderr [校验提示]）
    fs.writeFileSync(visualPath, '<!DOCTYPE html><html><body><div role="tablist"></div><div role="dialog" aria-modal="true"></div></body></html>');
    const warnHtml = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(warnHtml.status, 0, warnHtml.stderr);
    const warnOut = JSON.parse(warnHtml.stdout);
    assert.equal(warnOut.validated, true);
    assert.ok(warnOut.warnings.some((w) => w.includes('tablist')));
    assert.ok(warnOut.warnings.some((w) => w.includes('dialog') || w.includes('aria-modal')));
    assert.match(warnHtml.stderr, /\[校验提示\]/);

    // 4b. HTML 裸用未定义语义 CSS 变量 → warning（防脱离宿主白屏）；内嵌 :root 定义或 var(--xxx, fallback) 或 setProperty → 无 warning
    fs.writeFileSync(visualPath, '<!DOCTYPE html><html><body class="bg-[var(--background)] text-[var(--foreground)]"><svg><circle stroke="var(--primary)"/></svg></body></html>');
    const warnBareVars = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(warnBareVars.status, 0, warnBareVars.stderr);
    const bareOut = JSON.parse(warnBareVars.stdout);
    assert.equal(bareOut.validated, true);
    assert.ok(bareOut.warnings.some((w) => w.includes('--background') && w.includes('prefers-color-scheme')));
    assert.match(warnBareVars.stderr, /\[校验提示\]/);

    fs.writeFileSync(visualPath, '<!DOCTYPE html><html><head><style>:root{--background:#f8fafc;--foreground:#0f172a;}</style></head><body class="bg-[var(--background)] text-[var(--foreground)]"><svg><circle stroke="var(--primary, #2563eb)"/></svg></body></html>');
    const okThemedHtml = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(okThemedHtml.status, 0, okThemedHtml.stderr);
    assert.deepEqual(JSON.parse(okThemedHtml.stdout), { validated: true });

    fs.writeFileSync(visualPath, '<!DOCTYPE html><html><body class="bg-[var(--background)]"><script>document.documentElement.style.setProperty("--background","#0b1120");</script></body></html>');
    const okRuntimeFallback = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(okRuntimeFallback.status, 0, okRuntimeFallback.stderr);
    assert.deepEqual(JSON.parse(okRuntimeFallback.stdout), { validated: true });

    // 5. research.md 代码外未替换占位符 → 仅 warning（exit 0）
    fs.rmSync(visualPath);
    fs.writeFileSync(path.join(sb.runDir, 'research.md'), `${RESEARCH_OK}\n补充说明 {{ 待替换项 }}\n`);
    const warnMd = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(warnMd.status, 0, warnMd.stderr);
    assert.ok(JSON.parse(warnMd.stdout).warnings.some((w) => w.includes('未替换占位符')));

    // 6. 缺必填来源清单节 → 硬拦 exit 1
    const noSources = RESEARCH_OK.split('## 五、信息来源与置信度清单')[0];
    fs.writeFileSync(path.join(sb.runDir, 'research.md'), noSources);
    const bad = cli(['validate', '--state', sb.statePath, '--task', 'research'], sb);
    assert.equal(bad.status, 1);
    assert.ok(JSON.parse(bad.stdout).errors.some((e) => e.includes('五、信息来源与置信度清单')));
  } finally {
    cleanup(sb);
  }
});

test('validate：jsonFields 模式 + meta-schema 拦截 + spec :02 updates 校验', () => {
  const { validateArtifact } = require(path.join(REPO, 'tools', 'lib', 'output-schema'));
  const schema = { outputFormat: 'json+markdown', jsonFields: [
    { name: 'runId', type: 'string', required: true },
    { name: 'count', type: 'number', required: false },
  ] };
  assert.deepEqual(validateArtifact(schema, '{"runId":"r1"}'), []);
  assert.ok(validateArtifact(schema, '{"count":1}').some((e) => e.includes('runId')));
  assert.ok(validateArtifact(schema, '{"runId":"r1","count":"x"}').some((e) => e.includes('count')));
  assert.ok(validateArtifact(schema, 'not json').length === 1);

  const sb = sandbox();
  try {
    writeState(sb, { currentStage: ['spec:02'], stages: { spec: { status: 'waiting-human', dependOn: [], at: 'x' } } });
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), SPEC_OK);
    assert.equal(cli(['validate', '--state', sb.statePath, '--task', 'spec', '--phase', '02'], sb).status, 0);
    assert.equal(cli(['validate', '--state', sb.statePath, '--task', 'spec'], sb).status, 0);
    assert.equal(cli(['validate', '--state', sb.statePath], sb).status, 2);

    // 非法 meta-schema 拦截
    const tasksDir = path.join(sb.dir, 'tasks');
    fs.mkdirSync(path.join(tasksDir, 'demo'), { recursive: true });
    fs.writeFileSync(path.join(tasksDir, 'demo', 'prompt.md'), '# demo\n');
    fs.writeFileSync(path.join(tasksDir, 'demo', 'config.json'), JSON.stringify({ name: 'demo', version: '2.0.0', output: 'demo.md' }));
    fs.writeFileSync(path.join(tasksDir, 'demo', 'demo.output.schema.json'), JSON.stringify({ bogus: true }));
    writeState(sb, { currentStage: ['demo:01'], stages: { demo: { status: 'running', dependOn: [], at: 'x' } } });
    const rMeta = cli(['validate', '--state', sb.statePath, '--task', 'demo', '--tasks-dir', tasksDir], sb);
    assert.equal(rMeta.status, 1);
    assert.match(rMeta.stderr, /meta-schema/);
  } finally {
    cleanup(sb);
  }
});

test('validate test-scope / test-design / test-unit / test-api / test-e2e：核心契约校验', () => {
  const sb = sandbox();
  try {
    writeState(sb, { currentStage: ['test-scope:01'], stages: { 'test-scope': { status: 'running', dependOn: [], at: 'x' } } });
    fs.writeFileSync(path.join(sb.runDir, 'test-scope.md'), '# 测试范围\n## 范围来源\n- 独立运行\n## 范围条目\n- 登录表单校验\n');
    assert.equal(cli(['validate', '--state', sb.statePath, '--task', 'test-scope'], sb).status, 0);
    fs.writeFileSync(path.join(sb.runDir, 'test-scope.md'), '# 测试范围\n## 范围来源\n- 独立运行\n');
    assert.equal(cli(['validate', '--state', sb.statePath, '--task', 'test-scope'], sb).status, 1);

    writeState(sb, { currentStage: ['test-design:01'], stages: { 'test-design': { status: 'running', dependOn: [], at: 'x' } } });
    fs.writeFileSync(path.join(sb.runDir, 'test-design.md'), [
      '# 测试设计',
      '## 测试层级决策',
      '| 层级 | 启用状态 | 执行方式 / 理由 |',
      '|---|---|---|',
      '| unit | 启用 | unitMode: parallel |',
      '## 测试用例设计',
      '- U-01 覆盖核心逻辑',
    ].join('\n'));
    assert.equal(cli(['validate', '--state', sb.statePath, '--task', 'test-design'], sb).status, 0);

    writeState(sb, { currentStage: ['test-unit:01'], stages: { 'test-unit': { status: 'running', dependOn: [], at: 'x' } } });
    fs.writeFileSync(path.join(sb.runDir, 'unit-test-report.md'), [
      '# 单元测试报告',
      '## 用例结果',
      '| ID | 用例名称 | 状态 |',
      '|---|---|---|',
      '| U-01 | demo | PASS |',
      '## 结论与失败分析',
      '- 结论：PASS',
    ].join('\n')); // 缺「备注」列
    const badUnit = cli(['validate', '--state', sb.statePath, '--task', 'test-unit'], sb);
    assert.equal(badUnit.status, 1);
    assert.match(badUnit.stderr, /表格缺少列 "备注"/);
  } finally {
    cleanup(sb);
  }
});

test('复合产物 { files, dirs }：exec 注入 Output Contract + validate 精准校验 Markdown/JSON 契约目标', () => {
  const sb = sandbox();
  try {
    const tasksDir = path.join(sb.dir, 'custom-tasks');

    // 1. Markdown 契约复合声明：主 md 不在 files[0]（meta.json 在首位），且含附加辅助 md 与 dirs
    const mdTaskDir = path.join(tasksDir, 'bundle-md');
    fs.mkdirSync(mdTaskDir, { recursive: true });
    fs.writeFileSync(path.join(mdTaskDir, 'prompt.md'), '# Bundle MD\n请按契约产出文档与附件。\n');
    fs.writeFileSync(path.join(mdTaskDir, 'config.json'), JSON.stringify({
      name: 'bundle-md',
      version: '1.0.0',
      phases: [{
        id: '01',
        type: 'action',
        summary: '复合 Markdown 产出',
        output: { files: ['meta.json', 'summary.md', 'appendix.md'], dirs: ['parts'] },
      }],
    }));
    fs.writeFileSync(path.join(mdTaskDir, 'bundle-md.output.schema.json'), JSON.stringify({
      description: '复合 Markdown 产物契约',
      outputFormat: 'markdown',
      document: { title: '复合摘要', titleFormat: '固定文本' },
      sections: [
        { heading: '核心结论', level: 2, required: true, format: 'prose' },
      ],
    }));

    writeState(sb, {
      currentStage: ['bundle-md:01'],
      stages: { 'bundle-md': { status: 'running', dependOn: [], at: 'x' } },
    });

    // exec 必须正常渲染并注入 Output Contract 与复合产物清单（含附加 appendix.md）
    const execRes = cli(['exec', '--state', sb.statePath, '--task', 'bundle-md', '--phase', '01', '--tasks-dir', tasksDir], sb);
    assert.equal(execRes.status, 0, execRes.stderr);
    assert.match(execRes.stdout, /Output Contract（产出契约：summary\.md）/);
    assert.match(execRes.stdout, /## 核心结论/);
    assert.match(execRes.stdout, /`meta\.json`/);
    assert.match(execRes.stdout, /`appendix\.md`/);
    assert.match(execRes.stdout, /`parts\/`/);

    // 写入合法 meta.json、appendix.md（无主契约必填章节）与 parts/，但主契约 summary.md 缺必填章节 → 必须被 validate 拦截
    fs.mkdirSync(path.join(sb.runDir, 'parts'), { recursive: true });
    fs.writeFileSync(path.join(sb.runDir, 'parts', '01.md'), '# part 1\n');
    fs.writeFileSync(path.join(sb.runDir, 'meta.json'), '{"ok":true}\n');
    fs.writeFileSync(path.join(sb.runDir, 'appendix.md'), '# 附录\n仅补充数据，无需主文档必填章节。\n');
    fs.writeFileSync(path.join(sb.runDir, 'summary.md'), '# 标题\n只有正文，缺核心结论\n');
    const badMd = cli(['validate', '--state', sb.statePath, '--task', 'bundle-md', '--phase', '01', '--tasks-dir', tasksDir], sb);
    assert.equal(badMd.status, 1);
    assert.match(badMd.stderr, /缺少必需 section "## 核心结论"/);

    // 补齐主契约 summary.md 必填章节后校验通过（附加 appendix.md 不被误判过度校验）
    fs.writeFileSync(path.join(sb.runDir, 'summary.md'), '# 标题\n## 核心结论\n已补齐。\n');
    const okMd = cli(['validate', '--state', sb.statePath, '--task', 'bundle-md', '--phase', '01', '--tasks-dir', tasksDir], sb);
    assert.equal(okMd.status, 0, okMd.stderr);
    assert.equal(JSON.parse(okMd.stdout).validated, true);

    // 2. JSON 契约复合声明：含主 JSON、Markdown 与辅助 JSON，仅对主 JSON 跑 jsonFields 校验
    const jsonTaskDir = path.join(tasksDir, 'bundle-json');
    fs.mkdirSync(jsonTaskDir, { recursive: true });
    fs.writeFileSync(path.join(jsonTaskDir, 'prompt.md'), '# Bundle JSON\n');
    fs.writeFileSync(path.join(jsonTaskDir, 'config.json'), JSON.stringify({
      name: 'bundle-json',
      version: '1.0.0',
      phases: [{
        id: '01',
        type: 'action',
        summary: '复合 JSON 产出',
        output: { files: ['main.json', 'note.md', 'extra-meta.json'] },
      }],
    }));
    fs.writeFileSync(path.join(jsonTaskDir, 'bundle-json.output.schema.json'), JSON.stringify({
      description: '主 JSON 契约',
      outputFormat: 'json',
      document: { title: '主数据', titleFormat: '固定文本' },
      jsonFields: [{ name: 'title', type: 'string', required: true, description: '标题' }],
      sections: [{ heading: '概览', level: 2, required: true, format: 'prose' }],
    }));

    writeState(sb, {
      currentStage: ['bundle-json:01'],
      stages: { 'bundle-json': { status: 'running', dependOn: [], at: 'x' } },
    });
    const execJson = cli(['exec', '--state', sb.statePath, '--task', 'bundle-json', '--phase', '01', '--tasks-dir', tasksDir], sb);
    assert.equal(execJson.status, 0, execJson.stderr);
    assert.match(execJson.stdout, /Output Contract（产出契约：main\.json）/);
    assert.match(execJson.stdout, /`note\.md`/);

    fs.writeFileSync(path.join(sb.runDir, 'main.json'), JSON.stringify({ title: 'ok' }));
    fs.writeFileSync(path.join(sb.runDir, 'note.md'), '# note\n');
    fs.writeFileSync(path.join(sb.runDir, 'extra-meta.json'), JSON.stringify({ rendered: true })); // 无 title，不应被误判
    const okJson = cli(['validate', '--state', sb.statePath, '--task', 'bundle-json', '--phase', '01', '--tasks-dir', tasksDir], sb);
    assert.equal(okJson.status, 0, okJson.stderr);
    assert.equal(JSON.parse(okJson.stdout).validated, true);
  } finally {
    cleanup(sb);
  }
});
