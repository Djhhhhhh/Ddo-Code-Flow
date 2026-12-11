'use strict';
// tools/tests/skill-consistency.test.js — SKILL.md ↔ CLI 命令面一致性测试。
//
// 契约（fix/20261031-190338-e4e2 plan DEC-4）：
//   1. SKILL.md 中的 exec/validate 用法必须与引擎实际语法一致
//      （--task <任务名> --phase <相位>，不允许 `--task "<stageId>"` 旧形态）；
//   2. SKILL.md 中通过 `tools/cli.js` 显式调用的命令必须存在于 `cli.js --help`
//      注册的命令面（顶层动词与「域 子命令」）；
//   3. SKILL.md 必须保留「引用关系」section（入口 ↔ 引擎权威来源的定义落点）。
//
// 断言只覆盖稳定契约（命令存在性、用法语法、section 存在性），不匹配具体文案。
//
// 运行：node --test tools/tests/

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'cli.js');
const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'SKILL.md');
const README_ZH = path.join(ROOT, 'README.md');
const README_EN = path.join(ROOT, 'docs', 'README.en.md');
const EVAL_README = path.join(ROOT, 'eval', 'README.md');

function skillMd() {
  return fs.readFileSync(SKILL, 'utf8');
}

function registryNames(helpText) {
  // 解析总览「命令:」区块内登记的命令名（4 空格缩进行首的命令词/域子命令）。
  const names = new Set();
  const re = /^ {4}([a-z]+(?: [a-z]+)?)\s*/gm;
  let m;
  while ((m = re.exec(helpText)) !== null) names.add(m[1].trim());
  return names;
}

test('SKILL.md 的 exec/validate 用法与引擎语法一致', () => {
  const md = skillMd();
  const usageLines = md.split('\n').filter((l) => /cli\.js" (exec|validate)/.test(l));
  assert.ok(usageLines.length > 0, 'SKILL.md 应至少展示一处 exec/validate 调用');
  for (const line of usageLines) {
    assert.match(line, /--task/, `用法行缺少 --task: ${line}`);
    assert.match(line, /--phase/, `用法行缺少 --phase: ${line}`);
  }
  assert.doesNotMatch(md, /--task "<[^"]*"/, 'SKILL.md 不得再出现 --task "<stageId>" 旧用法');
});

test('SKILL.md 显式调用的命令都存在于 CLI 命令面', () => {
  const md = skillMd();
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, 'cli.js --help 应成功');
  const registry = registryNames(help.stdout);
  assert.ok(registry.size > 0, '命令面解析应得到非空注册表');

  const invoked = new Set();
  const re = /cli\.js" ([a-z]+(?: [a-z]+)?)/g;
  let m;
  while ((m = re.exec(md)) !== null) {
    // 跳过占位符形态（如 <命令>）与 --help 等旗标
    const tok = m[1].trim();
    if (tok.startsWith('<') || tok.startsWith('--')) continue;
    invoked.add(tok);
  }
  assert.ok(invoked.size > 0, '应解析到至少一个显式命令调用');
  for (const cmd of invoked) {
    assert.ok(
      registry.has(cmd) || [...registry].some((r) => r.startsWith(`${cmd} `)),
      `SKILL.md 调用的命令不在 CLI 命令面: ${cmd}`,
    );
  }
});

test('SKILL.md 保留「引用关系」section', () => {
  const md = skillMd();
  assert.match(md, /^## 引用关系$/m, 'SKILL.md 应含「## 引用关系」小节');
  assert.match(md, /--help/, '引用关系应指向引擎 --help 权威来源');
});

function extractCommandTableNames(md, headingRe) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => headingRe.test(l));
  assert.ok(start >= 0, `未找到命令参考章节: ${headingRe}`);
  const names = new Set();
  let inTable = false;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s+/.test(line)) break;
    if (/^\|/.test(line)) {
      inTable = true;
      const firstCell = line.split('|')[1] || '';
      for (const m of firstCell.matchAll(/`([a-z]+(?: [a-z]+)?)`/g)) {
        names.add(m[1].trim());
      }
    } else if (inTable && line.trim() === '') {
      break;
    }
  }
  return names;
}

function checkRelativeLinks(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  // 剔除围栏代码块内的伪链接示例
  const stripped = raw.replace(/```[\s\S]*?```/g, '');
  const dir = path.dirname(filePath);
  const broken = [];
  const targets = [];

  for (const m of stripped.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    targets.push(m[1]);
  }
  for (const m of stripped.matchAll(/\b(?:href|src)=["']([^"']+)["']/g)) {
    targets.push(m[1]);
  }

  for (const rawTarget of targets) {
    if (/^(https?:|mailto:|data:|#)/i.test(rawTarget)) continue;
    const clean = rawTarget.split('#')[0].split('?')[0];
    if (!clean) continue;
    const resolved = path.resolve(dir, clean);
    if (!fs.existsSync(resolved)) {
      broken.push(`${rawTarget} -> ${path.relative(ROOT, resolved)}`);
    }
  }
  return broken;
}

test('README.md 与 docs/README.en.md 命令参考表与 CLI --help 注册集合一致', () => {
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  const expected = [...registryNames(help.stdout)].sort();

  const zhNames = [...extractCommandTableNames(fs.readFileSync(README_ZH, 'utf8'), /^## 命令参考$/)].sort();
  const enNames = [...extractCommandTableNames(fs.readFileSync(README_EN, 'utf8'), /^## Command reference$/)].sort();
  assert.deepEqual(zhNames, expected, 'README.md 命令参考表应与 cli.js --help 一致');
  assert.deepEqual(enNames, expected, 'docs/README.en.md Command reference 应与 cli.js --help 一致');
});

test('README.md、docs/README.en.md 与 eval/README.md 相对路径链接全部有效（零死链）', () => {
  for (const doc of [README_ZH, README_EN, EVAL_README]) {
    const broken = checkRelativeLinks(doc);
    assert.deepEqual(broken, [], `${path.relative(ROOT, doc)} 存在断链: ${broken.join(', ')}`);
  }
});

test('根工程配置与零运行时依赖红线', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0, '根 package.json 不得声明第三方 runtime dependencies');
  assert.ok(fs.existsSync(path.join(ROOT, 'AGENTS.md')), '根目录应存在 AGENTS.md');
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'CHANGELOG.md')), 'docs/ 目录应存在 CHANGELOG.md');
  assert.ok(!fs.existsSync(path.join(ROOT, 'CHANGELOG.md')), '根目录不应残留 CHANGELOG.md');
  const agentsLines = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8').trim().split('\n').length;
  assert.ok(agentsLines <= 120, `AGENTS.md 应保持精炼（≤ 120 行，当前 ${agentsLines} 行）`);
});
