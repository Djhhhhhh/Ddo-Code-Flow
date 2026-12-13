'use strict';
// media-brief.js — 注入 evidence-pack.json、可用内置人设清单、视觉主题及当前配置。

const fs = require('node:fs');
const path = require('node:path');
const {
  listBuiltinVoices,
  resolveVoice,
  loadAntiAiRules,
  loadThemes,
  resolveDdoHome,
} = require('../../shared/validate-common');

module.exports = {
  assemble({ phase, state, statePath, sections, ddoHome }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const projectRoot = (state && state.git && state.git.worktreePath)
      || (state && state.dirs && state.dirs.projectRoot)
      || path.dirname(statePath);
    const cfg = (state && state.atomTasks && state.atomTasks['media-brief']) || {};
    const voiceSpec = cfg.voice || 'tech-builder';
    const visualTheme = cfg.visualTheme || 'terminal-dark';
    const platforms = Array.isArray(cfg.platforms) && cfg.platforms.length ? cfg.platforms : ['xiaohongshu', 'wechat'];

    const evPath = path.join(runDir, 'evidence-pack.json');
    if (!fs.existsSync(evPath)) throw new Error(`必需上下文缺失: ${evPath}`);
    const evContent = fs.readFileSync(evPath, 'utf8').trim();

    const voiceInfo = resolveVoice(voiceSpec, projectRoot, ddoHome || resolveDdoHome());
    const voicesList = listBuiltinVoices().map((v) => `- \`${v.name}\`：${v.label}`).join('\n');
    const themes = loadThemes();
    const themesList = Object.values(themes).map((t) => `- \`${t.name}\`：${t.label}`).join('\n');

    const ctxParts = [
      `## Context: 工作目录与默认配置\n\n- 生效工作目录：${projectRoot}\n- Run 目录：${runDir}\n- 启用平台：${JSON.stringify(platforms)}\n- 默认人设：\`${voiceSpec}\`${voiceInfo.warning ? `（⚠ ${voiceInfo.warning}）` : ''}\n- 默认视觉主题：\`${visualTheme}\``,
      `## Context: 可用内置人设与主题\n\n### 内置人设（也支持传 ~/.ddo/media-voices/<name>.md 或项目内自定义文件路径）\n${voicesList}\n\n### 视觉主题\n${themesList}`,
      `## Context: 当前生效人设与反 AI 味基线\n\n${loadAntiAiRules()}\n\n${voiceInfo.content}`,
      `## Context: Evidence Pack（唯一事实源）\n\n\`\`\`json\n${evContent}\n\`\`\``,
    ];

    if (phase === '02') {
      const briefPath = path.join(runDir, 'content-brief.json');
      if (!fs.existsSync(briefPath)) throw new Error(`必需上下文缺失: ${briefPath}`);
      ctxParts.push(`## Context: Content Brief（待确认）\n\n\`\`\`json\n${fs.readFileSync(briefPath, 'utf8').trim()}\n\`\`\``);
    }

    const parts = [];
    if (sections.preamble) parts.push(sections.preamble);
    if (sections.instruction) parts.push(sections.instruction);
    parts.push(ctxParts.join('\n\n'));
    if (sections.extraCtx) parts.push(`## Extra Context\n\n${sections.extraCtx}`);
    if (sections.rules.length) parts.push(`## Rules\n\n${sections.rules.map((r) => `- ${r}`).join('\n')}`);
    return parts.join('\n\n---\n\n');
  },
};
