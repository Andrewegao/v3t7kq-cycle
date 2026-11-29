import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REBIND, validateArchiveContext, validateArchiveRun, validateArchiveMetadata,
  validateOriginalApproval, validateOriginalTransaction, verifyRebindOrigins,
} from '../tools/ui-rebind-archive.mjs';

const repo = 'Andrewegao/v3t7kq-cycle';
const repoId = 1301196656;
const env = {
  GITHUB_ACTIONS:'true', GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REPOSITORY:repo, GITHUB_REF:'refs/heads/main',
  GITHUB_REF_PROTECTED:'true', GITHUB_WORKFLOW_REF:repo+'/.github/workflows/ui-rebind-current.yml@refs/heads/main',
  GITHUB_JOB:'rebind', GITHUB_SHA:'1'.repeat(40), GITHUB_TOKEN:'present', UI_CANDIDATE_KEY:'present', RUNNER_TEMP:'/example',
};
test('the archive is isolated to protected manual preparation with no Pages write token', () => {
  validateArchiveContext(env);
  for (const change of [{GITHUB_ACTIONS:'false'},{GITHUB_REF_PROTECTED:'false'},{GITHUB_EVENT_NAME:'pull_request'},
    {GITHUB_REF:'refs/heads/review'},{GITHUB_JOB:'promote'},{GITHUB_WORKFLOW_REF:'other'},{CLOUDFLARE_API_TOKEN:'present'}])
    assert.throws(()=>validateArchiveContext({...env,...change}));
});
const pRun = {id:Number(REBIND.productionRunId), repository:{id:repoId,full_name:repo},head_repository:{id:repoId},
  head_branch:'main',head_sha:REBIND.workflowSha,run_attempt:1,status:'completed',conclusion:'success',path:'.github/workflows/ui-release.yml',event:'workflow_run'};
const pJob = {id:136883252878,run_id:pRun.id,run_attempt:1,head_sha:REBIND.workflowSha,name:'promote',status:'completed',conclusion:'success'};
test('the authenticated production job belongs to the exact historical attempt on main', () => {
  validateArchiveRun('production',pRun,pJob);
  for(const change of [{head_repository:{id:3}},{run_attempt:2},{head_sha:env.GITHUB_SHA},{event:'workflow_dispatch'},{conclusion:'failure'}])
    assert.throws(()=>validateArchiveRun('production',{...pRun,...change},pJob));
  for(const change of [{run_id:2},{name:'resolve'},{conclusion:'skipped'},{id:42}])
    assert.throws(()=>validateArchiveRun('production',pRun,{...pJob,...change}));
});
const approvals=[{state:'approved',user:{id:68912443},environments:[{name:'ui-production'}]}];
const deployment={id:7964999749,repository_url:'https://api.github.com/repos/'+repo,environment:'ui-production',task:'deploy',ref:'main',sha:REBIND.workflowSha};
const status={environment:'ui-production',state:'success',log_url:'https://github.com/'+repo+'/actions/runs/44916506833/job/136883252878'};
test('approval and environment success explicitly bind the known previous protected job',()=>{
  validateOriginalApproval(approvals,deployment,[status]);
  assert.throws(()=>validateOriginalApproval([{...approvals[0],state:'rejected'}],deployment,[status]));
  assert.throws(()=>validateOriginalApproval([{...approvals[0],user:{id:2}}],deployment,[status]));
  assert.throws(()=>validateOriginalApproval(approvals,{...deployment,environment:'ui-staging'},[status]));
  assert.throws(()=>validateOriginalApproval(approvals,deployment,[{...status,log_url:status.log_url+'/other'}]));
});
const candidateArchive={id:14711742127,name:'ui-candidate-44914682406-1',size_in_bytes:57627436,
  digest:'sha256:f4d89e0551d95f9cf6cbb97329b622af4b022482f3b262af16b722978b530a39',expired:false,expires_at:'2027-02-19T14:35:03Z',
  workflow_run:{id:Number(REBIND.stagingRunId),head_sha:REBIND.workflowSha,head_branch:'main',repository_id:repoId,head_repository_id:repoId}};
test('candidate metadata binds exact ZIP digest, bytes, system ID, origin and retention',()=>{
  const check = a => validateArchiveMetadata('candidate',a,Date.parse('2026-11-28T12:00Z'));
  check(candidateArchive);
  for(const change of [{id:5},{size_in_bytes:5},{digest:'sha256:'+'0'.repeat(64)},{expired:true},
    {expires_at:'2026-11-28T11:59Z'},{workflow_run:{...candidateArchive.workflow_run,id:123}}])
    assert.throws(()=>check({...candidateArchive,...change}));
});
const old = '4b2cba05-3cc8-4d60-8ea9-90b0b3e3de78';
const txn = {schemaVersion:1,stage:'production',project:'atmos-platform',status:'healthy',sourceSha:REBIND.sourceSha,
  releaseId:REBIND.releaseId,artifactDigest:REBIND.artifactDigest,candidateDeploymentId:REBIND.previousDeploymentId,
  expectedPreviousDeploymentId:old,rollbackDeploymentId:old};
const guard = {schemaVersion:1,project:'atmos-platform',sourceSha:REBIND.sourceSha,releaseId:REBIND.releaseId,indexSha256:REBIND.indexSha256,
  previousDeploymentId:old,candidateDeploymentId:REBIND.previousDeploymentId};
test('both the prior guard and the production transaction must describe the approved release',()=>{
  const check = (t,g) => validateOriginalTransaction('production',t,Buffer.from(JSON.stringify(g)));
  check(txn,guard);
  for (const change of [{project:'weatherx-platform-staging'},{status:'armed'},{artifactDigest:'0'.repeat(64)},
    {expectedPreviousDeploymentId:REBIND.previousDeploymentId},{candidateDeploymentId:old}])assert.throws(()=>check({...txn,...change},guard));
  for (const change of [{indexSha256:'0'.repeat(64)},{releaseId:'stale'},{candidateDeploymentId:old}])assert.throws(()=>check(txn,{...guard,...change}));
});
test('a redirect, wrong document or oversized response cannot attest to public production identity',async()=>{
  let calls=0;
  const run=f=>verifyRebindOrigins((url,options)=>{calls++;assert.equal(url,'https://weatherx.org/');assert.equal(options.redirect,'error');return f();});
  await assert.rejects(run(()=>new Response(null,{status:302})),/unavailable/);
  await assert.rejects(run(()=>new Response('unrelated HTML')),/public bytes differ/);
  await assert.rejects(run(()=>new Response(new Uint8Array(1024*1024+1))),/exceeds byte limit/);
  assert.equal(calls,3);
});
