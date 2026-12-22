'use strict';
// tools/commands/subflow.js — 子流程编排命令（subflow start / subflow close）。

const path = require('node:path');
const { readState, assertState, withStateLock } = require('../lib/state');
const { subflowStart, subflowClose } = require('../lib/subflow');
const { nowIso, tasksDirFor } = require('../lib/cli-helpers');

function subflowStartCmd(f) {
  const statePath = path.resolve(f.state);
  return withStateLock(statePath, () => {
    const parent = readState(statePath);
    assertState(parent);
    return subflowStart({
      parentStatePath: statePath,
      atStage: f.at,
      title: f.title,
      workflow: f.workflow === undefined ? 'basic' : f.workflow,
      config: f.config,
      at: nowIso(),
      tasksDir: tasksDirFor(f, parent),
      workflowsDir: f['workflows-dir'] ? path.resolve(f['workflows-dir']) : null,
    });
  });
}

function subflowCloseCmd(f) {
  const statePath = path.resolve(f.state);
  return withStateLock(statePath, () => subflowClose({
    parentStatePath: statePath,
    id: f.id,
    abandon: f.abandon === true,
    at: nowIso(),
  }));
}

const commands = [
  {
    name: 'subflow start',
    summary: '运行期创建子流程：在指定 stage 下沉，物化嵌套子 state（<runDir>/subflows/sf-n/.state.json）并注册父 subflows；depth 超三层拒绝；存在 active 子流程时父流程 next/run finish 被拦截',
    usage: 'subflow start --state <父path> --at <stageId> --title <text> [--workflow basic] [--config <task>.<key>=<JSON>] [--workflows-dir <path>] [--tasks-dir <path>]',
    options: [
      { flag: '--state', desc: '父 .state.json 绝对路径', required: true },
      { flag: '--at', desc: '下沉挂靠的 stageId（须在父 currentStage 内）', required: true },
      { flag: '--title', desc: '子流程标题（一句话，进子 state 与父注册表）', required: true },
      { flag: '--workflow', desc: '子流程预设名（缺省 basic；沿用既有预设格式，运行期选择）' },
      { flag: '--config', desc: '子流程运行级旋钮覆盖：<task>.<key>=<JSON>，可重复（语义同 run start）' },
      { flag: '--workflows-dir', desc: '预设根目录（缺省仓库 workflows/；测试用）' },
      { flag: '--tasks-dir', desc: '原子任务根目录（缺省沿用父 state.dirs.tasksDir > 仓库 atom-tasks/）' },
    ],
    run: subflowStartCmd,
  },
  {
    name: 'subflow close',
    summary: '子流程收口留痕：校验子 state 终态（currentStage 空）后置 closed + closedAt；--abandon 放弃收口（跳过终态校验，标 abandoned）；全部子流程 closed 后父流程恢复推进',
    usage: 'subflow close --state <父path> --id <sf-n> [--abandon]',
    options: [
      { flag: '--state', desc: '父 .state.json 绝对路径', required: true },
      { flag: '--id', desc: '子流程 id（sf-<n>，见 status 的 subflows 视图）', required: true },
      { flag: '--abandon', desc: '布尔旗标：放弃收口——跳过子 state 终态校验，条目标 abandoned（用户决议放弃的留痕，父流程可继续）' },
    ],
    run: subflowCloseCmd,
  },
];

module.exports = { commands, subflowStartCmd, subflowCloseCmd };
