#!/usr/bin/env node
'use strict';
/**
 * tools/scripts/run-strict-tests.js
 * 跨平台测试运行器（通过 fs.readdirSync 展开 *.test.js，避免 Windows cmd / Node 18-20 通配符不展开，
 * 并统一跨平台注入 DDO_STATE_STRICT=1）。
 *
 * 用法：
 *   node tools/scripts/run-strict-tests.js                        # 严格模式运行 tools/tests/*.test.js
 *   node tools/scripts/run-strict-tests.js --no-strict            # 普通模式运行 tools/tests/*.test.js
 *   node tools/scripts/run-strict-tests.js --dir eval/bench/tests --no-strict
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const argv = process.argv.slice(2);
const strict = !argv.includes('--no-strict');
const dirIdx = argv.indexOf('--dir');
const relDir = dirIdx >= 0 && argv[dirIdx + 1] ? argv[dirIdx + 1] : path.join('tools', 'tests');
const testsDir = path.resolve(ROOT, relDir);

const testFiles = fs.readdirSync(testsDir)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join(testsDir, f));

const env = { ...process.env };
if (strict) env.DDO_STATE_STRICT = '1';

const res = spawnSync(process.execPath, ['--test', ...testFiles], {
  cwd: ROOT,
  stdio: 'inherit',
  env,
});

if (res.error) {
  process.stderr.write(`${res.error.message}\n`);
  process.exit(1);
}
process.exit(res.status == null ? 1 : res.status);
