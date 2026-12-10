'use strict';
/**
 * atom-tasks/plan/validate.js — plan 任务语义校验钩子（WS-9）。
 * 在 output-schema 结构校验通过后运行：
 * 1. 检查 plan.md 围栏代码块外无未替换的 {{ ... }} 模板占位符；
 * 2. 校验 split 模式下 plan.md 引用的 plans/*.md 分册全部存在且非空；
 * 3. 若存在 Parts Manifest 表，核对 current 分册文件存在、无遗漏未登记分册、且声明字符数与实际字符数一致。
 */

const fs = require('node:fs');
const path = require('node:path');

function stripFencedCode(md) {
  return String(md).replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '');
}

function codePointLength(str) {
  return [...String(str).replace(/\r\n/g, '\n')].length;
}

function parseManifestRows(md) {
  const lines = stripFencedCode(md).split('\n');
  const rows = [];
  for (const line of lines) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    // 跳过表头与分隔线
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    if (cells[0] === '#' || cells.some((c) => c === '文档' || c === '字符数')) continue;
    const docCell = cells.find((c) => /plans\/[A-Za-z0-9._-]+\.md/.test(c));
    if (!docCell) continue;
    const m = docCell.match(/plans\/([A-Za-z0-9._-]+\.md)/);
    if (!m) continue;
    const fileRel = `plans/${m[1]}`;
    const statusCell = cells.find((c) => /\b(current|stale)\b/i.test(c)) || 'current';
    const status = /\bstale\b/i.test(statusCell) ? 'stale' : 'current';
    // 查找字符数列（纯数字或带千分位逗号的数字，排除首列序号 #）
    let declaredChars = null;
    for (let i = 1; i < cells.length; i++) {
      const cleaned = cells[i].replace(/,/g, '').trim();
      if (/^\d{2,}$/.test(cleaned)) {
        declaredChars = Number(cleaned);
        break;
      }
    }
    rows.push({ fileRel, status, declaredChars });
  }
  return rows;
}

module.exports = function validatePlan({ runDir }) {
  const errors = [];
  const warnings = [];
  const planPath = path.join(runDir, 'plan.md');
  if (!fs.existsSync(planPath)) return { ok: true, errors, warnings };

  const raw = fs.readFileSync(planPath, 'utf8');
  const stripped = stripFencedCode(raw);

  // 1. 检查未替换占位符
  const placeholders = [...stripped.matchAll(/\{\{\s*[^}\n]+\s*\}\}/g)].map((m) => m[0]);
  if (placeholders.length) {
    errors.push(`plan.md 存在未替换占位符: ${[...new Set(placeholders)].join(', ')}`);
  }

  // 2. 收集引用的 plans/*.md 与 Parts Manifest 条目
  const manifestRows = parseManifestRows(raw);
  const referencedParts = new Set(manifestRows.map((r) => r.fileRel));
  for (const m of stripped.matchAll(/plans\/([A-Za-z0-9._-]+\.md)/g)) {
    referencedParts.add(`plans/${m[1]}`);
  }

  const plansDir = path.join(runDir, 'plans');
  const hasPlansDir = fs.existsSync(plansDir) && fs.statSync(plansDir).isDirectory();
  const actualDiskParts = hasPlansDir
    ? fs.readdirSync(plansDir).filter((f) => f.endsWith('.md')).sort().map((f) => `plans/${f}`)
    : [];

  // 校验所有引用的分册文件必须真实存在
  const staleSet = new Set(manifestRows.filter((r) => r.status === 'stale').map((r) => r.fileRel));
  for (const rel of referencedParts) {
    if (staleSet.has(rel)) continue;
    const abs = path.join(runDir, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      errors.push(`split 分册缺失: plan.md 引用了 ${rel}，但文件不存在`);
      continue;
    }
    const content = fs.readFileSync(abs, 'utf8');
    if (!content.trim()) {
      errors.push(`split 分册为空: ${rel}`);
    }
  }

  // 校验 Parts Manifest 声明字符数与实际文件一致
  for (const row of manifestRows) {
    if (row.status === 'stale') continue;
    const abs = path.join(runDir, row.fileRel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    if (row.declaredChars !== null) {
      const actual = codePointLength(fs.readFileSync(abs, 'utf8'));
      const tolerance = Math.max(20, Math.ceil(actual * 0.05));
      if (Math.abs(row.declaredChars - actual) > tolerance) {
        errors.push(`Parts Manifest 字符数失配: ${row.fileRel} 声明 ${row.declaredChars} 字符，实际 ${actual} 字符`);
      }
    }
  }

  // 若存在 Parts Manifest 或 plans/ 有分册，核对磁盘上的分册均已在 plan.md 登记
  if (actualDiskParts.length > 0 && manifestRows.length > 0) {
    const manifestFiles = new Set(manifestRows.map((r) => r.fileRel));
    for (const diskFile of actualDiskParts) {
      if (!manifestFiles.has(diskFile)) {
        errors.push(`Parts Manifest 漏列分册: 磁盘存在 ${diskFile} 但未出现在 manifest 中`);
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
};
