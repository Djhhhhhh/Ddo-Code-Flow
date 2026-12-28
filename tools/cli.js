#!/usr/bin/env node
'use strict';
// ddo-tools — v2 确定性执行内核 CLI 入口。
// 契约：命令注册表即文档源（--help 纯渲染）；四通道输出
// （stdout=JSON / stderr=人话 / exit 0·1·2 / 状态文件现读不缓存）。

const fs = require('node:fs');
const { readState, WRITER_ALLOWLIST, strictViolations } = require('./lib/state');
const { UsageError } = require('./lib/cli-helpers');

const runCmds = require('./commands/run').commands;
const flowCmds = require('./commands/flow').commands;
const stageCmds = require('./commands/stage').commands;
const gateCmds = require('./commands/gate').commands;
const subflowCmds = require('./commands/subflow').commands;
const inspectCmds = require('./commands/inspect').commands;
const doctorCmds = require('./commands/doctor').commands;
const gcCmds = require('./commands/gc').commands;
const packCmds = require('./commands/pack').commands;

// ---------------------------------------------------------------- 命令注册表装配

const byName = new Map(
  [...inspectCmds, ...runCmds, ...flowCmds, ...stageCmds, ...gateCmds, ...subflowCmds, ...doctorCmds, ...gcCmds, ...packCmds].map((c) => [c.name, c]),
);
const PREFERRED_ORDER = [
  'list tasks', 'list workflows',
  'run start', 'run finish',
  'rollback', 'exec', 'validate', 'next',
  'stage splice',
  'resume', 'status',
  'gate present', 'gate interact', 'gate auto',
  'subflow start', 'subflow close',
  'deps check', 'pack list', 'pack install', 'pack remove',
  'guide', 'doctor', 'gc',
];
const REGISTRY = [
  ...PREFERRED_ORDER.filter((n) => byName.has(n)).map((n) => byName.get(n)),
  ...[...byName.values()].filter((c) => !PREFERRED_ORDER.includes(c.name)),
];

const topVerbs = () => REGISTRY.filter((c) => !c.name.includes(' '));
const domains = () => [...new Set(REGISTRY.filter((c) => c.name.includes(' ')).map((c) => c.name.split(' ')[0]))];

// ---------------------------------------------------------------- 参数解析

const BOOLEAN_FLAGS = new Set([
  'no-archive', 'ephemeral', 'abandon',
  ...REGISTRY.flatMap((c) => c.booleanFlags || []),
]);
const MULTI_FLAGS = new Set([
  'config',
  ...REGISTRY.flatMap((c) => c.multiFlags || []),
]);

function parseArgv(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') return { positional, flags, help: true };
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 0) {
        const key = tok.slice(2, eq);
        const val = tok.slice(eq + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          if (val !== 'true' && val !== 'false') throw new UsageError(`布尔旗标 ${tok} 取值须为 true|false`);
          flags[key] = val === 'true';
        } else if (MULTI_FLAGS.has(key)) {
          (flags[key] = flags[key] || []).push(val);
        } else {
          flags[key] = val;
        }
      } else if (BOOLEAN_FLAGS.has(tok.slice(2))) {
        flags[tok.slice(2)] = true;
      } else if (MULTI_FLAGS.has(tok.slice(2))) {
        if (i + 1 >= argv.length) throw new UsageError(`flag 缺少取值: ${tok}`);
        (flags[tok.slice(2)] = flags[tok.slice(2)] || []).push(argv[++i]);
      } else if (i + 1 < argv.length) {
        flags[tok.slice(2)] = argv[++i];
      } else {
        throw new UsageError(`flag 缺少取值: ${tok}`);
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags, help: false };
}

function need(flags, key, cmdName) {
  if (flags[key] === undefined) throw new UsageError(`${cmdName}: 缺少必填参数 --${key}（用 --help 查看用法）`);
  return flags[key];
}

// 必填参数校验：由注册表 options[].required 声明驱动
for (const cmd of REGISTRY) {
  const raw = cmd.run;
  cmd.run = (f, extra) => {
    for (const o of cmd.options || []) {
      if (o.required && f[o.flag.slice(2)] === undefined) need(f, o.flag.slice(2), cmd.name);
    }
    return raw(f, extra);
  };
}

// ---------------------------------------------------------------- help 渲染

function renderGlobalHelp() {
  const lines = [
    'ddo-tools — v2 确定性执行内核',
    '（SKILL.md 是调用入口；命令与参数细节以本 help 及各命令 --help 为权威）',
    '',
    '用法: node cli.js <命令> [--flag value | --flag=value]',
    '      node cli.js --help              本总览',
    `      node cli.js <domain> --help     域内命令${domains().length ? `（域: ${domains().join(', ')}）` : ''}`,
    '      node cli.js <命令> --help',
    '',
    '命令:',
  ];
  const verbs = topVerbs();
  if (verbs.length) {
    lines.push('  顶层动词:');
    for (const c of verbs) lines.push(`    ${c.name.padEnd(12)}${c.summary}`);
  }
  for (const d of domains()) {
    lines.push(`  ${d} 域:`);
    for (const c of REGISTRY.filter((x) => x.name.startsWith(`${d} `))) {
      lines.push(`    ${c.name.padEnd(12)}${c.summary}`);
    }
  }
  if (!REGISTRY.length) lines.push('  （暂无已注册命令——命令随各设计轮次登记）');
  lines.push('', '退出码: 0 成功 · 1 硬失败 · 2 用法错误。stdout 仅输出 JSON。');
  return lines.join('\n');
}

function renderDomainHelp(domain) {
  const cmds = REGISTRY.filter((c) => c.name.startsWith(`${domain} `));
  if (!cmds.length) throw new UsageError(`未知域: ${domain}（用 --help 查看全部）`);
  const lines = [`域 ${domain} — 命令:`, ''];
  for (const c of cmds) lines.push(`  ${c.name}`, `    ${c.summary}`, `    用法: ${c.usage}`, '');
  return lines.join('\n');
}

function renderCommandHelp(cmd) {
  const lines = [`${cmd.name} — ${cmd.summary}`, '', `用法: ${cmd.usage}`];
  if (cmd.options && cmd.options.length) {
    lines.push('', '参数:');
    for (const o of cmd.options) lines.push(`  ${o.flag.padEnd(22)}${o.desc}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- 主流程

function runGuarded(cmd, flags, extra) {
  const statePath = flags.state;
  if (process.env.DDO_STATE_STRICT !== '1' || !statePath) return cmd.run(flags, extra);
  const before = fs.existsSync(statePath) ? readState(statePath) : null;
  const result = cmd.run(flags, extra);
  if (!fs.existsSync(statePath)) {
    const allowedRemoved = cmd.name === 'run finish'
      && ((before && before.ephemeral === true) || flags['cleanup-worktree'] === true);
    if (!allowedRemoved) {
      process.stderr.write(`[STRICT] 命令 ${cmd.name} 执行后 state 文件不存在（越白名单写/删）: ${statePath}\n`);
      process.exitCode = 1;
    }
    return result;
  }
  const after = readState(statePath);
  const violations = strictViolations(before, after, cmd.name);
  if (violations.length) {
    const wl = (WRITER_ALLOWLIST[cmd.name] || []).join(', ') || '∅（纯读命令）';
    process.stderr.write(`[STRICT] 命令 ${cmd.name} 越白名单写入: ${violations.join(', ')}（白名单: ${wl}）\n`);
    process.exitCode = 1;
  }
  return result;
}

function main() {
  const argv = process.argv.slice(2);
  const { positional, flags, help } = parseArgv(argv);

  if (!positional.length) {
    process.stdout.write(`${renderGlobalHelp()}\n`);
    return 0;
  }
  const name = positional.join(' ');
  const cmd = REGISTRY.find((c) => c.name === name);
  if (cmd) {
    if (help) {
      process.stdout.write(`${renderCommandHelp(cmd)}\n`);
      return 0;
    }
    const result = runGuarded(cmd, flags);
    if (cmd.rawOutput) process.stdout.write(`${result}\n`);
    else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return process.exitCode || 0;
  }
  // 支持带位置参数的子命令（如 pack install <localDir> / pack remove <name>）
  if (positional.length >= 3) {
    const twoWord = `${positional[0]} ${positional[1]}`;
    const match = REGISTRY.find((c) => c.name === twoWord && c.acceptsArgs);
    if (match) {
      if (help) {
        process.stdout.write(`${renderCommandHelp(match)}\n`);
        return 0;
      }
      const result = runGuarded(match, flags, positional.slice(2));
      if (match.rawOutput) process.stdout.write(`${result}\n`);
      else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return process.exitCode || 0;
    }
  }
  if (positional.length === 1) {
    const domain = positional[0];
    if (help && REGISTRY.some((c) => c.name.startsWith(`${domain} `))) {
      process.stdout.write(`${renderDomainHelp(domain)}\n`);
      return 0;
    }
    throw new UsageError(`未知命令: ${name}（用 --help 查看全部）`);
  }
  const domain = positional[0];
  if (REGISTRY.some((c) => c.name.startsWith(`${domain} `))) {
    const text = `${renderDomainHelp(domain)}\n`;
    if (help) process.stdout.write(text);
    else {
      process.stderr.write(text);
      return 2;
    }
    return 0;
  }
  throw new UsageError(`未知命令: ${name}（用 --help 查看全部）`);
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (e) {
    if (e instanceof UsageError || e.usage === true) {
      process.stderr.write(`[用法错误] ${e.message}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`[失败] ${e.message}\n`);
      process.exitCode = 1;
    }
  }
}

module.exports = { REGISTRY };
