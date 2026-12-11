#!/usr/bin/env node
'use strict';
/**
 * tools/scripts/build-skill-bundle.js
 * 依据根 package.json 的 files 白名单构建精简 Skill 发行目录（排除 eval/、plugins/、docs/index.html、tools/tests/）。
 *
 * 用法：
 *   node tools/scripts/build-skill-bundle.js --dry-run        # 仅输出 JSON 清单与体积统计（零写入）
 *   node tools/scripts/build-skill-bundle.js --out <dir>      # 输出精简发行目录至 <dir>
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FORBIDDEN_PREFIXES = ['eval/', 'plugins/', 'tools/tests/', 'docs/index.html', 'packs/'];

function collectFiles(relEntry, out) {
  const clean = relEntry.replace(/\/+$/, '');
  const full = path.join(REPO_ROOT, clean);
  if (!fs.existsSync(full)) return;
  const st = fs.statSync(full);
  if (st.isFile()) {
    out.push({ rel: clean.split(path.sep).join('/'), abs: full, bytes: st.size });
    return;
  }
  if (!st.isDirectory()) return;
  for (const ent of fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (ent.name === '.DS_Store') continue;
    collectFiles(path.join(clean, ent.name), out);
  }
}

function buildManifest() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const whitelist = Array.isArray(pkg.files) ? pkg.files : [];
  if (!whitelist.length) throw new Error('package.json 缺少 files 白名单');

  const collected = [];
  collectFiles('package.json', collected);
  for (const entry of whitelist) collectFiles(entry, collected);

  // 去重并排序
  const seen = new Set();
  const files = [];
  for (const item of collected) {
    if (seen.has(item.rel)) continue;
    seen.add(item.rel);
    for (const bad of FORBIDDEN_PREFIXES) {
      if (item.rel === bad || item.rel.startsWith(bad)) {
        throw new Error(`白名单泄漏禁止目录/文件: ${item.rel}`);
      }
    }
    files.push(item);
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  return { name: pkg.name, version: pkg.version, whitelist, files, totalFiles: files.length, totalBytes };
}

function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const outIdx = argv.indexOf('--out');
  const outDir = outIdx >= 0 && argv[outIdx + 1]
    ? path.resolve(argv[outIdx + 1])
    : path.join(REPO_ROOT, '.ddo', 'dist', 'skill-bundle');

  const manifest = buildManifest();
  if (!dryRun) {
    fs.rmSync(outDir, { recursive: true, force: true });
    for (const f of manifest.files) {
      const dest = path.join(outDir, f.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(f.abs, dest);
    }
  }

  process.stdout.write(JSON.stringify({
    ok: true,
    dryRun,
    ...(dryRun ? {} : { outDir }),
    name: manifest.name,
    version: manifest.version,
    totalFiles: manifest.totalFiles,
    totalBytes: manifest.totalBytes,
    totalKB: Number((manifest.totalBytes / 1024).toFixed(1)),
    files: manifest.files.map((f) => f.rel),
  }, null, 2) + '\n');
}

main();
