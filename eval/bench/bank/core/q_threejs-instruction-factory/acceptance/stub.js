'use strict';
// Browser-observation self-test. Neither arm is a submitted benchmark answer.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({arm,sandboxDir,packDir}) => {
  const dir=path.join(packDir,'acceptance');
  const source=fs.readFileSync(path.join(dir,'testdata','controls.html'),'utf8');
  fs.writeFileSync(path.join(sandboxDir,'index.html'),source.replace('__FLAWED__',arm==='baseline' ? 'true' : 'false'));
  fs.copyFileSync(path.join(dir,'case.json'),path.join(sandboxDir,'fixture-case.json'));
};
