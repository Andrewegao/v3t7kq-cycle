import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// A build with the area links switched on is refused before the upload when its site is not connected to them. The real
// commands run in a copy of the release tools; git, the network and the controller's scripts are stand-ins that record
// each call. Made-up database identities; the list and the test site's switch are set in the copy, whatever is shipped.
const TEST_ID='11111111-aaaa-4bbb-8ccc-000000000001',LIVE_ID='22222222-aaaa-4bbb-8ccc-000000000002';
const WORKER={staging:'weatherx-platform-edge-staging',production:'weatherx-platform-edge-production'};
const ORIGIN={staging:'https://staging.weatherx.org',production:'https://weatherx.org'};
const MEMBERS='staging-member-display-v1',LEARNED='public-combined-learned-v1';
const root=new URL('../',import.meta.url);
const sha=value=>createHash('sha256').update(value).digest('hex');
const temps=[];
after(()=>{for(const temp of temps)rmSync(temp,{recursive:true,force:true});});

async function copy(on){
  const temp=realpathSync(mkdtempSync(resolve(tmpdir(),'wx-ui-area-connection-'))),tools=resolve(temp,'cycle/tools');temps.push(temp);
  mkdirSync(tools,{recursive:true});
  for(const name of readdirSync(new URL('tools/',root)))
    if(statSync(new URL(`tools/${name}`,root)).isFile())copyFileSync(new URL(`tools/${name}`,root),resolve(tools,name));
  const edit=(name,pattern,now)=>{const path=resolve(tools,name),text=readFileSync(path,'utf8');
    assert.equal(text.match(pattern)?.length,1,`one place: ${pattern}`);writeFileSync(path,text.replace(pattern,now));};
  edit('production-account-contract.mjs',/^  staging: Object\.freeze\(\{databaseId: '[^']*'/gm,`  staging: Object.freeze({databaseId: '${TEST_ID}'`);
  edit('production-account-contract.mjs',/^  production: Object\.freeze\(\{databaseId: '[^']*'/gm,`  production: Object.freeze({databaseId: '${LIVE_ID}'`);
  edit('ui-staging-models.mjs',/stagingStormPage:'v6'(?:,stagingAreaLinks:'1')?\}\);/g,`stagingStormPage:'v6'${on?",stagingAreaLinks:'1'":''}});`);
  const load=name=>import(pathToFileURL(resolve(tools,name)).href);
  return {temp,tools,release:await load('ui-release.mjs'),models:await load('ui-staging-models.mjs'),
    candidates:await load('ui-candidate.mjs'),contract:await load('production-account-contract.mjs')};
}
const ON=await copy(true),OFF=await copy(false);

function project(tools,site,change=()=>{}){
  const exact=context=>({...structuredClone(tools.contract.LANE_B_CONTRACT.pagesRuntime),compatibility_date:'2026-06-23',
    compatibility_flags:[],fail_open:false,...structuredClone(tools.contract.LANE_B_CONTRACT.pagesBindings[context])});
  const live=site==='production',result={name:live?'atmos-platform':'weatherx-platform-staging',production_branch:'main',source:null,
    domains:[ORIGIN[site].slice(8)],canonical_deployment:{id:'12345678-1234-1234-1234-123456789abc',latest_stage:{status:'success'}},
    deployment_configs:live?{production:exact('production'),preview:exact('preview')}
      :{production:{compatibility_date:'2026-06-23',compatibility_flags:[],env_vars:{},d1_databases:{}},preview:{}}};
  change(result.deployment_configs.production);
  return result;
}
const connect=(site,{id=site==='staging'?TEST_ID:LIVE_ID,service=WORKER[site]}={})=>main=>{
  main.env_vars={...main.env_vars,WX_ADMIN_EMAILS:{type:'secret_text',value:''}};
  main.d1_databases={...main.d1_databases,WX_AREAS:{id}};
  main.services={...main.services,WX_ACCOUNT:{service,environment:'production'}};
};
// Connected to the wrong place: the other site's database, no known database, the other site's sign-in service.
const wrongPlaces=site=>{const other=site==='staging'?'production':'staging';
  return [{id:other==='staging'?TEST_ID:LIVE_ID},{id:'33333333-aaaa-4bbb-8ccc-000000000003'},{service:WORKER[other]}].map(place=>connect(site,place));};

const file=(path,text)=>{const bytes=Buffer.from(text);return {path,bytes:bytes.length,sha256:sha(bytes),base64:bytes.toString('base64')};};
function testSiteCandidate(tools){
  const profile=tools.models.profileFor(MEMBERS),sourceSha='a'.repeat(40),runId='123';
  const shell=[file('_routes.json','{"version":1,"include":["/api/*"],"exclude":[]}'),file('_worker.js','export default {};\n'),
    file('index.html','<title>WeatherX</title>\n')];
  const digest=createHash('sha256');
  for(const f of shell)digest.update(f.path).update('\0').update(String(f.bytes)).update('\0').update(Buffer.from(f.base64,'base64')).update('\0');
  const receipt={gitSha:sourceSha,workflowRunId:runId,releaseId:`git-${sourceSha.slice(0,12)}-run-${runId}`,shellSha256:digest.digest('hex'),
    shellFileCount:shell.length,shellBytes:shell.reduce((n,f)=>n+f.bytes,0),indexSha256:shell.at(-1).sha256,
    buildProfile:{product:'lab',platformAccount:'1',platformDataAuth:'public'}};
  const files=[...shell,file('health/release.json',JSON.stringify(receipt))].sort((a,b)=>a.path<b.path?-1:1);
  return {schemaVersion:1,controlSha:tools.candidates.controlShaFor(profile),profile,sourceSha,runId,attempt:'1',
    workflowSha:'b'.repeat(40),pipelineDigest:'c'.repeat(64),artifactDigest:tools.candidates.validateSiteFiles(files,profile).digest,files};
}

let runs=0;
function command(tools,settings,args,extra={}){
  const {temp}=tools,calls=resolve(temp,`calls-${runs+=1}`),control=resolve(temp,'control/ops/release');
  mkdirSync(control,{recursive:true});mkdirSync(resolve(temp,'bin'),{recursive:true});
  for(const name of ['guard-pages-deploy.sh','verify-platform-production.sh'])
    writeFileSync(resolve(control,name),`#!/usr/bin/env bash\necho "${name} phase=$RELEASE_GUARD_PHASE" >> "$CALLS"\n`);
  const candidate=testSiteCandidate(tools);
  writeFileSync(resolve(temp,'bin/git'),`#!/usr/bin/env bash\n[ "$1" = diff ] && exit 0\ncase "$PWD" in */control) echo ${candidate.controlSha};; *) echo "$GITHUB_SHA";; esac\n`,{mode:0o755});
  writeFileSync(resolve(temp,'ui-candidate.json'),JSON.stringify(candidate));
  const api='https://api.cloudflare.com/client/v4/accounts/a89f9a1af485021fbc60a68b163c7c6e/pages/projects/weatherx-platform-staging';
  writeFileSync(resolve(temp,'answers.json'),JSON.stringify({[api]:[{success:true,result:settings},{}],...extra.answers}));
  writeFileSync(resolve(temp,'network.mjs'),"import {appendFileSync,readFileSync} from 'node:fs';\n"
    +"const answers=JSON.parse(readFileSync(process.env.ANSWERS));\n"
    +"globalThis.fetch=async url=>{const name=String(url).split('?')[0];appendFileSync(process.env.CALLS,`fetch ${name}\\n`);\n"
    +"if(!answers[name])throw new Error(`no answer for ${name}`);const [body,headers]=answers[name];return new Response(JSON.stringify(body),{status:200,headers});};\n");
  const result=spawnSync(process.execPath,['--import',pathToFileURL(resolve(temp,'network.mjs')).href,resolve(tools.tools,'ui-release.mjs'),...args],
    {encoding:'utf8',env:{PATH:`${resolve(temp,'bin')}:${process.env.PATH}`,CALLS:calls,ANSWERS:resolve(temp,'answers.json'),RUNNER_TEMP:temp,
      MODEL_SELECTION_SHA256:MEMBERS,GITHUB_SHA:'b'.repeat(40),GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_JOB:'qualify',
      GITHUB_REPOSITORY:tools.candidates.REPOSITORY,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',UI_RELEASES_ENABLED:'true',
      UI_ISOLATION_APPROVED:'true',UI_DEPLOYMENT_HOLD_UNTIL:'2026-08-31T11:00:00Z',
      UI_STAGING_CORE_PROFILE_APPROVED:tools.models.CORE_RELEASE_REQUEST,UI_STAGING_ACCOUNT_PROFILE_APPROVED:tools.models.ACCOUNT_APPROVAL,
      CLOUDFLARE_ACCOUNT_ID:'a89f9a1af485021fbc60a68b163c7c6e',CLOUDFLARE_API_TOKEN:'test',
      UI_PAGES_CONFIG_SHA256:tools.release.configurationDigest(settings),...extra.env}});
  return {result,calls:existsSync(calls)?readFileSync(calls,'utf8').trim().split('\n'):[],api:`fetch ${api}`};
}
const HEALTH=`fetch ${ORIGIN.staging}/api/platform/health`;

test('switched on, site not connected: the deploy command stops after reading the settings, with a plain reason',()=>{
  const {result,calls,api}=command(ON,project(ON,'staging'),['deploy','staging']);
  assert.equal(result.status,1);
  assert.match(result.stderr,/UI release refused: this build has the area links switched on, but https:\/\/staging\.weatherx\.org is not connected to them, so nothing was uploaded: connect the site first, or build with the switch off/);
  assert.deepEqual(calls,[api],'nothing else was asked, and the upload script never ran');
});

test('switched on, connected to the wrong place: refused before the upload too',()=>{
  for(const change of wrongPlaces('staging')){
    const {result,calls,api}=command(ON,project(ON,'staging',change),['deploy','staging']);
    assert.equal(result.status,1);
    assert.match(result.stderr,/is not the approved area links (?:database|service)/);
    assert.deepEqual(calls,[api]);
  }
});

test('switched on and connected, or switched off: the release goes on to its next check as before',()=>{
  for(const [tools,settings] of [[ON,project(ON,'staging',connect('staging'))],[OFF,project(OFF,'staging')],
    [OFF,project(OFF,'staging',connect('staging'))]]){
    const {result,calls,api}=command(tools,settings,['deploy','staging']);
    assert.deepEqual(calls.slice(0,2),[api,`fetch ${ORIGIN.staging}/data-atmos/airports/airports.json`],result.stderr);
    assert.doesNotMatch(result.stderr,/area links/);
  }
});

test('going back never asks: the check of a restored deployment passes on a site that is not connected',()=>{
  const answers={[HEALTH.slice(6)]:[{ok:true,authMode:'public',billingMode:'enabled'},{}],
    [`${ORIGIN.staging}/api/platform/data-health`]:[{ok:true,catalogMode:'serve',authMode:'public',dataSource:'shared',sharedReadConfigured:true},{}],
    [`${ORIGIN.staging}/data/gfs/index.json`]:[{},{'x-weatherx-catalog':'c1'}],
    [`${ORIGIN.staging}/data/ledger/index.json`]:[{},{'x-weatherx-release':'r1'}]};
  for(const tools of [ON,OFF]){
    const {result,calls}=command(tools,project(tools,'staging'),['verify','staging'],{answers,env:{RELEASE_GUARD_PHASE:'rollback'}});
    assert.equal(result.status,0,result.stderr);
    assert.equal(calls.at(-1),'verify-platform-production.sh phase=rollback');
  }
});

test("a live build is judged by its own receipt, on whichever site it goes to; without the entry nothing is asked",()=>{
  const built=buildProfile=>({profile:ON.models.profileFor(LEARNED),files:[file('health/release.json',JSON.stringify({buildProfile}))]});
  const ask=ON.release.requireAreaLinksConnection;
  for(const site of ['staging','production']){
    const on=built({areaLinks:'1'});
    assert.throws(()=>ask(site,on,project(ON,site)),new RegExp(`${ORIGIN[site]} is not connected to them`));
    for(const change of wrongPlaces(site))assert.throws(()=>ask(site,on,project(ON,site,change)),/is not the approved area links/);
    assert.doesNotThrow(()=>ask(site,on,project(ON,site,connect(site))));
    // Switched off, today's build and an older one: neither the settings nor the candidate is touched.
    const untouched=new Proxy({},{get(){throw new Error('settings read');}});
    for(const off of [built({memberDisplay:'1'}),built(undefined),testSiteCandidate(OFF)]){
      const before=structuredClone(off);
      assert.equal(ask(site,off,untouched),undefined);assert.deepEqual(off,before);
    }
  }
});
