// AUTO-GENERATED FROM plugins/core - DO NOT EDIT
'use strict';
/**
 * plugins/core/index.js —— 插件共享只读数据面唯一门面（Single Source of Truth）。
 * 纯 Node.js 内建模块、严格只读（禁止写入任何 state / usage / index 文件）。
 */

const runDiscovery = require('./runDiscovery');
const stateView = require('./stateView');
const artifactView = require('./artifactView');
const historySearch = require('./historySearch');
const zipReader = require('./zipReader');

module.exports = {
  runDiscovery,
  stateView,
  artifactView,
  historySearch,
  zipReader,
  ...runDiscovery,
  ...stateView,
  ...artifactView,
  ...historySearch,
  ...zipReader,
};
