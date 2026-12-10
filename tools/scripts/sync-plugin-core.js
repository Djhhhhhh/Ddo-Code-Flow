#!/usr/bin/env node
'use strict';
/**
 * tools/scripts/sync-plugin-core.js
 * 将唯一真相源 plugins/core/*.js 单向同步至 plugins/vscode/src/_core/（突破 vsce 跨父目录打包限制）。
 *
 * 用法：
 *   node tools/scripts/sync-plugin-core.js          # 同步（覆写目标并清理多余旧文件）
 *   node tools/scripts/sync-plugin-core.js --check  # 校验逐字节一致（CI 守卫，任一差异 exit 1）
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CORE_DIR = path.join(REPO_ROOT, 'plugins', 'core');
const TARGET_DIR = path.join(REPO_ROOT, 'plugins', 'vscode', 'src', '_core');
const HEADER = '// AUTO-GENERATED FROM plugins/core - DO NOT EDIT\n';

function listCoreFiles() {
  if (!fs.existsSync(CORE_DIR)) {
    throw new Error(`plugins/core directory not found: ${CORE_DIR}`);
  }
  return fs.readdirSync(CORE_DIR)
    .filter((f) => f.endsWith('.js'))
    .sort();
}

function expectedContent(fileName) {
  const raw = fs.readFileSync(path.join(CORE_DIR, fileName), 'utf8').replace(/\r\n/g, '\n');
  return HEADER + raw;
}

function check() {
  const coreFiles = listCoreFiles();
  const errors = [];
  if (!fs.existsSync(TARGET_DIR)) {
    errors.push(`Missing target directory: ${path.relative(REPO_ROOT, TARGET_DIR)}`);
  } else {
    const targetFiles = fs.readdirSync(TARGET_DIR).filter((f) => f.endsWith('.js')).sort();
    for (const f of targetFiles) {
      if (!coreFiles.includes(f)) {
        errors.push(`Stale generated file not in plugins/core: ${path.relative(REPO_ROOT, path.join(TARGET_DIR, f))}`);
      }
    }
    for (const f of coreFiles) {
      const targetPath = path.join(TARGET_DIR, f);
      if (!fs.existsSync(targetPath)) {
        errors.push(`Missing synced file: ${path.relative(REPO_ROOT, targetPath)}`);
        continue;
      }
      const actual = fs.readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n');
      const expected = expectedContent(f);
      if (actual !== expected) {
        errors.push(`Drift detected in ${path.relative(REPO_ROOT, targetPath)} (run: node tools/scripts/sync-plugin-core.js)`);
      }
    }
  }
  if (errors.length) {
    for (const err of errors) process.stderr.write(`[sync-plugin-core] ${err}\n`);
    process.exit(1);
  }
  process.stdout.write(`[sync-plugin-core] OK (${coreFiles.length} files in sync)\n`);
}

function sync() {
  const coreFiles = listCoreFiles();
  fs.mkdirSync(TARGET_DIR, { recursive: true });
  for (const f of fs.readdirSync(TARGET_DIR)) {
    if (f.endsWith('.js') && !coreFiles.includes(f)) {
      fs.unlinkSync(path.join(TARGET_DIR, f));
    }
  }
  for (const f of coreFiles) {
    fs.writeFileSync(path.join(TARGET_DIR, f), expectedContent(f), 'utf8');
  }
  process.stdout.write(`[sync-plugin-core] Synced ${coreFiles.length} files to ${path.relative(REPO_ROOT, TARGET_DIR)}\n`);
}

if (process.argv.includes('--check')) {
  check();
} else {
  sync();
}
