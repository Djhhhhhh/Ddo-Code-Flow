#!/usr/bin/env node
'use strict';
// packs/media/scripts/render.js — 确定性平台渲染 CLI（stdout JSON / stderr 人话 / exit 0|1|2）。

const fs = require('node:fs');
const path = require('node:path');
const { readJsonSafe } = require('../shared/validate-common');
const { DEFAULT_STYLE, BUILTIN_STYLES, resolveStyle } = require('../shared/styles');
const { renderXiaohongshu, renderWechat } = require('../shared/render-html');
const { exportBatchPng, DEFAULT_TIMEOUT_MS } = require('../shared/screenshot');

function parseArgs(argv) {
  const out = { skipPng: false, timeoutMs: DEFAULT_TIMEOUT_MS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--platform') out.platform = argv[++i];
    else if (a === '--run-dir') out.runDir = argv[++i];
    else if (a === '--theme') out.theme = argv[++i];
    else if (a === '--skip-png') out.skipPng = true;
    else if (a === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (a === '--help' || a === '-h') out.help = true;
    else return { usageError: `未知参数: ${a}` };
  }
  return out;
}

function printHelp() {
  process.stderr.write(
    `用法: node packs/media/scripts/render.js --platform <xiaohongshu|wechat> --run-dir <dir> [--theme ${BUILTIN_STYLES.join('|')}|<自定义样式名>] [--skip-png] [--timeout-ms 30000]\n`,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  if (args.usageError) {
    process.stderr.write(`[用法错误] ${args.usageError}\n`);
    printHelp();
    process.exit(2);
  }
  if (!args.platform || !['xiaohongshu', 'wechat'].includes(args.platform)) {
    process.stderr.write('[用法错误] --platform 必须为 xiaohongshu 或 wechat\n');
    process.exit(2);
  }
  if (!args.runDir) {
    process.stderr.write('[用法错误] 缺少必填参数 --run-dir\n');
    process.exit(2);
  }
  if (args.theme && !resolveStyle(args.theme).ok) {
    process.stderr.write(`[用法错误] ${resolveStyle(args.theme).error}\n`);
    process.exit(2);
  }
  if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0) {
    process.stderr.write('[用法错误] --timeout-ms 必须为正整数\n');
    process.exit(2);
  }

  const runDir = path.resolve(args.runDir);
  if (!fs.existsSync(runDir) || !fs.statSync(runDir).isDirectory()) {
    process.stderr.write(`[渲染失败] runDir 不存在: ${runDir}\n`);
    process.exit(1);
  }

  const evidenceRes = readJsonSafe(path.join(runDir, 'evidence-pack.json'));
  if (!evidenceRes.ok) {
    process.stderr.write(`[渲染失败] 缺少或无法解析 evidence-pack.json: ${evidenceRes.error}\n`);
    process.exit(1);
  }
  const briefRes = readJsonSafe(path.join(runDir, 'content-brief.json'));
  const brief = briefRes.ok ? briefRes.data : {};

  const contentFile = args.platform === 'xiaohongshu' ? 'xhs-content.json' : 'wechat-content.json';
  const contentRes = readJsonSafe(path.join(runDir, contentFile));
  if (!contentRes.ok) {
    process.stderr.write(`[渲染失败] 缺少或无法解析 ${contentFile}: ${contentRes.error}\n`);
    process.exit(1);
  }

  const themeName = args.theme || brief.visualTheme || DEFAULT_STYLE;
  const renderRes = args.platform === 'xiaohongshu'
    ? renderXiaohongshu({ content: contentRes.data, evidencePack: evidenceRes.data, themeName, runDir })
    : renderWechat({ content: contentRes.data, evidencePack: evidenceRes.data, themeName, runDir });

  const shotRes = await exportBatchPng(renderRes.screenshotItems, {
    skipPng: args.skipPng,
    timeoutMs: args.timeoutMs,
  });

  const warnings = [...shotRes.warnings];
  if (shotRes.skipped) {
    warnings.push(`已跳过 PNG 导出（${shotRes.reason}），已保留全部 HTML 物料供本地预览或截图`);
  }
  if (renderRes.localImagesToUpload.length) {
    warnings.push(`公众号正文引用了 ${renderRes.localImagesToUpload.length} 张本地图片，粘贴至微信后台时需手动补传素材库: ${renderRes.localImagesToUpload.join(', ')}`);
  }

  const metaFile = `render-meta-${args.platform}.json`;
  const payload = {
    ok: true,
    platform: args.platform,
    theme: renderRes.theme,
    renderedAt: new Date().toISOString(),
    htmlFiles: renderRes.htmlFiles,
    pngFiles: shotRes.pngFiles.map((f) => ({
      path: f.relPath,
      width: f.width,
      height: f.height,
      expectedWidth: f.expectedWidth,
      expectedHeight: f.expectedHeight,
    })),
    screenshotEngine: shotRes.engine,
    screenshotSkipped: shotRes.skipped,
    skipReason: shotRes.reason,
    localImagesToUpload: renderRes.localImagesToUpload,
    metaFile,
    warnings,
  };

  fs.writeFileSync(path.join(runDir, metaFile), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  process.stderr.write(`[渲染完成] platform=${args.platform} theme=${renderRes.theme} html=${payload.htmlFiles.length} png=${payload.pngFiles.length}${shotRes.skipped ? ` (PNG skipped: ${shotRes.reason})` : ''}\n`);
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

main().catch((e) => {
  process.stderr.write(`[渲染异常] ${e && e.message ? e.message : String(e)}\n`);
  process.exit(1);
});
