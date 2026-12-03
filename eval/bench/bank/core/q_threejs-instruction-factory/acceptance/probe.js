'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright');
const sample = require('./case.json');
const manifest = require('./evidence.json');

const sha = x => createHash('sha256').update(x).digest('hex');
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rootSelector = '[data-ddo-factory]';
const desktop = { width: 1440, height: 900 };
const narrow = { width: 375, height: 812 };
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif', '.avif':'image/avif', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf', '.ico':'image/x-icon' };

async function serve(entry, files) {
  const root = fs.realpathSync(path.dirname(entry));
  const server = http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const parts = pathname.slice(1).split('/');
      if (!['GET','HEAD'].includes(req.method) || parts.some(s => !s || s.startsWith('.') || /[:\\\^@]/.test(s))) throw Error('not a static path');
      const file = fs.realpathSync(path.resolve(root, ...parts));
      const rel = path.relative(root, file);
      if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.split(path.sep).some(s=>s.startsWith('.')) || !fs.statSync(file).isFile()) throw Error('outside static root');
      const type = types[path.extname(file).toLowerCase()];
      if (!type) throw Error('unsupported asset');
      const body = fs.readFileSync(file);
      files.set(rel.split(path.sep).join('/'), sha(body));
      res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options':'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return { server, origin:`http://127.0.0.1:${server.address().port}` };
}

async function read(page) {
  if (await page.locator(rootSelector).count() !== 1) return {};
  return page.locator(rootSelector).evaluate(root => {
    const visible = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility === 'visible' && !!e.innerText?.trim();
    const fields = name => [...root.querySelectorAll(`[data-factory-field="${name}"]`)].filter(visible);
    const elem = name => fields(name).length === 1 ? fields(name)[0] : null;
    const text = e => e?.innerText.trim() ?? null;
    const value = e => e?.dataset.value ?? text(e);
    const rows = (e, selector, map) => e ? [...e.querySelectorAll(selector)].filter(visible).map(map) : null;
    const out = {};
    for (const name of ['phase','view','config','instruction','context','contract','draft','draft-text','validation','validation-reason','gate','presented-draft','gate-decision','last-command','last-result']) out[name] = value(elem(name));
    const extra = elem('extra-ctx');
    out.extra = extra ? [value(extra), extra.dataset.source] : null;
    out.rules = rows(elem('rules'),'[data-rule]',e => [value(e), e.dataset.source]);
    out.reg = rows(elem('registration'),'[data-registration]',e => [value(e),text(e)]);
    const canvas = [...root.querySelectorAll('canvas')].find(e => {
      const rect = e.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(e).visibility === 'visible';
    });
    out.canvas = !!canvas;
    out.horizontalOverflow = document.documentElement.scrollWidth > window.innerWidth;
    return out;
  });
}

const regs = s => Array.isArray(s?.reg) ? s.reg.map(([version,text])=>text.includes('spec.md') ? version : null) : null;
const gateState = (s, gate, draft, decision='none') => s?.gate === gate && s['presented-draft'] === draft && s['gate-decision'] === decision;
const stable = (a,b,keys) => !!a && !!b && keys.every(k=>equal(a[k],b[k]));
const progress = ['phase','gate','presented-draft','gate-decision','reg'];
const draftIs = (s,id) => s?.draft === id && sample.drafts[id].every(t=>s['draft-text']?.includes(t)) && (id!=='DRAFT-0' || !s['draft-text']?.includes('验收'));
const instructionIs = (s,phase) => s?.phase === phase && ['instruction','context','contract'].every(k=>{
  const actual=s[k]; const expected=sample.phases[phase][k];
  return typeof actual==='string' && actual.includes(expected) && !Object.entries(sample.phases).some(([p,info])=>p!==phase && info[k]!=='none' && !(k==='contract' && info[k]==='spec.md') && actual.includes(info[k]));
});
const emptyInstruction = s => s?.instruction === 'none' || (/历史|非当前|previous/i.test(s?.instruction || '') && !/PLAN_START|SPEC_REVIEW/.test(s.instruction));
const isQ0 = s => s?.phase==='spec:01' && s.view==='overview' && s.config==='full' && instructionIs(s,'spec:01') &&
  draftIs(s,'DRAFT-1') && s.validation==='pass' && equal(regs(s),[]) && gateState(s,'inactive','none');

async function probe(pageFile, out) {
  const provenance = JSON.parse(process.env.BENCH_PAGE_PROVENANCE || 'null');
  fs.mkdirSync(out,{recursive:true});
  const shotDir = path.join(out,'shots');
  fs.mkdirSync(shotDir,{recursive:true});
  const allowed = Object.keys(manifest.slots);
  // Remove only this probe's known previous captures, not unknown caller files.
  for (const id of allowed) fs.rmSync(path.join(shotDir,`${id}.png`),{force:true});
  fs.rmSync(path.join(out,'probe.json'),{force:true});
  const records = new Map(), shots = [], trace = [], notes = [], files = new Map(), blocked = new Set();
  let server, browser, environment = null, status = 'captured', threeRequests = 0;
  const mark = (id, pass, actual, from = 0) => records.set(id, { state:pass ? 'pass' : 'fail', actual, steps:trace.slice(from).map(r=>r.step) });
  const placeholder = (id, reason) => { if (!records.has(id)) records.set(id,{state:'not-observed',actual:reason}); };
  try {
    status = 'environment-error';
    const cache = process.env.BENCH_THREE_R160_FILE;
    if (!cache) throw Error('BENCH_THREE_R160_FILE 缺失');
    const three = fs.readFileSync(cache);
    if (sha(three)!==sample.three.sha256) throw Error('Three.js 缓存 SHA-256 不匹配');
    const serving = await serve(pageFile,files);
    server=serving.server;
    browser=await chromium.launch();
    environment={ node:process.version, playwright:require('playwright/package.json').version, chromium:browser.version(), platform:process.platform, arch:process.arch, threeSha256:sample.three.sha256, desktop,narrow,dpr:1 };
    status='captured';
    const open = async (viewport) => {
      const context=await browser.newContext({viewport,deviceScaleFactor:1,serviceWorkers:'block',acceptDownloads:false});
      await context.routeWebSocket('**/*', ws=>ws.close());
      await context.route('**/*',route=>{
        const url=route.request().url();
        if (url===sample.three.url && route.request().method()==='GET') {
          threeRequests++;
          return route.fulfill({body:three,contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'}});
        }
        if (url.startsWith(serving.origin+'/')) return route.continue();
        blocked.add(url);
        return route.abort();
      });
      const page=await context.newPage();
      page.setDefaultTimeout(2400);
      await page.goto(serving.origin+'/'+encodeURIComponent(path.basename(pageFile)),{waitUntil:'load',timeout:10000});
      return page;
    };
    const pause = page => page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const waitRead = async (page, expects) => {
      let s;
      for (let n=0;n<18;n++) {
        s=await read(page);
        if (expects(s)) return s;
        await page.waitForTimeout(85);
      }
      return s;
    };
    const click = async (page,action,expects=()=>true) => {
      const before=await read(page);
      try {
        await page.locator(rootSelector).locator(`[data-factory-action="${action}"]`).click();
        await pause(page);
        const after=await waitRead(page,expects);
        trace.push({step:trace.length+1,action,before,after,matched:expects(after)});
        return after;
      } catch (e) {
        trace.push({step:trace.length+1,action,before,error:String(e.message).split('\n')[0]});
        return null;
      }
    };
    const take = async (page,id) => {
      const snapshot=await read(page);
      if (!snapshot.canvas) return;
      await page.waitForTimeout(320);
      const file=`shots/${id}.png`;
      const png=await page.screenshot({path:path.join(out,file),animations:'disabled',timeout:2600});
      shots.push({id,file,label:manifest.slots[id],sha256:sha(png),view:snapshot.view,viewport:page.viewportSize()});
      trace.push({step:trace.length+1,shot:id,after:snapshot});
    };
    const page=await open(desktop);
    const initial=await waitRead(page,s=>s.canvas && isQ0(s));
    trace.push({step:trace.length+1,event:'cold-open',after:initial});
    await take(page,'initial');
    await page.reload({waitUntil:'load',timeout:10000});
    const refreshed=await waitRead(page,s=>s.canvas && isQ0(s));
    await page.waitForTimeout(650);
    const settled=await read(page);
    trace.push({step:trace.length+1,event:'reload',before:refreshed,after:settled});
    mark('M04',isQ0(initial) && isQ0(refreshed) && isQ0(settled),'Q0 冷开、刷新、稳定');
    mark('M05',isQ0(initial) && initial.canvas && shots.some(x=>x.id==='initial'),'Q0 与初始画面');

    const assembly=await click(page,'view-assembly',s=>s.view==='assembly');
    const full=await click(page,'exec',s=>instructionIs(s,'spec:01') && s.extra?.[0]==='RUN_FOCUS');
    await take(page,'assembly-full');
    const noRun=await click(page,'config-no-run',s=>s.config==='no-run');
    const low=await click(page,'exec',s=>s.extra?.[0]==='USER_LAB');
    await take(page,'assembly-no-run');
    const configMatches=(s,k)=>equal(s?.extra,sample.config[k].extra)&&equal(s?.rules,sample.config[k].rules);
    mark('M10',configMatches(full,'full'),'完整覆盖；有序来源');
    mark('M11',noRun?.config==='no-run' && configMatches(low,'no-run') && stable(full,low,[...progress,'draft','draft-text']),'去 run 覆盖不推进');
    mark('M12',assembly?.view==='assembly' && full?.canvas && low?.canvas && configMatches(full,'full') && configMatches(low,'no-run'),'场景与两组配置读数');
    await click(page,'config-full',s=>s.config==='full');

    const bad=await click(page,'write-draft-0',s=>s.draft==='DRAFT-0' && s.validation==='unchecked');
    const attemptBlocked = async (anchor) => {
      const button=page.locator(rootSelector).locator('[data-factory-action="advance-review"]');
      const count=await button.count();
      if (count===0 || (count===1 && (!(await button.isVisible()) || await button.isDisabled()))) {
        const after=await read(page);
        trace.push({step:trace.length+1,action:'advance-review',before:anchor,after,unavailable:true});
        return stable(after,anchor,progress);
      }
      const result=await click(page,'advance-review',s=>s['last-result']==='validation-required');
      return result?.['last-result']==='validation-required' && stable(result,anchor,progress);
    };
    const badBlocked=await attemptBlocked(bad);
    const fail=await click(page,'validate',s=>s.validation==='fail');
    await take(page,'validation-fail');
    const blockedAfterFail=await attemptBlocked(fail);
    const good=await click(page,'write-draft-1',s=>s.draft==='DRAFT-1' && s.validation==='unchecked');
    const pass=await click(page,'validate',s=>s.validation==='pass');
    await take(page,'validation-pass');
    const repeated=await click(page,'validate',s=>s.validation==='pass');
    mark('M13',draftIs(bad,'DRAFT-0') && draftIs(good,'DRAFT-1') && bad.validation==='unchecked' && good.validation==='unchecked' && stable(bad,full,progress) && stable(good,full,progress),'同文件候选替换；未检查');
    const validationOK=draftIs(fail,'DRAFT-0') && fail.validation==='fail' && fail['validation-reason']?.includes('验收') && draftIs(pass,'DRAFT-1') && pass.validation==='pass';
    mark('M14',validationOK,'两份公开文本与检查读数；源码另审');
    mark('M15',validationOK && fail.canvas && pass.canvas,'退件与通过操作均可取图');
    mark('M16',validationOK && repeated?.validation==='pass' && stable(bad,fail,progress) && stable(good,pass,progress) && stable(pass,repeated,progress) && badBlocked && blockedAfterFail,'未检查/失败不推进；复查不登记');

    const review=await click(page,'advance-review',s=>s.phase==='spec:02');
    mark('M17',review?.phase==='spec:02' && gateState(review,'awaiting-presentation','none') && equal(regs(review),['DRAFT-1']) && equal(regs(pass),[]),'独立推进后首次登记');
    const reviewInstr=await click(page,'exec',s=>instructionIs(s,'spec:02'));
    const interlock=await click(page,'view-interlock',s=>s.view==='interlock');
    const first=await click(page,'gate-present',s=>s.gate==='presented');
    await take(page,'gate-first');
    const none=await click(page,'advance-no-decision',s=>s['last-result']==='decision-required');
    const modified=await click(page,'gate-modify',s=>s.gate==='stale');
    const rewrite=await click(page,'write-draft-2',s=>s.draft==='DRAFT-2');
    const stale=await click(page,'approve',s=>s['last-result']==='presentation-stale');
    await take(page,'gate-stale');
    const fresh=await click(page,'gate-present',s=>s['presented-draft']==='DRAFT-2');
    await take(page,'gate-represented');
    const approved=await click(page,'approve',s=>s.phase==='plan:01');
    await take(page,'gate-approved');
    const plan=await click(page,'exec',s=>instructionIs(s,'plan:01'));
    const reset=await click(page,'reset',isQ0);
    mark('M06',initial?.canvas && assembly?.canvas && assembly.view==='assembly' && interlock?.canvas && interlock.view==='interlock','三个机位可见');
    mark('M07',assembly?.view==='assembly' && stable(initial,assembly,progress) && full?.view==='assembly' && interlock?.view==='interlock' && stable(reviewInstr,interlock,progress),'机位切换未推进，取指未切机位');
    mark('M08',instructionIs(full,'spec:01') && instructionIs(reviewInstr,'spec:02') && instructionIs(plan,'plan:01'),'三相位隔离取指令');
    mark('M09',stable(assembly,full,progress) && stable(noRun,low,progress) && stable(review,reviewInstr,progress) && stable(approved,plan,progress) && emptyInstruction(review) && emptyInstruction(approved),'读取不推进；出相位后不冒充当前指令');
    mark('M18',gateState(first,'presented','DRAFT-1') && first.phase==='spec:02' && none?.['last-result']==='decision-required' && stable(first,none,progress),'首次呈现不是同意；无决议被拦截');
    mark('M19',gateState(modified,'stale','DRAFT-1') && modified.phase==='spec:02' && gateState(rewrite,'stale','DRAFT-1') && draftIs(rewrite,'DRAFT-2') && equal(regs(rewrite),['DRAFT-1']),'修改后失效；写回未登记');
    mark('M20',stale?.['last-result']==='presentation-stale' && gateState(stale,'stale','DRAFT-1') && stale.phase==='spec:02' && stable(rewrite,stale,progress),'同名同意被旧呈现拦截');
    const legal=gateState(fresh,'presented','DRAFT-2') && fresh.phase==='spec:02' && equal(regs(fresh),['DRAFT-1']) && approved?.phase==='plan:01' && gateState(approved,'approved','DRAFT-2','同意') && equal(regs(approved),['DRAFT-1','DRAFT-2']);
    if (stale?.phase==='spec:02') {
      mark('M21',legal,'重新呈现未批准；同意才推进并新增登记');
      mark('M22',gateState(review,'awaiting-presentation','none') && gateState(first,'presented','DRAFT-1') && gateState(stale,'stale','DRAFT-1') && legal,'联锁读数正确；几何人工复核');
    } else {
      placeholder('M21','尝试过期批准后，未观测到合法路径的起点 spec:02');
      placeholder('M22','未观测到联锁重新呈现路径');
    }
    const resetPath = [full,low,fail,pass,first,none,stale,fresh,approved];
    if (resetPath.every(Boolean)) mark('M23',isQ0(reset) && resetPath.every(s=>s['last-command'] && s['last-result']),'重置；操作与证据读数');
    else if (!isQ0(reset)) mark('M23',false,'重置后未回到 Q0');
    else placeholder('M23','重置成功，但前序路径被阻断，未完整取证');

    const mobileStart=trace.length;
    const mobile=await open(narrow);
    const mobileQ0=await waitRead(mobile,s=>s.canvas && isQ0(s));
    const mobileExec=await click(mobile,'exec',s=>instructionIs(s,'spec:01'));
    const mobileReview=await click(mobile,'advance-review',s=>s.phase==='spec:02');
    const mobileView=await click(mobile,'view-interlock',s=>s.view==='interlock');
    const mobileGate=await click(mobile,'gate-present',s=>s.gate==='presented');
    await take(mobile,'narrow');
    mark('M24',isQ0(mobileQ0) && instructionIs(mobileExec,'spec:01') && mobileReview?.phase==='spec:02' && mobileView?.view==='interlock' && gateState(mobileGate,'presented','DRAFT-1') && !mobileGate.horizontalOverflow,'窄屏真实取指、推进、换机位、呈现',mobileStart);
    mark('M01',initial.canvas && !!threeRequests && blocked.size===0 && !!initial.phase,{canvas:initial.canvas,threeRequests,blocked:[...blocked]});
  } catch (e) {
    notes.push(String(e.message).split('\n')[0]);
    if (status==='captured') status='capture-interrupted';
  } finally {
    if (browser) await browser.close().catch(e=>notes.push(e.message));
    if (server) await new Promise(resolve=>server.close(resolve));
  }
  const traceData=trace.map(e=>JSON.stringify(e)).join('\n')+(trace.length?'\n':'');
  fs.writeFileSync(path.join(out,'observations.jsonl'),traceData);
  for (const item of manifest.checks) if (item.machine) placeholder(item.id,notes[0] || '未采集');
  const machineOnly=manifest.checks.filter(x=>x.machine&&!x.manual);
  const checks=machineOnly.filter(x=>records.get(x.id).state!=='not-observed').map(x=>({id:x.id,pass:records.get(x.id).state==='pass',actual:records.get(x.id).actual,expected:x.expected}));
  const machineComplete=checks.length===machineOnly.length && status==='captured';
  const report={page:pageFile,checks, ...(machineComplete ? {pass:checks.filter(x=>x.pass).length,total:machineOnly.length} : {}), hybrid:{version:1,caseId:sample.caseId,provenance,status,machineComplete,checks:manifest.checks.map(x=>({id:x.id,machine:x.machine ? records.get(x.id) : null})),shots,
    trace:{file:'observations.jsonl',sha256:sha(traceData)}, files:[...files].sort(([a],[b])=>a.localeCompare(b)).map(([file,sha256])=>({file,sha256})), environment, notes}};
  fs.writeFileSync(path.join(out,'probe.json'),JSON.stringify(report,null,2)+'\n');
}

if (require.main===module) {
  const [page,out]=process.argv.slice(2);
  if (!page || !out) { process.stderr.write('usage: node probe.js <pageFile> <outDir>\n'); process.exitCode=2; }
  else probe(path.resolve(page),path.resolve(out)).catch(e=>{ process.stderr.write(`${e.message}\n`); process.exitCode=1; });
}
module.exports = { serve };
