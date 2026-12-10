#!/usr/bin/env node
'use strict';
// 依赖检查（DEC-E）：宿主浏览器自动化能力——Playwright CLI 可用即视为支持。
// 约定：exit 0 = 支持；非 0 = 不支持（deps check 汇总为 supported:false，不视为命令错误）。

const { spawnSync } = require('node:child_process');

const isWin = process.platform === 'win32';
const opts = { stdio: 'ignore', timeout: 15000, ...(isWin ? { shell: true } : {}) };

function ok(cmd, args) {
  const r = spawnSync(cmd, args, opts);
  return !r.error && r.status === 0;
}

// 1) 全局 playwright；2) 项目/本地依赖内的 playwright（npx --no-install 不触发下载，纯探测）
if (ok('playwright', ['--version']) || ok('npx', ['--no-install', 'playwright', '--version'])) {
  process.exitCode = 0;
} else {
  process.stderr.write('playwright CLI 不可用（全局与 npx --no-install 均未检出）\n');
  process.exitCode = 1;
}
