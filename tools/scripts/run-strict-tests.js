#!/usr/bin/env node
'use strict';
/**
 * tools/scripts/run-strict-tests.js
 * 跨平台启用 DDO_STATE_STRICT=1 执行核心测试套件（避免 Windows PowerShell / cmd / Unix 环境变量语法差异）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TESTS_DIR = path.join(ROOT, 'tools', 'tests');

const testFiles = fs.readdirSync(TESTS_DIR)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join(TESTS_DIR, f));

const res = spawnSync(process.execPath, ['--test', ...testFiles], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, DDO_STATE_STRICT: '1' },
});

if (res.error) {
  process.stderr.write(`${res.error.message}\n`);
  process.exit(1);
}
process.exit(res.status == null ? 1 : res.status);
