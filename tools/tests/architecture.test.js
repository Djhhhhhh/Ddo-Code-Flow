'use strict';
// tools/tests/architecture.test.js — WS-6 模块化、无循环依赖与零三方依赖架构守卫。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');

const ROOT = path.resolve(__dirname, '..', '..');
const TOOLS_DIR = path.join(ROOT, 'tools');
const LIB_DIR = path.join(TOOLS_DIR, 'lib');
const CMDS_DIR = path.join(TOOLS_DIR, 'commands');
const PLUGINS_CORE_DIR = path.join(ROOT, 'plugins', 'core');
const PLUGINS_VSCODE_CORE_DIR = path.join(ROOT, 'plugins', 'vscode', 'src', '_core');
const STATE_SPEC_FILE = path.join(TOOLS_DIR, 'STATE-SPEC.md');
const { REGISTRY } = require('../cli');
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

function lineCount(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').trimEnd().split('\n').length;
}

test('CLI 模块体量守卫：tools/cli.js ≤ 300 行，各 tools/commands/*.js 与 tools/lib/*.js ≤ 400 行', () => {
  const cliLines = lineCount(path.join(TOOLS_DIR, 'cli.js'));
  assert.ok(cliLines <= 300, `tools/cli.js 超出 300 行红线（当前 ${cliLines} 行）`);

  const cmdFiles = fs.readdirSync(CMDS_DIR).filter((f) => f.endsWith('.js')).sort();
  assert.ok(cmdFiles.length >= 5, 'tools/commands/ 应包含拆分后的命令模块');
  for (const f of cmdFiles) {
    const n = lineCount(path.join(CMDS_DIR, f));
    assert.ok(n <= 400, `tools/commands/${f} 超出 400 行红线（当前 ${n} 行）`);
  }

  const libFiles = fs.readdirSync(LIB_DIR).filter((f) => f.endsWith('.js')).sort();
  assert.ok(libFiles.length >= 10, 'tools/lib/ 应包含核心库模块');
  for (const f of libFiles) {
    const n = lineCount(path.join(LIB_DIR, f));
    assert.ok(n <= 400, `tools/lib/${f} 超出 400 行红线（当前 ${n} 行）`);
  }
});

test('tools/lib 依赖图严格 DAG：零循环依赖、零惰性 require 破环', () => {
  const files = fs.readdirSync(LIB_DIR).filter((f) => f.endsWith('.js')).sort();
  const graph = new Map();

  for (const f of files) {
    const full = path.join(LIB_DIR, f);
    const src = fs.readFileSync(full, 'utf8');
    const deps = [];
    for (const m of src.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const target = m[1];
      if (!target.startsWith('.')) continue;
      const resolved = path.resolve(LIB_DIR, target.endsWith('.js') ? target : `${target}.js`);
      if (path.dirname(resolved) === LIB_DIR) {
        deps.push(path.basename(resolved));
      }
    }
    graph.set(f, [...new Set(deps)]);

    // 校验 sources.js 不反向引用 workflow.js
    if (f === 'sources.js') {
      assert.ok(!deps.includes('workflow.js'), 'sources.js 不得依赖 workflow.js（须保持单向 DAG）');
    }

    // 校验无缩进函数内惰性 require('./...') 破环（允许动态插件/钩子加载，不拦截非字面量 require(var)）
    const lines = src.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s+.*require\(\s*['"]\.\//.test(line) && !/^\s*\/\//.test(line)) {
        assert.fail(`tools/lib/${f}:${i + 1} 存在函数内惰性本地 require: ${line.trim()}`);
      }
    }
  }

  // DFS 环检测
  const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
  const stack = [];
  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) || []) {
      const st = state.get(next) || 0;
      if (st === 1) {
        const cycle = [...stack.slice(stack.indexOf(next)), next].join(' -> ');
        assert.fail(`tools/lib 存在循环依赖: ${cycle}`);
      }
      if (st === 0) dfs(next);
    }
    stack.pop();
    state.set(node, 2);
  }
  for (const f of files) {
    if ((state.get(f) || 0) === 0) dfs(f);
  }
});

test('内核零第三方运行时依赖：tools/cli.js、tools/commands/*、tools/lib/* 仅使用 Node 内建或相对路径', () => {
  const targets = [
    path.join(TOOLS_DIR, 'cli.js'),
    ...fs.readdirSync(CMDS_DIR).filter((f) => f.endsWith('.js')).map((f) => path.join(CMDS_DIR, f)),
    ...fs.readdirSync(LIB_DIR).filter((f) => f.endsWith('.js')).map((f) => path.join(LIB_DIR, f)),
  ];
  for (const f of targets) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const mod = m[1];
      const allowed = mod.startsWith('.') || BUILTINS.has(mod);
      assert.ok(allowed, `${path.relative(ROOT, f)} 引用了不允许的外部依赖: ${mod}`);
    }
  }
});

test('STATE-SPEC.md §4.2 命令矩阵与 tools/cli.js REGISTRY 双向精确同源', () => {
  const md = fs.readFileSync(STATE_SPEC_FILE, 'utf8').replace(/\r\n/g, '\n');
  const secMatch = md.match(/### 4\.2[^\n]*\n([\s\S]*?)(?=\n### 4\.3|\n## |$)/);
  assert.ok(secMatch, 'STATE-SPEC.md 缺少 ### 4.2 命令矩阵小节');
  const docCmds = [];
  for (const line of secMatch[1].split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((s) => s.trim()).filter(Boolean);
    if (!cells.length || cells[0] === '命令' || /^-+$/.test(cells[0])) continue;
    const matches = [...cells[0].matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
    docCmds.push(...matches);
  }
  const uniqueDoc = [...new Set(docCmds)].sort();
  assert.equal(docCmds.length, uniqueDoc.length, `STATE-SPEC.md §4.2 存在重复命令登记: ${docCmds.join(', ')}`);
  const cliCmds = [...new Set(REGISTRY.map((c) => c.name))].sort();
  assert.deepStrictEqual(
    uniqueDoc,
    cliCmds,
    `STATE-SPEC.md §4.2 与 cli.js REGISTRY 命令集不一致\n  仅在文档: ${uniqueDoc.filter((c) => !cliCmds.includes(c)).join(', ') || '无'}\n  仅在代码: ${cliCmds.filter((c) => !uniqueDoc.includes(c)).join(', ') || '无'}`,
  );
});

test('plugins/core 与同步产物零外部 unzip 进程调用（纯 Node ZIP 跨平台守卫）', () => {
  for (const dir of [PLUGINS_CORE_DIR, PLUGINS_VSCODE_CORE_DIR]) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
    for (const f of files) {
      const full = path.join(dir, f);
      const src = fs.readFileSync(full, 'utf8');
      assert.doesNotMatch(
        src,
        /\bspawnSync\(\s*['"]unzip['"]|\bexecFileSync\(\s*['"]unzip['"]|\bexecSync\(\s*['"]unzip\b/,
        `${path.relative(ROOT, full)} 不得调用外部 unzip 二进制`,
      );
    }
  }
});
