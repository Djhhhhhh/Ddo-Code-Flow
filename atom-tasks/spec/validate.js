'use strict';
/**
 * atom-tasks/spec/validate.js — spec 语义校验钩子（分层校验：人读 Markdown 启发式提醒仅走 warnings）。
 * 依次剥离四反引号、三反引号、波浪线围栏代码块与行内反引号；
 * 代码外疑似残留 {{ ... }} 占位符时仅写入 warnings（exit 0 + stderr [校验提示]），绝不因讨论模板误报卡死。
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

module.exports = function validateSpec({ runDir }) {
  const errors = [];
  const warnings = [];
  const specPath = path.join(runDir, 'spec.md');
  if (!fs.existsSync(specPath)) return { ok: true, errors, warnings };

  const plainText = stripInlineCode(stripFencedCode(fs.readFileSync(specPath, 'utf8')));
  const placeholders = [...plainText.matchAll(/\{\{\s*[^}\n]+\s*\}\}/g)].map((m) => m[0]);
  if (placeholders.length) {
    warnings.push(`spec.md 疑似存在未替换占位符（请确认）: ${[...new Set(placeholders)].join(', ')}`);
  }
  return { ok: true, errors, warnings };
};
