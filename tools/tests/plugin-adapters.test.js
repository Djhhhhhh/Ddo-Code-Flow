'use strict';
// tools/tests/plugin-adapters.test.js — 插件层架构红线与单源一致性守卫（WS-3）。
//
// 守卫红线：
// 1. plugins/core 为唯一真相源：sync-plugin-core.js --check 必过（禁止双源漂移）；
// 2. 仓库不含旧 plugin/ 目录与任何 .vsix 编译产物；
// 3. 插件层运行时零第三方依赖（仅允许 Node 内建模块、vscode 宿主 API 与相对路径）；
// 4. 插件层严格只读边界（严禁写文件 / 修改状态文件）；
// 5. SKILL.md 零插件反向引用；
// 6. 若存在 plugins/antigravity/，校验其 server.js 版本号动态单源且与 plugin.json 一致。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const SYNC_SCRIPT = path.join(ROOT, 'tools', 'scripts', 'sync-plugin-core.js');
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.ddo') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

test('plugins/core 单源同步校验：sync-plugin-core.js --check 返回 exit 0 且门面导出等价', () => {
  const r = spawnSync(process.execPath, [SYNC_SCRIPT, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const core = require(path.join(PLUGINS_DIR, 'core'));
  const synced = require(path.join(PLUGINS_DIR, 'vscode', 'src', '_core'));
  assert.deepEqual(Object.keys(synced).sort(), Object.keys(core).sort());
});

test('净仓守卫：不存在旧 plugin/ 目录，且全仓不存在 .vsix 二进制文件', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'plugin')), false, '旧 plugin/ 目录应已清理');
  const vsixFiles = walkFiles(ROOT).filter((f) => f.endsWith('.vsix'));
  assert.deepEqual(vsixFiles, [], `不应存在 .vsix 产物: ${vsixFiles.join(', ')}`);
});

test('插件层运行时零第三方依赖与严格只读边界', () => {
  const jsFiles = walkFiles(PLUGINS_DIR).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length > 0, 'plugins/ 下应存在 JS 源码');

  const pkgFiles = walkFiles(PLUGINS_DIR).filter((f) => path.basename(f) === 'package.json');
  for (const pkgPath of pkgFiles) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.equal(Object.keys(pkg.dependencies || {}).length, 0, `${pkgPath} 不得声明第三方 dependencies`);
  }

  const writeCallRe = /\bfs\.(promises\.)?(writeFileSync|writeFile|appendFileSync|appendFile|unlinkSync|unlink|rmSync|rm|renameSync|rename|mkdirSync|mkdir|createWriteStream)\b/;
  const destructuredWriteRe = /\{[^}]*\b(writeFileSync|writeFile|appendFileSync|appendFile|unlinkSync|unlink|rmSync|rm|renameSync|rename|mkdirSync|mkdir|createWriteStream)\b[^}]*\}\s*=\s*require\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)/;
  for (const f of jsFiles) {
    const src = fs.readFileSync(f, 'utf8');
    // 检查 require() 零第三方依赖
    for (const m of src.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const mod = m[1];
      const allowed = mod.startsWith('.') || BUILTINS.has(mod) || mod === 'vscode';
      assert.ok(allowed, `${path.relative(ROOT, f)} 引用了不允许的外部依赖: ${mod}`);
    }
    // 检查严格只读边界
    assert.doesNotMatch(src, writeCallRe, `${path.relative(ROOT, f)} 违反插件只读边界，出现文件写入调用`);
    assert.doesNotMatch(src, destructuredWriteRe, `${path.relative(ROOT, f)} 违反插件只读边界，解构引入了文件写入函数`);
  }
});

test('单向依赖红线：SKILL.md 严禁反向引用 plugins/ 或插件命令名', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /\bplugins\//, 'SKILL.md 不得反向引用 plugins/');
  assert.doesNotMatch(skill, /\bddo-flow\./, 'SKILL.md 不得反向引用插件命令名 ddo-flow.*');
});

test('plugins/vscode 源码语法与非 vscode 模块可加载', () => {
  const vscodeSrc = path.join(PLUGINS_DIR, 'vscode', 'src');
  for (const f of walkFiles(vscodeSrc).filter((p) => p.endsWith('.js'))) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f} 语法错误:\n${r.stderr}`);
  }
  // 加载不依赖 vscode 宿主的纯视图模块
  const preview = require(path.join(vscodeSrc, 'previewView.js'));
  const webview = require(path.join(vscodeSrc, 'webviewHtml.js'));
  const search = require(path.join(vscodeSrc, 'searchView.js'));
  assert.equal(typeof preview.renderMarkdown, 'function');
  assert.equal(typeof webview.renderHtml, 'function');
  assert.equal(typeof search.renderSearchHtml, 'function');
});

test('plugins/antigravity 版本单源守卫（若存在）', () => {
  const agyDir = path.join(PLUGINS_DIR, 'antigravity');
  const manifestPath = path.join(agyDir, 'plugin.json');
  const serverPath = path.join(agyDir, 'server.js');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(serverPath)) return;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const serverSrc = fs.readFileSync(serverPath, 'utf8');
  assert.match(serverSrc, /plugin\.json/, 'plugins/antigravity/server.js 应动态读取 plugin.json 版本号');
  assert.ok(manifest.version, 'plugin.json 应声明 version');
});
