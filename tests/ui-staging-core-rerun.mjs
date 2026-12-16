// The one complete rerun of the staging core browser check after a catalog swap. The real check runs here against a
// stand-in browser and stand-in staging responses: no network, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MODELS,coreReleaseProfile,profileFor,validateCoreBrowserReceipt} from '../tools/ui-staging-models.mjs';
import {oneLogLine,reportRepeatedCoreCheck} from '../tools/ui-release.mjs';
import {catalogSwapProof,CoreQualificationError,deckSurfaceProof,hiddenDeckSurfaceProof,readCatalogIds,runCoreMatrix,servedCatalogId} from '../tools/ui-staging-core-browser.mjs';

const HOUR=3_600_000,ORIGIN='https://staging.weatherx.org',SHA='a'.repeat(40),RELEASE=`git-${SHA.slice(0,12)}-run-7`;
const OLD='6985-old',NEW='6986-new',NEXT='6987-next';
const INIT_MS=Math.floor(Date.now()/(6*HOUR))*6*HOUR-6*HOUR,INIT=new Date(INIT_MS).toISOString().replace('.000',''),CYCLE=INIT.replace(/[-:T]/g,'').slice(0,10);
const CAMERA='[-120,-80,50,20,4,0,0,1440,900]';
const timeout=()=>Object.assign(new Error('page.waitForFunction: Timeout 45000ms exceeded.'),{name:'TimeoutError'});

// What staging serves and what the candidate build does with it. Each scenario changes only what it names.
function world(overrides={}){
  return {index:OLD,page:null,point:null,launches:0,picks:0,paints:true,pageError:null,pickWorks:true,run:CYCLE,indexStatus:200,
    sha:SHA,onLaunch(){},onPick(){},onPoint(){},onIndexRead(){},...overrides};
}
function stagingFetch(w){
  return async input=>{
    const url=new URL(input);assert.equal(url.origin,ORIGIN);
    const answer=(value,{status=200,headers={}}={})=>{const response=new Response(JSON.stringify(value),{status,headers});Object.defineProperty(response,'url',{value:url.href});return response;};
    if(url.pathname==='/health/release.json')return answer({gitSha:w.sha,releaseId:RELEASE});
    if(url.pathname==='/data/model-roster.json')return answer({schemaVersion:1,kind:'weatherx-release-model-roster',createdAt:INIT,maxAgeHours:24,cycleHours:6,
      horizonHours:48,leadCount:49,fusionEligible:false,models:Object.fromEntries(MODELS.map(model=>[model,{status:'absent'}]))});
    const model=/^\/data\/([a-z-]+)\/index\.json$/.exec(url.pathname)?.[1];
    if(model){w.onIndexRead(w,model);if(MODELS.includes(model))return answer({},{status:404});if(w.indexStatus!==200)return answer({},{status:w.indexStatus});
      const id=typeof w.index==='function'?w.index(model):w.index;
      return answer({schemaVersion:1,model,runs:[{init_time:INIT,path:`runs/${CYCLE}/`}]},{headers:{'x-weatherx-catalog':id}});}
    const point=/^\/api\/v1\/point-series\/(aifs|hrrr)$/.exec(url.pathname)?.[1];assert.ok(point,url.href);
    const start=url.searchParams.get('start'),end=url.searchParams.get('end'),lat=Number(url.searchParams.get('lat')),lon=Number(url.searchParams.get('lon'));
    if(point==='hrrr'&&lon===104)return answer({error:{code:'outside_model_domain',message:'outside'}},{status:404});
    w.onPoint(w,point);const id=w.point??w.index,field={samples:[{validTime:start,value:3}]};
    return answer({schemaVersion:1,model:point,runId:w.run,releaseId:id,quality:'complete',initializedAt:INIT,freshUntil:new Date(Date.now()+12*HOUR).toISOString(),
      requestedPoint:{latitude:lat,longitude:lon},window:{start,end},series:{temperature:field,wind_speed:field,wind_direction:field}},{headers:{'x-weatherx-release':id}});
  };
}
// Runs the check's own page functions against a small stand-in for the app; only the two paint proofs are canned.
function standInBrowser(w){
  function newPage(){
    const listeners={request:[],pageerror:[],console:[]},routes=[],layers={},map={center:{lng:0,lat:0}};let sequence=10,manifest={model:'ecmwf',init_time:INIT,base:`/data/_catalog/${OLD}/ecmwf/runs/${CYCLE}/`};
    const state=()=>({layers,manifest,cursorMs:INIT_MS,setLayerVisible(field,value){layers[field]={visible:value};},setLayerOpacity(){}});
    const atmos={deckSnapshot:()=>[],store:{getState:state},activateLayer(field){layers[field]={visible:!layers[field]?.visible};},sampleWind:()=>4,
      renderCausalDiagnostics:()=>({events:[{sequence:++sequence}]}),
      map:{stop(){},jumpTo({center:[lng,lat]}){map.center={lng,lat};},on(){},off(){},isMoving:()=>false,getCenter:()=>map.center,getZoom:()=>5.2,getBearing:()=>0,getPitch:()=>0,
        getBounds:()=>({getWest:()=>-120,getEast:()=>-80,getNorth:()=>50,getSouth:()=>20}),getContainer:()=>({clientWidth:1440,clientHeight:900})}};
    const inPage=(fn,arg)=>{
      if(fn===deckSurfaceProof)return {receiptSequence:20,receiptGeneration:7,drawSequence:21,renderedGeneration:7,camera:CAMERA};
      if(fn===hiddenDeckSurfaceProof)return {drawSequence:25,renderedGeneration:8,camera:CAMERA};
      globalThis.window=Object.assign(globalThis.window??{},{__atmos:atmos});
      globalThis.document={body:{classList:{contains:name=>name==='wl-lit'}},querySelectorAll:()=>[]};
      return fn(arg);
    };
    const pick=async label=>{
      const model=label.toLowerCase();w.picks++;w.onPick(w,model);if(!w.pickWorks)return;
      const id=w.page??w.index,path=`/data/_catalog/${id}/${model}/runs/${CYCLE}/`,url=`${ORIGIN}${path}manifest.json`;
      for(const listener of listeners.request)listener({url:()=>url});
      const load=async()=>{manifest={model,init_time:INIT,base:path,variables:model==='aifs'?{wind:{},temp:{}}:{temp:{}}};};
      const route=routes.find(([match])=>typeof match==='function'&&match(new URL(url)));
      // A routed answer is late: the next pick replaces it, as the app does.
      if(route)void route[1]({continue:async()=>{},request:()=>({url:()=>url})});else await load();
      if(w.pageError)for(const listener of listeners.pageerror)listener(new Error(w.pageError));
    };
    const locator=(selector,options)=>{
      const label=options?.hasText?.source.slice(1,-1)??options?.has?.label,self={label,first:()=>self,waitFor:async()=>{},count:async()=>1,isDisabled:async()=>false,
        click:async()=>{if(selector.includes('wy-model'))await pick(label);},evaluateAll:async()=>[]};
      return self;
    };
    let shots=0;
    return {on:(name,listener)=>listeners[name].push(listener),route:async(match,handler)=>{routes.push([match,handler]);},goto:async()=>{},locator,keyboard:{press:async()=>{}},
      waitForTimeout:async()=>{},evaluate:async(fn,arg)=>inPage(fn,arg),screenshot:async()=>Buffer.from([w.paints?shots++%2:0]),
      waitForFunction:async(fn,arg)=>{const value=inPage(fn,arg);if(!value)throw timeout();return {jsonValue:async()=>value,dispose:async()=>{}};}};
  }
  return {launch:async()=>{w.launches++;w.onLaunch(w);return {newContext:async()=>({addInitScript:async()=>{},newPage:async()=>newPage(),close:async()=>{}}),close:async()=>{}};}};
}
async function check(w,options={}){
  const root=mkdtempSync(join(tmpdir(),'core-rerun-')),log=[],saved={fetch:globalThis.fetch,setTimeout:globalThis.setTimeout,window:globalThis.window,document:globalThis.document},realNow=Date.now;
  const file=(path,text)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),text);};
  file('app/node_modules/playwright/index.mjs','export const chromium=globalThis.__standInChromium;\n');
  file('app/node_modules/pngjs/package.json','{"type":"module"}\n');
  file('app/node_modules/pngjs/lib/png.js','export const PNG={sync:{read:bytes=>({width:650,height:470,data:Buffer.alloc(650*470*4,bytes[0]?200:10)})}};\n');
  const env={BASE:ORIGIN,UI_EXPECTED_SOURCE_SHA:SHA,WEATHERX_EXPECTED_RELEASE_ID:RELEASE,UI_CONTROL_ROOT:root,UI_MODEL_BROWSER_OUTPUT:join(root,'ui-model-browser.json')};
  let time=0;
  globalThis.__standInChromium=standInBrowser(w);globalThis.fetch=stagingFetch(w);
  // The check's own 10 s and 1.2 s timers, a hundred times faster.
  // Time passes only while the check waits for a settled catalog.
  Date.now=()=>realNow()+time;
  globalThis.setTimeout=(fn,ms,...args)=>saved.setTimeout(fn,ms/100,...args);
  try{
    const result=await runCoreMatrix(env,{log:line=>log.push(line),clock:()=>time,wait:async ms=>{time+=ms;},...options}).then(receipt=>({receipt}),error=>({error}));
    const file=name=>{try{return readFileSync(join(root,name));}catch{return null;}};
    const summary=join(root,'summary.md'),warnings=[],repeated=file('ui-model-browser.first.json')!==null&&!result.error&&reportRepeatedCoreCheck(root,summary,line=>warnings.push(line));
    return {...result,bytes:file('ui-model-browser.json'),first:file('ui-model-browser.first.json'),repeated,warnings,summary:file('summary.md')?.toString(),now:Date.now(),log,launches:w.launches,waited:time};
  }finally{Date.now=realNow;Object.assign(globalThis,saved);delete globalThis.__standInChromium;rmSync(root,{recursive:true,force:true});}
}
const swapAtPick=(number,from,to)=>w=>{if(w.picks===number){assert.equal(w.index,from);w.index=to;}};
const accepted=run=>{assert.equal(run.error,undefined,String(run.error));
  const receipt=validateCoreBrowserReceipt(run.bytes,{sourceSha:SHA,releaseId:RELEASE},run.now);assert.deepEqual(receipt,run.receipt);return receipt;};
const refused=(run,launches,message=/^one or more core models failed qualification$/)=>{assert.ok(run.error);assert.match(run.error.message,message);assert.equal(run.launches,launches);};

test('no swap: one check, its receipt is accepted, nothing is printed',async()=>{
  const run=await check(world());
  assert.equal(accepted(run).models[0].catalogId,OLD);assert.equal(run.launches,1);assert.deepEqual(run.log,[]);assert.equal(run.waited,0);
  assert.equal(run.first,null);assert.equal(run.repeated,false);
});
test('a swap during the check, then success: one complete rerun, both catalogs printed, the receipt is all from the rerun',async()=>{
  for(const pick of [1,2]){
    const run=await check(world({onPick:swapAtPick(pick,OLD,NEW)}));
    const receipt=accepted(run);assert.equal(run.launches,2);assert.deepEqual(receipt.models.map(row=>[row.model,row.catalogId]),[['aifs',NEW],['hrrr',NEW]]);
    assert.equal(receipt.pointReleaseId,NEW);
    assert.match(run.log[0],/catalog at the start: 6985-old; catalog at the failure: 6986-new; changed or disagreeing: true; every error shows two of these catalogs: true/);
    assert.match(run.log.at(-1),/running the complete check once more on catalog 6986-new; no further rerun/);
    assert.ok(run.waited>=35_000,'starts only after a settled catalog');
  }
});
test('a pass on the second check says so: first errors in the log, first receipt kept, a warning and a step summary',async()=>{
  const run=await check(world({onPick:swapAtPick(2,OLD,NEW)}));accepted(run);
  assert.deepEqual(run.log.slice(1,-1),['First core check, hrrr: page.waitForFunction: Timeout 45000ms exceeded.']);
  const first=JSON.parse(run.first);assert.deepEqual(first.errors,[{model:'hrrr',error:'page.waitForFunction: Timeout 45000ms exceeded.'}]);
  assert.equal(first.models[0].catalogId,OLD);assert.throws(()=>validateCoreBrowserReceipt(run.first,{sourceSha:SHA,releaseId:RELEASE},run.now));
  assert.equal(run.repeated,true);assert.equal(run.warnings.length,1);
  assert.match(run.warnings[0],/^::warning title=Staging core check passed on the second attempt::[^\n]*hrrr: page\.waitForFunction: Timeout 45000ms exceeded\.$/);
  assert.match(run.summary,/^## Staging core check passed on the second attempt\n[\s\S]*- `hrrr: page\.waitForFunction: Timeout 45000ms exceeded\.`/);
  // The second check judges age and expiry by its own clock, and its receipt carries that time.
  assert.ok(Date.parse(run.receipt.qualifiedAt)-Date.parse(first.qualifiedAt)>=35_000);
});
test('a second check that dies before its receipt leaves the first one only under its own name',async()=>{
  const run=await check(world({onPick:swapAtPick(1,OLD,NEW),onLaunch(w){if(w.launches===2)throw new Error('browser did not start');}}));
  refused(run,2,/browser did not start/);assert.equal(run.bytes,null);assert.equal(JSON.parse(run.first).errors.length,2);
  assert.equal(run.log.at(-1),'The second core check failed as well');
});
test('page text cannot break out of the log line, the annotation or the summary, and never names the tables host',()=>{
  const root=mkdtempSync(join(tmpdir(),'core-report-')),lines=[],hostile='x\n::error::y\r\n`<b>`|%0A##[z] https://tables.example-account.workers.dev/a '+'w'.repeat(900);
  try{
    assert.equal(reportRepeatedCoreCheck(root,join(root,'s.md'),line=>lines.push(line)),false);assert.deepEqual(lines,[]);
    writeFileSync(join(root,'ui-model-browser.first.json'),JSON.stringify({errors:[{model:'aifs',error:hostile}]}));
    assert.equal(reportRepeatedCoreCheck(root,undefined,line=>lines.push(line)),true);
    assert.equal(reportRepeatedCoreCheck(root,join(root,'s.md'),line=>lines.push(line)),true);
    for(const text of [lines[0],readFileSync(join(root,'s.md'),'utf8').split('\n').find(line=>line.startsWith('- ')),oneLogLine(hostile)]){
      assert.doesNotMatch(text,/example-account|[\r\n<>|%#]/);assert.match(text,/:redacted\.workers\.dev/);assert.ok(text.length<500);}
  }finally{rmSync(root,{recursive:true,force:true});}
  const release=readFileSync(new URL('../tools/ui-release.mjs',import.meta.url),'utf8'),core=release.indexOf("'tools/ui-staging-core-browser.mjs')],{cwd:ROOT"),
    report=release.indexOf("if(stage==='staging'&&coreReleaseProfile(c.profile))reportRepeatedCoreCheck(process.env.RUNNER_TEMP,process.env.GITHUB_STEP_SUMMARY);");
  assert.ok(core>0&&report>core,'reported after the check returned');
  const kept=readFileSync(new URL('../.github/workflows/ui-staging.yml',import.meta.url),'utf8');
  assert.match(kept,/name: retain automatic rollback evidence\n        if: \$\{\{ always\(\) \}\}\n(?:(?!      - name:).*\n)*            \$\{\{ runner\.temp \}\}\/ui-model-browser\.first\.json\n/);
});
test('the other places a swap shows: the rapid switch, the two point answers, and a point answer of the newer run',async()=>{
  const rapid=await check(world({onPick:swapAtPick(3,OLD,NEW)}));accepted(rapid);assert.equal(rapid.launches,2);
  const span=await check(world({onPoint(w,model){if(w.launches===1&&model==='hrrr')w.index=NEW;}}));accepted(span);assert.equal(span.launches,2);
  const newer=new Date(INIT_MS-6*HOUR).toISOString().replace(/[-:T]/g,'').slice(0,10);
  const run=await check(world({onPoint(w,model){w.run=w.launches===1&&model==='hrrr'?newer:CYCLE;if(w.launches===1&&model==='hrrr')w.index=NEW;}}));accepted(run);assert.equal(run.launches,2);
});
test('the index files disagree at the start and at the failure: one rerun after they settle',async()=>{
  let reads=0;
  const run=await check(world({index:model=>reads<4&&model==='hrrr'?NEW:reads<4?OLD:NEW,page:NEW,point:NEW,onIndexRead(w,model){if(model==='aifs'&&w.launches)reads++;}}));
  accepted(run);assert.equal(run.launches,2);assert.match(run.log[0],/at the start: 6985-old, 6986-new; catalog at the failure: 6985-old, 6986-new; changed or disagreeing: true/);
  assert.ok(run.waited>35_000);
});
test('a swap in the first check and a swap in the rerun: failure, no third check',async()=>{
  const run=await check(world({onPick(w){if(w.picks===1)w.index=NEW;if(w.launches===2&&w.index===NEW)w.index=NEXT;}}));
  refused(run,2);assert.equal(run.log.filter(line=>/running the complete check/.test(line)).length,1);
});
test('the same catalog at the start and at the failure: failure without a rerun',async()=>{
  for(const fault of [{paints:false},{pickWorks:false},{pageError:'boom'},{page:NEW},{run:'2026010100'}]){
    const run=await check(world(fault));refused(run,1);
    assert.match(run.log[0],/at the start: 6985-old; catalog at the failure: 6985-old; changed or disagreeing: false/,JSON.stringify(fault));assert.match(run.log[1],/^No rerun/);assert.equal(run.waited,0);
  }
});
test('a fault of the build is final even when the catalog changes during the check',async()=>{
  for(const fault of [{paints:false},{pickWorks:false},{pageError:'boom'}]){
    const run=await check(world({...fault,onPick:swapAtPick(2,OLD,NEW)}));refused(run,1);
    assert.match(run.log[0],/changed or disagreeing: true; every error shows two of these catalogs: false/,JSON.stringify(fault));
  }
  // A page error on the very page that met the other catalog.
  const thrown=await check(world({pageError:'boom',onPick:swapAtPick(1,OLD,NEW)}));refused(thrown,1);assert.match(thrown.log[0],/every error shows two of these catalogs: false/);
  // The rapid switch meets the other catalog, and that page throws.
  const rapidError=await check(world({onPick(w){if(w.picks===3){w.index=NEW;w.pageError='boom';}}}));refused(rapidError,1);assert.deepEqual(JSON.parse(rapidError.bytes).errors.map(row=>row.model),['rapid-aifs-hrrr']);
  // The rapid switch never asks for AIFS at all.
  const rapidSilent=await check(world({onPick(w){if(w.picks===3){w.index=NEW;w.pickWorks=false;}}}));refused(rapidSilent,1);assert.deepEqual(JSON.parse(rapidSilent.bytes).errors.map(row=>row.model),['rapid-aifs-hrrr']);
  // A point answer of another run under the same catalog as the map.
  const otherRun=await check(world({onPoint(w,model){if(model==='hrrr')Object.assign(w,{run:'2026010100',point:OLD,index:NEW});}}));
  refused(otherRun,1);assert.equal(JSON.parse(otherRun.bytes).errors[0].error,'map and point runs differ');
  for(const run of [rapidError,rapidSilent,otherRun])assert.match(run.log[0],/changed or disagreeing: true; every error shows two of these catalogs: false/);
  // The page holds a catalog that no index file named.
  const unknown=await check(world({onPick(w){if(w.picks===1)w.index=NEW;w.page='5000-stray';}}));refused(unknown,1);
  // A fault the first check could not reach, because the swap stopped it, is found by the rerun.
  const hidden=await check(world({onPick(w){if(w.picks===1)w.index=NEW;},onLaunch(w){if(w.launches===2)w.paints=false;}}));refused(hidden,2);
});
test('a failure outside the recorded model errors is never repeated',async()=>{
  const run=await check(world({sha:'b'.repeat(40)}));assert.equal(run.first,null);refused(run,0,/strictly equal|Expected values/);assert.deepEqual(run.log,[]);
  let attempts=0;
  await assert.rejects(runCoreMatrix({},{attempt:async()=>{attempts++;throw new Error('browser closed');},readIds:async()=>assert.fail('not read')}),/browser closed/);assert.equal(attempts,1);
});
test('unreadable or unsettled index files: failure without a rerun',async()=>{
  const atFailure=await check(world({onPick(w){if(w.picks===2){w.index=NEW;w.indexStatus=503;}}}));
  refused(atFailure,1);assert.deepEqual(atFailure.log,['Core check failed; the staging catalog index files are unreadable: no rerun']);
  let reads=0;
  const whileSettling=await check(world({onPick:swapAtPick(1,OLD,NEW),onIndexRead(w,model){if(w.launches&&model==='aifs'&&++reads===3)w.indexStatus=503;}}));
  refused(whileSettling,1);assert.match(whileSettling.log.at(-1),/did not settle on one readable catalog/);
  let turn=0;
  const never=await check(world({onPick:swapAtPick(1,OLD,NEW),onIndexRead(w,model){if(w.launches&&w.index!==OLD&&model==='aifs')w.index=++turn%2?NEW:NEXT;}}));
  refused(never,1);assert.match(never.log.at(-1),/did not settle/);assert.ok(never.waited<=250_000);
});
test('the index file reader: both core files must name a catalog, a regional file may have none',async()=>{
  const reader=answers=>readCatalogIds(async url=>{const model=/data\/([a-z-]+)\//.exec(url)[1],[status,id]=answers[model]??answers.other;
    if(status===0)throw new Error('reset');return new Response('{}',{status,headers:id?{'x-weatherx-catalog':id}:{}});});
  const core={aifs:[200,OLD],hrrr:[200,NEW]};
  assert.deepEqual(await reader({...core,other:[404]}),{aifs:OLD,hrrr:NEW});
  assert.deepEqual(await reader({...core,other:[200]}),{aifs:OLD,hrrr:NEW});
  assert.equal((await reader({...core,other:[200,OLD]})).icon,OLD);
  for(const bad of [{...core,hrrr:[404],other:[404]},{...core,hrrr:[200],other:[404]},{...core,aifs:[200,'../x'],other:[404]},{...core,aifs:[0],other:[404]},
    {...core,icon:[503],other:[404]},{...core,icon:[0],other:[404]},{...core,icon:[200,'a b'],other:[404]}])await assert.rejects(reader(bad));
});
test('the proof needs a named second catalog for every single error',()=>{
  const error={model:'aifs',error:'x'},proof=(mismatches,start,now,errors=mismatches.map(()=>error))=>catalogSwapProof(new CoreQualificationError(errors,mismatches,start),now).rerun;
  assert.equal(proof([[OLD,NEW]],{aifs:OLD},{aifs:NEW}),true);
  assert.equal(proof([[OLD,NEW]],{aifs:OLD,hrrr:NEW},{aifs:NEW}),true);
  assert.equal(proof([[OLD,NEW],null],{aifs:OLD},{aifs:NEW}),false);
  assert.equal(proof([[OLD,OLD]],{aifs:OLD},{aifs:NEW}),false);
  assert.equal(proof([[OLD]],{aifs:OLD},{aifs:NEW}),false);
  assert.equal(proof([[OLD,NEXT]],{aifs:OLD},{aifs:NEW}),false);
  assert.equal(proof([[OLD,NEW]],{aifs:OLD},{aifs:OLD}),false);
  assert.equal(proof([],{aifs:OLD},{aifs:NEW}),false);
  assert.equal(proof([[OLD,NEW]],{aifs:OLD},{aifs:NEW},[error,error]),false);
  const base=`/data/_catalog/${NEW}/aifs/runs/${CYCLE}/`;
  assert.equal(servedCatalogId({model:'aifs',init:INIT,base},'aifs'),NEW);
  for(const bad of [null,{model:'ecmwf',init:INIT,base},{model:'aifs',init:INIT,base:`/data/aifs/runs/${CYCLE}/`},{model:'aifs',init:INIT,base:base.replace(CYCLE,'2026010100')},
    {model:'aifs',init:'x',base},{model:'aifs',init:INIT,base:`https://other.example${base}`}])assert.equal(servedCatalogId(bad,'aifs'),null);
});
test('only the staging core profiles run this check: no production profile does',()=>{
  const source=readFileSync(new URL('../tools/ui-release.mjs',import.meta.url),'utf8');
  assert.equal(source.split("resolve(ROOT,'tools/ui-staging-core-browser.mjs')").length-1,1);
  assert.equal(source.split("if(stage==='staging'&&coreReleaseProfile(c.profile))browserRun('node',[resolve(ROOT,'tools/ui-staging-core-browser.mjs')]").length-1,1);
  for(const name of ['none','production-account-billing-v1','production-account-ru-kk-beta-v1','production-account-ru-kk-wind100-onboarding-v2','public-combined-learned-v1'])
    assert.equal(coreReleaseProfile(profileFor(name)),false,name);
});
