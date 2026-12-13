'use strict';
// packs/media/shared/screenshot.js — 分层可选 PNG 导出（Playwright 优先 → 系统 Chrome/Edge CLI 回退 → 优雅跳过）。

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { readPngDimensions } = require('./validate-common');

const DEFAULT_TIMEOUT_MS = 30_000;

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function toFileHref(filePath) {
  return pathToFileURL(path.resolve(filePath)).href;
}

function cleanupPartialPngs(items) {
  for (const item of items) {
    if (item && item.pngPath && fs.existsSync(item.pngPath)) {
      try { fs.unlinkSync(item.pngPath); } catch { /* ignore */ }
    }
  }
}

function findSystemChrome() {
  const winLocalChrome = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
    : null;
  const candidates = process.platform === 'darwin'
    ? [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]
    : process.platform === 'win32'
      ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ...(winLocalChrome ? [winLocalChrome] : []),
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
      : [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
      ];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function tryLoadPlaywright() {
  try {
    return require('playwright');
  } catch {
    return null;
  }
}

const MAX_AUTO_HEIGHT = 16_000;
const MIN_AUTO_HEIGHT = 200;

function injectHeightProbe(htmlText) {
  const probeScript = '<script>(function(){function m(){var b=document.body,e=document.documentElement;var h=Math.ceil(Math.max(b?b.scrollHeight:0,e?e.scrollHeight:0));e.setAttribute("data-ddo-scroll-h",String(h));}window.addEventListener("load",m);m();})();</script>';
  if (/<\/body>/i.test(htmlText)) {
    return htmlText.replace(/<\/body>/i, `${probeScript}</body>`);
  }
  return `${htmlText}${probeScript}`;
}

function measureChromeDocumentHeight(chromeBin, htmlPath, width, timeoutMs) {
  const dir = path.dirname(path.resolve(htmlPath));
  const probeName = `.ddo-height-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.html`;
  const probePath = path.join(dir, probeName);
  const rawHtml = fs.readFileSync(htmlPath, 'utf8');
  fs.writeFileSync(probePath, injectHeightProbe(rawHtml), 'utf8');
  try {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      `--window-size=${width},1200`,
      '--virtual-time-budget=2500',
      '--dump-dom',
      toFileHref(probePath),
    ];
    const dom = execFileSync(chromeBin, args, {
      timeout: timeoutMs,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 20 * 1024 * 1024,
    });
    const m = String(dom || '').match(/data-ddo-scroll-h="(\d+)"/);
    const parsed = m ? Number(m[1]) : 0;
    if (!Number.isFinite(parsed) || parsed < MIN_AUTO_HEIGHT) return 2400;
    return Math.min(MAX_AUTO_HEIGHT, parsed);
  } finally {
    if (fs.existsSync(probePath)) {
      try { fs.unlinkSync(probePath); } catch { /* ignore */ }
    }
  }
}

async function exportWithPlaywright(playwright, items, timeoutMs) {
  let browser = null;
  try {
    try {
      browser = await withTimeout(playwright.chromium.launch(), timeoutMs, 'playwright.launch');
    } catch {
      browser = await withTimeout(playwright.chromium.launch({ channel: 'chrome' }), timeoutMs, 'playwright.launch(chrome)');
    }
    const outputs = [];
    for (const item of items) {
      const initHeight = item.autoHeight ? 1200 : item.height;
      const page = await browser.newPage({ viewport: { width: item.width, height: initHeight } });
      try {
        await withTimeout(
          (async () => {
            await page.goto(toFileHref(item.htmlPath), { waitUntil: 'load' });
            await page.waitForTimeout(200);
            await page.screenshot({ path: item.pngPath, fullPage: Boolean(item.autoHeight) });
          })(),
          timeoutMs,
          `screenshot(${path.basename(item.pngPath)})`,
        );
      } finally {
        await withTimeout(page.close(), 3000, 'page.close').catch(() => {});
      }
      const dim = readPngDimensions(item.pngPath);
      if (!dim) throw new Error(`Playwright 未产出有效 PNG: ${item.pngPath}`);
      outputs.push({
        pngPath: item.pngPath,
        relPath: item.relPngPath,
        width: dim.width,
        height: dim.height,
        expectedWidth: item.width,
        expectedHeight: item.autoHeight ? dim.height : item.height,
        autoHeight: Boolean(item.autoHeight),
      });
    }
    return { ok: true, engine: 'playwright', outputs };
  } finally {
    if (browser) {
      await withTimeout(browser.close(), 3000, 'browser.close').catch(() => {});
    }
  }
}

function exportWithChromeCli(chromeBin, items, timeoutMs) {
  const outputs = [];
  for (const item of items) {
    const targetHeight = item.autoHeight
      ? measureChromeDocumentHeight(chromeBin, item.htmlPath, item.width, timeoutMs)
      : item.height;
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      `--window-size=${item.width},${targetHeight}`,
      `--screenshot=${path.resolve(item.pngPath)}`,
    ];
    if (process.platform === 'win32') args.push('--high-dpi-support=1');
    args.push(toFileHref(item.htmlPath));
    execFileSync(chromeBin, args, {
      timeout: timeoutMs,
      stdio: 'ignore',
    });
    const dim = readPngDimensions(item.pngPath);
    if (!dim) throw new Error(`Chrome CLI 未产出有效 PNG: ${item.pngPath}`);
    outputs.push({
      pngPath: item.pngPath,
      relPath: item.relPngPath,
      width: dim.width,
      height: dim.height,
      expectedWidth: item.width,
      expectedHeight: targetHeight,
      autoHeight: Boolean(item.autoHeight),
    });
  }
  return { ok: true, engine: 'chrome-cli', outputs };
}

/**
 * 批量将 HTML 导出 PNG。
 * items: [{ htmlPath, pngPath, relPngPath, width, height }]
 * 返回：{ skipped, engine, reason, pngFiles, warnings }
 */
async function exportBatchPng(items, { skipPng = false, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const warnings = [];
  if (!Array.isArray(items) || !items.length) {
    return { skipped: true, engine: 'skipped', reason: '无待截图 HTML', pngFiles: [], warnings };
  }
  if (skipPng) {
    return { skipped: true, engine: 'skipped', reason: 'flag --skip-png', pngFiles: [], warnings };
  }
  if (process.env.MEDIA_SKIP_PNG === '1') {
    return { skipped: true, engine: 'skipped', reason: 'env MEDIA_SKIP_PNG=1', pngFiles: [], warnings };
  }

  const reasons = [];
  const pw = tryLoadPlaywright();
  if (pw) {
    try {
      const res = await exportWithPlaywright(pw, items, timeoutMs);
      for (const f of res.outputs) {
        if (f.width !== f.expectedWidth || f.height !== f.expectedHeight) {
          warnings.push(`PNG 尺寸与目标规格存在偏差: ${f.relPath}（实测 ${f.width}x${f.height}，期望 ${f.expectedWidth}x${f.expectedHeight}）`);
        }
      }
      return { skipped: false, engine: res.engine, reason: '', pngFiles: res.outputs, warnings };
    } catch (e) {
      cleanupPartialPngs(items);
      reasons.push(`playwright 失败: ${e.message}`);
    }
  } else {
    reasons.push('未检测到 playwright');
  }

  const chromeBin = findSystemChrome();
  if (chromeBin) {
    try {
      const res = exportWithChromeCli(chromeBin, items, timeoutMs);
      for (const f of res.outputs) {
        if (f.width !== f.expectedWidth || f.height !== f.expectedHeight) {
          warnings.push(`Chrome CLI 导出 PNG 尺寸与目标规格存在偏差: ${f.relPath}（实测 ${f.width}x${f.height}，期望 ${f.expectedWidth}x${f.expectedHeight}）`);
        }
      }
      return { skipped: false, engine: res.engine, reason: '', pngFiles: res.outputs, warnings };
    } catch (e) {
      cleanupPartialPngs(items);
      reasons.push(`Chrome CLI 失败: ${e.message}`);
    }
  } else {
    reasons.push('未检测到本机 Chrome/Chromium/Edge');
  }

  return {
    skipped: true,
    engine: 'skipped',
    reason: reasons.join('；'),
    pngFiles: [],
    warnings,
  };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  withTimeout,
  toFileHref,
  findSystemChrome,
  injectHeightProbe,
  measureChromeDocumentHeight,
  exportBatchPng,
};
