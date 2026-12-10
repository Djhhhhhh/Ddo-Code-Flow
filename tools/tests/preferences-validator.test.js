'use strict';
// tools/tests/preferences-validator.test.js — WS-9 验收测试：
// 1. 用户级偏好（~/.ddo/preferences.json）：无偏好时 guide 100% 向后兼容；有偏好时返回 savedDefaults 与 quickSelect；
// 2. 可插拔语义校验钩子：plan 挂载 validate.js 自动拦截 split 缺失分册、manifest 字符数失配与漏列分册；
//    spec 挂载 validate.js 拦截未替换占位符；自定义任务声明 validator 生效并支持 warnings。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const preferences = require('../lib/preferences');

const ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddo-ws9-test-'));
  const ddoHome = path.join(dir, 'ddo-home');
  const runDir = path.join(dir, 'run');
  const statePath = path.join(runDir, '.state.json');
  fs.mkdirSync(ddoHome, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  return { dir, ddoHome, runDir, statePath };
}

function cli(args, sb) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, DDO_HOME: sb.ddoHome },
  });
}

function writeState(sb, taskName, phase = '01') {
  fs.writeFileSync(sb.statePath, JSON.stringify({
    runId: '20261211-010000-ws91',
    title: 'WS-9 语义校验测试',
    startedAt: '2026-12-11T01:00:00+08:00',
    schemaVersion: 2,
    git: { mainBranch: 'main' },
    dirs: { projectRoot: sb.dir, runDir: sb.runDir },
    currentStage: [`${taskName}:${phase}`],
    stages: { [taskName]: { status: 'running', dependOn: [], at: '2026-12-11T01:00:00+08:00' } },
    atomTasks: {},
  }, null, 2));
}

function validPlanMarkdown(extraBody = '') {
  return [
    '# 示例项目 技术 Plan',
    '## 执行摘要',
    '本文档为 split 模式技术 Plan，revision 1。',
    extraBody,
    '## 范围与非目标',
    '| 事项 | 说明 | AI 索引 |',
    '|---|---|---|',
    '| 范围 | 模块化改造 | FR-1 |',
    '## 现有设计与复用基线',
    '| 能力 | 文件路径 | 符号 | 证据类型 | 采用方式 | 适用边界 | AI 索引 |',
    '|---|---|---|---|---|---|---|',
    '| 状态校验 | tools/lib/state.js | assertState | Repository Fact | 复用现有实现 | 全部命令 | DEC-1 |',
    '## 整体架构与流程',
    '```mermaid\nflowchart LR\n  A --> B\n```',
    '## 技术选型与方案对比',
    '| 方案 | 来源 | 仓库适配性 | 代价与风险 | 状态 | 结论 | AI 索引 |',
    '|---|---|---|---|---|---|---|',
    '| 方案 A | 初始 Plan | 高 | 低 | accepted | 采用 | DEC-1 |',
    '## 数据模型设计',
    '### 实体与字段',
    '无新增持久化表。',
    '### schema 与 DDL（如适用）',
    '不适用。',
    '### 状态与不变量',
    '保持 schema v2 不变量。',
    '### 迁移、兼容与回滚',
    '零迁移向后兼容。',
    '## API 接口设计',
    '| 接口/入口 | 请求 | 响应 | 错误与幂等 | 复用标准 | 实现职责 | AI 索引 |',
    '|---|---|---|---|---|---|---|',
    '| validate | --state --task | JSON | exit 1 | CLI 四通道 | flow.js | FR-1 |',
    '## 算法设计',
    '无复杂算法。',
    '## 文件变更计划',
    '| 文件/目录 | 变更职责 | 复用或依赖 | AI 索引 |',
    '|---|---|---|---|',
    '| tools/commands/flow.js | 调用 validator | output-schema.js | FR-1 |',
    '## 兼容、稳定性与回滚',
    '| 关注点 | 适用性 | 设计/理由 | 回滚信号 | AI 索引 |',
    '|---|---|---|---|---|',
    '| 向后兼容 | 适用 | 可选字段 | 单测失败 | AC-1 |',
    '## Verification Anchor',
    '| 需验证契约 | 可观察结果 | 证据位置 | AI 索引 |',
    '|---|---|---|---|',
    '| split 校验 | 缺分册拦截 | validate.js | AC-1 |',
    '## 开放问题与 Spec 对应',
    '| 问题 | 确定答案或阻塞原因 | 解决位置 | AI 索引 |',
    '|---|---|---|---|',
    '| BQ-1 | 已确认 | DEC-1 | BQ-1 |',
    '## 风险与下游交接',
    '按 manifest 读取 current 分册。',
    '## 用户确认',
    '- 同意 / 修改：<反馈> / 提问：<问题> / 归档',
  ].join('\n');
}

const VALID_SPEC = [
  '# 示例 Spec',
  '## 对齐摘要',
  '- 支持语义校验钩子',
  '## 用户目标',
  '- 提升校验准确度',
  '## 范围与非目标',
  '### In Scope',
  '- validate.js 扩展点',
  '### Non-goals',
  '- 引入第三方依赖',
  '## 需求对齐',
  '| ID | Agent 对需求的理解 | 来源 | 成功结果 |',
  '|---|---|---|---|',
  '| FR-1 | 支持 validate.js | 需求 | AC-1 |',
  '## 成功结果',
  '| ID | 用户可观察的结果 | Validates | 来源 |',
  '|---|---|---|---|',
  '| AC-1 | 拦截语义问题 | FR-1 | 需求 |',
  '## 用户确认',
  '等待用户批准。',
].join('\n');

test('用户级启动偏好：无 preferences.json 时 guide 100% 向后兼容；有偏好时返回 savedDefaults 与快选提示', () => {
  const sb = sandbox();
  const prevHome = process.env.DDO_HOME;
  process.env.DDO_HOME = sb.ddoHome;
  try {
    // 1. 无 preferences.json：不含 savedDefaults / quickSelect
    const g1 = cli(['guide'], sb);
    assert.equal(g1.status, 0, g1.stderr);
    const out1 = JSON.parse(g1.stdout);
    assert.equal('savedDefaults' in out1, false);
    assert.equal('quickSelect' in out1, false);
    assert.equal(out1.questions.length, 5);

    // 2. 写入偏好并校验 readPreferences / writePreferences
    const written = preferences.writePreferences({ worktree: 'none', workflow: 'basic', type: 'feat', home: '正常' });
    assert.deepEqual(written, { worktree: 'none', workflow: 'basic', type: 'feat', home: '正常' });
    assert.deepEqual(preferences.readPreferences(), written);

    // 3. 有偏好时 guide 返回 savedDefaults 与 quickSelect，同时仍保留完整五问与人工确认红线
    const g2 = cli(['guide'], sb);
    assert.equal(g2.status, 0, g2.stderr);
    const out2 = JSON.parse(g2.stdout);
    assert.deepEqual(out2.savedDefaults, { worktree: 'none', workflow: 'basic', type: 'feat', home: '正常' });
    assert.ok(out2.quickSelect && out2.quickSelect.summary.includes('workflow=basic'));
    assert.match(out2.quickSelect.hint, /显式确认/);
    assert.equal(out2.questions.length, 5);

    // 4. 非法偏好写入 fail-fast；损坏文件只读降级不阻断 guide
    assert.throws(() => preferences.writePreferences({ worktree: 'invalid-mode' }), /worktree 非法/);
    fs.writeFileSync(preferences.preferencesPath(), '{not-json');
    assert.equal(preferences.readPreferences(), null);
    assert.equal(cli(['guide'], sb).status, 0);
  } finally {
    if (prevHome === undefined) delete process.env.DDO_HOME;
    else process.env.DDO_HOME = prevHome;
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('plan 任务挂载 validate.js：自动拦截 split 缺失分册、manifest 字符数失配与漏列分册', () => {
  const sb = sandbox();
  try {
    writeState(sb, 'plan', '01');
    const plansDir = path.join(sb.runDir, 'plans');
    fs.mkdirSync(plansDir, { recursive: true });
    const part1Content = '# 分册 01：架构与数据模型\n\n这是真实的技术设计分册内容，确保长度与 manifest 一致。\n';
    fs.writeFileSync(path.join(plansDir, '01-arch.md'), part1Content);
    const actualLen = [...part1Content].length;

    // 1. 合法 split plan（文件存在 + manifest 字符数一致）→ exit 0
    const manifestOk = [
      '### Parts Manifest',
      '| # | 文档 | 职责 | 字符数 | 状态 | AI 索引 |',
      '|---|---|---|---|---|---|',
      `| 01 | \`plans/01-arch.md\` | 架构设计 | ${actualLen} | current | DEC-1 |`,
    ].join('\n');
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), validPlanMarkdown(manifestOk));
    const rOk = cli(['validate', '--state', sb.statePath, '--task', 'plan', '--phase', '01'], sb);
    assert.equal(rOk.status, 0, `${rOk.stdout}\n${rOk.stderr}`);
    assert.deepEqual(JSON.parse(rOk.stdout), { validated: true });

    // 2. 缺失分册（manifest 引用 plans/02-api.md 但磁盘不存在）→ exit 1
    const manifestMissing = `${manifestOk}\n| 02 | \`plans/02-api.md\` | 接口设计 | 200 | current | FR-1 |`;
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), validPlanMarkdown(manifestMissing));
    const rMissing = cli(['validate', '--state', sb.statePath, '--task', 'plan', '--phase', '01'], sb);
    assert.equal(rMissing.status, 1);
    assert.ok(JSON.parse(rMissing.stdout).errors.some((e) => e.includes('split 分册缺失') && e.includes('plans/02-api.md')));

    // 3. manifest 字符数严重失配（声明 9999 字符 vs 实际几十字符）→ exit 1
    const manifestBadChars = [
      '### Parts Manifest',
      '| # | 文档 | 职责 | 字符数 | 状态 | AI 索引 |',
      '|---|---|---|---|---|---|',
      '| 01 | `plans/01-arch.md` | 架构设计 | 9999 | current | DEC-1 |',
    ].join('\n');
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), validPlanMarkdown(manifestBadChars));
    const rChars = cli(['validate', '--state', sb.statePath, '--task', 'plan', '--phase', '01'], sb);
    assert.equal(rChars.status, 1);
    assert.ok(JSON.parse(rChars.stdout).errors.some((e) => e.includes('字符数失配')));

    // 4. 磁盘存在未登记的孤立分册 → exit 1
    fs.writeFileSync(path.join(sb.runDir, 'plan.md'), validPlanMarkdown(manifestOk));
    fs.writeFileSync(path.join(plansDir, '02-orphan.md'), '# 未登记分册\n');
    const rOrphan = cli(['validate', '--state', sb.statePath, '--task', 'plan', '--phase', '01'], sb);
    assert.equal(rOrphan.status, 1);
    assert.ok(JSON.parse(rOrphan.stdout).errors.some((e) => e.includes('漏列分册') && e.includes('02-orphan.md')));
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('spec 任务挂载 validate.js 与自定义 validator：拦截未替换占位符、忽略代码块内示例并支持 warnings', () => {
  const sb = sandbox();
  try {
    writeState(sb, 'spec', '01');
    // 含未替换占位符 → exit 1
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), VALID_SPEC.replace('# 示例 Spec', '# {{ 项目名称 }} Spec'));
    const rBad = cli(['validate', '--state', sb.statePath, '--task', 'spec', '--phase', '01'], sb);
    assert.equal(rBad.status, 1);
    assert.ok(JSON.parse(rBad.stdout).errors.some((e) => e.includes('未替换占位符')));

    // 代码块内的 {{ var }} 不误报 → exit 0
    fs.writeFileSync(path.join(sb.runDir, 'spec.md'), `${VALID_SPEC}\n\`\`\`text\n{{ example_template }}\n\`\`\`\n`);
    const rCode = cli(['validate', '--state', sb.statePath, '--task', 'spec', '--phase', '01'], sb);
    assert.equal(rCode.status, 0, rCode.stderr);

    // 自定义任务挂载自定义 validator 名称 + 返回 warnings
    const tasksDir = path.join(sb.dir, 'tasks');
    const demoDir = path.join(tasksDir, 'custom-sem');
    fs.mkdirSync(demoDir, { recursive: true });
    fs.writeFileSync(path.join(demoDir, 'prompt.md'), '# custom-sem\n');
    fs.writeFileSync(path.join(demoDir, 'config.json'), JSON.stringify({
      name: 'custom-sem',
      version: '1.0.0',
      validator: 'check-sem.js',
      output: 'out.md',
    }));
    fs.writeFileSync(path.join(demoDir, 'check-sem.js'), `
      'use strict';
      module.exports = ({ files }) => ({
        ok: true,
        errors: [],
        warnings: ['checked:' + files.length],
      });
    `);
    writeState(sb, 'custom-sem', '01');
    fs.writeFileSync(path.join(sb.runDir, 'out.md'), '# ok\n');
    const rWarn = cli(['validate', '--state', sb.statePath, '--task', 'custom-sem', '--tasks-dir', tasksDir], sb);
    assert.equal(rWarn.status, 0, rWarn.stderr);
    const wOut = JSON.parse(rWarn.stdout);
    assert.equal(wOut.validated, true);
    assert.deepEqual(wOut.warnings, ['checked:1']);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});
