'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildResult } = require('../src/collect/result');
const { readQpack, resolvePack } = require('../src/sandbox');
const qName = 'q_threejs-instruction-factory';
const pack = resolvePack(qName);
const { finalize } = require(path.join(pack,'acceptance/finalize.js'));
const manifest = require(path.join(pack,'acceptance/evidence.json'));
const sample = require(path.join(pack,'acceptance/case.json'));
const digest = x => createHash('sha256').update(x).digest('hex');

test('hybrid pack uses the public requirements and preserves old page opt-in behavior', () => {
  assert.equal(readQpack(pack).pageEvidence, 'hybrid-v1');
  assert.equal(readQpack(resolvePack('q_threejs-orbit-scene')).pageEvidence, undefined);
  const prompt = fs.readFileSync(path.join(pack,'prompt.md'),'utf8');
  const checks = fs.readFileSync(path.join(pack,'acceptance/CHECKS.md'),'utf8');
  assert.deepEqual(manifest.checks.map(x=>x.id),Array.from({length:24},(_,i)=>`M${String(i+1).padStart(2,'0')}`));
  assert.deepEqual([manifest.checks.filter(x=>x.machine&&!x.manual).length,manifest.checks.filter(x=>x.machine&&x.manual).length,manifest.checks.filter(x=>!x.machine&&x.manual).length],[13,9,2]);
  for (const item of manifest.checks) {
    assert.ok(checks.includes(`| ${item.id} |`));
    for (const id of item.prompt) assert.ok(prompt.includes(`### ${id}.`));
    for (const slot of item.slots) assert.ok(Object.hasOwn(manifest.slots,slot));
  }
  for (const token of [sample.caseId,sample.three.url,...Object.keys(sample.drafts),...Object.values(sample.drafts).flat(),...Object.values(sample.phases).flatMap(x=>Object.values(x))]) assert.ok(prompt.includes(token),token);
});

test('machine-only result cannot manufacture a comparable delta from an incomplete or incompatible pair', () => {
  const mk = (pass, env) => ({pass,total:13,hybrid:{version:1,machineComplete:true,environment:{env}}});
  const result = (baselineOut,ddoOut) => buildResult({kind:'page',pageEvidence:'hybrid-v1',dryRun:true,baselineOut,ddoOut});
  assert.match(result(mk(12,'a'),mk(13,'a')).delta.结果层,/测试桩链路.*自动子集 12\/13 → 13\/13/);
  assert.match(result(mk(12,'a'),mk(13,'b')).delta.结果层,/不可比/);
  assert.match(result({status:'not-delivered'},mk(13,'a')).delta.结果层,/不可比/);
});

function fixture(dryRun) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'factory-review-'));
  const roundId = 'sample-round';
  const dir = path.join(home,roundId);
  const put = (name,value) => {
    const file = path.join(dir,name);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file,typeof value==='string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  };
  const arm = 'baseline';
  const prefix = `${qName}/report/${arm}`;
  const candidate = '<script>function validate(body){return body.includes("验收")}</script>';
  const trace = '{"step":1,"action":"validate","after":{"validation":"pass"}}\n';
  const provenance = { roundId, qName, arm };
  const probe = { hybrid: { version:1, caseId:sample.caseId, provenance, status:'captured',
    files:[{file:'index.html',sha256:digest(candidate)}], trace:{file:'observations.jsonl',sha256:digest(trace)},
    environment:{playwright:'1.65.1',chromium:'fixture',threeSha256:sample.three.sha256,dpr:1,desktop:{width:1440,height:900},narrow:{width:375,height:812}},
    shots:[], checks:manifest.checks.map(x=>({id:x.id,machine:x.machine ? {state:x.id==='M20'?'fail':'pass',actual:'fixture',steps:[1]} : null})),
  }};
  put('round.json',{roundId,dryRun,finishedAt:'test',tasks:[qName],questions:[{qName,form:'page',pageEvidence:'hybrid-v1',arms:{baseline:{status:'completed'},ddo:{status:'timeout'}}}]});
  put(`${qName}/${arm}/index.html`,candidate);
  put(`${prefix}/observations.jsonl`,trace);
  put(`${prefix}/probe.json`,probe);
  const review = {version:1,...provenance,caseId:sample.caseId,probeSha256:digest(JSON.stringify(probe)),reviewer:'reviewer-1',items:[]};
  return {home,dir,put,probe,prefix,review,candidate};
}

test('finalizer preserves one-sided failure and missing proof, checks source lines, and refuses overwrite', () => {
  const f = fixture(false);
  const out = path.join(f.home,'result');
  const r = finalize(f.dir,out);
  assert.equal(r.status,'pending');
  assert.equal(r.arms.baseline.counts.fail,1);
  assert.equal(r.arms.baseline.counts['not-observed'],11);
  assert.equal(r.arms.ddo.counts['not-observed'],24);
  assert.equal(r.arms.ddo.delivery,'timeout');
  assert.equal(r.arms.baseline.score,undefined);
  assert.equal(r.comparison.observedDifference,undefined);
  assert.throws(()=>finalize(f.dir,out),{code:'EEXIST'});
  const item = {id:'M14',state:'pass',reason:'Content is read',evidence:[{kind:'source',file:'index.html',line:1,sha256:digest(f.candidate)}]};
  f.review.items=[item];
  f.put(`${f.prefix}/manual-review.json`,f.review);
  assert.equal(finalize(f.dir,path.join(f.home,'source-valid')).arms.baseline.items[13].state,'pass');
  item.evidence[0].file='../ddo/index.html';
  f.put(`${f.prefix}/manual-review.json`,f.review);
  assert.throws(()=>finalize(f.dir,path.join(f.home,'source-invalid')),/Invalid relative evidence path/);
});

test('finalizer rejects rewritten trace/candidate and cross-arm review; dry runs never publish score', () => {
  const f = fixture(true);
  const r = finalize(f.dir,path.join(f.home,'fixture'));
  assert.equal(r.status,'fixture');
  assert.equal(r.arms.baseline.score,undefined);
  assert.equal(r.arms.baseline.visual.status,'fixture-excluded');
  f.put(`${f.prefix}/manual-review.json`,{...f.review,arm:'ddo'});
  assert.throws(()=>finalize(f.dir,path.join(f.home,'cross-arm')),/Review provenance mismatch/);
  f.put(`${qName}/baseline/index.html`,'changed');
  assert.throws(()=>finalize(f.dir,path.join(f.home,'changed-candidate')),/digest mismatch/);
  f.put(`${f.prefix}/observations.jsonl`,'changed');
  assert.throws(()=>finalize(f.dir,path.join(f.home,'changed-trace')),/digest mismatch/);
});
