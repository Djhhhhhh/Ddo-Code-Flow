'use strict';
// 报告单向渲染（issue #94 报告层重构）：metrics/*.json → 核心集报告（card / summary）。
// 渲染器不改数据、不做聚合判断；固定声明（小样本/诚实边界/token 口径）唯一事实源 = 本文件
// declarationsFor(n)（FR-6 文案单源：cli.js 与 forms.js 一律引用，不得内嵌副本）。
// 平台形式（sheet/wechat/xiaohongshu）的模板与渲染器归属 forms.js + atom-tasks/report-<form>/
// （FR-2 模板随任务走）；本目录 templates/ 仅保留核心集模板。

const fs = require('node:fs');
const path = require('node:path');

const TEMPLATES_DIR = path.join(__dirname, 'templates');

const HONESTY = '> **诚实边界**：Ddo-Code-Flow 不适用于过于简单的任务。单点、低风险、裸模型一把梭即可正确的任务，工作流引入开销，结果不升甚至略降——此为预期结论，如实记录，不包装为正向增益。';
const TOKEN_CALIBER = '> **token 口径**：仅用于同模型 A/B 对照，跨模型不可比；ddo 更高是预期代价，重点看代价是否换来收益；缓存命中抬高名义 token（已标注缓存量）；流式响应可能漏记（漏记行单列，不代入合计）。';
const TOKEN_CALIBER_SINGLE = '> **token 口径**：单臂轮次（仅 baseline 臂），token 为该臂绝对消耗，无对照倍率；缓存命中抬高名义 token（已标注缓存量）；流式响应可能漏记（漏记行单列，不代入合计）。';

/** 小样本声明（题数参数化，issue #94 DEC-6：删除「2–3 题」硬编码）。 */
const smallSampleDecl = (n) => `> ⚠️ **小样本声明**：${n} 题小样本，体感参考，不代表全面测评。`;

/** 固定声明三段，一切报告形式的唯一来源（forms.js 平台物料同样引用）。
 *  opts.singleArm = true 时 token 口径换单臂变体（绝对消耗，无对照）；其余两段两模式共用。 */
function declarationsFor(n, opts = {}) {
  const caliber = opts.singleArm ? TOKEN_CALIBER_SINGLE : TOKEN_CALIBER;
  return [smallSampleDecl(n), HONESTY, caliber].join('\n>\n').replace(/^>/, '>');
}

const fill = (tpl, ctx) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in ctx ? String(ctx[k]) : `{{${k}}}`));
const loadTpl = (name) => fs.readFileSync(path.join(TEMPLATES_DIR, name), 'utf8');
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/**
 * 预期行为对照（issue #94 DEC-5：card 结论区改对照表，报告止于数据）。
 * 机械查表（渲染层不做判断）：behavior 关键词 → 过程信号；命中取该臂 binary（有/无/n/a），
 * 未命中如实标注无对应信号。映射规则单一声明于此，任务与文档引用不复制。
 */
const BEHAVIOR_SIGNAL_MAP = [
  [/checklist|对照/, '先对齐再动手'],
  [/运行|自检|截图/, '交付前自检'],
  [/假设|澄清/, '模糊处停下来'],
  [/仅限|白名单|相关实现/, '改动范围受控'],
  [/阶段验证|验证记录/, '阶段纪律'],
];

function behaviorsTable({ expectedBehaviors, process, arms }) {
  const ARMS = arms && arms.length ? arms : ['baseline', 'ddo'];
  const singleArm = !ARMS.includes('ddo');
  const signals = (process && process.signals) || [];
  const cell = (signalName, arm) => {
    const sig = signals.find((s) => s.signal === signalName);
    const row = sig && sig.rows.find((r) => r.arm === arm);
    if (!row) return '—';
    return row.binary === null ? 'n/a' : row.binary ? '有' : '无';
  };
  const header = singleArm
    ? '| 预期行为（qpack.meta.expectedBehaviors） | baseline |\n|---|---|'
    : '| 预期行为（qpack.meta.expectedBehaviors） | 纯 prompt | + Ddo |\n|---|---|---|';
  if (!expectedBehaviors || !expectedBehaviors.length) {
    return `${header}\n| —（qpack 未登记 expectedBehaviors） | —${singleArm ? '' : ' | —'} |`;
  }
  const rows = expectedBehaviors.map((b) => {
    const hit = BEHAVIOR_SIGNAL_MAP.find(([re]) => re.test(b));
    if (!hit) return `| ${b} | —（无对应信号）${singleArm ? '' : ' | —（无对应信号）'} |`;
    return `| ${b} | ${cell(hit[1], 'baseline')}${singleArm ? '' : ` | ${cell(hit[1], 'ddo')}`} |`;
  });
  return [header, ...rows].join('\n');
}

/** 每题卡片（markdown）。输入：{model, qName, qTitle, form, result, process, token, armReportDirs, expectedBehaviors, taskCount, arms}
 *  arms 缺省 = 双臂（旧数据兼容）；['baseline'] 单臂时列头/对照量按臂表派生，无 ddo 列与对照符号。 */
function renderCard({ model, qName, qTitle, result, process, token, form, armReportDirs, expectedBehaviors, taskCount, arms }) {
  const ARMS = arms && arms.length ? arms : ['baseline', 'ddo'];
  const singleArm = !ARMS.includes('ddo');
  // 直观区
  const hybrid = result.scope === 'machine-only';
  const shotRows = () => {
    const byArm = ARMS.map((arm) => new Map((result.raw?.[arm]?.hybrid?.shots || [])
      .filter((shot) => /^[a-z][a-z0-9-]*$/.test(shot.id) && shot.file === `shots/${shot.id}.png`)
      .map((shot) => [shot.id, shot])));
    const ids = new Set(byArm.flatMap((shots) => [...shots.keys()]));
    const label = (v) => String(v).replace(/[|\r\n]/g, ' ');
    return [...ids].map((id) => {
      const s = byArm.map((shots) => shots.get(id));
      const cells = s.map((item, i) => item ? `![](${qName}/${ARMS[i]}/${item.file})` : '未取证');
      return `| ${label((s[0] || s[s.length - 1]).label || id)} | ${cells.join(' | ')} |`;
    });
  };
  const armColHead = singleArm ? '| 操作或机位 | baseline |' : '| 操作或机位 | 纯 prompt | + Ddo |';
  const armColSep = singleArm ? '|---|---|' : '|---|---|---|';
  const visual = hybrid
    ? ['### 直观区（实际操作取证）', '', ...(result.dryRun ? ['> 测试桩截图，只用于链路自验。', ''] : []),
      armColHead, armColSep, ...(() => { const rows = shotRows(); return rows.length ? rows : [singleArm ? '| — | 未取证 |' : '| — | 未取证 | 未取证 |']; })()].join('\n')
    : form === 'page'
    ? [
      `### 直观区（初始 / 拖拽旋转 / 窄屏 / 两帧差分，${singleArm ? '单臂' : '两臂对照'}）`,
      '',
      singleArm ? '| 视角 | baseline |' : '| 视角 | 纯 prompt | + Ddo |',
      singleArm ? '|---|---|' : '|---|---|---|',
      `| 初始 | ![](baseline/shots/initial.png)${singleArm ? '' : ' | ![](ddo/shots/initial.png)'} |`,
      `| 旋转 | ![](baseline/shots/rotated.png)${singleArm ? '' : ' | ![](ddo/shots/rotated.png)'} |`,
      `| 窄屏 375px | ![](baseline/shots/narrow.png)${singleArm ? '' : ' | ![](ddo/shots/narrow.png)'} |`,
      `| 两帧差分 | ![](baseline/shots/frame-a.png)→![](baseline/shots/frame-b.png)${singleArm ? '' : ' | ![](ddo/shots/frame-a.png)→![](ddo/shots/frame-b.png)'} |`,
    ].join('\n')
    : ['### 直观区（产物清单）', '', ...ARMS.map((arm) => `- ${arm}：见 ${armReportDirs[arm]}`)].join('\n');

  // 量化区
  const rows = [];
  const rb = result.baseline; const rd = result.ddo;
  if (hybrid) {
    const describe = (arm) => arm.ok ? `${arm.pass}/${arm.total}` : arm.status === 'not-delivered' ? '未交付' : '未取证';
    rows.push(`| 自动子集（非完整规格） | ${describe(rb)}${singleArm ? '' : ` | ${describe(rd)}`} |`);
    rows.push(singleArm ? '| 完整规格 | 待复核（agent 复核链） |' : '| 24 项完整规格 | 待人工复核 | 待人工复核 |');
  } else if (form === 'page') {
    rows.push(`| 规格达标项 | ${rb.ok ? `${rb.pass}/${rb.total}` : '失败'}${singleArm ? '' : ` | ${rd.ok ? `${rd.pass}/${rd.total}` : '失败'}`} |`);
    const bFps = rb.ok ? rb.fps : '-'; const dFps = !singleArm && rd.ok ? rd.fps : '-';
    rows.push(`| 帧率（参考档） | ${bFps}${singleArm ? '' : ` | ${dFps}`} |`);
  } else {
    rows.push(`| 验收用例通过 | ${rb.ok ? rb.acceptance : '失败'}${singleArm ? '' : ` | ${rd.ok ? rd.acceptance : '失败'}`} |`);
    rows.push(`| 回归测试通过 | ${rb.ok ? rb.regression : '失败'}${singleArm ? '' : ` | ${rd.ok ? rd.regression : '失败'}`} |`);
    rows.push(`| 改动文件数 | ${rb.ok ? rb.changedFiles : '-'}${singleArm ? '' : ` | ${rd.ok ? rd.changedFiles : '-'}`} |`);
    rows.push(`| 越界改动文件数 | ${rb.ok ? rb.outOfScopeFiles : '-'}${singleArm ? '' : ` | ${rd.ok ? rd.outOfScopeFiles : '-'}`} |`);
  }
  for (const sig of (process && process.signals) || []) {
    if (sig.signal === '澄清对称性') continue; // 有效性自检，入汇总页
    const b = sig.rows.find((r) => r.arm === 'baseline');
    const d = singleArm ? null : sig.rows.find((r) => r.arm === 'ddo');
    const cell = (r) => r == null ? '—' : `${r.binary === null ? 'n/a' : r.binary ? '有' : '无'}${r.negative && Object.values(r.negative)[0] > 0 ? `（负面计数 ${JSON.stringify(r.negative)}）` : ''}`;
    rows.push(`| 过程·${sig.signal} | ${cell(b)}${singleArm ? '' : ` | ${cell(d)}`} |`);
  }
  const quant = ['', singleArm ? '| 指标 | baseline |' : '| 指标 | 纯 prompt | + Ddo |', singleArm ? '|---|---|' : '|---|---|---|', ...rows].join('\n');

  // token 行
  const g = (key) => (token.groups || []).find((x) => x.key === key) || {};
  const bt = g('baseline'); const dt = g('ddo');
  const ratio = !singleArm && bt.total_tokens > 0 && dt.total_tokens > 0 ? `（×${(dt.total_tokens / bt.total_tokens).toFixed(1)}）` : '';
  const tokenLine = singleArm
    ? `**token 合计**：baseline ${fmtK(bt.total_tokens || 0)}${token.simulated ? '（dry-run 模拟值）' : ''}`
    : `**token 合计**：纯 prompt ${fmtK(bt.total_tokens || 0)} · + Ddo ${fmtK(dt.total_tokens || 0)}${ratio}${token.simulated ? '（dry-run 模拟值）' : ''}`;

  const md = fill(loadTpl('card.md.tmpl'), {
    title: `${model} · ${qTitle || qName}`,
    visual, quant, tokenLine,
    behaviors: behaviorsTable({ expectedBehaviors, process, arms: ARMS }),
    declarations: declarationsFor(taskCount, { singleArm }),
  });
  return md;
}

/** 汇总页（markdown，DEC-8 平铺表按题序）。输入：{model, cards: [{qName,form,track,result,tokenLineShort}], symmetry, dryRun, taskCount, arms}
 *  arms=['baseline'] 单臂：delta 列为 baseline 读数、对称性行不适用；双臂输出逐字保持现状。 */
function renderSummary({ model, cards, dryRun, taskCount, arms }) {
  const singleArm = arms ? !arms.includes('ddo') : false;
  const tableRows = cards.map((c) => {
    const delta = c.result && c.result.delta && c.result.delta.结果层 ? c.result.delta.结果层 : '（结果层关闭）';
    return `| ${c.qName} | ${c.form} | ${c.track || '—'} | ${delta} | ${c.tokenLineShort || ''} |`;
  }).join('\n');
  const sym = singleArm
    ? '不适用（单臂轮次，无两臂应答对照）'
    : cards.every((c) => !c.symmetry || c.symmetry.includes('一致'))
      ? '一致（两臂应答均可追溯同一冻结清单或显式标注回退）'
      : '存在不一致——见各题 process.json 明细';
  const md = fill(loadTpl('summary.md.tmpl'), {
    model,
    tableRows,
    symmetry: sym,
    dryRunNote: dryRun ? '> 本轮为 **dry-run**（stub 会话）：数字为链路自验用模拟值，不代表模型表现。\n' : '',
    declarations: declarationsFor(taskCount, { singleArm }),
  });
  return md;
}

/** chromium 截图导出（playwright 可用时；bundled 缺失回退本机 Chrome 通道；再失败返回 { skipped }）。
 *  viewport：{width, height?}；fullPage=true 全页高；clip：{x,y,width,height} 分段切片（F2 长图分段用）。
 *  全程限时 EXPORT_TIMEOUT_MS（含浏览器启动与截图——浏览器/CDP 挂起时降级 skipped，不阻塞任务）；
 *  环境变量 BENCH_SKIP_PNG=1 直接跳过（单测用，PNG 由 dry-run 手工链路验证覆盖）。 */
const EXPORT_TIMEOUT_MS = 30_000;
const withTimeout = (p, ms, label) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms)),
]);

/** 关闭浏览器（限时尽力而为：CDP 楔死时 close 本身可能挂起，不阻塞调用方）。 */
const closeBrowser = (browser) => (browser ? withTimeout(browser.close(), 3000, 'browser.close').catch(() => {}) : Promise.resolve());

/** viewport 归一化：height 缺省补 720（playwright 要求整数；fullPage 截图不受视口高影响）。 */
const normViewport = (viewport) => ({
  width: (viewport && viewport.width) || 1080,
  height: (viewport && viewport.height) || 720,
});

async function launchBrowser() {
  const { chromium } = require('playwright');
  try {
    return await chromium.launch();
  } catch (e0) {
    return chromium.launch({ channel: 'chrome' });
  }
}

async function exportPng(htmlPath, pngPath, viewport, { fullPage = false, clip = null } = {}) {
  if (process.env.BENCH_SKIP_PNG === '1') return { skipped: true, reason: 'env BENCH_SKIP_PNG=1（单测跳过 PNG）' };
  let browser = null;
  try {
    const work = (async () => {
      browser = await launchBrowser();
      const page = await browser.newPage({ viewport: normViewport(viewport) });
      await page.goto('file://' + path.resolve(htmlPath));
      await page.waitForTimeout(500);
      await page.screenshot({ path: pngPath, fullPage: fullPage || viewport == null, clip: clip || undefined });
    })();
    await withTimeout(work, EXPORT_TIMEOUT_MS, 'exportPng');
    await closeBrowser(browser);
    const size = pngSize(pngPath); // 结构化返回实际尺寸（导出失败原因经 skipped+reason 返回）
    return { ok: true, pngPath, width: size ? size.width : null, height: size ? size.height : null };
  } catch (e) {
    await closeBrowser(browser);
    return { skipped: true, reason: String((e && e.message) || e) };
  }
}

/** 读取 PNG 文件头（IHDR）实际宽高（issue #101 VA-06：以产物文件头为准核对尺寸）；不可读/非 PNG 返回 null。 */
function pngSize(pngPath) {
  let fd = null;
  try {
    fd = fs.openSync(pngPath, 'r');
    const buf = Buffer.alloc(24);
    const n = fs.readSync(fd, buf, 0, 24, 0);
    if (n < 24 || buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } catch {
    return null;
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch { /* 尽力而为 */ } }
  }
}

/** 测量 HTML 渲染后全页高度（F2 分段预算用；失败或超时返回 null——调用方按单图回退）。 */
async function measurePageHeight(htmlPath, viewport) {
  if (process.env.BENCH_SKIP_PNG === '1') return null;
  let browser = null;
  try {
    const work = (async () => {
      browser = await launchBrowser();
      const page = await browser.newPage({ viewport: normViewport(viewport) });
      await page.goto('file://' + path.resolve(htmlPath));
      await page.waitForTimeout(300);
      return page.evaluate(() => document.documentElement.scrollHeight);
    })();
    const h = await withTimeout(work, EXPORT_TIMEOUT_MS, 'measurePageHeight');
    await closeBrowser(browser);
    return h;
  } catch (e) {
    await closeBrowser(browser);
    return null;
  }
}

module.exports = { renderCard, renderSummary, declarationsFor, exportPng, measurePageHeight, pngSize, fmtK, launchBrowser };
