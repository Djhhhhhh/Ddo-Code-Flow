'use strict';
/**
 * atom-tasks/research/validate.js — research 语义校验钩子（分层校验：机管事实，人审语义）：
 * - research.md 代码外疑似未替换 {{ ... }} 占位符 -> warning（exit 0，不阻断）；
 * - <runDir>/research-visual.html 不存在 -> 放行（兼容 Antigravity 宿主写入会话 Artifact 目录与存量单文件场景）；
 * - <runDir>/research-visual.html 存在但为空 -> error（exit 1，硬拦截）；
 * - <runDir>/research-visual.html 存在但命中高信噪比反模式（无基本 HTML 骨架、role="tablist"、role="dialog"/aria-modal="true"）
 *   -> warning（exit 0 + stderr [校验提示]）。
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

function stripScriptAndStyle(html) {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
}

module.exports = function validateResearch({ runDir }) {
  const errors = [];
  const warnings = [];

  const mdPath = path.join(runDir, 'research.md');
  if (fs.existsSync(mdPath) && fs.statSync(mdPath).isFile()) {
    const plainText = stripInlineCode(stripFencedCode(fs.readFileSync(mdPath, 'utf8')));
    const placeholders = [...plainText.matchAll(/\{\{\s*[^}\n]+\s*\}\}/g)].map((m) => m[0]);
    if (placeholders.length) {
      warnings.push(`research.md 疑似存在未替换占位符（请确认）: ${[...new Set(placeholders)].join(', ')}`);
    }
  }

  const visualPath = path.join(runDir, 'research-visual.html');
  if (fs.existsSync(visualPath) && fs.statSync(visualPath).isFile()) {
    const html = fs.readFileSync(visualPath, 'utf8');
    if (!html.trim()) {
      errors.push('research-visual.html 为空，请补充完整的独立可预览交互式图解 HTML');
    } else {
      const markup = stripScriptAndStyle(html);
      if (!/(<!doctype\s+html|<html\b|<body\b)/i.test(markup)) {
        warnings.push('research-visual.html 缺少基本 HTML 根结构（<!DOCTYPE html>/<html>/<body>），请确认可独立预览');
      }
      if (/\brole\s*=\s*["']tablist["']/i.test(markup)) {
        warnings.push('research-visual.html 疑似包含分页 Tab 结构（role="tablist"），请确认遵循「单页非 Tab 纵览布局」约束');
      }
      if (/\brole\s*=\s*["']dialog["']/i.test(markup) || /\baria-modal\s*=\s*["']true["']/i.test(markup)) {
        warnings.push('research-visual.html 疑似包含模态弹窗（role="dialog" / aria-modal="true"），请确认改用纯悬停轻量浮标（Floating Tooltip）');
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
};
