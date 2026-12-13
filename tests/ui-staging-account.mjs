import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ACCOUNT_CORE_REQUEST as REQUEST, ACCOUNT_APPROVAL as APPROVAL, ACCOUNT_CORE_PROFILE as PROFILE,
  CORE_RELEASE_REQUEST, CORE_RELEASE_PROFILE, BASELINE_PROFILE, STATIC_COMPRESSION_PROFILE,
  profileFor, validateProfile, requireProductionProfile, resolveSelectionRequest, requireStagingApproval,
  staticCompressionProfile, coreReleaseProfile} from '../tools/ui-staging-models.mjs';
import {publicBuildEnvironment,publicModes,requiredSourceGuard,validatePublicModes} from '../tools/ui-release.mjs';
import {CONTROL_SHA,STAGING_CONTROL_SHA,controlShaFor} from '../tools/ui-candidate.mjs';
import {ACCOUNT_PROOF_MAX_BYTES,ACCOUNT_QUALIFICATION_TIMEOUT_MS,accountQualificationBinding,
  ACCOUNT_FAILURE_RECEIPT_MAX_BYTES,accountQualificationEnvironment,
  accountQualificationRequired,readAccountProofBytes,requireAccountQualificationBinding,
  runAccountQualification,sanitizeAccountFailureReceipt,validateAccountProofBytes} from '../tools/ui-staging-account-proof.mjs';

const NOW=Date.parse('2026-09-08T20:00:00.000Z'),SOURCE='a'.repeat(40),RELEASE='git-aaaaaaaaaaaa-run-123';
const HARNESS='b'.repeat(64);
const STAGING='https://staging.weatherx.org',CATALOG='284-065408ff-7e71-46aa-bdf4-57d3558901d7';
const HEALTH={ok:true,authMode:'public',billingMode:'enabled'};
const DATA={ok:true,catalogMode:'serve',authMode:'public',dataSource:'shared',sharedReadConfigured:true,pin:null,
  catalog:{status:'available',catalogId:CATALOG,nativeViewport:{ecmwf:true,gfs:true}}};
function proof(overrides={}){
  return {schemaVersion:1,startedAt:'2026-09-08T19:58:00.000Z',completedAt:'2026-09-08T19:59:00.000Z',ok:true,
    harnessSha256:HARNESS,failures:[],configuration:{expectedIdentity:{candidateSourceSha:SOURCE,candidateReleaseId:RELEASE}},
    releaseProfiles:{candidate:{sourceSha:SOURCE,releaseId:RELEASE}},privateDiagnostics:'SECRET must not be retained',...overrides};
}
function strictReceiptValidator(receipt,expected){
  assert.equal(expected.candidateSourceSha,SOURCE);assert.equal(expected.candidateReleaseId,RELEASE);
  assert.equal(expected.candidateOrigin,'https://staging.weatherx.org');assert.equal(expected.harnessSha256,HARNESS);
  assert.deepEqual(expected.profiles,['normal','slow']);assert.equal(expected.repeats,2);assert.equal(expected.minLifecycleCycles,30);
  assert.equal(receipt.configuration.expectedIdentity.candidateSourceSha,expected.candidateSourceSha);
  assert.equal(receipt.configuration.expectedIdentity.candidateReleaseId,expected.candidateReleaseId);
  assert.equal(receipt.releaseProfiles.candidate.sourceSha,expected.candidateSourceSha);
  assert.equal(receipt.releaseProfiles.candidate.releaseId,expected.candidateReleaseId);
}

test('account profile is exact, opt-in, standard compression, core roster and never promotable',()=>{
  assert.deepEqual(PROFILE,{...CORE_RELEASE_PROFILE,account:true,stagingAccount:APPROVAL});
  assert.equal(profileFor(REQUEST),PROFILE);
  assert.equal(coreReleaseProfile(PROFILE),true);
  assert.equal(staticCompressionProfile(PROFILE),false);
  assert.equal(profileFor('none'),BASELINE_PROFILE);
  assert.throws(()=>requireProductionProfile(PROFILE));
  for(const change of [{account:false},{stagingOnly:false},{data:true},{stagingAccount:'other'},
    {staticCompression:'static-br11-v1'},{modelSelectionSha256:'a'.repeat(64)},{extra:true}])
    assert.throws(()=>validateProfile({...PROFILE,...change}));
  assert.throws(()=>validateProfile({...CORE_RELEASE_PROFILE,account:true}));
  assert.equal(requiredSourceGuard(PROFILE),STAGING_CONTROL_SHA);
  assert.equal(controlShaFor(BASELINE_PROFILE),CONTROL_SHA);
  assert.equal(controlShaFor(PROFILE),STAGING_CONTROL_SHA);
  for(const request of [CORE_RELEASE_REQUEST,'release-roster-core-br11-v1',REQUEST,'a'.repeat(64)])
    assert.equal(controlShaFor(profileFor(request)),STAGING_CONTROL_SHA);
  assert.equal(requiredSourceGuard(BASELINE_PROFILE),null);
});
test('request and authenticated candidate both need independent protected approvals',()=>{
  assert.equal(resolveSelectionRequest(REQUEST,undefined,CORE_RELEASE_REQUEST,undefined,APPROVAL),REQUEST);
  for(const invalid of [undefined,'','true',REQUEST]){
    assert.throws(()=>resolveSelectionRequest(REQUEST,undefined,CORE_RELEASE_REQUEST,undefined,invalid));
    assert.throws(()=>resolveSelectionRequest(REQUEST,undefined,invalid,undefined,APPROVAL));
  }
  const env={MODEL_SELECTION_SHA256:REQUEST,UI_STAGING_CORE_PROFILE_APPROVED:CORE_RELEASE_REQUEST,
    UI_STAGING_ACCOUNT_PROFILE_APPROVED:APPROVAL};
  const c={profile:PROFILE,files:[]};
  assert.equal(requireStagingApproval(c,env),null);
  for(const key of ['UI_STAGING_CORE_PROFILE_APPROVED','UI_STAGING_ACCOUNT_PROFILE_APPROVED'])
    assert.throws(()=>requireStagingApproval(c,{...env,[key]:''}));
  assert.throws(()=>requireStagingApproval(c,{...env,MODEL_SELECTION_SHA256:CORE_RELEASE_REQUEST}));
  assert.throws(()=>requireStagingApproval({profile:CORE_RELEASE_PROFILE,files:[]},env));
  assert.throws(()=>requireStagingApproval({...c,files:[{path:'assets/staging-model-selection.json'}]},env));
  assert.equal(resolveSelectionRequest('none',undefined,CORE_RELEASE_REQUEST,undefined,APPROVAL),'none');
  assert.equal(resolveSelectionRequest(undefined,'b'.repeat(64),CORE_RELEASE_REQUEST,undefined,APPROVAL),'b'.repeat(64));
});
test('profile overrides conflicting caller flags but never expands the old profiles',()=>{
  const env=publicBuildEnvironment(PROFILE,null,{VITE_PLATFORM_ACCOUNT:'0',VITE_PLATFORM_DATA_AUTH:'enforce'});
  assert.equal(env.VITE_PLATFORM_ACCOUNT,'1');assert.equal(env.VITE_PLATFORM_DATA_AUTH,'public');
  assert.equal(env.ATMOS_STAGING_ACCOUNT_PROFILE,APPROVAL);
  assert.equal(env.ATMOS_STATIC_COMPRESSION_PROFILE,'');assert.equal(env.ATMOS_PUBLIC_RELEASE,'0');
  for(const p of [BASELINE_PROFILE,CORE_RELEASE_PROFILE,STATIC_COMPRESSION_PROFILE]) {
    const off=publicBuildEnvironment(p,null,{VITE_PLATFORM_ACCOUNT:'1',ATMOS_STAGING_ACCOUNT_PROFILE:APPROVAL});
    assert.equal(off.VITE_PLATFORM_ACCOUNT,'0');
    assert.equal(off.ATMOS_STAGING_ACCOUNT_PROFILE,'');
  }
});
test('only the exact staging account profile accepts the existing enabled backend',()=>{
  const production='https://weatherx.org';
  validatePublicModes(STAGING,HEALTH,DATA,PROFILE);
  for(const p of [BASELINE_PROFILE,CORE_RELEASE_PROFILE,STATIC_COMPRESSION_PROFILE])
    assert.throws(()=>validatePublicModes(STAGING,HEALTH,DATA,p));
  for(const change of [{ok:false},{authMode:'enforce'},{authMode:'observe'},{billingMode:'disabled'},{billingMode:'unknown'}])
    assert.throws(()=>validatePublicModes(STAGING,{...HEALTH,...change},DATA,PROFILE));
  for(const change of [{ok:false},{authMode:'enforce'},{catalogMode:'disabled'}])
    assert.throws(()=>validatePublicModes(STAGING,HEALTH,{...DATA,...change},PROFILE));
  for(const change of [{dataSource:'own'},{sharedReadConfigured:false}])
    assert.throws(()=>validatePublicModes(STAGING,HEALTH,{...DATA,...change},PROFILE));
  for(const catalog of [undefined,null,{},
    {...DATA.catalog,status:'unavailable'},
    {...DATA.catalog,catalogId:null},
    {...DATA.catalog,catalogId:'../current'},
    {...DATA.catalog,nativeViewport:{ecmwf:false,gfs:true}},
    {...DATA.catalog,nativeViewport:{ecmwf:true,gfs:false}},
  ])assert.throws(()=>validatePublicModes(STAGING,HEALTH,{...DATA,catalog},PROFILE));
  assert.throws(()=>validatePublicModes(production,{...HEALTH,authMode:'observe'},DATA,PROFILE));
  assert.throws(()=>validatePublicModes(production,{...HEALTH,authMode:'observe'},DATA));
  // Production deliberately retains the older health contract without the staging projection.
  validatePublicModes(production,{...HEALTH,authMode:'observe',billingMode:'disabled'},
    {ok:true,catalogMode:'serve',authMode:'public'});
});
function stagingModeFetch(indexChange={},options={}){
  const paths=[];
  const fetcher=async input=>{
    const url=new URL(String(input));paths.push(url.pathname);
    if(url.pathname==='/api/platform/health')return Response.json(HEALTH);
    if(url.pathname==='/api/platform/data-health')return Response.json(options.data??DATA);
    const match=new RegExp(`^/data/_catalog/${CATALOG}/(ecmwf|gfs)/index\\.json$`).exec(url.pathname);
    if(match){
      const model=match[1],change=indexChange[model]??indexChange;
      const headers={'Content-Type':'application/json','X-WeatherX-Catalog':CATALOG,
        'X-WeatherX-Data-Source':'shared',...(change.headers??{})};
      if(change.removeHeader)delete headers[change.removeHeader];
      return new Response(JSON.stringify(change.body??{schemaVersion:1,model,
        runs:[{init_time:'2026-09-08T12:00:00Z',path:'runs/2026090812/'}]}),{status:change.status??200,headers});
    }
    if(url.pathname==='/data/gfs/index.json')return Response.json({},
      {headers:options.mutableHeaders??{'X-WeatherX-Catalog':CATALOG}});
    if(url.pathname==='/data-atmos/airports/airports.json'){
      const reply=new Response(null,{status:options.dataStatus??200,headers:options.dataHeaders??{'Content-Type':'application/json','X-WeatherX-Release':'release-a'}});
      Object.defineProperty(reply,'url',{value:url.href});return reply;
    }
    if(url.pathname==='/data/ledger/index.json')return Response.json({},
      {headers:options.ledgerHeaders??{'X-WeatherX-Release':'release-a'}});
    return new Response('missing',{status:404});
  };
  return {fetcher,paths};
}
test('staging public-mode proof binds both model indexes to the attested immutable catalog',async t=>{
  const {fetcher,paths}=stagingModeFetch();t.mock.method(globalThis,'fetch',fetcher);
  await publicModes(STAGING,PROFILE);
  assert.deepEqual(paths,[
    '/api/platform/health','/api/platform/data-health',
    `/data/_catalog/${CATALOG}/ecmwf/index.json`,
    `/data/_catalog/${CATALOG}/gfs/index.json`,
    '/data/ledger/index.json',
  ]);
});
test('staging immutable model proof rejects source, authority and body mismatches',async t=>{
  const cases={
    'missing catalog identity':{removeHeader:'X-WeatherX-Catalog'},
    'different catalog identity':{headers:{'X-WeatherX-Catalog':'other'}},
    'release authority':{headers:{'X-WeatherX-Release':'release-a'}},
    'non-shared source':{headers:{'X-WeatherX-Data-Source':'own'}},
    'wrong MIME':{headers:{'Content-Type':'text/html'}},
    'wrong schema':{body:{schemaVersion:2,model:'ecmwf',runs:[{init_time:'2026-09-08T12:00:00Z',path:'runs/2026090812/'}]}},
    'wrong model':{body:{schemaVersion:1,model:'gfs',runs:[{init_time:'2026-09-08T12:00:00Z',path:'runs/2026090812/'}]}},
    'missing runs':{body:{schemaVersion:1,model:'ecmwf',runs:[]}},
    'malformed run':{body:{schemaVersion:1,model:'ecmwf',runs:[{init_time:'not-a-time',path:'runs/latest/'}]}},
    'mismatched run identity':{body:{schemaVersion:1,model:'ecmwf',runs:[{init_time:'2026-09-08T12:00:00Z',path:'runs/2026090818/'}]}},
  };
  for(const [name,change] of Object.entries(cases))await t.test(name,async t=>{
    const {fetcher,paths}=stagingModeFetch({ecmwf:change});t.mock.method(globalThis,'fetch',fetcher);
    await assert.rejects(publicModes(STAGING,PROFILE));
    assert.deepEqual(paths,[
      '/api/platform/health','/api/platform/data-health',
      `/data/_catalog/${CATALOG}/ecmwf/index.json`,
    ]);
  });
  await t.test('same identity guard covers the second model',async t=>{
    const {fetcher,paths}=stagingModeFetch({gfs:{headers:{'X-WeatherX-Catalog':'other'}}});
    t.mock.method(globalThis,'fetch',fetcher);
    await assert.rejects(publicModes(STAGING,PROFILE));
    assert.deepEqual(paths,[
      '/api/platform/health','/api/platform/data-health',
      `/data/_catalog/${CATALOG}/ecmwf/index.json`,
      `/data/_catalog/${CATALOG}/gfs/index.json`,
    ]);
  });
});
test('rollback keeps the prior staging contract while candidate and preflight require catalog qualification',async t=>{
  const oldShape={...DATA,catalog:undefined};
  const falseFlags={...DATA,catalog:{status:'available',catalogId:CATALOG,nativeViewport:{ecmwf:false,gfs:false}}};
  for(const data of [oldShape,falseFlags]){
    validatePublicModes(STAGING,HEALTH,data,PROFILE,'rollback');
    assert.throws(()=>validatePublicModes(STAGING,HEALTH,data,PROFILE,'candidate'));
    assert.throws(()=>validatePublicModes(STAGING,HEALTH,data,PROFILE,'preflight'));
  }
  for(const [health,data] of [
    [{...HEALTH,authMode:'enforce'},oldShape],
    [HEALTH,{...oldShape,authMode:'enforce'}],
    [HEALTH,{...oldShape,dataSource:'own'}],
    [HEALTH,{...oldShape,sharedReadConfigured:false}],
  ])assert.throws(()=>validatePublicModes(STAGING,health,data,PROFILE,'rollback'));
  assert.throws(()=>validatePublicModes(STAGING,HEALTH,oldShape,PROFILE,'unknown'));

  await t.test('reads the original mutable core and ancillary probes',async t=>{
    const {fetcher,paths}=stagingModeFetch({}, {data:oldShape});t.mock.method(globalThis,'fetch',fetcher);
    await publicModes(STAGING,PROFILE,'rollback');
    assert.deepEqual(paths,[
      '/api/platform/health','/api/platform/data-health','/data/gfs/index.json','/data/ledger/index.json',
    ]);
  });
  await t.test('still requires mutable catalog authority',async t=>{
    const {fetcher}=stagingModeFetch({}, {data:oldShape,mutableHeaders:{}});t.mock.method(globalThis,'fetch',fetcher);
    await assert.rejects(publicModes(STAGING,PROFILE,'rollback'));
  });
  await t.test('still requires ancillary release authority',async t=>{
    const {fetcher}=stagingModeFetch({}, {data:oldShape,ledgerHeaders:{}});t.mock.method(globalThis,'fetch',fetcher);
    await assert.rejects(publicModes(STAGING,PROFILE,'rollback'));
  });
});
test('production public-mode proof retains its previous health shape and mutable core probe',async t=>{
  const production='https://weatherx.org',paths=[],phases=['preflight','candidate','rollback'];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(String(input));paths.push(url.pathname);
    if(url.pathname==='/api/platform/health')return Response.json({ok:true,authMode:'observe',billingMode:'disabled'});
    if(url.pathname==='/api/platform/data-health')return Response.json({ok:true,authMode:'public',catalogMode:'serve'});
    if(url.pathname==='/data/gfs/index.json')return Response.json({runs:[]},
      {headers:{'X-WeatherX-Catalog':'production-current'}});
    assert.notEqual(url.pathname,'/data-atmos/airports/airports.json','production must never run the staging required-data preflight');
    if(url.pathname==='/data/ledger/index.json')return Response.json({},
      {headers:{'X-WeatherX-Release':'release-a'}});
    return new Response('missing',{status:404});
  });
  for(const phase of phases)await publicModes(production,BASELINE_PROFILE,phase);
  assert.deepEqual(paths,phases.flatMap(()=>[
    '/api/platform/health','/api/platform/data-health','/data/gfs/index.json','/data/ledger/index.json',
  ]));
});
test('workflow carries protected account approval without enabling or altering production',()=>{
  const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
  const staging=read('.github/workflows/ui-staging.yml'),prod=read('.github/workflows/ui-release.yml');
  assert.match(staging,/APPROVED_ACCOUNT_PROFILE: \$\{\{ vars\.UI_STAGING_ACCOUNT_PROFILE_APPROVED \}\}/);
  assert.match(staging,/UI_STAGING_ACCOUNT_PROFILE_APPROVED: \$\{\{ vars\.UI_STAGING_ACCOUNT_PROFILE_APPROVED \}\}/);
  assert.match(staging,/default: default\n/);
  assert.match(staging,/VITE_PRO_PROTO: \$\{\{ needs\.profile\.outputs\.model_selection_sha256 == 'release-roster-core-account-v1' && '1' \|\| '0' \}\}/);
  assert.doesNotMatch(prod,/staging-account-v1|release-roster-core-account-v1|UI_STAGING_ACCOUNT_PROFILE_APPROVED/);
  assert.doesNotMatch(prod,/VITE_PRO_PROTO/);
  assert.match(read('tools/ui-release.mjs'),/publicModes\(ORIGINS\[stage\],c\.profile,'preflight'\)/);
  assert.match(read('tools/ui-release.mjs'),/publicModes\(ORIGINS\.staging,c\.profile,'candidate'\)/);
  assert.match(read('tools/ui-release.mjs'),/publicModes\(ORIGINS\[stage\],c\.profile,phase\)/);
});
test('account browser qualification is candidate-staging-only and receives no credentials',()=>{
  for(const [stage,phase,profile,required] of [
    ['staging','candidate',PROFILE,true],['staging','rollback',PROFILE,false],
    ['production','candidate',PROFILE,false],['staging','candidate',CORE_RELEASE_PROFILE,false],
  ])assert.equal(accountQualificationRequired(stage,phase,profile),required);
  const env=accountQualificationEnvironment({PATH:'/bin',HOME:'/tmp/home',RUNNER_TEMP:'/tmp/runner',LANG:'C',
    GITHUB_TOKEN:'SECRET-gh',CLOUDFLARE_API_TOKEN:'SECRET-cf',UI_CANDIDATE_KEY:'SECRET-ui',
    ATMOS_DEPLOY_KEY:'SECRET-atmos',MODEL_INPUT_ARCHIVE_KEY:'SECRET-model'},
  {sourceSha:SOURCE,releaseId:RELEASE,outputPath:'/tmp/runner/proof.json'});
  assert.deepEqual({...env},{PATH:'/bin',HOME:'/tmp/home',RUNNER_TEMP:'/tmp/runner',LANG:'C',
    BASE:'https://staging.weatherx.org',EXPECTED_SOURCE_SHA:SOURCE,EXPECTED_RELEASE_ID:RELEASE,
    OUT:'/tmp/runner/proof.json',QUALIFICATION_PROFILES:'normal,slow',REPEATS:'2',LIFECYCLE_CYCLES:'30',
    WEATHER_TIMEOUT_MS:'90000',MAX_WEATHER_ABORTS:'20',WEATHER_EVIDENCE:'live staging read-only transport'});
  assert.equal(ACCOUNT_QUALIFICATION_TIMEOUT_MS,15*60*1000);
});
test('account proof is bounded, fresh, identity-bound, harness-bound and sanitized',()=>{
  const accepted=validateAccountProofBytes(Buffer.from(JSON.stringify(proof())),
    {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS},strictReceiptValidator,NOW);
  assert.match(accepted.sha256,/^[a-f0-9]{64}$/);assert.equal(accepted.harnessSha256,HARNESS);
  assert.doesNotMatch(accepted.bytes.toString(),/SECRET|privateDiagnostics/);
  assert.throws(()=>validateAccountProofBytes(Buffer.alloc(ACCOUNT_PROOF_MAX_BYTES+1),
    {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS},strictReceiptValidator,NOW));
  const stale=proof({startedAt:'2026-09-08T19:38:00.000Z',completedAt:'2026-09-08T19:40:00.000Z'});
  assert.throws(()=>validateAccountProofBytes(Buffer.from(JSON.stringify(stale)),
    {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS},strictReceiptValidator,NOW));
  assert.doesNotThrow(()=>validateAccountProofBytes(Buffer.from(JSON.stringify(stale)),
    {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS,requireFresh:false},strictReceiptValidator,NOW));
  for(const invalid of [
    proof({startedAt:'2026-09-08T19:30:00.000Z'}),
    proof({completedAt:'2026-09-08T20:02:00.000Z'}),
    proof({harnessSha256:'c'.repeat(64)}),
  ])assert.throws(()=>validateAccountProofBytes(Buffer.from(JSON.stringify(invalid)),
    {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS},strictReceiptValidator,NOW));
  const wrongIdentity=proof();wrongIdentity.releaseProfiles.candidate.releaseId='other';
  assert.throws(()=>validateAccountProofBytes(Buffer.from(JSON.stringify(wrongIdentity)),
    {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS},strictReceiptValidator,NOW));
});
test('failed account receipt retains only controller-typed diagnostic metadata',()=>{
  const failed=proof({ok:false,
    accountCases:[{name:'live',privateBody:'SECRET-body'},{name:'fixture-401'},{name:'attacker-case'}],
    failures:[{kind:'Error:qualification',check:'unexpected failed requests were observed',secret:'SECRET-token',details:[
      {category:'asset',kind:'reset',resourceType:'script',assetName:'github_pat_credentialshaped123456789',url:'https://secret.invalid/token'},
      {category:'external',kind:'other',resourceType:'fetch',assetName:null,headers:{authorization:'SECRET'}},
      {category:'optional-overview-pbf',kind:'aborted',resourceType:'fetch',assetName:'overview-0-0-0.pbf'},
      {category:'not-allowlisted',kind:'other',resourceType:'fetch',assetName:'SECRET-name'},
    ]},{kind:'github_pat_credentialshaped123456789:other',check:'SECRET free-form failure'},
    {kind:'AssertionError:qualification',check:'warm page did not reuse a cached same-origin script or stylesheet'}],
  });
  failed.configuration.expectedIdentity={candidateSourceSha:SOURCE,candidateReleaseId:RELEASE,
    baselineSourceSha:null,baselineReleaseId:null};
  failed.configuration.base='https://github_pat_credentialshaped.invalid';
  failed.releaseProfiles.candidate={releaseId:RELEASE,sourceSha:SOURCE,product:'lab',platformAccount:'1',platformDataAuth:'public'};
  const diagnostic=sanitizeAccountFailureReceipt(Buffer.from(JSON.stringify(failed)),
    {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS});
  assert.ok(diagnostic.bytes.length<=ACCOUNT_FAILURE_RECEIPT_MAX_BYTES);
  const retained=JSON.parse(diagnostic.bytes);
  assert.deepEqual(retained.identity,{candidateSourceSha:SOURCE,candidateReleaseId:RELEASE,
    candidateOrigin:'https://staging.weatherx.org'});
  assert.deepEqual(retained.observed,{receiptSchemaMatches:true,receiptReportedFailure:true,harnessMatches:true,
    safetyAccountMutationsZero:false,safetyScreenshotsZero:false,
    configuredOriginMatches:false,configuredIdentityMatches:true,releaseProfileMatches:true});
  assert.deepEqual(retained.completedAccountCases,['live','fixture-401']);
  assert.deepEqual(retained.failures,[{kind:'Error:qualification',check:'unexpected failed requests were observed',
    details:[
      {category:'asset',kind:'reset',resourceType:'script'},
      {category:'external',kind:'other',resourceType:'fetch'},
      {category:'optional-overview-pbf',kind:'aborted',resourceType:'fetch'},
    ]},{kind:'Error:other',check:'unclassified'},
  {kind:'AssertionError:qualification',check:'warm page did not reuse a cached same-origin script or stylesheet'}]);
  assert.doesNotMatch(diagnostic.bytes.toString(),/SECRET|authorization|https:\/\/secret|privateBody|privateDiagnostics|github_pat_|assetName/);
  const maximalDetail={category:'asset',kind:'other',resourceType:'script',assetName:'github_pat_'+ 'a'.repeat(192)};
  const bounded=sanitizeAccountFailureReceipt(Buffer.from(JSON.stringify({...failed,
    failures:Array.from({length:20},()=>({kind:'Error:other',check:'Error:other',
      details:Array.from({length:20},()=>maximalDetail)}))})),
  {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS});
  const boundedValue=JSON.parse(bounded.bytes);
  assert.ok(bounded.bytes.length<=ACCOUNT_FAILURE_RECEIPT_MAX_BYTES);
  assert.equal(boundedValue.failures.length,4);
  assert.ok(boundedValue.failures.every(row=>row.details.length===8));
});
test('failed account receipt keeps the dialog growth numbers and nothing else from the lifecycle',()=>{
  const context={sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS};
  const read=lifecycle=>{
    const {bytes}=sanitizeAccountFailureReceipt(Buffer.from(JSON.stringify(proof({ok:false,lifecycle,
      failures:[{kind:'AssertionError:other',check:'AssertionError:other'}]}))),context);
    assert.ok(bytes.length<=ACCOUNT_FAILURE_RECEIPT_MAX_BYTES);
    assert.doesNotMatch(bytes.toString(),/SECRET|https:\/\/secret/);
    return JSON.parse(bytes).lifecycle;
  };
  const counts={usedSize:23000000,backingStorageSize:8400000,documents:1,nodes:572,jsEventListeners:541};
  const growth={usedSize:-2100000,backingStorageSize:1150000,documents:0,nodes:4,jsEventListeners:64};
  const bounds={usedSize:20971520,backingStorageSize:20971520,documents:1,nodes:200,jsEventListeners:50};
  const weather={url:'https://secret.invalid/token'};
  assert.deepEqual(read({measuredCycles:30,weather,growth:{...growth,note:'SECRET'},bounds,
    samples:[{stage:'warm-baseline',...counts,note:'SECRET'},{stage:'after-30-measured-cycles',...counts}]}),
  {measuredCycles:30,growth,bounds,
    samples:[{stage:'warm-baseline',...counts},{stage:'after-30-measured-cycles',...counts}]});
  const empty={usedSize:null,backingStorageSize:null,documents:null,nodes:null,jsEventListeners:null};
  assert.deepEqual(read({measuredCycles:'SECRET',growth:{usedSize:'SECRET',nodes:1.5},bounds:'SECRET',
    samples:Array.from({length:20},()=>({stage:'SECRET',usedSize:{value:'SECRET'}}))}),
  {measuredCycles:null,growth:empty,bounds:empty,samples:Array.from({length:8},()=>({stage:null,...empty}))});
  for(const absent of [null,undefined,'SECRET',['SECRET']])assert.equal(read(absent),null);
});
test('failed child preserves its original refusal while logging only the sanitized account diagnostic',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'weatherx-account-failure-'));
  try{
    const harnessDirectory=join(directory,'control/app/e2e');mkdirSync(harnessDirectory,{recursive:true});
    const harnessSource='export function validateQualificationReceipt(){ return true; }\n';
    const harnessPath=join(harnessDirectory,'staging-account-qualification.mjs');
    writeFileSync(harnessPath,harnessSource,{mode:0o600});
    const harnessSha256=createHash('sha256').update(harnessSource).digest('hex');
    const refusal=new Error('child refused'),logs=[];
    const execute=(_command,_args,options)=>{
      const failed=proof({ok:false,harnessSha256,accountCases:[{name:'live'}],
        failures:[{kind:'Error:qualification',check:'weather cancellation count exceeded the bound'}]});
      failed.configuration.expectedIdentity={candidateSourceSha:SOURCE,candidateReleaseId:RELEASE,
        baselineSourceSha:null,baselineReleaseId:null};
      failed.releaseProfiles.candidate={releaseId:RELEASE,sourceSha:SOURCE,product:'lab',platformAccount:'1',platformDataAuth:'public'};
      writeFileSync(options.env.OUT,JSON.stringify(failed),{mode:0o600});
      throw refusal;
    };
    await assert.rejects(runAccountQualification({candidate:{profile:PROFILE,sourceSha:SOURCE},releaseId:RELEASE,
      runnerTemp:directory,controlRoot:join(directory,'control'),
      env:{PATH:'/bin',HOME:directory,RUNNER_TEMP:directory,LANG:'C'},execute,logger:value=>logs.push(value)}),
    error=>error===refusal);
    assert.equal(logs.length,1);assert.ok(Buffer.byteLength(logs[0])<=ACCOUNT_FAILURE_RECEIPT_MAX_BYTES);
    const diagnostic=JSON.parse(logs[0]);
    assert.equal(diagnostic.ok,false);assert.equal(diagnostic.harnessSha256,harnessSha256);
    assert.deepEqual(diagnostic.completedAccountCases,['live']);
    assert.deepEqual(diagnostic.failures,[{kind:'Error:qualification',
      check:'weather cancellation count exceeded the bound'}]);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
test('malformed, oversized or failed diagnostic logging never masks the original child refusal',async t=>{
  for(const mode of ['malformed','oversized','logger-throws'])await t.test(mode,async()=>{
    const directory=mkdtempSync(join(tmpdir(),'weatherx-account-failure-refusal-'));
    try{
      const harnessDirectory=join(directory,'control/app/e2e');mkdirSync(harnessDirectory,{recursive:true});
      const harnessSource='export function validateQualificationReceipt(){ return true; }\n';
      writeFileSync(join(harnessDirectory,'staging-account-qualification.mjs'),harnessSource,{mode:0o600});
      const harnessSha256=createHash('sha256').update(harnessSource).digest('hex');
      const refusal=new Error(`child refused: ${mode}`);
      const execute=(_command,_args,options)=>{
        if(mode==='malformed')writeFileSync(options.env.OUT,'not-json',{mode:0o600});
        else if(mode==='oversized')writeFileSync(options.env.OUT,Buffer.alloc(ACCOUNT_PROOF_MAX_BYTES+1),{mode:0o600});
        else {
          const failed=proof({ok:false,harnessSha256,
            failures:[{kind:'Error:qualification',check:'weather cancellation count exceeded the bound'}]});
          writeFileSync(options.env.OUT,JSON.stringify(failed),{mode:0o600});
        }
        throw refusal;
      };
      const logs=[],logger=mode==='logger-throws'?()=>{throw new Error('logger refused');}:value=>logs.push(value);
      await assert.rejects(runAccountQualification({candidate:{profile:PROFILE,sourceSha:SOURCE},releaseId:RELEASE,
        runnerTemp:directory,controlRoot:join(directory,'control'),
        env:{PATH:'/bin',HOME:directory,RUNNER_TEMP:directory,LANG:'C'},execute,logger}),error=>error===refusal);
      if(mode!=='logger-throws')assert.deepEqual(logs,['account failure diagnostic could not be projected']);
    }finally{rmSync(directory,{recursive:true,force:true});}
  });
});
test('missing proof and proof changes cannot satisfy the candidate binding',()=>{
  const directory=mkdtempSync(join(tmpdir(),'weatherx-account-proof-'));
  try{
    assert.throws(()=>readAccountProofBytes(join(directory,'missing.json')));
    const path=join(directory,'proof.json');writeFileSync(path,JSON.stringify(proof()),{mode:0o600});
    assert.doesNotThrow(()=>readAccountProofBytes(path));
    const symbolic=join(directory,'symbolic.json');symlinkSync(path,symbolic);
    assert.throws(()=>readAccountProofBytes(symbolic));
    const hard=join(directory,'hard.json');linkSync(path,hard);
    assert.throws(()=>readAccountProofBytes(path));
    rmSync(hard);
    writeFileSync(join(directory,'at-limit.json'),Buffer.alloc(ACCOUNT_PROOF_MAX_BYTES,0x20),{mode:0o600});
    assert.equal(readAccountProofBytes(join(directory,'at-limit.json')).length,ACCOUNT_PROOF_MAX_BYTES);
    writeFileSync(join(directory,'oversize.json'),Buffer.alloc(ACCOUNT_PROOF_MAX_BYTES+1),{mode:0o600});
    assert.throws(()=>readAccountProofBytes(join(directory,'oversize.json')));
    const accepted=validateAccountProofBytes(readAccountProofBytes(path),
      {sourceSha:SOURCE,releaseId:RELEASE,harnessSha256:HARNESS},strictReceiptValidator,NOW);
    const candidate={profile:PROFILE,qualification:{...accountQualificationBinding({profile:PROFILE},accepted)}};
    assert.doesNotThrow(()=>requireAccountQualificationBinding(candidate,accepted));
    assert.throws(()=>requireAccountQualificationBinding(candidate,{...accepted,sha256:'d'.repeat(64)}));
    assert.throws(()=>requireAccountQualificationBinding({...candidate,qualification:{}},accepted));
  }finally{rmSync(directory,{recursive:true,force:true});}
});
test('base mode compatibility remains checked before upload and during rollback',()=>{
  const source=readFileSync(new URL('../tools/ui-release.mjs',import.meta.url),'utf8');
  const preflight=source.slice(source.indexOf('async function preflight(stage)'),source.indexOf('export function requiredSourceGuard'));
  const deploy=source.slice(source.indexOf('async function deploy(stage)'),source.indexOf('async function verify(stage)'));
  const verify=source.slice(source.indexOf('async function verify(stage)'),source.indexOf('function retain()'));
  assert.match(preflight,/requireStagingApproval\(c,process\.env\)/);
  assert.match(preflight,/await publicModes\(ORIGINS\[stage\],c\.profile,'preflight'\)/);
  const upload=source.slice(source.indexOf('export async function uploadPreparedCandidate('),source.indexOf('async function deploy(stage)'));
  assert.match(deploy,/await preflight\(stage\)[\s\S]*await uploadPreparedCandidate\(stage,/);
  assert.match(upload,/validateSiteFiles\(readSiteTree\(dist,c\.profile\)[\s\S]*guard-pages-deploy\.sh/);
  assert.match(upload,/assert.equal\(previousDeploymentId, requiredPrevious[\s\S]*guardTransactionArguments[\s\S]*guard-pages-deploy\.sh/);
  assert.match(verify,/await verifyPreparedSite\(stage,c,phase\)/);
  assert.doesNotMatch(preflight,/catch\s*\(/);
  assert.match(verify,/await publicModes\(ORIGINS\[stage\],c\.profile,phase\)/);
  assert.match(verify,/accountQualificationRequired\(stage,phase,c\.profile\)/);
  assert.match(verify,/await runAccountQualification\(/);
  assert.ok(verify.indexOf("if \(phase !== 'rollback'\)")<verify.indexOf('await runAccountQualification('));
  assert.match(deploy,/await readAccountProof\(/);
  assert.match(deploy,/accountQualificationBinding\(c,accountProof\)/);
  assert.match(source,/async function retain\(\)/);
  assert.match(source,/requireAccountQualificationBinding\(c,accountProof\)/);
  assert.match(source,/account-qualification\.json/);
});
test('workflow never exposes account failure diagnostics as an artifact',()=>{
  const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
  const staging=read('.github/workflows/ui-staging.yml'),prod=read('.github/workflows/ui-release.yml');
  for(const workflow of [staging,prod])
    assert.doesNotMatch(workflow,/ui-staging-account-(?:failure|proof)|retain failed account qualification metadata/);
});


test('staging deploy preflight refuses unavailable shared-read data before upload',async t=>{
  const {fetcher,paths}=stagingModeFetch({}, {dataStatus:503});t.mock.method(globalThis,'fetch',fetcher);
  await assert.rejects(publicModes(STAGING,PROFILE,'preflight'),/required staging data.*airports.*status 503.*expected 200/);
  assert.deepEqual(paths,['/data-atmos/airports/airports.json']);
});

test('staging deploy preflight checks healthy shared-read data first and retains all existing public-mode proofs',async t=>{
  const {fetcher,paths}=stagingModeFetch();t.mock.method(globalThis,'fetch',fetcher);
  await publicModes(STAGING,PROFILE,'preflight');
  assert.equal(paths[0],'/data-atmos/airports/airports.json');
  assert.equal(paths.length,6);assert.equal(paths.at(-1),'/data/ledger/index.json');
});
test('staging deploy preflight refuses wrong MIME or missing release before any other dependency',async t=>{
  for(const headers of [ {'Content-Type':'text/html','X-WeatherX-Release':'release-a'}, {'Content-Type':'application/json'} ]){
    const {fetcher,paths}=stagingModeFetch({}, {dataHeaders:headers});t.mock.method(globalThis,'fetch',fetcher);
    await assert.rejects(publicModes(STAGING,PROFILE,'preflight'),/required staging data.*(Content-Type|missing X-WeatherX-Release)/);
    assert.deepEqual(paths,['/data-atmos/airports/airports.json']);
  }
});
