import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,realpathSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {ACCOUNT_CORE_PROFILE,BASELINE_PROFILE,CORE_RELEASE_PROFILE,CORE_RELEASE_REQUEST,PRODUCTION_ACCOUNT_PROFILE,MODELS,GRIDS,variables,displayPaths,digest,canonical,cycleTime,resolveSelectionRequest,resolveWind100BuildPin,validateWind100BuildProfile,profileFor,validateProfile,requireProductionProfile,validateSelection,readSelection,validateCandidateSelection,requireStagingApproval,browserEnvironment,validateBrowserReceipt,validateCoreBrowserReceipt} from '../tools/ui-staging-models.mjs';
import {browserCandidateReady,discardedResponseBody,layerActivationNeeded,matrixProofPlan,pixelDifference,responseBodyOrFallback,responseCaptureNeeded,validateFetchedObject,validateIndependentPointSource} from '../tools/ui-staging-model-browser.mjs';
import {browserErrorDetail,catalogAdmissionProof,coreCycle,deckSurfaceProof,hiddenDeckSurfaceProof,protocol as coreBrowserProtocol,releaseRosterProof,validateCoreIndex,validateOutsideDomain} from '../tools/ui-staging-core-browser.mjs';
import {createCandidate,hash,eligibleRun,REPOSITORY,CONTROL_SHA,STAGING_CONTROL_SHA,controlShaFor} from '../tools/ui-candidate.mjs';
import {eligibleBuild} from '../tools/ui-build-transfer.mjs';
import {publicBuildEnvironment,receiptVerificationEnvironment,requiredSourceGuard,standaloneWeatherFeedVerificationRequired,validateWind100BuildReceipt} from '../tools/ui-release.mjs';
import {requireSelectionMargin} from '../tools/ui-staging-preflight.mjs';
import {STATIC_COMPRESSION_REQUEST,STATIC_COMPRESSION_PROFILE,staticCompressionProfile,coreReleaseProfile} from '../tools/ui-staging-models.mjs';

const NOW=Date.parse('2026-08-31T20:00:00Z'),INIT='2026083112',SHA='a'.repeat(40),DIGEST='b'.repeat(64);
const WIND100={catalogId:'stage-wind100-recurring-34657769540-1',runId:'2026091112',selectionSha256:'e'.repeat(64)};
const LEGACY_WIND100={catalogId:'stage-wind100-34547542747-1',runId:'2026091000',selectionSha256:'d'.repeat(64)};
const wind100Env=(change={})=>({STAGING_WIND100_UI_ENABLED:'true',STAGING_WIND100_UI_CATALOG_ID:WIND100.catalogId,
  STAGING_WIND100_UI_RUN_ID:WIND100.runId,STAGING_WIND100_UI_SELECTION_SHA256:WIND100.selectionSha256,...change});
test('Wind100 pin is optional, exact, and restricted to the account-standard staging profile',()=>{
  assert.equal(resolveWind100BuildPin(ACCOUNT_CORE_PROFILE,{}),null);
  assert.deepEqual(resolveWind100BuildPin(ACCOUNT_CORE_PROFILE,wind100Env()),WIND100);
  assert.deepEqual(resolveWind100BuildPin(ACCOUNT_CORE_PROFILE,wind100Env({STAGING_WIND100_UI_DYNAMIC:'true'})),{...WIND100,dynamic:true});
  assert.deepEqual(validateWind100BuildProfile(WIND100),WIND100);
  assert.deepEqual(validateWind100BuildProfile({...WIND100,dynamic:true}),{...WIND100,dynamic:true});
  assert.deepEqual(validateWind100BuildProfile(LEGACY_WIND100),LEGACY_WIND100);
  for(const profile of [BASELINE_PROFILE,CORE_RELEASE_PROFILE,profileFor(DIGEST)])
    assert.throws(()=>resolveWind100BuildPin(profile,wind100Env()),/account-standard/);
  for(const env of [
    wind100Env({STAGING_WIND100_UI_ENABLED:''}),
    wind100Env({STAGING_WIND100_UI_ENABLED:'false'}),
    wind100Env({STAGING_WIND100_UI_CATALOG_ID:''}),
    wind100Env({STAGING_WIND100_UI_CATALOG_ID:'stage-wind100-other'}),
    wind100Env({STAGING_WIND100_UI_RUN_ID:'202609100'}),
    wind100Env({STAGING_WIND100_UI_RUN_ID:'2026093124'}),
    wind100Env({STAGING_WIND100_UI_SELECTION_SHA256:'E'.repeat(64)}),
    wind100Env({STAGING_WIND100_UI_DYNAMIC:'false'}),
    wind100Env({STAGING_WIND100_UI_DYNAMIC:'1'}),
  ]) assert.throws(()=>resolveWind100BuildPin(ACCOUNT_CORE_PROFILE,env));
  for(const key of ['STAGING_WIND100_UI_CATALOG_ID','STAGING_WIND100_UI_RUN_ID','STAGING_WIND100_UI_SELECTION_SHA256'])
    assert.throws(()=>resolveWind100BuildPin(ACCOUNT_CORE_PROFILE,{[key]:wind100Env()[key]}),/disabled/);
  assert.throws(()=>resolveWind100BuildPin(ACCOUNT_CORE_PROFILE,{STAGING_WIND100_UI_DYNAMIC:'true'}),/disabled/);
  for(const value of [{...WIND100,dynamic:false},{...WIND100,dynamic:'true'},{...WIND100,dynamic:true,extra:true}])
    assert.throws(()=>validateWind100BuildProfile(value));
});
test('Wind100 build flags and receipt are exact while every disabled profile clears ambient values',()=>{
  const inherited={VITE_STAGING_WIND100:'1',VITE_STAGING_WIND100_CATALOG_ID:'malicious',VITE_STAGING_WIND100_RUN_ID:'malicious',
    VITE_STAGING_WIND100_SELECTION_SHA256:'malicious',VITE_STAGING_WIND100_DYNAMIC:'1'};
  const enabled=publicBuildEnvironment(ACCOUNT_CORE_PROFILE,null,{...inherited,...wind100Env()});
  assert.equal(enabled.VITE_STAGING_WIND100,'1');assert.equal(enabled.VITE_STAGING_WIND100_CATALOG_ID,WIND100.catalogId);
  assert.equal(enabled.VITE_STAGING_WIND100_RUN_ID,WIND100.runId);assert.equal(enabled.VITE_STAGING_WIND100_SELECTION_SHA256,WIND100.selectionSha256);
  assert.equal(enabled.VITE_STAGING_WIND100_DYNAMIC,'');
  for(const key of Object.keys(wind100Env()))assert.equal(enabled[key],undefined,'protected approval metadata must not reach candidate subprocesses');
  const receipt={buildProfile:{product:'lab',platformAccount:'1',platformDataAuth:'public',wind100:WIND100}};
  const verifyEnv=receiptVerificationEnvironment(ACCOUNT_CORE_PROFILE,wind100Env());
  assert.equal(verifyEnv.ATMOS_PUBLIC_RELEASE,'0');assert.equal(verifyEnv.ATMOS_STAGING_EXPERIMENT_RELEASE,'1');
  assert.equal(verifyEnv.ATMOS_STAGING_RELEASE_ROSTER,'1');assert.equal(verifyEnv.ATMOS_STAGING_ACCOUNT_PROFILE,'staging-account-v1');
  assert.deepEqual({product:verifyEnv.VITE_PRODUCT,platformAccount:verifyEnv.VITE_PLATFORM_ACCOUNT,platformDataAuth:verifyEnv.VITE_PLATFORM_DATA_AUTH,
    wind100:{catalogId:verifyEnv.VITE_STAGING_WIND100_CATALOG_ID,runId:verifyEnv.VITE_STAGING_WIND100_RUN_ID,selectionSha256:verifyEnv.VITE_STAGING_WIND100_SELECTION_SHA256}},receipt.buildProfile);
  assert.deepEqual(validateWind100BuildReceipt(ACCOUNT_CORE_PROFILE,receipt,wind100Env()),WIND100);
  const dynamicEnv=wind100Env({STAGING_WIND100_UI_DYNAMIC:'true'}),dynamicReceipt=structuredClone(receipt);
  dynamicReceipt.buildProfile.wind100={...WIND100,dynamic:true};
  const dynamicBuild=publicBuildEnvironment(ACCOUNT_CORE_PROFILE,null,dynamicEnv);
  assert.equal(dynamicBuild.VITE_STAGING_WIND100_DYNAMIC,'1');
  assert.equal(dynamicBuild.STAGING_WIND100_UI_DYNAMIC,undefined);
  assert.deepEqual(validateWind100BuildReceipt(ACCOUNT_CORE_PROFILE,dynamicReceipt,dynamicEnv),{...WIND100,dynamic:true});
  assert.throws(()=>validateWind100BuildReceipt(ACCOUNT_CORE_PROFILE,dynamicReceipt,wind100Env()));
  assert.throws(()=>validateWind100BuildReceipt(ACCOUNT_CORE_PROFILE,receipt,dynamicEnv));
  for(const mutate of [r=>delete r.buildProfile.wind100,r=>r.buildProfile.wind100.runId='2026091012',r=>r.buildProfile.wind100.extra=true]){
    const changed=structuredClone(receipt);mutate(changed);assert.throws(()=>validateWind100BuildReceipt(ACCOUNT_CORE_PROFILE,changed,wind100Env()));
  }
  for(const profile of [BASELINE_PROFILE,CORE_RELEASE_PROFILE]){
    const off=publicBuildEnvironment(profile,null,inherited);
    for(const key of ['VITE_STAGING_WIND100','VITE_STAGING_WIND100_CATALOG_ID','VITE_STAGING_WIND100_RUN_ID','VITE_STAGING_WIND100_SELECTION_SHA256','VITE_STAGING_WIND100_DYNAMIC'])assert.equal(off[key],'');
    assert.equal(validateWind100BuildReceipt(profile,{buildProfile:{}},{}),null);
    assert.throws(()=>validateWind100BuildReceipt(profile,receipt,{}),/disabled/);
  }
});
test('production account receipt verification reconstructs the exact non-staging build mode',()=>{
  const conflicting={ATMOS_ROAD_PUBLIC_RELEASE:'1',ATMOS_FUSION_V2_STAGING_PREVIEW_RELEASE:'1',
    ATMOS_FUSION_V2_MAP_STAGING_RELEASE:'1',VITE_MODEL_EXPANSION_QUALIFICATION:'1',VITE_MODEL_LOCAL_BASE:'bad',
    VITE_STAGING_MODEL_ADMISSION:'1',VITE_STAGING_MODEL_SELECTION_SHA256:DIGEST,VITE_TC_MODELS:'1',
    VITE_TC_MODELS_SELECTION_SHA256:DIGEST,VITE_FUSION_V2_PREVIEW:'1',VITE_FUSION_V2_PREVIEW_ORIGIN:'https://staging.invalid',
    VITE_FUSION_V2_PREVIEW_GENERATION_SHA256:DIGEST,VITE_FUSION_V2_PREVIEW_TARGET_KEY:'bad',
    VITE_FUSION_V2_PREVIEW_VALID_TIME_MS:'1',VITE_FUSION_V2_MAP:'1',VITE_FUSION_V2_MAP_ORIGIN:'https://staging.invalid',
    VITE_FUSION_V2_MAP_GENERATION_SHA256:DIGEST};
  const actual=receiptVerificationEnvironment(PRODUCTION_ACCOUNT_PROFILE,conflicting);
  assert.equal(actual.ATMOS_PUBLIC_RELEASE,'1');
  assert.equal(actual.ATMOS_PRODUCTION_ACCOUNT_PROFILE,'production-account-billing-v1');
  assert.equal(actual.VITE_PLATFORM_ACCOUNT,'1');assert.equal(actual.VITE_PLATFORM_DATA_AUTH,'public');
  for(const key of ['ATMOS_ROAD_PUBLIC_RELEASE','ATMOS_FUSION_V2_STAGING_PREVIEW_RELEASE','ATMOS_FUSION_V2_MAP_STAGING_RELEASE',
    'VITE_MODEL_EXPANSION_QUALIFICATION','VITE_STAGING_MODEL_ADMISSION','VITE_TC_MODELS','VITE_FUSION_V2_PREVIEW','VITE_FUSION_V2_MAP'])assert.equal(actual[key],'0');
  for(const key of ['VITE_MODEL_LOCAL_BASE','VITE_STAGING_MODEL_SELECTION_SHA256','VITE_TC_MODELS_SELECTION_SHA256',
    'VITE_FUSION_V2_PREVIEW_ORIGIN','VITE_FUSION_V2_PREVIEW_GENERATION_SHA256','VITE_FUSION_V2_PREVIEW_TARGET_KEY',
    'VITE_FUSION_V2_PREVIEW_VALID_TIME_MS','VITE_FUSION_V2_MAP_ORIGIN','VITE_FUSION_V2_MAP_GENERATION_SHA256'])assert.equal(actual[key],'');
});
test('compressed core profile is exact, staging-only, and remains core rather than a selection',()=>{
  assert.equal(STATIC_COMPRESSION_REQUEST,'release-roster-core-br11-v1');
  assert.deepEqual(STATIC_COMPRESSION_PROFILE,{...CORE_RELEASE_PROFILE,staticCompression:'static-br11-v1'});
  assert.equal(profileFor(STATIC_COMPRESSION_REQUEST),STATIC_COMPRESSION_PROFILE);
  assert.equal(staticCompressionProfile(STATIC_COMPRESSION_PROFILE),true);
  assert.equal(coreReleaseProfile(STATIC_COMPRESSION_PROFILE),true);
  assert.equal(validateCandidateSelection({profile:STATIC_COMPRESSION_PROFILE,files:[]},NOW),null);
  for(const profile of [BASELINE_PROFILE,CORE_RELEASE_PROFILE,profileFor(DIGEST)])assert.equal(staticCompressionProfile(profile),false);
  assert.throws(()=>requireProductionProfile(STATIC_COMPRESSION_PROFILE),/cannot enter production/);
  for(const profile of [
    {...STATIC_COMPRESSION_PROFILE,extra:true}, {...STATIC_COMPRESSION_PROFILE,staticCompression:'br11'},
    {...STATIC_COMPRESSION_PROFILE,releaseRosterCore:STATIC_COMPRESSION_REQUEST},
    {...STATIC_COMPRESSION_PROFILE,modelSelectionSha256:DIGEST}, {...STATIC_COMPRESSION_PROFILE,stagingOnly:false},
    {...STATIC_COMPRESSION_PROFILE,expandedModels:false}, {...STATIC_COMPRESSION_PROFILE,account:true},
    {...BASELINE_PROFILE,staticCompression:'static-br11-v1'}, {...profileFor(DIGEST),staticCompression:'static-br11-v1'},
  ]){
    assert.throws(()=>validateProfile(profile)); assert.throws(()=>staticCompressionProfile(profile));
    assert.throws(()=>requireProductionProfile(profile));
  }
});
test('compressed request needs independent protected core AND static compression approvals',()=>{
  assert.equal(resolveSelectionRequest(STATIC_COMPRESSION_REQUEST,undefined,CORE_RELEASE_REQUEST,'static-br11-v1'),STATIC_COMPRESSION_REQUEST);
  for(const core of [undefined,'',STATIC_COMPRESSION_REQUEST,'other'])
    assert.throws(()=>resolveSelectionRequest(STATIC_COMPRESSION_REQUEST,DIGEST,core,'static-br11-v1'),/core profile approval/);
  for(const compression of [undefined,'',CORE_RELEASE_REQUEST,'other'])
    assert.throws(()=>resolveSelectionRequest(STATIC_COMPRESSION_REQUEST,DIGEST,CORE_RELEASE_REQUEST,compression),/static compression approval/);
  // New approval must not silently upgrade any existing request or default.
  assert.equal(resolveSelectionRequest('none',undefined,undefined,'static-br11-v1'),'none');
  assert.equal(resolveSelectionRequest(CORE_RELEASE_REQUEST,undefined,CORE_RELEASE_REQUEST,'static-br11-v1'),CORE_RELEASE_REQUEST);
  assert.equal(resolveSelectionRequest(undefined,DIGEST,CORE_RELEASE_REQUEST,'static-br11-v1'),DIGEST);
});
test('compressed candidate admission rejects missing approval, relabeling and selection payloads',()=>{
  const candidate={profile:STATIC_COMPRESSION_PROFILE,files:[]};
  const env={MODEL_SELECTION_SHA256:STATIC_COMPRESSION_REQUEST,UI_STAGING_CORE_PROFILE_APPROVED:CORE_RELEASE_REQUEST,UI_STAGING_STATIC_COMPRESSION_APPROVED:'static-br11-v1'};
  assert.equal(requireStagingApproval(candidate,env,NOW),null);
  for(const name of ['UI_STAGING_CORE_PROFILE_APPROVED','UI_STAGING_STATIC_COMPRESSION_APPROVED'])
    for(const value of [undefined,'','other'])assert.throws(()=>requireStagingApproval(candidate,{...env,[name]:value},NOW),/approval/);
  for(const requested of ['none',CORE_RELEASE_REQUEST,DIGEST])
    assert.throws(()=>requireStagingApproval(candidate,{...env,MODEL_SELECTION_SHA256:requested},NOW),/differs from requested/);
  assert.throws(()=>requireStagingApproval({...candidate,profile:CORE_RELEASE_PROFILE},env,NOW),/differs from requested/);
  assert.throws(()=>requireStagingApproval({...candidate,files:[{path:'assets/staging-model-selection.json'}]},env,NOW),/cannot carry experimental selection/);
});
function entry(model,n){
  const files=displayPaths(INIT).map((path,i)=>({path,bytes:i+1,sha256:digest(model+'/'+path)}));
  const run=String(100+n),attempt='1',artifactId=`stage-${INIT}-${run}-${attempt}`,catalogId=`stage-${model}-${run}-${attempt}`;
  return {schemaVersion:1,kind:'weatherx-staging-model-selection-entry',targetOrigin:'https://staging.weatherx.org',model,status:'DATA_QUALIFIED',catalogId,catalogSha256:DIGEST,
    component:{artifactId,manifestKey:`components/${model}/${artifactId}/component.json`,manifestSha256:DIGEST,inventorySha256:DIGEST},collectorSourceSha:SHA,validatorSourceSha:SHA,
    cloudSource:{runId:'12',runAttempt:'1'},validatorRun:{runId:run,runAttempt:attempt,runnerEnvironment:'github-hosted'},archiveReceiptSha256:DIGEST,archiveMarkerSha256:DIGEST,
    sourceReceiptSha256:DIGEST,stagedQualificationSha256:DIGEST,createdAt:new Date(NOW).toISOString(),stagingDataQualified:true,init:INIT,leadCount:49,horizonHours:48,grid:GRIDS[model],variables:variables(model),
    windReference:'earth-relative',displayInventory:files,displayInventorySha256:digest(canonical(files)),indexPath:`/data/_catalog/${catalogId}/${model}/index.json`,
    manifestPath:`/data/_catalog/${catalogId}/${model}/runs/${INIT}/manifest.json`,browserQualified:false,fusionEligible:false,productionPublishable:false,weatherxFusionIssued:false};
}
export function selection(models=MODELS){return Buffer.from(JSON.stringify({schemaVersion:1,kind:'weatherx-staging-model-selection',targetOrigin:'https://staging.weatherx.org',entries:models.map((m,i)=>entry(m,i))})+'\n');}
// Scratch folders are removed when the tests end, also after a failure.
const scratch=[];after(()=>{for(const dir of scratch.splice(0))rmSync(dir,{recursive:true,force:true});});
const temp=prefix=>{const dir=mkdtempSync(resolve(tmpdir(),prefix));scratch.push(dir);return dir;};
function candidateFixture(profile=BASELINE_PROFILE,bundle){
  const root=temp('wx-stage-profile-'),content={'index.html':'x','_worker.js':'x','_routes.json':'{"version":1,"include":["/api/*"],"exclude":[]}',...(bundle?{'assets/staging-model-selection.json':bundle}:{})};
  const crypto=[];for(const path of Object.keys(content).sort()){const bytes=Buffer.from(content[path]);crypto.push([path,bytes]);mkdirSync(resolve(root,path,'..'),{recursive:true});writeFileSync(resolve(root,path),bytes);}
  const d=(h=>{for(const [path,bytes] of crypto)h.update(path).update('\0').update(String(bytes.length)).update('\0').update(bytes).update('\0');return h.digest('hex');})(createHash('sha256'));
  const receipt={schemaVersion:1,gitSha:SHA,workflowRunId:'123',releaseId:`git-${SHA.slice(0,12)}-run-123`,shellSha256:d,indexSha256:hash('x'),shellFileCount:crypto.length,shellBytes:crypto.reduce((n,[,b])=>n+b.length,0)};
  mkdirSync(resolve(root,'health'));writeFileSync(resolve(root,'health/release.json'),JSON.stringify(receipt));
  return createCandidate(root,{sourceSha:SHA,runId:'123',attempt:'1',workflowSha:'c'.repeat(40),pipelineDigest:'d'.repeat(64),profile});
}
test('baseline remains exact while experimental profile binds one content digest',()=>{
  assert.deepEqual(profileFor(),BASELINE_PROFILE);assert.deepEqual(profileFor('none'),BASELINE_PROFILE);requireProductionProfile(BASELINE_PROFILE);
  const p=profileFor(DIGEST);validateProfile(p);assert.equal(p.stagingOnly,true);assert.throws(()=>requireProductionProfile(p));
  assert.deepEqual(profileFor(CORE_RELEASE_REQUEST),CORE_RELEASE_PROFILE);validateProfile(CORE_RELEASE_PROFILE);assert.throws(()=>requireProductionProfile(CORE_RELEASE_PROFILE));
  for(const bad of ['',{},'x'.repeat(64),{...p,account:true},{...p,extra:true}])assert.throws(()=>validateProfile(typeof bad==='string'?profileFor(bad):bad));
  for(const bad of [{...CORE_RELEASE_PROFILE,releaseRosterCore:'other'},{...CORE_RELEASE_PROFILE,modelSelectionSha256:DIGEST},{...CORE_RELEASE_PROFILE,stagingOnly:false}])assert.throws(()=>validateProfile(bad));
});
test('ordinary staging resolves the protected approval while baseline remains an explicit opt-out',()=>{
  assert.equal(resolveSelectionRequest(undefined,DIGEST),DIGEST);
  assert.equal(resolveSelectionRequest('approved',DIGEST),DIGEST);
  assert.equal(resolveSelectionRequest(DIGEST,DIGEST),DIGEST);
  assert.equal(resolveSelectionRequest('none',undefined),'none');
  assert.equal(resolveSelectionRequest(CORE_RELEASE_REQUEST,undefined,CORE_RELEASE_REQUEST),CORE_RELEASE_REQUEST);
  assert.throws(()=>resolveSelectionRequest(CORE_RELEASE_REQUEST,DIGEST,undefined),/core profile approval/);
  assert.throws(()=>resolveSelectionRequest(CORE_RELEASE_REQUEST,DIGEST,'other'),/core profile approval/);
  for(const [requested,approved] of [['approved',undefined],['approved','x'],['',DIGEST],['0'.repeat(64),DIGEST]])
    assert.throws(()=>resolveSelectionRequest(requested,approved));
});
test('all seven exact data-qualified entries validate without granting browser/fusion authority',()=>{
  const body=selection(),sha=digest(body),bundle=validateSelection(body,sha,NOW);assert.deepEqual(bundle.entries.map(e=>e.model),MODELS);
  for(const change of [b=>b.entries=[],b=>b.entries[0].grid.width++,b=>b.entries[0].fusionEligible=true,b=>b.entries[0].displayInventory.pop(),
    b=>b.entries[0].component.artifactId='other',b=>b.entries[0].createdAt='2025-01-01T00:00:00.000Z',b=>b.entries[0].createdAt='2026-08-31T20:00:00.001Z']){
    const changed=Buffer.from(JSON.stringify((()=>{const v=structuredClone(bundle);change(v);return v;})()));assert.throws(()=>validateSelection(changed,digest(changed),NOW));
  }
  assert.throws(()=>validateSelection(body,'0'.repeat(64),NOW));assert.throws(()=>validateSelection(body,sha,NOW+24*3600000));
});
test('selection preflight rejects a cycle with less than the reserved pipeline lifetime',()=>{
  const body=selection(['icon']),sha=digest(body),bundle=validateSelection(body,sha,NOW),expires=Date.parse('2026-09-01T00:00:00.000Z');
  assert.doesNotThrow(()=>requireSelectionMargin(bundle,expires-25*60_000));
  assert.throws(()=>requireSelectionMargin(bundle,expires-25*60_000+1),/will expire during qualification/);
  assert.throws(()=>cycleTime('2026090100',NOW),/stale\/future model selection/);
});
test('cycle-owned content-addressed source refuses symlinks and mismatched file identity',()=>{
  const root=realpathSync(temp('wx-stage-selection-')),folder=resolve(root,'staging-selections'),body=selection(['icon']),sha=digest(body);mkdirSync(folder);writeFileSync(resolve(folder,sha+'.json'),body);
  assert.deepEqual(readSelection(root,profileFor(sha),NOW).bundle.entries.map(e=>e.model),['icon']);assert.equal(readSelection(root,BASELINE_PROFILE,NOW),null);
  const p=profileFor('0'.repeat(64));assert.throws(()=>readSelection(root,p,NOW));
});
test('candidate profile and exact public asset are inseparable; protected staging approval is conditional',()=>{
  const body=selection(['icon']),sha=digest(body),profile=profileFor(sha),candidate=candidateFixture(profile,body);
  assert.equal(validateCandidateSelection(candidate,NOW).entries[0].model,'icon');
  assert.equal(requireStagingApproval(candidate,{MODEL_SELECTION_SHA256:sha,UI_STAGING_MODEL_SELECTION_APPROVED_SHA256:sha},NOW).entries.length,1);
  assert.throws(()=>requireStagingApproval(candidate,{MODEL_SELECTION_SHA256:sha,UI_STAGING_MODEL_SELECTION_APPROVED_SHA256:'0'.repeat(64)},NOW));
  const baseline=candidateFixture();assert.equal(requireStagingApproval(baseline,{MODEL_SELECTION_SHA256:'none'},NOW),null);
  const core=candidateFixture(CORE_RELEASE_PROFILE);assert.equal(validateCandidateSelection(core,NOW),null);
  assert.equal(requireStagingApproval(core,{MODEL_SELECTION_SHA256:CORE_RELEASE_REQUEST,UI_STAGING_CORE_PROFILE_APPROVED:CORE_RELEASE_REQUEST},NOW),null);
  assert.throws(()=>requireStagingApproval(core,{MODEL_SELECTION_SHA256:CORE_RELEASE_REQUEST}),/core profile approval/);
  assert.throws(()=>candidateFixture(CORE_RELEASE_PROFILE,body),/cannot carry experimental selection/);
  for(const mutate of [c=>c.files.splice(c.files.findIndex(f=>f.path==='assets/staging-model-selection.json'),1),c=>c.profile=BASELINE_PROFILE,c=>c.profile.modelSelectionSha256='0'.repeat(64)]){
    const bad=structuredClone(candidate);mutate(bad);assert.throws(()=>validateCandidateSelection(bad,NOW));
  }
});
test('production run eligibility rejects a qualified staging experiment before artifact acceptance',()=>{
  const body=selection(['icon']),sha=digest(body),c=candidateFixture(profileFor(sha),body);c.qualification={origin:'https://staging.weatherx.org',artifactDigest:c.artifactDigest,fullTests:true,weatherLab:true,builtRuntime:true,probes:3,deploymentId:'12345678-1234-1234-1234-123456789abc',qualifiedAt:new Date(NOW).toISOString()};
  const run={id:123,repository:{full_name:REPOSITORY},path:'.github/workflows/ui-staging.yml',event:'workflow_dispatch',head_branch:'main',status:'completed',conclusion:'success',run_attempt:1,head_sha:c.workflowSha};
  const artifacts=[{name:'ui-candidate-123-1',expired:false,expires_at:'2026-10-01T00:00:00Z'}];
  assert.throws(()=>eligibleRun(run,artifacts,{runId:'123',sourceSha:SHA,digest:c.artifactDigest,pipelineDigest:c.pipelineDigest,candidate:c},NOW),/cannot enter production/);
  const core=candidateFixture(CORE_RELEASE_PROFILE);core.qualification=structuredClone(c.qualification);
  assert.throws(()=>eligibleRun(run,artifacts,{runId:'123',sourceSha:SHA,digest:core.artifactDigest,pipelineDigest:core.pipelineDigest,candidate:core},NOW),/cannot enter production/);
});
test('isolated publisher binds protected input profile to the exact same-attempt build',()=>{
  const body=selection(['icon']),sha=digest(body),profile=profileFor(sha),c=candidateFixture(profile,body);
  const run={id:123,run_attempt:1,repository:{full_name:REPOSITORY},path:'.github/workflows/ui-staging.yml',event:'workflow_dispatch',head_branch:'main',head_sha:c.workflowSha};
  const jobs=[{name:'build',status:'completed',conclusion:'success',head_sha:c.workflowSha}],artifacts=[{name:'ui-build-123-1',expired:false,size_in_bytes:1234}];
  const context={runId:'123',attempt:'1',workflowSha:c.workflowSha,sourceSha:SHA,pipelineDigest:c.pipelineDigest,profile};
  eligibleBuild(c,run,jobs,artifacts,context);assert.throws(()=>eligibleBuild(c,run,jobs,artifacts,{...context,profile:BASELINE_PROFILE}),/differs from requested profile/);
});
test('manual staging defaults to protected approval and only explicit none selects baseline',()=>{
  const root=new URL('../',import.meta.url),staging=readFileSync(new URL('.github/workflows/ui-staging.yml',root),'utf8'),production=readFileSync(new URL('.github/workflows/ui-release.yml',root),'utf8');
  assert.match(staging,/model_selection_sha256:[\s\S]*?default: default\n/); // unarmed default resolves to approved
  assert.match(staging,/\n  profile:\n[\s\S]*?environment:\s*\n\s*name: ui-staging[\s\S]*?APPROVED_SELECTION: \$\{\{ vars\.UI_STAGING_MODEL_SELECTION_APPROVED_SHA256 \}\}/);
  assert.match(staging,/APPROVED_CORE_PROFILE: \$\{\{ vars\.UI_STAGING_CORE_PROFILE_APPROVED \}\}/);
  // The selected profile reaches build, app-tests and qualify unchanged. Controller
  // checkout selection is separately bound to literal pins by ui-workflow.mjs.
  assert.equal((staging.match(/^\s+MODEL_SELECTION_SHA256: \$\{\{ needs\.profile\.outputs\.model_selection_sha256 \}\}$/gm)||[]).length,3);
  assert.equal((staging.match(/^\s+STAGING_WIND100_UI_DYNAMIC: \$\{\{ vars\.STAGING_WIND100_UI_DYNAMIC \}\}$/gm)||[]).length,1);
  assert.equal((staging.match(/^\s+STAGING_WIND100_UI_DYNAMIC: \$\{\{ needs\.profile\.outputs\.wind100_dynamic \}\}$/gm)||[]).length,3);
  assert.match(staging,/\['production-account-billing-v1', 'production-account-ru-kk-beta-v1', 'production-account-ru-kk-wind100-onboarding-v2', 'public-combined-learned-v1', 'staging-member-display-v1'\]\.includes\(selection\)[\s\S]*?STAGING_WIND100_UI_DYNAMIC: ''[\s\S]*?resolveWind100BuildPin\(profileFor\(selection\), windEnvironment\)/);
  assert.match(staging,/wind100_dynamic=\$\{pin\?\.dynamic === true \? 'true' : ''\}/);
  assert.doesNotMatch(production,/STAGING_WIND100_UI_DYNAMIC|VITE_STAGING_WIND100_DYNAMIC/);
  assert.match(staging,/name: ui-staging[\s\S]*?UI_STAGING_MODEL_SELECTION_APPROVED_SHA256: \$\{\{ vars\.UI_STAGING_MODEL_SELECTION_APPROVED_SHA256 \}\}/);
  assert.match(staging,/UI_STAGING_CORE_PROFILE_APPROVED: \$\{\{ vars\.UI_STAGING_CORE_PROFILE_APPROVED \}\}/);
  assert.match(staging,/name: retain failed core browser receipt\s*\n\s*if: \$\{\{ failure\(\) \}\}[\s\S]*?\$\{\{ runner\.temp \}\}\/ui-model-browser\.json/);
  assert.doesNotMatch(production,/UI_STAGING_MODEL_SELECTION_APPROVED_SHA256|UI_STAGING_CORE_PROFILE_APPROVED|VITE_STAGING_MODEL_ADMISSION|release-roster-core-v1/);
  assert.match(production,/release_profile:[\s\S]*?production-account-billing-v1/);
});
test('build flags select mutually exclusive production or exact staging-experiment release guards',()=>{
  const body=selection(['icon']),sha=digest(body),profile=profileFor(sha),source={bytes:body};
  const staging=publicBuildEnvironment(profile,source,{KEEP:'yes'});
  assert.equal(controlShaFor(profile),STAGING_CONTROL_SHA);
  assert.equal(staging.ATMOS_PUBLIC_RELEASE,'0');assert.equal(staging.ATMOS_STAGING_EXPERIMENT_RELEASE,'1');
  assert.equal(staging.VITE_MODEL_EXPANSION_QUALIFICATION,'1');assert.equal(staging.VITE_STAGING_MODEL_ADMISSION,'1');
  assert.equal(staging.VITE_STAGING_MODEL_SELECTION_SHA256,sha);assert.equal(staging.VITE_PLATFORM_ACCOUNT,'0');assert.equal(staging.VITE_MODEL_LOCAL_BASE,'');assert.equal(staging.KEEP,'yes');
  const baseline=publicBuildEnvironment(BASELINE_PROFILE,null,{});
  assert.equal(controlShaFor(BASELINE_PROFILE),CONTROL_SHA);
  assert.equal(baseline.ATMOS_PUBLIC_RELEASE,'1');assert.equal(baseline.ATMOS_STAGING_EXPERIMENT_RELEASE,'0');
  assert.equal(baseline.VITE_MODEL_EXPANSION_QUALIFICATION,'0');assert.equal(baseline.VITE_STAGING_MODEL_ADMISSION,'0');assert.equal(baseline.VITE_STAGING_MODEL_SELECTION_SHA256,'');
  assert.equal(requiredSourceGuard(profile),'164a469189da2c8303c997d4020b3ae20da84cd7');assert.equal(requiredSourceGuard(BASELINE_PROFILE),null);
  const core=publicBuildEnvironment(CORE_RELEASE_PROFILE,null,{});
  assert.equal(core.ATMOS_PUBLIC_RELEASE,'0');assert.equal(core.ATMOS_STAGING_EXPERIMENT_RELEASE,'1');assert.equal(core.ATMOS_STAGING_RELEASE_ROSTER,'1');
  assert.equal(core.VITE_MODEL_EXPANSION_QUALIFICATION,'1');assert.equal(core.VITE_STAGING_MODEL_ADMISSION,'0');assert.equal(core.VITE_STAGING_MODEL_SELECTION_SHA256,'');
  assert.equal(requiredSourceGuard(CORE_RELEASE_PROFILE),'0eeec07e06e5e48b53d41bf3590218a856432b32');assert.throws(()=>publicBuildEnvironment(CORE_RELEASE_PROFILE,source,{}));
  assert.throws(()=>publicBuildEnvironment(profile,null,{}));
  assert.throws(()=>publicBuildEnvironment(profile,{bytes:Buffer.from('wrong')},{}));
  assert.throws(()=>publicBuildEnvironment(BASELINE_PROFILE,source,{}));
});
test('browser child process uses an allowlist and pixel proof measures visible color changes',()=>{
  const clean=browserEnvironment({PATH:'/bin',HOME:'/tmp',GITHUB_TOKEN:'secret',CLOUDFLARE_API_TOKEN:'secret',UI_CANDIDATE_KEY:'secret',RANDOM:'discard'},{BASE:'https://staging.weatherx.org'});
  assert.deepEqual(clean,{PATH:'/bin',HOME:'/tmp',BASE:'https://staging.weatherx.org'});
  const off={width:2,height:1,data:Buffer.from([0,0,0,255,0,0,0,255])},on={...off,data:Buffer.from([9,0,0,255,8,0,0,255])};assert.equal(pixelDifference(on,off),.5);
});
test('staging core retains lossless sprites without custom compression; production clears both flags',()=>{
  const body=selection(['icon']),profile=profileFor(digest(body));
  for(const inherited of [undefined,'static-br11-v1','malicious']){
   for(const sprite of [undefined,'','0','1','malicious']){
    const env={ATMOS_STATIC_COMPRESSION_PROFILE:inherited,VITE_SPRITE_WEBP_QUALIFICATION:sprite,KEEP:'yes'};
    assert.equal(publicBuildEnvironment(STATIC_COMPRESSION_PROFILE,null,env).ATMOS_STATIC_COMPRESSION_PROFILE,'static-br11-v1');
    assert.equal(publicBuildEnvironment(STATIC_COMPRESSION_PROFILE,null,env).VITE_SPRITE_WEBP_QUALIFICATION,'1');
    const core=publicBuildEnvironment(CORE_RELEASE_PROFILE,null,env);
    assert.equal(core.ATMOS_STATIC_COMPRESSION_PROFILE,'');
    assert.equal(core.VITE_SPRITE_WEBP_QUALIFICATION,'1');
    for(const [choice,source] of [[BASELINE_PROFILE,null],[CORE_RELEASE_PROFILE,null],[profile,{bytes:body}]]){
      const actual=publicBuildEnvironment(choice,source,env);
      assert.equal(actual.ATMOS_STATIC_COMPRESSION_PROFILE,'');assert.equal(actual.KEEP,'yes');
      assert.equal(actual.VITE_SPRITE_WEBP_QUALIFICATION,coreReleaseProfile(choice)?'1':'0');
    }
   }
  }
});
test('core browser gate is staging-only and refuses inherited credentials before launch',()=>{
  const env={BASE:'https://staging.weatherx.org',UI_EXPECTED_SOURCE_SHA:SHA,WEATHERX_EXPECTED_RELEASE_ID:`git-${SHA.slice(0,12)}-run-123`,UI_MODEL_BROWSER_OUTPUT:'/tmp/receipt.json'};
  assert.doesNotThrow(()=>coreBrowserProtocol(env));
  assert.throws(()=>coreBrowserProtocol({...env,BASE:'https://weatherx.org'}),/only actual staging/);
  assert.throws(()=>coreBrowserProtocol({...env,CLOUDFLARE_API_TOKEN:'secret'}),/must not inherit credentials/);
  assert.equal(validateOutsideDomain({error:{code:'outside_model_domain',message:'The requested point is outside this model domain.'}}),true);
  assert.throws(()=>validateOutsideDomain({error:'outside_model_domain'}));
});
test('browser admission requires one coherent exact candidate in its own page context',()=>{
  const expected={sourceSha:SHA,releaseId:`git-${SHA.slice(0,12)}-run-123`,selectionSha256:DIGEST};
  const ready={origin:'https://staging.weatherx.org',releaseStatus:200,selectionStatus:200,sourceSha:expected.sourceSha,
    releaseId:expected.releaseId,selectionSha256:expected.selectionSha256,modelButtonCount:1,modelButtonVisible:true,
    lit:true,bootSettled:true,atmosReady:true};
  assert.equal(browserCandidateReady(ready,expected),true);
  for(const mutate of [s=>s.origin='https://weatherx.org',s=>s.releaseStatus=404,s=>s.selectionStatus=404,s=>s.sourceSha='0'.repeat(40),
    s=>s.releaseId='git-'+SHA.slice(0,12)+'-run-999',s=>s.selectionSha256='0'.repeat(64),s=>s.modelButtonCount=0,
    s=>s.modelButtonVisible=false,s=>s.lit=false,s=>s.bootSettled=false,s=>s.atmosReady=false]){
    const state=structuredClone(ready);mutate(state);assert.equal(browserCandidateReady(state,expected),false);
  }
});
test('model matrix ensures an active layer without toggling an already-visible layer off',()=>{
  assert.equal(layerActivationNeeded({wind:{visible:true}},'wind'),false);
  assert.equal(layerActivationNeeded({wind:{visible:false}},'wind'),true);
  assert.equal(layerActivationNeeded({},'wind'),true);
});
test('regional map layers retain an independently attributed global point forecast without joining fusion',()=>{
  for(const source of ['ECMWF IFS 0.25°','NOAA GFS 0.25°','WeatherX Fusion','Open-Meteo fallback'])assert.deepEqual(
    validateIndependentPointSource('Point forecast is separate from the map layer.',source,'nam'),
    {kind:'independent-global',source,mapModelFusionEligible:false},
  );
  assert.throws(()=>validateIndependentPointSource('Verified point forecast not yet published.','ECMWF IFS 0.25°','nam'),/retain the independent point forecast/);
  assert.throws(()=>validateIndependentPointSource('Point forecast is separate from the map layer.','NAM','nam'),/unexpected independent point source/);
});
test('model byte proof is armed for every exact field frame before performance warming can run',()=>{
  const entries=['icon','nam'].map((model,i)=>entry(model,i)),plan=matrixProofPlan(entries,NOW);
  assert.equal(plan.rows.length,2);assert.equal(plan.required.size,12);
  const icon=plan.rows[0];assert.equal(icon.lead,9);assert.equal(icon.cursor,Date.parse('2026-08-31T21:30:00Z'));
  assert.deepEqual(icon.paths.temp,[
    `/data/_catalog/${entries[0].catalogId}/icon/runs/${INIT}/temp/009.png`,
    `/data/_catalog/${entries[0].catalogId}/icon/runs/${INIT}/temp/010.png`,
  ]);
  assert.equal(responseCaptureNeeded(plan.required,new Map(),new Set(),icon.paths.temp[0]),true,'an early warm response must already be captured');
  assert.throws(()=>matrixProofPlan(entries,NOW+41*3600000),/stale\/future model selection/);
});
test('browser byte proof ignores stale responses, captures once, and narrowly recovers a discarded CDP body',async()=>{
  const path='/data/_catalog/current/temp/001.png',required=new Set([path]),observed=new Map(),capturing=new Set();
  assert.equal(responseCaptureNeeded(required,observed,capturing,'/data/_catalog/stale/temp/001.png'),false);
  assert.equal(responseCaptureNeeded(required,observed,capturing,path),true);capturing.add(path);assert.equal(responseCaptureNeeded(required,observed,capturing,path),false);
  let fallbacks=0;const discarded={body:async()=>{throw Error('response.body: Protocol error (Network.getResponseBody): No data found for resource with given identifier');}};
  assert.equal(discardedResponseBody(await discarded.body().catch(e=>e)),true);
  assert.deepEqual(await responseBodyOrFallback(discarded,async()=>{fallbacks++;return Buffer.from('exact');}),Buffer.from('exact'));assert.equal(fallbacks,1);
  const other={body:async()=>{throw Error('HTTP body truncated');}};await assert.rejects(()=>responseBodyOrFallback(other,async()=>{fallbacks++;return Buffer.from('wrong');}),/truncated/);assert.equal(fallbacks,1);
  const bytes=Buffer.from('exact'),expected={catalogId:'current',bytes:bytes.length,sha256:digest(bytes)},headers={get:name=>name==='x-weatherx-catalog'?'current':null};
  const fetched={url:'https://staging.weatherx.org'+path,status:200,headers};assert.deepEqual(validateFetchedObject(path,expected,fetched,bytes),bytes);
  for(const mutate of [r=>r.url='https://weatherx.org'+path,r=>r.url+='?redirected=1',r=>r.status=206,r=>r.headers={get:()=> 'stale'}]){
    const bad={...fetched};mutate(bad);assert.throws(()=>validateFetchedObject(path,expected,bad,bytes));
  }
  assert.throws(()=>validateFetchedObject(path,{...expected,bytes:bytes.length+1},fetched,bytes));assert.throws(()=>validateFetchedObject(path,{...expected,sha256:'0'.repeat(64)},fetched,bytes));
  capturing.clear();observed.set(path,DIGEST);assert.equal(responseCaptureNeeded(required,observed,capturing,path),false);
});
test('only production preflight adds a standalone weather-feed probe',()=>{
  assert.equal(standaloneWeatherFeedVerificationRequired('staging','preflight'),false);
  assert.equal(standaloneWeatherFeedVerificationRequired('production','preflight'),true);
  assert.equal(standaloneWeatherFeedVerificationRequired('staging','candidate'),false);
  assert.equal(standaloneWeatherFeedVerificationRequired('production','candidate'),false);
  assert.equal(standaloneWeatherFeedVerificationRequired('staging','rollback'),false);
  assert.equal(standaloneWeatherFeedVerificationRequired('production','rollback'),false);
  assert.throws(()=>standaloneWeatherFeedVerificationRequired('preview','preflight'));
  assert.throws(()=>standaloneWeatherFeedVerificationRequired('staging','unknown'));
});
test('browser receipt proves each selected model plus the exact latest-selection race',()=>{
  const body=selection(['icon','nam']),bundle=validateSelection(body,digest(body),NOW),selected=e=>({model:e.model,init:e.init,base:e.manifestPath.slice(0,-'manifest.json'.length)});
  const model=e=>({model:e.model,catalogId:e.catalogId,init:e.init,selected:selected(e),layers:['temp','wind','mslp'].map(field=>({field,changedRatio:.02,point:{kind:'independent-global',source:'ECMWF IFS 0.25°',mapModelFusionEligible:false}})),domain:{}});
  const receipt={schemaVersion:1,origin:'https://staging.weatherx.org',sourceSha:SHA,releaseId:`git-${SHA.slice(0,12)}-run-123`,selectionSha256:digest(body),qualifiedAt:new Date(NOW).toISOString(),models:[...bundle.entries.map(model),{rapidModelSequence:['icon','nam'],finalModel:'nam'}],verifiedObjectCount:12};
  const bytes=Buffer.from(JSON.stringify(receipt));validateBrowserReceipt(bytes,bundle,{sourceSha:SHA,releaseId:receipt.releaseId,selectionSha256:digest(body)},NOW);
  for(const mutate of [r=>r.models.pop(),r=>r.models.at(-1).finalModel='icon',r=>r.verifiedObjectCount=11]){const bad=structuredClone(receipt);mutate(bad);assert.throws(()=>validateBrowserReceipt(Buffer.from(JSON.stringify(bad)),bundle,{sourceSha:SHA,releaseId:receipt.releaseId,selectionSha256:digest(body)},NOW));}
});
test('release-roster core receipt binds two independent model proofs and never reads selection policy',()=>{
  const releaseRoster=MODELS.map((model,index)=>({model,status:index===0?'fresh':'absent',init:index===0?INIT:null,rosterSelectable:index===0,
    catalogStatus:'absent',catalogId:null,catalogInit:null,expectedSelectable:index===0,visible:index===0,enabled:index===0}));
  const row=(model,catalogId)=>({model,status:'ready',init:'2026-08-31T12:00:00Z',base:`/data/_catalog/${catalogId}/${model}/runs/${INIT}/`,catalogId,
    field:model==='hrrr'?'temp':'wind',deck:model==='hrrr'?'temp-raster':'wind-field',paint:{receiptSequence:20,receiptGeneration:7,drawSequence:21,renderedGeneration:7,camera:'[-120,-80,50,20,4,0,0,1440,900]'},
    hidden:{drawSequence:25,renderedGeneration:8,camera:'[-120,-80,50,20,4,0,0,1440,900]'},changedRatio:.12,finitePointValue:12.5,pointRunId:INIT,
    pointQuality:'complete',windAdmitted:model!=='hrrr',domain:{inside:true,outside:model==='hrrr'?true:null}});
  const receipt={schemaVersion:1,kind:'weatherx-staging-core-browser-receipt',origin:'https://staging.weatherx.org',sourceSha:SHA,
    releaseId:`git-${SHA.slice(0,12)}-run-123`,qualifiedAt:new Date(NOW).toISOString(),pointReleaseId:'cycle-123',releaseRoster,
    models:[row('aifs','catalog-aifs'),row('hrrr','catalog-hrrr')],rapidModelSequence:['aifs','hrrr'],finalModel:'hrrr',selectionRequests:[],errors:[]};
  const bytes=Buffer.from(JSON.stringify(receipt));assert.deepEqual(validateCoreBrowserReceipt(bytes,{sourceSha:SHA,releaseId:receipt.releaseId},NOW),receipt);
  const sameGenerationEarlier=structuredClone(receipt);sameGenerationEarlier.models[0].paint.drawSequence=18;
  assert.deepEqual(validateCoreBrowserReceipt(Buffer.from(JSON.stringify(sameGenerationEarlier)),{sourceSha:SHA,releaseId:receipt.releaseId},NOW),sameGenerationEarlier);
  const newerGenerationBeforeReceipt=structuredClone(receipt);Object.assign(newerGenerationBeforeReceipt.models[0].paint,{drawSequence:18,renderedGeneration:8});
  assert.throws(()=>validateCoreBrowserReceipt(Buffer.from(JSON.stringify(newerGenerationBeforeReceipt)),{sourceSha:SHA,releaseId:receipt.releaseId},NOW));
  const hourly=structuredClone(receipt),hrrr=hourly.models.find(model=>model.model==='hrrr');
  Object.assign(hrrr,{init:'2026-08-31T19:00:00Z',base:'/data/_catalog/catalog-hrrr/hrrr/runs/2026083119/',pointRunId:'2026083119'});
  assert.deepEqual(validateCoreBrowserReceipt(Buffer.from(JSON.stringify(hourly)),{sourceSha:SHA,releaseId:receipt.releaseId},NOW),hourly);
  for(const mutate of [r=>r.selectionRequests.push('/assets/staging-model-selection.json'),r=>r.models[1].field='wind',r=>r.models[1].windAdmitted=true,
    r=>r.models[0].pointRunId='2026083118',r=>r.models[0].base='/data/aifs/runs/2026083112/',r=>r.releaseRoster[0].visible=false,r=>r.releaseRoster[0].rosterSelectable=false,
    r=>r.models[0].hidden.camera='[-121,-80,50,20,4,0,0,1440,900]',r=>r.models.pop(),r=>r.errors.push({model:'hrrr',error:'unavailable'}),r=>r.finalModel='aifs']){
    const bad=structuredClone(receipt);mutate(bad);assert.throws(()=>validateCoreBrowserReceipt(Buffer.from(JSON.stringify(bad)),{sourceSha:SHA,releaseId:receipt.releaseId},NOW));
  }
});
test('core browser inventory proof keeps every regional admission independent',()=>{
  const models=Object.fromEntries(MODELS.map(model=>[model,{status:'absent'}]));
  models.icon={status:'fresh',init:INIT,initTime:'2026-08-31T12:00:00Z',path:`runs/${INIT}/`};
  models['nam-hi']={status:'carried',init:'2026083100',initTime:'2026-08-31T00:00:00Z',path:'runs/2026083100/'};
  const roster={schemaVersion:1,kind:'weatherx-release-model-roster',createdAt:'2026-08-31T19:00:00Z',maxAgeHours:24,cycleHours:6,horizonHours:48,leadCount:49,fusionEligible:false,models};
  const proof=releaseRosterProof(roster,NOW);
  assert.deepEqual(proof.map(row=>[row.model,row.expectedSelectable]),MODELS.map(model=>[model,model==='icon'||model==='nam-hi']));
  models.nam={status:'fresh',init:'2026082912',initTime:'2026-08-29T12:00:00Z',path:'runs/2026082912/'};
  assert.equal(releaseRosterProof(roster,NOW).find(row=>row.model==='nam').expectedSelectable,false);
  assert.throws(()=>releaseRosterProof({...roster,horizonHours:72},NOW));
  assert.throws(()=>releaseRosterProof({...roster,models:{...models,icon:{...models.icon,path:'runs/other/'}}},NOW));
  const index=validateCoreIndex({schemaVersion:1,model:'hrrr',runs:[{init_time:'2026-08-31T12:00:00Z',path:`runs/${INIT}/`}]},'hrrr','catalog-hrrr');
  assert.equal(index.manifestPath,`/data/_catalog/catalog-hrrr/hrrr/runs/${INIT}/manifest.json`);
  assert.equal(coreCycle('hrrr','2026-09-05T19:00:00Z'),'2026090519');
  assert.equal(validateCoreIndex({schemaVersion:1,model:'hrrr',runs:[{init_time:'2026-09-05T19:00:00Z',path:'runs/2026090519/'}]},'hrrr','catalog-hourly').cycle,'2026090519');
  assert.throws(()=>coreCycle('aifs','2026-09-05T19:00:00Z'));
  for(const invalid of ['2026-09-05T24:00:00Z','2026-09-31T19:00:00Z','2026-09-05T19:30:00Z'])assert.throws(()=>coreCycle('hrrr',invalid));
  assert.throws(()=>validateCoreIndex({schemaVersion:1,model:'hrrr',runs:[]},'hrrr','catalog-hrrr'));
});
test('release-roster core admission accepts a newer exact catalog without trusting malformed metadata',async()=>{
  const init='2026083112',iso='2026-08-31T12:00:00Z',catalogId='catalog-current';
  const manifest=model=>({schemaVersion:1,model,init_time:iso,grid:GRIDS[model],variables:variables(model),windReference:'earth-relative',
    frames:Array.from({length:49},(_,i)=>({i,valid_time:new Date(Date.parse(iso)+i*3600000).toISOString().replace('.000','')})),attribution:'Public model source'});
  const requestFor=(model,indexStatus=200,body=manifest(model),headers={})=>async url=>{
    if(url===`https://staging.weatherx.org/data/${model}/index.json`)return new Response(indexStatus===200?JSON.stringify({schemaVersion:1,model,runs:[{init_time:iso,path:`runs/${init}/`}]}):'',{
      status:indexStatus,headers:indexStatus===200?{'X-WeatherX-Catalog':catalogId,...headers}:headers});
    if(url===`https://staging.weatherx.org/data/_catalog/${catalogId}/${model}/runs/${init}/manifest.json`)return new Response(JSON.stringify(body),{status:200,headers:{'X-WeatherX-Catalog':catalogId,...headers}});
    throw Error(`unexpected ${url}`);
  };
  assert.deepEqual(await catalogAdmissionProof('arome-antilles',false,NOW,requestFor('arome-antilles')),{
    catalogStatus:'valid',catalogId,catalogInit:iso,expectedSelectable:true,
  });
  assert.deepEqual(await catalogAdmissionProof('icon',true,NOW,requestFor('icon',404)),{
    catalogStatus:'absent',catalogId:null,catalogInit:null,expectedSelectable:true,
  });
  assert.deepEqual(await catalogAdmissionProof('icon',true,NOW,requestFor('icon',503)),{
    catalogStatus:'transport',catalogId:null,catalogInit:null,expectedSelectable:true,
  });
  const malformed=manifest('icon');malformed.grid={...malformed.grid,width:1};
  assert.deepEqual(await catalogAdmissionProof('icon',true,NOW,requestFor('icon',200,malformed)),{
    catalogStatus:'refused',catalogId:null,catalogInit:null,expectedSelectable:false,
  });
  assert.deepEqual(await catalogAdmissionProof('icon',true,NOW,requestFor('icon',200,manifest('icon'),{'X-WeatherX-Release':'wrong'})),{
    catalogStatus:'refused',catalogId:null,catalogInit:null,expectedSelectable:false,
  });
  for(const error of [Error('body stream rejected'),new DOMException('body aborted','AbortError')]){
    const request=async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{"schemaVersion":1,'));controller.error(error);}}),
      {status:200,headers:{'X-WeatherX-Catalog':catalogId}});
    assert.deepEqual(await catalogAdmissionProof('icon',true,NOW,request),{
      catalogStatus:'refused',catalogId:null,catalogInit:null,expectedSelectable:false,
    });
  }
});
test('core surface proof rejects stale model props and binds a completed current draw to a stable camera',()=>{
  const base='/data/_catalog/catalog-hrrr/hrrr/runs/2026083112/',init='2026-08-31T12:00:00Z',cursorMs=Date.parse(init),image={},image2={};
  const context={intentKey:'temp',intentGeneration:7,model:'hrrr',run:init,base,cursor:cursorMs,swap:'idle',overlayGeneration:11};
  const events=[
    {sequence:21,stage:'deck-after',data:{...context,renderedGeneration:11}},
    {sequence:22,stage:'receipt-flush',data:{...context,renderedGeneration:11,accepted:true}},
    {sequence:23,stage:'layer-receipt',data:{...context,path:'deck',painted:'temp',receiptToken:3}},
  ];
  const layer={id:'temp-raster',isLoaded:true,props:{visible:true,opacity:.95,image,image2},state:{props:{image,image2},imageTexture:{},imageTexture2:{}},getSubLayers:()=>[{state:{model:{}}}]};
  const bounds={getWest:()=>-120,getEast:()=>-80,getNorth:()=>50,getSouth:()=>20};
  const state={manifest:{model:'hrrr',init_time:init,base,grid:{width:2,height:2}},cursorMs,layers:{temp:{visible:true}}};
  globalThis.document={body:{dataset:{} }};
  globalThis.window={__atmos:{store:{getState:()=>state},map:{isMoving:()=>false,getBounds:()=>bounds,getZoom:()=>4,getBearing:()=>0,getPitch:()=>0,getContainer:()=>({clientWidth:1440,clientHeight:900})},
    deckRenderedLayers:()=>[layer],deckSnapshot:()=>[{id:'temp-raster',opacity:layer.props.opacity}],temperatureHandoffDiagnostics:()=>({selectedPrimary:'temp',previewMounted:false}),
    renderCausalDiagnostics:()=>({enabled:true,errors:0,events})}};
  const expected={afterSequence:20,manifest:{model:'hrrr',init,base},cursorMs,field:'temp',deck:'temp-raster',camera:'[-120,-80,50,20,4,0,0,1440,900]'};
  assert.ok(deckSurfaceProof(expected));
  const mutate=(fn)=>{const copy=structuredClone(events);fn(copy);window.__atmos.renderCausalDiagnostics=()=>({enabled:true,errors:0,events:copy});assert.equal(deckSurfaceProof(expected),false);};
  mutate(copy=>{for(const event of copy)event.data.model='ecmwf';});
  mutate(copy=>{copy.splice(1,1);});
  mutate(copy=>{copy[0].data.renderedGeneration=10;});
  mutate(copy=>{copy.push({sequence:24,stage:'sync-request',data:{...context,overlayGeneration:12}});});
  window.__atmos.renderCausalDiagnostics=()=>({enabled:true,errors:0,events});
  assert.equal(deckSurfaceProof({...expected,camera:'[-121,-80,50,20,4,0,0,1440,900]'}),false);
  layer.state.props.image={};assert.equal(deckSurfaceProof(expected),false);
  layer.state.props.image=image;events.push({sequence:24,stage:'deck-after',data:{...context,overlayGeneration:12,renderedGeneration:12}});
  assert.ok(deckSurfaceProof(expected),'a newer completed generation with the same identity remains valid');
  events.push({sequence:25,stage:'sync-request',data:{...context,overlayGeneration:13}});
  assert.equal(deckSurfaceProof(expected),false,'a newly scheduled generation without its completed draw is not valid');events.pop();
  state.layers.temp.opacity=0;events.push({sequence:25,stage:'deck-after',data:{...context,overlayGeneration:13,renderedGeneration:13}});layer.props.opacity=0;
  assert.ok(hiddenDeckSurfaceProof({...expected,afterSequence:24}));
  events.at(-1).data.model='ecmwf';assert.equal(hiddenDeckSurfaceProof({...expected,afterSequence:23}),false);
  delete globalThis.window;delete globalThis.document;
});
test('core browser uses causal generations and a fixed camera instead of timing scheduled layer props',()=>{
  const source=readFileSync(new URL('../tools/ui-staging-core-browser.mjs',import.meta.url),'utf8');
  assert.match(source,/devprobes=1&rendercausal=1/);assert.match(source,/const \{expected\}=await exactDeckPaint/);
  assert.match(source,/page\.waitForFunction\(deckSurfaceProof/);
  assert.match(source,/stableScreenshot\(page,deckSurfaceProof,expected,clip,'ON'\)/);assert.match(source,/stableScreenshot\(page,hiddenDeckSurfaceProof,hiddenExpected,clip,'OFF'\)/);
  assert.match(source,/api\.deckRenderedLayers\?\.\(\)/);assert.doesNotMatch(source,/map\.__deck/);
  assert.match(source,/map\.on\('movestart',hold\);map\.on\('move',hold\)/);assert.doesNotMatch(source,/waitForTimeout\(250\)/);
});
test('core browser retains the failing script and stack without relaxing the zero-error gate',()=>{
  const error=new TypeError("Cannot read properties of undefined (reading 'then')");
  error.stack="TypeError: Cannot read properties of undefined (reading 'then')\n    at switchModel (https://staging.weatherx.org/assets/map-abc.js:3:417)";
  assert.equal(browserErrorDetail(error),error.stack);
  assert.equal(browserErrorDetail('plain failure'),'plain failure');
  const source=readFileSync(new URL('../tools/ui-staging-core-browser.mjs',import.meta.url),'utf8');
  assert.match(source,/pageErrors\.push\(browserErrorDetail\(error\)\)/);
  assert.match(source,/assert\.deepEqual\(pageErrors,\[\],'browser emitted rapid-switch errors'\)/);
});
