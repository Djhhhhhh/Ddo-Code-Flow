'use strict';
/**
 * atom-tasks/spec/validate.js — spec 任务语义校验钩子（WS-9）。
 * 校验 spec.md（围栏代码块外）不含未替换的 {{ ... }} 模板占位符。
 */

const fs = require('node:fs');
const path = require('node:path');

module.exports = function validateSpec({ runDir }) {
  const errors = [];
  const warnings = [];
  const specPath = path.join(runDir, 'spec.md');
  if (!fs.existsSync(specPath)) return { ok: true, errors, warnings };

  const raw = fs.readFileSync(specPath, 'utf8').replace(/\r\n/g, '\n');
  const stripped = raw.replace(/```[\s\S]*?```/g, '');
  const placeholders = [...stripped.matchAll(/\{\{\s*[^}\n]+\s*\}\}/g)].map((m) => m[0]);
  if (placeholders.length) {
    errors.push(`spec.md 存在未替换占位符: ${[...new Set(placeholders)].join(', ')}`);
  }
  return { ok: errors.length === 0, errors, warnings };
};
