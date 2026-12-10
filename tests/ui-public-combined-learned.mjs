// Task M4: public-combined-learned-v1 is the combined production Lab profile plus the four values that turn the
// learned temperature correction on in the built site. It ships switched off: no workflow offers it, automatic
// promotion cannot be armed with it, and while FUSION_LEARNED_LIVE_HOST is null every use stops before any build.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PUBLIC_COMBINED_LEARNED_REQUEST,PUBLIC_COMBINED_LEARNED_APPROVAL,FUSION_LEARNED_RECEIPT,
  FUSION_LEARNED_LIVE_HOST,FUSION_LEARNED_LIVE_HOST_SHAPE,FUSION_LEARNED_ENVIRONMENT_NAMES,
  fusionLearnedLiveOrigin,fusionLearnedBuildEnvironment,fusionLearnedBuildReceipt} from '../tools/ui-public-combined-learned.mjs';
import {PUBLIC_COMBINED_REQUEST,PUBLIC_COMBINED_APPROVAL,PUBLIC_COMBINED_ATMOS_SHA,PUBLIC_COMBINED_SIDECAR,
  PUBLIC_COMBINED_INTRO_SOURCE_SHA256,PUBLIC_COMBINED_ACCOUNT_SOURCES,PUBLIC_COMBINED_ONBOARDING_SOURCES,
  validateCombinedBuild} from '../tools/ui-public-combined.mjs';
import {PUBLIC_LOCALE_BETA_APPROVAL} from '../tools/ui-public-locale-beta.mjs';
import {PRODUCTION_ACCOUNT_APPROVAL,LANE_B_CONTRACT} from '../tools/production-account-contract.mjs';
import {PUBLIC_COMBINED_PROFILE,PUBLIC_COMBINED_LEARNED_PROFILE,RELEASE_PROFILES,profileFor,validateProfile,profileDigest,
  publicCombinedProfile,publicCombinedLearnedProfile,publicLocaleBetaProfile,accountServingProductionProfile,
  productionAccountProfile,requireUiProductionProfile,requireProductionProfile,resolveSelectionRequest,
  resolveDispatchSelection,requireStagingApproval} from '../tools/ui-staging-models.mjs';
import {REPOSITORY,controlShaFor,validateCandidate,validateFiles} from '../tools/ui-candidate.mjs';
import {POLICY_FILES,pipelineDigest,receiptVerificationEnvironment,publicBuildEnvironment,releaseProfileName,
  releaseGate,autoRouteRun,autoRouteSummary,guardTransactionArguments,requiredSourceGuard} from '../tools/ui-release.mjs';
import {ciProfileFor} from '../tools/ui-app-test-receipt.mjs';

const LEARNED=PUBLIC_COMBINED_LEARNED_REQUEST;
// A host for tests only. It is not the live host, which is not known yet.
const TEST_HOST='weatherx-fusion-learned-live.m4-test-only.workers.dev',TEST_ORIGIN=`https://${TEST_HOST}`;
const FOUR={ATMOS_FUSION_LEARNED_PRODUCTION_RELEASE:'1',VITE_FUSION_LEARNED:'1',VITE_FUSION_AIFS_MEMBER:'1',
  VITE_FUSION_LEARNED_ORIGIN:TEST_ORIGIN};
const FIVE_NAMES=['ATMOS_FUSION_LEARNED_PRODUCTION_RELEASE','VITE_FUSION_LEARNED','VITE_FUSION_AIFS_MEMBER',
  'VITE_FUSION_LEARNED_ORIGIN','ATMOS_FUSION_LEARNED_STAGING_RELEASE'];
const SWITCHED_OFF=/public-combined-learned-v1 is switched off: the live learned tables host is not pinned/;
const sha=value=>createHash('sha256').update(value).digest('hex');
const sorted=object=>Object.fromEntries(Object.keys(object).sort().map(key=>[key,object[key]]));
const root=new URL('../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');

// Every profile that existed before this one, with the selection bytes its build takes.
const selectionBytes=Buffer.from('m4 snapshot selection bytes\n');
const EXISTING={
  none:['none',null],
  'release-roster-core-v1':['release-roster-core-v1',null],
  'release-roster-core-br11-v1':['release-roster-core-br11-v1',null],
  'release-roster-core-account-v1':['release-roster-core-account-v1',null],
  'release-roster-core-tc-v1':['release-roster-core-tc-v1',null],
  'production-account-billing-v1':['production-account-billing-v1',null],
  'production-account-ru-kk-beta-v1':['production-account-ru-kk-beta-v1',null],
  'production-account-ru-kk-wind100-onboarding-v2':['production-account-ru-kk-wind100-onboarding-v2',null],
  'hash-selection':[sha(selectionBytes),{bytes:selectionBytes}],
};
// Ambient environments without a learned name. The second mirrors the ui-staging.yml build job's env block.
const AMBIENTS={
  empty:{},
  'workflow-build-job':{
    UI_BUILDS_ENABLED:'true',ATMOS_SHA:'a'.repeat(40),GITHUB_ACTIONS:'true',RUNNER_TEMP:'/tmp/runner',
    VITE_FUSION_CALIBRATION_ENABLED:'0',VITE_PLATFORM_ACCOUNT:'0',VITE_PRO_PROTO:'0',
    VITE_MODEL_EXPANSION_QUALIFICATION:'0',VITE_MODEL_LOCAL_BASE:'',VITE_STAGING_MODEL_ADMISSION:'0',
    VITE_STAGING_MODEL_SELECTION_SHA256:'',WX_GROUND_QUALIFICATION_SCOPE:'staging-qualification-only',
    STAGING_WIND100_UI_ENABLED:'',STAGING_WIND100_UI_CATALOG_ID:'',STAGING_WIND100_UI_RUN_ID:'',
    STAGING_WIND100_UI_SELECTION_SHA256:'',STAGING_WIND100_UI_DYNAMIC:'',
  },
  hostile:{
    KEEP:'yes',VITE_PRO_BILLING:'1',VITE_PRO_PROTO:'1',VITE_ACCOUNT_INTRO:'1',VITE_LOCALE_BETA:'1',
    VITE_PLATFORM_ACCOUNT:'1',VITE_PLATFORM_DATA_AUTH:'enforce',VITE_TC_MODELS:'1',
    VITE_FUSION_V2_PREVIEW:'1',VITE_FUSION_V2_MAP:'1',ATMOS_ROAD_PUBLIC_RELEASE:'1',
    ATMOS_STAGING_ACCOUNT_PROFILE:'staging-account-v1',ATMOS_PRODUCTION_ACCOUNT_PROFILE:'other',
    VITE_PRODUCTION_WIND100:'1',ATMOS_PUBLIC_WIND100_RELEASE:'1',VITE_MODEL_LOCAL_BASE:'/x',
  },
};
// Ambient environments that do carry learned names, as a leftover session or a workflow mistake would.
const LEARNED_AMBIENTS={
  'production shape':{KEEP:'yes',ATMOS_FUSION_LEARNED_PRODUCTION_RELEASE:'1',VITE_FUSION_LEARNED:'1',
    VITE_FUSION_AIFS_MEMBER:'1',VITE_FUSION_LEARNED_ORIGIN:'https://weatherx-fusion-learned-live.example.workers.dev'},
  'staging shape':{KEEP:'yes',ATMOS_FUSION_LEARNED_STAGING_RELEASE:'1',VITE_FUSION_LEARNED:'1',
    VITE_FUSION_AIFS_MEMBER:'1',VITE_FUSION_LEARNED_ORIGIN:'https://weatherx-fusion-learned-staging.example.workers.dev'},
  ...Object.fromEntries(FIVE_NAMES.map(name=>[`only ${name}`,{KEEP:'yes',[name]:'1'}])),
};
const withoutLearned=env=>Object.fromEntries(Object.entries(env).filter(([key])=>!FIVE_NAMES.includes(key)));
const approvals={approvedPublicLocaleBeta:PUBLIC_LOCALE_BETA_APPROVAL,approvedPublicCombined:PUBLIC_COMBINED_APPROVAL,
  approvedPublicCombinedLearned:PUBLIC_COMBINED_LEARNED_APPROVAL};
const stagingApprovals={MODEL_SELECTION_SHA256:LEARNED,UI_PRODUCTION_ACCOUNT_PROFILE_APPROVED:PRODUCTION_ACCOUNT_APPROVAL,
  UI_PUBLIC_LOCALE_BETA_PROFILE_APPROVED:PUBLIC_LOCALE_BETA_APPROVAL,UI_PUBLIC_COMBINED_PROFILE_APPROVED:PUBLIC_COMBINED_APPROVAL,
  UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED:PUBLIC_COMBINED_LEARNED_APPROVAL};
const select=(resolver,account=PRODUCTION_ACCOUNT_APPROVAL,options=approvals)=>
  resolver(LEARNED,undefined,undefined,undefined,undefined,undefined,account,options);

// A complete combined candidate whose receipt carries `fusionLearned` when given.
const file=(path,text)=>{const bytes=Buffer.from(text);return {path,bytes:bytes.length,sha256:sha(bytes),base64:bytes.toString('base64')};};
function candidate(profile,fusionLearned,validate=validateFiles){
  const account=file('assets/account-abc.js','account'),intro=file('assets/intro-xyz.js','intro');
  const info=f=>({path:f.path,bytes:f.bytes,sha256:f.sha256});
  const sidecar={schemaVersion:1,profile:'production-account-billing-v1',
    reviewedSourcesSha256:{...PUBLIC_COMBINED_ACCOUNT_SOURCES},accountChunks:[info(account)],billingUiEnabled:false,
    intro:{enabled:true,sourceSha256:PUBLIC_COMBINED_INTRO_SOURCE_SHA256,
      reviewedSourcesSha256:{...PUBLIC_COMBINED_ONBOARDING_SOURCES},chunks:[info(intro)]}};
  const shell=[file('_routes.json','{"version":1,"include":["/api/*"],"exclude":[]}'),file('_worker.js','export default {};\n'),account,intro,
    file(PUBLIC_COMBINED_SIDECAR,JSON.stringify(sidecar)),file('index.html','<title>WeatherX</title>\n')]
    .sort((a,b)=>a.path<b.path?-1:1);
  const digest=createHash('sha256');
  for(const f of shell)digest.update(f.path).update('\0').update(String(f.bytes)).update('\0').update(Buffer.from(f.base64,'base64')).update('\0');
  const sourceSha=PUBLIC_COMBINED_ATMOS_SHA,runId='123';
  const receipt={gitSha:sourceSha,workflowRunId:runId,releaseId:`git-${sourceSha.slice(0,12)}-run-${runId}`,
    shellSha256:digest.digest('hex'),shellFileCount:shell.length,shellBytes:shell.reduce((n,f)=>n+f.bytes,0),
    indexSha256:shell.find(f=>f.path==='index.html').sha256,
    buildProfile:{...LANE_B_CONTRACT.buildReceipt,wind100:'production-native-dynamic-v2',localeBeta:'ru-kk-public-beta-v1',
      ...(fusionLearned?{fusionLearned}:{})}};
  const files=[...shell,file('health/release.json',JSON.stringify(receipt))].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {schemaVersion:1,controlSha:PUBLIC_COMBINED_ATMOS_SHA,profile,sourceSha,runId,attempt:'1',
    workflowSha:'b'.repeat(40),pipelineDigest:'c'.repeat(64),artifactDigest:validate(files,profile).digest,files};
}

test('the learned profile is the combined profile plus one receipt key, and nothing else is it',()=>{
  assert.equal(LEARNED,'public-combined-learned-v1');
  assert.equal(FUSION_LEARNED_RECEIPT,'production-live-v1');
  assert.deepEqual(PUBLIC_COMBINED_LEARNED_PROFILE,{...PUBLIC_COMBINED_PROFILE,fusionLearned:'production-live-v1'});
  assert.ok(Object.isFrozen(PUBLIC_COMBINED_LEARNED_PROFILE));
  assert.deepEqual(profileFor(LEARNED),PUBLIC_COMBINED_LEARNED_PROFILE);
  assert.deepEqual(profileFor(PUBLIC_COMBINED_REQUEST),PUBLIC_COMBINED_PROFILE,'today\'s combined profile keeps its identity');
  assert.equal(Object.hasOwn(PUBLIC_COMBINED_PROFILE,'fusionLearned'),false);
  validateProfile(PUBLIC_COMBINED_LEARNED_PROFILE);
  for(const [predicate,expected] of [[publicCombinedLearnedProfile,true],[publicCombinedProfile,true],[publicLocaleBetaProfile,true],
    [accountServingProductionProfile,true],[productionAccountProfile,false]])
    assert.equal(predicate(PUBLIC_COMBINED_LEARNED_PROFILE),expected,predicate.name);
  for(const [name,[selection]] of Object.entries(EXISTING))
    assert.equal(publicCombinedLearnedProfile(profileFor(selection)),false,name);
  for(const bad of [{...PUBLIC_COMBINED_LEARNED_PROFILE,fusionLearned:'production-live-v2'},{...PUBLIC_COMBINED_LEARNED_PROFILE,fusionLearned:true},
    {...PUBLIC_COMBINED_LEARNED_PROFILE,fusionLearned:null},{...PUBLIC_COMBINED_LEARNED_PROFILE,origin:TEST_ORIGIN},
    {...profileFor('none'),fusionLearned:'production-live-v1'},{...profileFor('production-account-billing-v1'),fusionLearned:'production-live-v1'},
    {...profileFor('release-roster-core-account-v1'),fusionLearned:'production-live-v1'},
    (({productionWind100Intro,...rest})=>rest)(PUBLIC_COMBINED_LEARNED_PROFILE)])
    assert.throws(()=>validateProfile(bad),JSON.stringify(bad));
  assert.notEqual(profileDigest(PUBLIC_COMBINED_LEARNED_PROFILE),profileDigest(PUBLIC_COMBINED_PROFILE));
  assert.notEqual(pipelineDigest(PUBLIC_COMBINED_LEARNED_PROFILE),pipelineDigest(PUBLIC_COMBINED_PROFILE));
  assert.ok(POLICY_FILES.includes('tools/ui-public-combined-learned.mjs'),'the host pin is bound into the candidate pipeline digest');
  // It inherits the combined profile's reviewed source, controller, CI profile and guarded transaction.
  assert.equal(controlShaFor(PUBLIC_COMBINED_LEARNED_PROFILE),PUBLIC_COMBINED_ATMOS_SHA);
  assert.equal(requiredSourceGuard(PUBLIC_COMBINED_LEARNED_PROFILE),PUBLIC_COMBINED_ATMOS_SHA);
  assert.equal(ciProfileFor(PUBLIC_COMBINED_LEARNED_PROFILE),ciProfileFor(PUBLIC_COMBINED_PROFILE));
  assert.throws(()=>guardTransactionArguments(PUBLIC_COMBINED_LEARNED_PROFILE,undefined,undefined),/predecessor deployment ID is invalid/);
  assert.throws(()=>requireProductionProfile(PUBLIC_COMBINED_LEARNED_PROFILE),/staging experiment cannot enter production/);
});

test('the live host is not pinned, so every use of the profile stops before any build',()=>{
  assert.equal(FUSION_LEARNED_LIVE_HOST,null,'pinning the host is the owner\'s step after the first live Worker deploy');
  for(const refused of [
    ()=>fusionLearnedLiveOrigin(),()=>fusionLearnedBuildEnvironment(),()=>fusionLearnedBuildReceipt(),
    ()=>receiptVerificationEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,{}),
    ()=>publicBuildEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,null,{}),
    // Ambient learned values, even a complete production set, never stand in for the pin.
    ()=>receiptVerificationEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,{...FOUR}),
    ()=>publicBuildEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,null,{...FOUR,FUSION_LEARNED_LIVE_HOST:TEST_HOST}),
    ()=>select(resolveSelectionRequest),
    ()=>requireStagingApproval({profile:PUBLIC_COMBINED_LEARNED_PROFILE,files:[]},stagingApprovals),
    ()=>requireUiProductionProfile(PUBLIC_COMBINED_LEARNED_PROFILE),
    ()=>validateCandidate(candidate(PUBLIC_COMBINED_LEARNED_PROFILE,{release:'production-live-v1',origin:TEST_ORIGIN})),
  ])assert.throws(refused,SWITCHED_OFF,String(refused));
  // An explicit null is refused the same way whatever the constant says.
  assert.throws(()=>receiptVerificationEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,{},null),SWITCHED_OFF);
  assert.throws(()=>publicBuildEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,null,{},null),SWITCHED_OFF);
  // The refusal belongs to this profile alone.
  for(const [name,[selection,bytes]] of Object.entries(EXISTING)){
    assert.doesNotThrow(()=>receiptVerificationEnvironment(profileFor(selection),{}),name);
    assert.doesNotThrow(()=>publicBuildEnvironment(profileFor(selection),bytes,{}),name);
  }
  assert.deepEqual(requireUiProductionProfile(PUBLIC_COMBINED_PROFILE),PUBLIC_COMBINED_PROFILE);
});

test('only an exact weatherx-fusion-learned-live workers.dev host can be pinned',()=>{
  // The same shape as Atmos app/src/build/publicReleaseGuard.ts and ops/release/build-release-receipt.mjs.
  assert.equal(FUSION_LEARNED_LIVE_HOST_SHAPE.source,'^weatherx-fusion-learned-live\\.[a-z0-9-]+\\.workers\\.dev$');
  assert.equal(FUSION_LEARNED_LIVE_HOST_SHAPE.flags,'');
  assert.equal(fusionLearnedLiveOrigin(TEST_HOST),TEST_ORIGIN);
  assert.deepEqual(fusionLearnedBuildEnvironment(TEST_HOST),FOUR);
  assert.deepEqual(fusionLearnedBuildReceipt(TEST_HOST),{release:'production-live-v1',origin:TEST_ORIGIN});
  for(const bad of ['','weatherx-fusion-learned-staging.m4-test-only.workers.dev','weatherx-fusion-learned-live.workers.dev',
    'weatherx-fusion-learned-live.a.b.workers.dev','weatherx-fusion-learned-live.m4-test-only.workers.dev.example.org',
    'evil-weatherx-fusion-learned-live.m4-test-only.workers.dev','weatherx-fusion-learned-live.M4.workers.dev',
    `https://${TEST_HOST}`,`${TEST_HOST}:8443`,`${TEST_HOST}/`,`${TEST_HOST}\n`,` ${TEST_HOST}`,'weatherx.org','localhost',
    0,false,[TEST_HOST],{host:TEST_HOST}]){
    assert.throws(()=>fusionLearnedLiveOrigin(bad),/is not a weatherx-fusion-learned-live workers\.dev host/,JSON.stringify(bad));
    assert.throws(()=>receiptVerificationEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,{},bad),JSON.stringify(bad));
    assert.throws(()=>publicBuildEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,null,{},bad),JSON.stringify(bad));
  }
  assert.deepEqual([...FUSION_LEARNED_ENVIRONMENT_NAMES],FIVE_NAMES);
});

test('with a host, both environments are the combined profile\'s plus exactly the four learned values',()=>{
  for(const [name,ambient] of Object.entries({...AMBIENTS,...LEARNED_AMBIENTS})){
    const clean=withoutLearned(ambient);
    const combinedReceipt=receiptVerificationEnvironment(PUBLIC_COMBINED_PROFILE,{...clean});
    const combinedBuild=publicBuildEnvironment(PUBLIC_COMBINED_PROFILE,null,{...clean});
    const receipt=receiptVerificationEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,{...ambient},TEST_HOST);
    const build=publicBuildEnvironment(PUBLIC_COMBINED_LEARNED_PROFILE,null,{...ambient},TEST_HOST);
    assert.deepEqual(receipt,{...combinedReceipt,...FOUR},`receipt verification, ${name}`);
    assert.deepEqual(build,{...combinedBuild,...FOUR},`build, ${name}`);
    assert.deepEqual(Object.keys(receipt).filter(key=>!Object.hasOwn(combinedReceipt,key)).sort(),Object.keys(FOUR).sort(),name);
    assert.deepEqual(Object.keys(build).filter(key=>!Object.hasOwn(combinedBuild,key)).sort(),Object.keys(FOUR).sort(),name);
    for(const key of Object.keys(FOUR)){
      assert.equal(build[key],FOUR[key],`${key}, ${name}`);
      assert.equal(receipt[key],build[key],`the guard verifies ${key} with the value the build used, ${name}`);
    }
    for(const env of [receipt,build]){
      // An ambient staging release or another origin never survives, and the origin is never the ambient one.
      assert.equal(Object.hasOwn(env,'ATMOS_FUSION_LEARNED_STAGING_RELEASE'),false,name);
      assert.equal(env.VITE_FUSION_LEARNED_ORIGIN,TEST_ORIGIN,name);
      // What the Atmos production learned block also asks of the same environment.
      assert.equal(env.ATMOS_PUBLIC_RELEASE,'1');assert.equal(env.ATMOS_PRODUCTION_ACCOUNT_PROFILE,'production-account-billing-v1');
      assert.equal(env.VITE_PRODUCT,'lab');assert.equal(env.VITE_PLATFORM_ACCOUNT,'1');assert.equal(env.VITE_PLATFORM_DATA_AUTH,'public');
      for(const off of ['ATMOS_ROAD_PUBLIC_RELEASE','ATMOS_STAGING_EXPERIMENT_RELEASE','ATMOS_STAGING_RELEASE_ROSTER',
        'ATMOS_STAGING_ACCOUNT_PROFILE','ATMOS_STAGING_LOCALE_BETA_RELEASE','ATMOS_FUSION_V2_STAGING_PREVIEW_RELEASE',
        'ATMOS_FUSION_V2_MAP_STAGING_RELEASE','VITE_FUSION_V2_PREVIEW','VITE_FUSION_V2_MAP'])
        assert.ok(['','0'].includes(env[off]),`${off}, ${name}`);
      for(const empty of ['VITE_FUSION_V2_PREVIEW_ORIGIN','VITE_FUSION_V2_MAP_ORIGIN'])assert.equal(env[empty],'',`${empty}, ${name}`);
    }
  }
});

// SHA-256 of the canonical environments of every existing profile over AMBIENTS, computed with the tools of
// origin/main 287eddd99600ed214a87edc98f233098cff50043 (the commit before this profile existed). A change here
// means an existing profile's build or receipt-verification environment changed.
const BEFORE_THIS_PROFILE={
  none:{receipt:'701b4406f800f1a024bf284c6005e22ba672a25a44061fdc48d45b09029077af',build:'8435a30baa7acc281de6d5c5954ea8bc11c99010f15bcbb59fcdc0a14bda0ec7'},
  'release-roster-core-v1':{receipt:'390653534e3258d04e2763db730ebce1452956ab163602f3fbd0c5b753bbf96a',build:'b2be2f40a5498e88d9d66720c17c8e5b03bbfc125a16fd3531836c842fede728'},
  'release-roster-core-br11-v1':{receipt:'390653534e3258d04e2763db730ebce1452956ab163602f3fbd0c5b753bbf96a',build:'7772d919b7d22f28b72ee7f3c456c2c95040e9d7f244eb89a3c3d0be72a96c5d'},
  'release-roster-core-account-v1':{receipt:'7b0cf888a556af3c7da7cabac62aa4f5f1aeb5b1fa3fe388bbefeecf41c9172c',build:'5800a5000bfbe321aaa077cadd3a48ab0108a2e14b35c2d5d3c154d7421cd3d2'},
  'release-roster-core-tc-v1':{receipt:'390653534e3258d04e2763db730ebce1452956ab163602f3fbd0c5b753bbf96a',build:'10469243359153de2341ad5938375598b79d686a772069e6655cf8d93e2f565a'},
  'production-account-billing-v1':{receipt:'1748a5a7b954141ce08519ec9c43d5066a0fa8d01a07a468912933d7cc59a2a5',build:'81e7d49415744bd3d1aa725836c1acee4920f4b7274cb41af2e019ad257b1e29'},
  'production-account-ru-kk-beta-v1':{receipt:'0da6513f7ac56b38cc87de6e1f5438fdb2ecabd062f10739269de55eab90039d',build:'8042d149c37afeca684d602d2c611417aaba37794aabbb6f54a6979ff0c74f06'},
  'production-account-ru-kk-wind100-onboarding-v2':{receipt:'fcb87730f4e922bdf3017410c5f35c0108ba354b30d3288ede228cb876a3056d',build:'a08fd33206dce17b8e74b26ad3b1ac5d33552f6f4ebaa6c747558da33436ea30'},
  'hash-selection':{receipt:'1486fc977e0012e54335a09f21315e1328ed646bfac1d70ff79aaaae4045f019',build:'1cfce18d4f15adddbc4952dcd6e84101b92b365e1f61497e93d3afb7217e1353'},
};
test('every existing profile\'s two environments are what they were before this profile existed',()=>{
  assert.deepEqual(Object.keys(BEFORE_THIS_PROFILE),Object.keys(EXISTING));
  for(const [name,[selection,bytes]] of Object.entries(EXISTING)){
    const profile=profileFor(selection);
    const receipt=Object.values(AMBIENTS).map(ambient=>sorted(receiptVerificationEnvironment(profile,{...ambient})));
    const build=Object.values(AMBIENTS).map(ambient=>sorted(publicBuildEnvironment(profile,bytes,{...ambient})));
    assert.equal(sha(JSON.stringify(receipt)),BEFORE_THIS_PROFILE[name].receipt,`${name} receipt-verification environment changed`);
    assert.equal(sha(JSON.stringify(build)),BEFORE_THIS_PROFILE[name].build,`${name} build environment changed`);
    // A host handed to another profile changes nothing: only the learned profile reads it.
    assert.deepEqual(receipt,Object.values(AMBIENTS).map(ambient=>sorted(receiptVerificationEnvironment(profile,{...ambient},TEST_HOST))),name);
    assert.deepEqual(build,Object.values(AMBIENTS).map(ambient=>sorted(publicBuildEnvironment(profile,bytes,{...ambient},TEST_HOST))),name);
  }
});

test('ambient learned values never reach another profile\'s build or receipt verification',()=>{
  for(const [name,[selection,bytes]] of Object.entries(EXISTING)){
    const profile=profileFor(selection);
    for(const [ambientName,ambient] of Object.entries(LEARNED_AMBIENTS))for(const host of [undefined,TEST_HOST]){
      const where=`${name}, ${ambientName}`;
      const receipt=receiptVerificationEnvironment(profile,{...ambient},host);
      const build=publicBuildEnvironment(profile,bytes,{...ambient},host);
      for(const key of FIVE_NAMES){
        assert.equal(Object.hasOwn(receipt,key),false,`${key} in receipt verification: ${where}`);
        assert.equal(Object.hasOwn(build,key),false,`${key} in build: ${where}`);
      }
      // Removing them is the whole difference: the rest equals the same ambient without the learned names.
      assert.deepEqual(receipt,receiptVerificationEnvironment(profile,withoutLearned(ambient)),where);
      assert.deepEqual(build,publicBuildEnvironment(profile,bytes,withoutLearned(ambient)),where);
      assert.equal(build.KEEP,'yes',where);
    }
  }
  // The caller's own environment object is never edited.
  const ambient={...LEARNED_AMBIENTS['production shape']},copy={...ambient};
  receiptVerificationEnvironment(PUBLIC_COMBINED_PROFILE,ambient);publicBuildEnvironment(PUBLIC_COMBINED_PROFILE,null,ambient);
  assert.deepEqual(ambient,copy);
});

test('automatic promotion can never be armed with the learned profile',()=>{
  assert.deepEqual([...RELEASE_PROFILES],['none','production-account-billing-v1','production-account-ru-kk-beta-v1',
    'production-account-ru-kk-wind100-onboarding-v2']);
  assert.equal(RELEASE_PROFILES.includes(LEARNED),false);
  // Staging dispatch with no selection while armed with it: refused, never qualified.
  assert.throws(()=>resolveDispatchSelection('default','true',LEARNED),/is not one of none, production-account-billing-v1, production-account-ru-kk-beta-v1, production-account-ru-kk-wind100-onboarding-v2; refusing to fall back to approved/);
  // The automatic promote job and its router refuse the armed name.
  const armed={GITHUB_EVENT_NAME:'workflow_run',GITHUB_REPOSITORY:REPOSITORY,GITHUB_REF:'refs/heads/main',
    UI_AUTO_PROMOTE_ENABLED:'true',UI_AUTO_PROMOTE_PROFILE:LEARNED,MODEL_SELECTION_SHA256:LEARNED,
    STAGING_RUN_ID:'555',STAGING_RUN_ATTEMPT:'2',UI_RELEASES_ENABLED:'true',UI_ISOLATION_APPROVED:'true',
    UI_DEPLOYMENT_HOLD_UNTIL:'2026-09-01T00:00:00Z'};
  const now=Date.parse('2026-12-10T00:00:00Z');
  assert.throws(()=>releaseGate({...armed,GITHUB_JOB:'promote'},now),/automatic promotion profile is not armed/);
  assert.doesNotThrow(()=>releaseGate({...armed,GITHUB_JOB:'promote',UI_AUTO_PROMOTE_PROFILE:PUBLIC_COMBINED_REQUEST,
    MODEL_SELECTION_SHA256:PUBLIC_COMBINED_REQUEST},now),'the same route with today\'s profile is the armed path');
  const run={id:555,run_attempt:2,repository:{full_name:REPOSITORY},path:'.github/workflows/ui-staging.yml',event:'workflow_dispatch',
    head_branch:'main',status:'completed',conclusion:'success',display_title:`Staging ${'c'.repeat(40)}`};
  const artifacts=[{name:'ui-candidate-555-2',expired:false,size_in_bytes:1000},{name:'ui-candidate-summary-555-2',expired:false,size_in_bytes:300}];
  assert.throws(()=>autoRouteRun({...armed,GITHUB_JOB:'resolve'},run,artifacts),/automatic promotion profile is not armed/);
  const route=autoRouteRun({...armed,GITHUB_JOB:'resolve',UI_AUTO_PROMOTE_PROFILE:PUBLIC_COMBINED_REQUEST},run,artifacts);
  const summary=releaseProfile=>Buffer.from(JSON.stringify({sourceSha:'c'.repeat(40),stagingRunId:'555',attempt:'2',
    artifactDigest:'d'.repeat(64),releaseProfile}));
  // A staging run of the learned profile carries no promotable profile name, so an armed route skips it.
  assert.equal(releaseProfileName(PUBLIC_COMBINED_LEARNED_PROFILE),null);
  assert.equal(releaseProfileName(PUBLIC_COMBINED_PROFILE),PUBLIC_COMBINED_REQUEST);
  for(const armedProfile of RELEASE_PROFILES)
    assert.equal(autoRouteSummary(route,summary(releaseProfileName(PUBLIC_COMBINED_LEARNED_PROFILE)),armedProfile).promote,false,armedProfile);
  // A summary that names it anyway is refused, and so is arming with it.
  assert.throws(()=>autoRouteSummary(route,summary(LEARNED),PUBLIC_COMBINED_REQUEST),/unknown routed profile/);
  assert.throws(()=>autoRouteSummary(route,summary(LEARNED),LEARNED),/unknown routed profile/);
  // An explicit selection is passed through to the approvals unchanged, armed or not.
  for(const enabled of ['true','false',undefined])assert.equal(resolveDispatchSelection(LEARNED,enabled,PUBLIC_COMBINED_REQUEST),LEARNED);
});

test('no workflow offers, selects or feeds the learned profile yet',()=>{
  const release=read('.github/workflows/ui-release.yml');
  const choices=release.split('        options:\n')[1].split('\n  workflow_run:')[0].split('\n').map(line=>line.replace(/^ {10}- /,''));
  assert.deepEqual(choices,[...RELEASE_PROFILES],'manual promotion offers exactly the four existing profiles');
  for(const name of ['ui-staging.yml','ui-staging-tc.yml','ui-release.yml','ui-rebind-current.yml']){
    const workflow=read(`.github/workflows/${name}`);
    assert.doesNotMatch(workflow,/public-combined-learned/,`${name} must not name the profile before its release wiring is reviewed`);
    // The origin and the switches come from the pinned constant only, never from a variable, secret or input.
    assert.doesNotMatch(workflow,/FUSION_LEARNED|VITE_FUSION_AIFS_MEMBER|weatherx-fusion-learned|fusionLearnedLiveHost/i,name);
  }
  // The release tools read the host from the pinned constant and from nowhere else.
  const learned=read('tools/ui-public-combined-learned.mjs');
  assert.equal((learned.match(/^export const FUSION_LEARNED_LIVE_HOST = (?:null|'[a-z0-9.-]+');$/gm)??[]).length,1,'one pin line');
  assert.doesNotMatch(learned,/process\.env|\benv\b\s*[.[]|fetch\(|readFileSync|import\(/);
  for(const path of ['tools/ui-release.mjs','tools/ui-staging-models.mjs','tools/ui-candidate.mjs','tools/ui-public-combined.mjs'])
    assert.doesNotMatch(read(path),/env\??\.[A-Z_]*FUSION_LEARNED|env\[[^\]]*FUSION_LEARNED|options\??\.fusionLearnedLiveHost/,path);
  const source=read('tools/ui-release.mjs');
  for(const call of ['receiptVerificationEnvironment(c.profile,process.env)','publicBuildEnvironment(profile,selection)'])
    assert.ok(source.includes(call),`release path passes no host: ${call}`);
});

test('the combined receipt check admits the learned entry only when it is expected, and exactly',()=>{
  const learnedReceipt={release:'production-live-v1',origin:TEST_ORIGIN};
  const plain=candidate(PUBLIC_COMBINED_PROFILE,null),withLearned=candidate(PUBLIC_COMBINED_PROFILE,learnedReceipt);
  const receiptOf=c=>JSON.parse(Buffer.from(c.files.find(f=>f.path==='health/release.json').base64,'base64'));
  validateCombinedBuild(receiptOf(plain),plain.files);
  validateCombinedBuild(receiptOf(withLearned),withLearned.files,learnedReceipt);
  assert.throws(()=>validateCombinedBuild(receiptOf(withLearned),withLearned.files),/combined production Lab build receipt differs/);
  assert.throws(()=>validateCombinedBuild(receiptOf(plain),plain.files,learnedReceipt),/combined production Lab build receipt differs/);
  for(const other of [{release:'production-live-v1',origin:'https://weatherx-fusion-learned-staging.m4-test-only.workers.dev'},
    {release:'production-live-v1',origin:'https://weatherx-fusion-learned-live.other.workers.dev'},
    {release:'staging',origin:TEST_ORIGIN},{release:'production-live-v1'},{release:'production-live-v1',origin:TEST_ORIGIN,extra:1}])
    assert.throws(()=>validateCombinedBuild(receiptOf(withLearned),withLearned.files,other),/combined production Lab build receipt differs/,JSON.stringify(other));
  // Today's combined candidate still validates, and one that carries the learned entry does not.
  assert.equal(validateCandidate(plain).gitSha,PUBLIC_COMBINED_ATMOS_SHA);
  assert.throws(()=>validateCandidate(withLearned),/combined production Lab build receipt differs/);
});

// Pinning the host is one line. This applies that one line to a copy of the release tools and checks that the
// profile then opens, with every approval and receipt check in force, and that nothing else changed.
function pinnedTools(pin){
  const copy=mkdtempSync(resolve(tmpdir(),'wx-ui-learned-pin-')),tools=resolve(copy,'tools');
  mkdirSync(tools);
  for(const name of readdirSync(new URL('tools/',root)))
    if(statSync(new URL(`tools/${name}`,root)).isFile())copyFileSync(new URL(`tools/${name}`,root),resolve(tools,name));
  const path=resolve(tools,'ui-public-combined-learned.mjs'),before=readFileSync(path,'utf8');
  const line='export const FUSION_LEARNED_LIVE_HOST = null;\n';
  assert.equal(before.split(line).length-1,1,'exactly one pin line');
  writeFileSync(path,before.replace(line,`export const FUSION_LEARNED_LIVE_HOST = ${JSON.stringify(pin)};\n`));
  const load=name=>import(pathToFileURL(resolve(tools,name)).href);
  return {copy,load};
}
test('pinning the one host line opens the profile, under every approval and with the exact receipt',async t=>{
  const {copy,load}=pinnedTools(TEST_HOST);
  t.after(()=>rmSync(copy,{recursive:true,force:true}));
  const models=await load('ui-staging-models.mjs'),release=await load('ui-release.mjs'),candidates=await load('ui-candidate.mjs');
  const profile=models.PUBLIC_COMBINED_LEARNED_PROFILE;
  assert.deepEqual(profile,PUBLIC_COMBINED_LEARNED_PROFILE,'the pin does not change the profile identity');
  // No host argument: the release path's own calls now carry the pinned origin.
  const receipt=release.receiptVerificationEnvironment(profile,{KEEP:'yes'}),build=release.publicBuildEnvironment(profile,null,{KEEP:'yes'});
  assert.deepEqual(receipt,{...receiptVerificationEnvironment(PUBLIC_COMBINED_PROFILE,{KEEP:'yes'}),...FOUR});
  assert.deepEqual(build,{...publicBuildEnvironment(PUBLIC_COMBINED_PROFILE,null,{KEEP:'yes'}),...FOUR});
  for(const [name,[selection,bytes]] of Object.entries(EXISTING)){
    assert.deepEqual(release.receiptVerificationEnvironment(models.profileFor(selection),{...LEARNED_AMBIENTS['production shape']}),
      receiptVerificationEnvironment(profileFor(selection),{KEEP:'yes'}),name);
    assert.deepEqual(release.publicBuildEnvironment(models.profileFor(selection),bytes,{...LEARNED_AMBIENTS['production shape']}),
      publicBuildEnvironment(profileFor(selection),bytes,{KEEP:'yes'}),name);
  }
  // Selection: all four protected approvals, each one required.
  assert.equal(select(models.resolveSelectionRequest),LEARNED);
  assert.throws(()=>select(models.resolveSelectionRequest,null),/protected production account profile approval required/);
  for(const [missing,message] of [['approvedPublicLocaleBeta',/protected public RU\/KK beta profile approval required/],
    ['approvedPublicCombined',/protected combined public profile approval required/],
    ['approvedPublicCombinedLearned',/protected learned combined public profile approval required/]])
    assert.throws(()=>select(models.resolveSelectionRequest,PRODUCTION_ACCOUNT_APPROVAL,{...approvals,[missing]:undefined}),message,missing);
  assert.throws(()=>select(models.resolveSelectionRequest,PRODUCTION_ACCOUNT_APPROVAL,{...approvals,approvedPublicCombinedLearned:PUBLIC_COMBINED_APPROVAL}),
    /protected learned combined public profile approval required/,'the combined approval is not the learned approval');
  // Today's combined selection needs no learned approval and still resolves to itself.
  assert.equal(models.resolveSelectionRequest(PUBLIC_COMBINED_REQUEST,undefined,undefined,undefined,undefined,undefined,PRODUCTION_ACCOUNT_APPROVAL,
    {approvedPublicLocaleBeta:PUBLIC_LOCALE_BETA_APPROVAL,approvedPublicCombined:PUBLIC_COMBINED_APPROVAL}),PUBLIC_COMBINED_REQUEST);
  // Staging admission: the same four approvals from the protected environment.
  const staged={profile,files:[]};
  assert.equal(models.requireStagingApproval(staged,stagingApprovals),null);
  for(const missing of ['UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED','UI_PUBLIC_COMBINED_PROFILE_APPROVED',
    'UI_PUBLIC_LOCALE_BETA_PROFILE_APPROVED','UI_PRODUCTION_ACCOUNT_PROFILE_APPROVED'])
    assert.throws(()=>models.requireStagingApproval(staged,{...stagingApprovals,[missing]:''}),/approval required/,missing);
  assert.throws(()=>models.requireStagingApproval({profile:models.PUBLIC_COMBINED_PROFILE,files:[]},stagingApprovals),/candidate differs from requested UI profile/);
  assert.throws(()=>models.requireStagingApproval(staged,{...stagingApprovals,MODEL_SELECTION_SHA256:PUBLIC_COMBINED_REQUEST}),/candidate differs from requested UI profile/);
  assert.deepEqual(models.requireUiProductionProfile(profile),profile);
  // Promotion binds the candidate's profile to the requested one in both directions.
  assert.deepEqual(release.requireReleaseProfileBinding(profile,LEARNED),profile);
  assert.throws(()=>release.requireReleaseProfileBinding(profile,PUBLIC_COMBINED_REQUEST),/production candidate profile differs/);
  assert.throws(()=>release.requireReleaseProfileBinding(models.PUBLIC_COMBINED_PROFILE,LEARNED),/production candidate profile differs/);
  // Candidate: the receipt must carry exactly production-live-v1 with the pinned origin.
  const good={release:'production-live-v1',origin:TEST_ORIGIN};
  assert.deepEqual(candidates.validateCandidate(candidate(profile,good,candidates.validateFiles)).buildProfile.fusionLearned,good);
  for(const bad of [null,{release:'production-live-v1',origin:'https://weatherx-fusion-learned-staging.m4-test-only.workers.dev'},
    {release:'production-live-v1',origin:'https://weatherx-fusion-learned-live.other.workers.dev'},{release:'staging-v1',origin:TEST_ORIGIN}])
    assert.throws(()=>candidates.validateCandidate(candidate(profile,bad,candidates.validateFiles)),/combined production Lab build receipt differs/,JSON.stringify(bad));
  assert.throws(()=>candidates.validateCandidate(candidate(models.PUBLIC_COMBINED_PROFILE,good,candidates.validateFiles)),/combined production Lab build receipt differs/);
  assert.equal(candidates.validateCandidate(candidate(models.PUBLIC_COMBINED_PROFILE,null,candidates.validateFiles)).gitSha,PUBLIC_COMBINED_ATMOS_SHA);
  // Arming stays refused after the pin.
  assert.equal(release.RELEASE_PROFILES.includes(LEARNED),false);
  assert.equal(release.releaseProfileName(profile),null);
  assert.throws(()=>models.resolveDispatchSelection('default','true',LEARNED),/refusing to fall back to approved/);
});
test('a pin that is not a live host opens nothing',async t=>{
  for(const pin of ['weatherx-fusion-learned-staging.m4-test-only.workers.dev','https://weatherx-fusion-learned-live.m4-test-only.workers.dev','']){
    const {copy,load}=pinnedTools(pin);
    t.after(()=>rmSync(copy,{recursive:true,force:true}));
    const models=await load('ui-staging-models.mjs'),release=await load('ui-release.mjs');
    const profile=models.PUBLIC_COMBINED_LEARNED_PROFILE,refusal=/is not a weatherx-fusion-learned-live workers\.dev host/;
    assert.throws(()=>release.receiptVerificationEnvironment(profile,{}),refusal,pin);
    assert.throws(()=>release.publicBuildEnvironment(profile,null,{}),refusal,pin);
    assert.throws(()=>select(models.resolveSelectionRequest),refusal,pin);
    assert.throws(()=>models.requireStagingApproval({profile,files:[]},stagingApprovals),refusal,pin);
    assert.throws(()=>models.requireUiProductionProfile(profile),refusal,pin);
  }
});
