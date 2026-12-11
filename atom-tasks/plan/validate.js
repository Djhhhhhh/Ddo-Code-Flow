'use strict';
/**
 * atom-tasks/plan/validate.js — plan 语义校验钩子（分层校验）：
 * - 唯一硬拦（error）：plan.md 显式引用的非 stale 分册必须真实存在且非空；
 * - 启发式提醒（warning，exit 0）：代码外疑似未替换 {{ ... }} 占位符、plans/ 存在未登记分册；
 * - 彻底移除字符数误差硬比对与数字列盲扫。
 */

const fs = require('node:fs');
const path = require('node:path');

function stripFencedCode(md) {
  return String(md)
    .replace(/\r\n/g, '\n')
    .replace(/````[\s\S]*?````/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '');
}

function stripInlineCode(md) {
  return md.replace(/`[^`\n]+`/g, '');
}

module.exports = function validatePlan({ runDir }) {
  const errors = [];
  const warnings = [];
  const planPath = path.join(runDir, 'plan.md');
  if (!fs.existsSync(planPath)) return { ok: true, errors, warnings };

  const noFence = stripFencedCode(fs.readFileSync(planPath, 'utf8'));
  const plainText = stripInlineCode(noFence);

  // 1. 代码外疑似未替换占位符 -> warning（不阻断）
  const placeholders = [...plainText.matchAll(/\{\{\s*[^}\n]+\s*\}\}/g)].map((m) => m[0]);
  if (placeholders.length) {
    warnings.push(`plan.md 疑似存在未替换占位符（请确认）: ${[...new Set(placeholders)].join(', ')}`);
  }

  // 2. 收集显式分册引用：Markdown 链接 (plans/xxx.md) 与表格行中的 plans/xxx.md（支持 UTF-8 文件名，排除 stale 行）
  const referenced = new Set();
  const stale = new Set();
  for (const line of noFence.split('\n')) {
    const isTableRow = line.trim().startsWith('|');
    const matches = isTableRow
      ? [...line.matchAll(/plans\/([^|\s`)\]]+\.md)/g)]
      : [...line.matchAll(/\]\((?:\.\/)?plans\/([^)\s]+\.md)\)/g)];
    const isStaleLine = isTableRow && /\bstale\b/i.test(line);
    for (const m of matches) {
      const rel = `plans/${m[1]}`;
      if (isStaleLine) stale.add(rel);
      else referenced.add(rel);
    }
  }

  // 唯一硬拦：引用的非 stale 分册必须真实存在且非空
  for (const rel of referenced) {
    if (stale.has(rel)) continue;
    const abs = path.join(runDir, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      errors.push(`split 分册缺失: plan.md 引用了 ${rel}，但文件不存在`);
    } else if (!fs.readFileSync(abs, 'utf8').trim()) {
      errors.push(`split 分册为空: ${rel}`);
    }
  }

  // 提示：磁盘存在未在 plan.md 提及的分册 -> warning
  const plansDir = path.join(runDir, 'plans');
  if (fs.existsSync(plansDir) && fs.statSync(plansDir).isDirectory()) {
    const diskParts = fs.readdirSync(plansDir).filter((f) => f.endsWith('.md')).sort().map((f) => `plans/${f}`);
    for (const rel of diskParts) {
      if (!referenced.has(rel) && !stale.has(rel)) {
        warnings.push(`plans/ 下存在未在 plan.md 中链接或登记的分册: ${rel}`);
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
};
