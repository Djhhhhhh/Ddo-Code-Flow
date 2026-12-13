'use strict';
// media-xiaohongshu.js — 注入 evidence-pack、content-brief、生效人设/反AI规则、xhs-content.json 契约与确定性渲染脚本路径。

const fs = require('node:fs');
const path = require('node:path');
const {
  PACK_ROOT,
  readJsonSafe,
  resolveVoice,
  loadAntiAiRules,
  resolveDdoHome,
} = require('../../shared/validate-common');

module.exports = {
  assemble({ phase, state, statePath, sections, ddoHome }) {
    const runDir = (state && state.dirs && state.dirs.runDir) || path.dirname(statePath);
    const projectRoot = (state && state.git && state.git.worktreePath)
      || (state && state.dirs && state.dirs.projectRoot)
      || path.dirname(statePath);
    const taskCfg = (state && state.atomTasks && state.atomTasks['media-xiaohongshu']) || {};

    const evPath = path.join(runDir, 'evidence-pack.json');
    const briefPath = path.join(runDir, 'content-brief.json');
    if (!fs.existsSync(evPath)) throw new Error(`必需上下文缺失: ${evPath}`);
    if (!fs.existsSync(briefPath)) throw new Error(`必需上下文缺失: ${briefPath}`);

    const briefRes = readJsonSafe(briefPath);
    const brief = briefRes.ok ? briefRes.data : {};
    const voiceInfo = resolveVoice(brief.voice, projectRoot, ddoHome || resolveDdoHome());
    const renderScript = path.join(PACK_ROOT, 'scripts', 'render.js');
    const skipFlag = taskCfg.skipPng === true ? ' --skip-png' : '';
    const renderCmd = `node "${renderScript}" --platform xiaohongshu --run-dir "${runDir}"${skipFlag}`;
    const schemaRaw = fs.readFileSync(path.join(__dirname, 'media-xiaohongshu.output.schema.json'), 'utf8').trim();

    const ctxParts = [
      `## Context: 工作目录与渲染命令\n\n- 生效工作目录：${projectRoot}\n- Run 目录：${runDir}\n- 视觉主题：\`${brief.visualTheme || 'terminal-dark'}\`\n- 确定性渲染命令：\n\`\`\`bash\n${renderCmd}\n\`\`\``,
      `## Context: 生效人设与反 AI 味基线\n\n${loadAntiAiRules()}\n\n${voiceInfo.content}${voiceInfo.warning ? `\n\n> ⚠ ${voiceInfo.warning}` : ''}`,
      `## Context: Content Brief（已锁定叙事骨架）\n\n\`\`\`json\n${fs.readFileSync(briefPath, 'utf8').trim()}\n\`\`\``,
      `## Context: Evidence Pack（唯一事实源）\n\n\`\`\`json\n${fs.readFileSync(evPath, 'utf8').trim()}\n\`\`\``,
      `## Context: Output Contract（xhs-content.json 字段契约）\n\n\`\`\`json\n${schemaRaw}\n\`\`\``,
    ];

    if (phase === '02') {
      const notePath = path.join(runDir, 'note.md');
      const metaPath = path.join(runDir, 'render-meta-xiaohongshu.json');
      if (fs.existsSync(notePath)) {
        ctxParts.push(`## Context: note.md（待确认）\n\n${fs.readFileSync(notePath, 'utf8').trim()}`);
      }
      if (fs.existsSync(metaPath)) {
        ctxParts.push(`## Context: 渲染留痕（render-meta-xiaohongshu.json）\n\n\`\`\`json\n${fs.readFileSync(metaPath, 'utf8').trim()}\n\`\`\``);
      }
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
