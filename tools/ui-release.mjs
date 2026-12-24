import {runReleaseLayerGuard} from './ui-release-layer-guard.mjs';
// Guarded orchestration only. This program never writes Workers, DNS, bindings, data or settings.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, constants, closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync, mkdirSync, readdirSync, statSync, lstatSync, chmodSync, existsSync, unlinkSync } from 'node:fs';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {installCompressionOverlay,selectCompressionAssets,validateCompressionFiles} from './ui-static-compression.mjs';
import {verifyStaticCompression} from './ui-static-compression-wire.mjs';
import {staticCompressionProfile} from './ui-staging-models.mjs';
import {verifyProductionGround} from './ui-production-ground.mjs';
import {accountQualificationRequired,runAccountQualification,readAccountProof,accountQualificationBinding,
  requireAccountQualificationBinding} from './ui-staging-account-proof.mjs';
import {PUBLIC_JOURNEY_PROOF_MAX_BYTES,runPublicReleaseJourneys,readPublicJourneyProof,
  validatePublicJourneyProofBytes,publicJourneyBinding,requirePublicJourneyBinding} from './ui-public-release-journeys.mjs';
import { controlShaFor, TC_CONTROL_SHA, REPOSITORY, MAX_BYTES, gate, hash, createCandidate, validateCandidate,
  readSiteTree, validateSiteFiles, seal, unseal, restore, eligibleRun } from './ui-candidate.mjs';
import { packBuild, unpackBuild, eligibleBuild } from './ui-build-transfer.mjs';
import { verifyAppTestReceipt, appTestEvidenceFromEnvironment, ciProfileFor } from './ui-app-test-receipt.mjs';
import {memberDisplayProfile,stagingLearnedOrigin,STAGING_ORIGIN_SECRET,STAGING_SWITCHES,STAGING_SWITCH_VARIABLES,stagingSwitchesOn,profileFor,validateProfile,selectionProfile,coreReleaseProfile,publicLocaleBetaProfile,publicCombinedProfile,publicCombinedLearnedProfile,accountServingProductionProfile,tcGuidanceProfile,canonical as profileCanonical,readSelection,readTcSelection,requireUiProductionProfile,requireStagingApproval,requireLearnedApproval,resolveWind100BuildPin,SELECTION_ASSET,TC_SELECTION_ASSET,browserEnvironment,validateBrowserReceipt,validateCoreBrowserReceipt,RELEASE_PROFILES} from './ui-staging-models.mjs';
import {LANE_B_CONTRACT,PRODUCTION_ACCOUNT_APPROVAL,areaLinksConnected,areaLinksDatabase,withoutAreaLinks,validateProductionPagesConfiguration} from './production-account-contract.mjs';
import {assertPublicLocaleBetaReady} from './ui-public-locale-beta.mjs';
import {assertPublicCombinedReady,PUBLIC_COMBINED_WIND100_RECEIPT} from './ui-public-combined.mjs';
import {PUBLIC_COMBINED_LEARNED_REQUEST,FUSION_LEARNED_ENVIRONMENT_NAMES,fusionLearnedBuildEnvironment,
  PUBLIC_PAGE_SWITCHES,publicPageBuildEnvironment} from './ui-public-combined-learned.mjs';
import {REQUIRED_DATA_PATH,requireStagingData} from './ui-required-data-preflight.mjs';
import {assertCombinedSource} from './ui-combined-source-guard.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTROL = resolve(ROOT, '../control');
const SOURCE = resolve(ROOT, '../atmos');
const STAGING_RELEASE_GUARD_SHA = '164a469189da2c8303c997d4020b3ae20da84cd7';
const ACCOUNT = 'a89f9a1af485021fbc60a68b163c7c6e';
const ORIGINS = { staging: 'https://staging.weatherx.org', production: 'https://weatherx.org' };
const PROJECTS = { staging: 'weatherx-platform-staging', production: 'atmos-platform' };
const SAFE_CATALOG_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const DEPLOYMENT_ID = /^[a-f0-9-]{36}$/;
const GUARD_SUCCESS_RECEIPT_MAX_BYTES = 4096;
const CORE_CATALOG_MODELS = ['ecmwf','gfs'];
export const POLICY_FILES = ['.github/workflows/ui-staging.yml', '.github/workflows/ui-staging-tc.yml', '.github/workflows/ui-release.yml',
  'tools/ui-candidate.mjs', 'tools/ui-build-transfer.mjs', 'tools/ui-app-test-receipt.mjs', 'tools/ui-release.mjs', 'tools/ui-verify.sh', 'tools/ui-npx.sh',
  'tools/ui-release-profile-preflight.mjs','tools/ui-public-locale-beta.mjs','tools/ui-public-combined.mjs','tools/ui-public-combined-learned.mjs',
  'tools/ui-combined-source-guard.mjs','tools/ui-weather-feed-baseline.mjs',
  'tools/ui-release-layer-guard.mjs','tools/ui-layer-diagnostics.mjs','tools/ui-layer-diagnostics-browser.txt','tools/ui-layer-paint-proof.mjs',
  'tools/production-account-contract.mjs','tools/production-account-trust-policy.mjs','tools/production-account-release.mjs','tools/production-account-execution.mjs',
  'tools/ui-staging-models.mjs','tools/ui-staging-model-browser.mjs','tools/ui-staging-core-browser.mjs','tools/ui-staging-tc-proof.mjs','tools/ui-staging-preflight.mjs',
  'tools/ui-staging-account-proof.mjs','tools/ui-public-release-journeys.mjs','tools/ui-required-data-preflight.mjs',
  'tools/ui-static-compression.mjs','tools/ui-static-compression-wire.mjs',
  'tools/ui-production-ground.mjs','docs/production-ground-review-20260907.md','docs/ui-public-locale-beta.md','docs/ui-public-combined.md'];
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', ...options });
// A browser harness prints raw page errors, and a page error can name the learned staging tables Worker, whose host
// carries a private account label. staging-member-display-v1 runs its harnesses through this: every workers.dev host in
// their output is printed as ':redacted.workers.dev', and a failure is a fixed message naming only the script.
const WORKERS_DEV_HOSTS=/(?:[a-z0-9-]+(?:\.|%2e))+workers(?:\.|%2e)dev\b/gi;
export function redactStagingHosts(text){return String(text).replace(WORKERS_DEV_HOSTS,':redacted.workers.dev');}
// The same redaction for the two other places this profile's page text can reach a public log or artifact. The core
// browser receipt (uploaded when the qualify job fails): the harness redacts every string of it before writing it.
// The account harness, which runs on the same page with its output inherited: its output and its failure diagnostic
// go through runRedacted and redactStagingHosts. Every other profile gets {}, so its calls are exactly as before.
export function coreReceiptRedaction(profile){return memberDisplayProfile(profile)?{UI_REDACT_STAGING_HOSTS:'1'}:{};}
export function accountHarnessRedaction(profile){
  return memberDisplayProfile(profile)?{execute:runRedacted,logger:value=>console.error(redactStagingHosts(value))}:{};
}
// One printable line of page or error text for a log, an annotation or the step summary: no line break, no markup, no
// staging tables host.
export function oneLogLine(text){return redactStagingHosts(text).replace(/[^\x20-\x7e]+/g,' ').replace(/[`<>|%#]/g,' ').slice(0,300);}
// The core browser check may repeat itself once after a staging catalog swap (tools/ui-staging-core-browser.mjs) and then
// keeps the first receipt. Called after the check passed, so a kept first receipt means the second check is the one that
// passed: a warning on the run page and a section in the step summary say so.
export function reportRepeatedCoreCheck(runnerTemp,summaryPath,log=console.log){
  const path=resolve(runnerTemp,'ui-model-browser.first.json');if(!existsSync(path))return false;
  const errors=JSON.parse(readFileSync(path,'utf8')).errors.map(row=>oneLogLine(`${row.model}: ${row.error}`));
  log(`::warning title=Staging core check passed on the second attempt::The first check failed during a staging catalog swap. ${errors.join('; ')}`);
  if(summaryPath)appendFileSync(summaryPath,['## Staging core check passed on the second attempt','',
    'The first check failed during a staging catalog swap. Its errors:','',...errors.map(line=>`- \`${line}\``),'',
    'The step log has both sets of catalog ids. The first receipt is `ui-model-browser.first.json` in the `ui-staging-incidents` artifact.',''].join('\n'));
  return true;
}
export function runRedacted(command,args,options={},{spawn=spawnSync,stdout=process.stdout,stderr=process.stderr}={}){
  const result=spawn(command,args,{...options,encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:256*1024*1024});
  if(result.stdout)stdout.write(redactStagingHosts(result.stdout));
  if(result.stderr)stderr.write(redactStagingHosts(result.stderr));
  if(result.error||result.status!==0)throw new Error(`${basename(String(args[0]??command))} failed (output redacted)`);
}
const git = (args, cwd = ROOT) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
export const pipelineDigest = (profile=profileFor(),root=ROOT) => hash(POLICY_FILES.map(p => `${p}\0${hash(readFileSync(resolve(root,p)))}`)
  .concat([`profile\0${hash(Buffer.from(profileCanonical(validateProfile(profile))))}`])
  .concat(selectionProfile(profile)?[`staging-selections/${profile.modelSelectionSha256}.json\0${hash(readSelection(root,profile,null).bytes)}`]:[])
  .concat(tcGuidanceProfile(profile)?[`staging-tc-selections/${profile.tcSelectionSha256}/selection.json\0${hash(readTcSelection(root,profile,null).bytes)}`]:[]).join('\n'));
const stateFile = () => resolve(process.env.RUNNER_TEMP, 'ui-candidate.json');
function save(file, value) { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); }
export function transactionReceiptPath(runnerTemp,stage){
  assert.ok(Object.hasOwn(PROJECTS,stage),'unknown UI target');
  assert.equal(resolve(runnerTemp),runnerTemp,'transaction receipt runner temp must be absolute');
  return resolve(runnerTemp,'ui-deploy-transactions',`${stage}.json`);
}
export function guardSuccessReceiptPath(runnerTemp,stage){
  assert.ok(Object.hasOwn(PROJECTS,stage),'unknown UI target');
  assert.equal(resolve(runnerTemp),runnerTemp,'guard success receipt runner temp must be absolute');
  return resolve(runnerTemp,'ui-deploy-transactions',`${stage}-guard-success.json`);
}
export function validateGuardSuccessReceiptBytes(bytes,{stage,previousDeploymentId,sourceSha,releaseId,indexSha256}){
  assert.ok(Object.hasOwn(PROJECTS,stage),'unknown UI target');
  assert.ok(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=GUARD_SUCCESS_RECEIPT_MAX_BYTES,
    'guard success receipt exceeds its byte bound');
  let receipt;
  try{receipt=JSON.parse(bytes);}catch{throw new Error('guard success receipt is not JSON');}
  assert.ok(receipt&&typeof receipt==='object'&&!Array.isArray(receipt),'guard success receipt must be an object');
  assert.deepEqual(Object.keys(receipt).sort(),['schemaVersion','project','previousDeploymentId','candidateDeploymentId',
    'sourceSha','releaseId','indexSha256'].sort(),'guard success receipt fields changed');
  assert.equal(receipt.schemaVersion,1);assert.equal(receipt.project,PROJECTS[stage]);
  assert.match(receipt.previousDeploymentId??'',DEPLOYMENT_ID,'guard previous deployment ID is invalid');
  assert.equal(receipt.previousDeploymentId,previousDeploymentId,'guard rollback deployment differs from armed transaction');
  assert.match(receipt.candidateDeploymentId??'',DEPLOYMENT_ID,'guard candidate deployment ID is invalid');
  assert.notEqual(receipt.candidateDeploymentId,receipt.previousDeploymentId,'guard candidate deployment did not change');
  assert.equal(receipt.sourceSha,sourceSha,'guard source differs from candidate');
  assert.equal(receipt.releaseId,releaseId,'guard release differs from candidate');
  assert.equal(receipt.indexSha256,indexSha256,'guard index differs from candidate');
  return receipt;
}
export function readGuardSuccessReceipt(path,context){
  assert.equal(resolve(path),path,'guard success receipt path must be absolute');
  let descriptor;
  try{
    descriptor=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    const before=fstatSync(descriptor,{bigint:true});
    assert.ok(before.isFile()&&before.nlink===1n&&(before.mode&0o777n)===0o600n
      &&before.size>0n&&before.size<=BigInt(GUARD_SUCCESS_RECEIPT_MAX_BYTES),
      'guard success receipt must be one bounded regular file');
    const allocation=Buffer.alloc(GUARD_SUCCESS_RECEIPT_MAX_BYTES+1);let length=0;
    while(length<allocation.length){const count=readSync(descriptor,allocation,length,allocation.length-length,length);if(count===0)break;length+=count;}
    assert.ok(length<=GUARD_SUCCESS_RECEIPT_MAX_BYTES,'guard success receipt grew beyond its byte bound');
    const after=fstatSync(descriptor,{bigint:true});
    assert.ok(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size
      &&before.mtimeNs===after.mtimeNs&&before.ctimeNs===after.ctimeNs,'guard success receipt changed while it was read');
    assert.equal(BigInt(length),before.size,'guard success receipt byte count changed');
    return validateGuardSuccessReceiptBytes(Buffer.from(allocation.subarray(0,length)),context);
  }finally{if(descriptor!==undefined)closeSync(descriptor);}
}
export function guardTransactionArguments(profile,previousDeploymentId,successReceiptPath){
  validateProfile(profile);
  if(!publicCombinedProfile(profile)){
    assert.equal(previousDeploymentId,undefined,'legacy UI profiles cannot use the new predecessor protocol');
    assert.equal(successReceiptPath,undefined,'legacy UI profiles cannot use the new success receipt protocol');
    return [];
  }
  assert.match(previousDeploymentId??'',DEPLOYMENT_ID,'combined UI predecessor deployment ID is invalid');
  assert.equal(resolve(successReceiptPath??''),successReceiptPath,'combined UI success receipt path must be absolute');
  return ['--expected-previous-id',previousDeploymentId,'--success-receipt',successReceiptPath];
}
export function armedTransactionReceipt(stage,c,previousDeploymentId,now=new Date()){
  assert.ok(Object.hasOwn(PROJECTS,stage),'unknown UI target');validateCandidate(c);
  assert.match(previousDeploymentId??'',DEPLOYMENT_ID,'rollback deployment ID is invalid');
  assert.ok(now instanceof Date&&Number.isFinite(now.getTime()),'transaction capture time is invalid');
  return {schemaVersion:1,stage,project:PROJECTS[stage],status:'armed',sourceSha:c.sourceSha,
    releaseId:validateCandidate(c).releaseId,artifactDigest:c.artifactDigest,
    expectedPreviousDeploymentId:previousDeploymentId,rollbackDeploymentId:previousDeploymentId,
    candidateDeploymentId:null,capturedAt:now.toISOString()};
}
export function completedTransactionReceipt(receipt,candidateDeploymentId,now=new Date()){
  assert.equal(receipt?.schemaVersion,1);assert.equal(receipt?.status,'armed');
  assert.match(receipt?.rollbackDeploymentId??'',DEPLOYMENT_ID,'rollback deployment ID is invalid');
  assert.equal(receipt.expectedPreviousDeploymentId,receipt.rollbackDeploymentId,
    'expected previous deployment differs from rollback target');
  assert.match(candidateDeploymentId??'',DEPLOYMENT_ID,'candidate deployment ID is invalid');
  assert.notEqual(candidateDeploymentId,receipt.rollbackDeploymentId,'candidate deployment did not change');
  assert.ok(now instanceof Date&&Number.isFinite(now.getTime()),'transaction completion time is invalid');
  return {...receipt,status:'healthy',candidateDeploymentId,completedAt:now.toISOString()};
}
function candidate() { const c = JSON.parse(readFileSync(stateFile())); validateCandidate(c); return c; }
export function controller(profile = profileFor(process.env.MODEL_SELECTION_SHA256)) {
  assert.equal(git(['rev-parse','HEAD']),process.env.GITHUB_SHA, 'release workflow checkout changed');
  git(['diff','--exit-code','HEAD']);
  assert.equal(git(['rev-parse','HEAD'], CONTROL), controlShaFor(profile), 'unqualified release controller');
  git(['diff','--exit-code','HEAD'], CONTROL);
}
export function requireReleaseProfileBinding(candidateProfile,selection=process.env.MODEL_SELECTION_SHA256){
  const requestedProfile=profileFor(selection);
  assert.deepEqual(validateProfile(candidateProfile),requestedProfile,
    'production candidate profile differs from requested release profile');
  return candidateProfile;
}
export { RELEASE_PROFILES };
export const releaseProfileName = profile => RELEASE_PROFILES.find(name => isDeepStrictEqual(profileFor(name), profile)) ?? null;
const RUN_NUMBER = /^[1-9][0-9]{0,19}$/;
// Manual dispatch keeps the unchanged manual gate. The only other admitted event is the owner-armed
// automatic promotion (decision C): exact armed profile, exact routed staging attempt, promote job.
export function releaseGate(env, now = Date.now()) {
  // The learned profile keeps its own approval in both publishing jobs, so no other profile's approval promotes it.
  const admit = (values) => {
    if (env.MODEL_SELECTION_SHA256 === PUBLIC_COMBINED_LEARNED_REQUEST) requireLearnedApproval(env.UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED);
    return gate(values, now);
  };
  if (env.GITHUB_EVENT_NAME !== 'workflow_run') return admit(env);
  assert.equal(env.GITHUB_JOB, 'promote', 'an automatic run may only promote');
  assert.equal(env.UI_AUTO_PROMOTE_ENABLED, 'true', 'automatic promotion is not armed');
  assert.ok(RELEASE_PROFILES.includes(env.UI_AUTO_PROMOTE_PROFILE), 'automatic promotion profile is not armed');
  assert.equal(env.MODEL_SELECTION_SHA256, env.UI_AUTO_PROMOTE_PROFILE, 'routed profile differs from the armed profile');
  assert.match(env.STAGING_RUN_ID ?? '', RUN_NUMBER); assert.match(env.STAGING_RUN_ATTEMPT ?? '', RUN_NUMBER);
  // Every activation, isolation, hold, freeze, repository and protected-ref check is the manual gate's own.
  return admit({ ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' });
}
// Routing only (no authority): the automatic run must name the attempt that just succeeded.
export function autoRouteRun(env, run, artifacts) {
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_run'); assert.equal(env.GITHUB_JOB, 'resolve');
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY); assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.UI_AUTO_PROMOTE_ENABLED, 'true', 'automatic promotion is not armed');
  assert.ok(RELEASE_PROFILES.includes(env.UI_AUTO_PROMOTE_PROFILE), 'automatic promotion profile is not armed');
  const id = env.STAGING_RUN_ID, attempt = env.STAGING_RUN_ATTEMPT;
  assert.match(id ?? '', RUN_NUMBER); assert.match(attempt ?? '', RUN_NUMBER);
  assert.equal(String(run.id), id); assert.equal(run.repository?.full_name, REPOSITORY);
  assert.equal(run.path, '.github/workflows/ui-staging.yml'); assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.head_branch, 'main');
  // Before status: a re-run already in progress is a superseded route to skip, not a failure.
  if (String(run.run_attempt) !== attempt) return { promote: false, reason: `staging run ${id} has a newer attempt ${run.run_attempt}` };
  assert.equal(run.status, 'completed'); assert.equal(run.conclusion, 'success');
  const source = /^Staging ([a-f0-9]{40})$/.exec(run.display_title ?? '');
  assert.ok(source, 'unattributed staging run');
  assert.ok(Array.isArray(artifacts) && artifacts.length <= 100);
  const one = name => { const m = artifacts.filter(a => a.name === name); assert.equal(m.length, 1, `one ${name} required`);
    assert.equal(m[0].expired, false); return m[0]; };
  one(`ui-candidate-${id}-${attempt}`);
  const summary = one(`ui-candidate-summary-${id}-${attempt}`);
  assert.ok(summary.size_in_bytes > 0 && summary.size_in_bytes <= 64 * 1024, 'routing summary size');
  return { promote: true, id, attempt, sourceSha: source[1], summaryArtifact: summary.name };
}
export function autoRouteSummary(route, bytes, armedProfile) {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 4096, 'routing summary size');
  const summary = JSON.parse(bytes);
  assert.equal(summary.sourceSha, route.sourceSha); assert.equal(summary.stagingRunId, route.id);
  assert.equal(summary.attempt, route.attempt); assert.match(summary.artifactDigest ?? '', /^[a-f0-9]{64}$/);
  assert.ok(summary.releaseProfile === null || RELEASE_PROFILES.includes(summary.releaseProfile), 'unknown routed profile');
  if (summary.releaseProfile !== armedProfile)
    return { promote: false, reason: `staging qualified ${summary.releaseProfile ?? 'a staging-only profile'}; armed profile is ${armedProfile}` };
  // Unauthenticated routing hints: promote re-derives and re-audits all of them from the sealed candidate.
  return { promote: true, staging_run_id: route.id, staging_run_attempt: route.attempt, atmos_sha: route.sourceSha,
    candidate_digest: summary.artifactDigest, release_profile: summary.releaseProfile };
}
async function resolveAuto() {
  const output = values => appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''));
  assert.ok(process.env.GITHUB_OUTPUT, 'job output path is required');
  const r = await gh(`actions/runs/${process.env.STAGING_RUN_ID}`), a = await gh(`actions/runs/${process.env.STAGING_RUN_ID}/artifacts?per_page=100`);
  assert.ok(a.total_count <= 100, 'too many artifacts');
  let result = autoRouteRun(process.env, r, a.artifacts);
  if (result.promote) {
    const out = resolve(process.env.RUNNER_TEMP, 'ui-route'); mkdirSync(out, { mode: 0o700 });
    run('gh', ['run', 'download', result.id, '--repo', REPOSITORY, '--name', result.summaryArtifact, '--dir', out], { env: { ...process.env, GH_TOKEN: process.env.GITHUB_TOKEN } });
    assert.deepEqual(readdirSync(out), ['summary.json']);
    const path = resolve(out, 'summary.json'), stat = lstatSync(path);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4096, 'routing summary is invalid');
    result = autoRouteSummary(result, readFileSync(path), process.env.UI_AUTO_PROMOTE_PROFILE);
  }
  if (!result.promote) { console.log(`Automatic promotion skipped: ${result.reason}`); output({ promote: 'false' }); return; }
  console.log(`Automatic promotion routed: staging run ${result.staging_run_id} attempt ${result.staging_run_attempt}, source ${result.atmos_sha}, profile ${result.release_profile}`);
  output(result);
}
async function get(url, token, limit = 2 * 1024 * 1024, {fetcher=fetch,timeoutMs=20000,observation} = {}) {
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Cache-Control': 'no-cache', ...(token ? { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } : {}) } });
  const status = response.status;
  if (observation) {
    observation.httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
    observation.failureCategory = status === 200 ? 'response-body' : 'http-status';
  }
  assert.equal(status, 200, `read failed (${status}): ${new URL(url).pathname}`);
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (observation && size > limit) observation.failureCategory = 'body-limit';
    assert.ok(size <= limit, 'response too large');
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks), headers: response.headers };
}
const json = async (url, token) => JSON.parse((await get(url, token)).bytes);
const gh = path => json(`https://api.github.com/repos/${REPOSITORY}/${path}`, process.env.GITHUB_TOKEN);
export function target(stage, env=process.env) {
  assert.ok(Object.hasOwn(ORIGINS, stage), 'unknown UI target');
  assert.equal(env.GITHUB_ACTIONS,'true'); assert.equal(env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(env.GITHUB_JOB,stage==='staging'?'qualify':'promote','wrong publishing job');
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.ok(env.CLOUDFLARE_API_TOKEN, 'dedicated UI Pages token is missing');
  assert.match(env.UI_PAGES_CONFIG_SHA256 ?? '', /^[a-f0-9]{64}$/, 'reviewed Pages configuration digest is missing');
  return { origin: ORIGINS[stage], project: PROJECTS[stage] };
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k,canonical(value[k])]));
  return value;
}
export function configurationDigest(project) {
  // Hash secret/config values without printing them. Volatile deployment pointers are excluded.
  return hash(JSON.stringify(canonical({ name: project.name, production_branch: project.production_branch,
    source: project.source ?? null, domains: project.domains, config: project.deployment_configs?.production })));
}
export const STAGING_ALLOWED_ENV_VARS = Object.freeze({ FORECAST_FALLBACK_ACCESS: 'non-commercial' });
export const STAGING_AI_AUTH_POLICY = 'staging-account-v1';
export const STAGING_AI_SERVICE = Object.freeze({
  service: 'weatherx-platform-edge-staging',
  environment: 'production',
  entrypoint: 'StagingAiAdmission',
});
const STAGING_AI_ENV_NAMES = Object.freeze(['AI_API_KEY', 'AI_AUTH_POLICY']);
export function stagingEnvVarAllowed(name, entry, context = 'production') {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
  // The account-backed relay is available only in the staging project's main context.
  // API snapshots redact the provider secret value: this proves type/shape, not key
  // validity or the approved user/global counters. Live policy probes remain required.
  if (name === 'AI_API_KEY') return context === 'production'
    && entry.type === 'secret_text'
    && Object.keys(entry).every(key => key === 'type' || key === 'value')
    && (!Object.hasOwn(entry, 'value') || typeof entry.value === 'string');
  if (name === 'AI_AUTH_POLICY') return context === 'production'
    && entry.type === 'plain_text' && entry.value === STAGING_AI_AUTH_POLICY
    && Object.keys(entry).every(key => key === 'type' || key === 'value');
  if (!Object.hasOwn(STAGING_ALLOWED_ENV_VARS, name)) return false;
  // A plain_text entry must carry exactly the approved value; a secret_text entry (set through
  // `wrangler pages secret put`) carries no value in the API payload and is accepted by name only.
  if (entry.type === 'plain_text') return entry.value === STAGING_ALLOWED_ENV_VARS[name] && Object.keys(entry).every(key => key === 'type' || key === 'value');
  if (entry.type === 'secret_text') return Object.keys(entry).every(key => key === 'type' || key === 'value');
  return false;
}
function stagingServiceBindingAllowed(name, entry, context) {
  if (context !== 'production' || name !== 'WX_AI_ADMISSION'
    || entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
  return entry.service === STAGING_AI_SERVICE.service
    && entry.environment === STAGING_AI_SERVICE.environment
    && entry.entrypoint === STAGING_AI_SERVICE.entrypoint
    && Object.keys(entry).length === 3
    && Object.keys(STAGING_AI_SERVICE).every(key => Object.hasOwn(entry, key));
}
export function validateStagingPagesBindings(project) {
  // Pages "production" means the main branch of THIS staging project, not WeatherX
  // production. Neither context may give the shell direct database/storage access,
  // with one exception: the main context may carry this site's complete area links
  // (AREA_LINKS), which are taken out first; everything else is judged without them.
  // The sole other capability below may validate a session and consume bounded AI quota.
  // Only the fallback and the explicitly reviewed account-backed AI profile are
  // allowed. A secret mislabeled plain_text must never become an exception.
  // Runtime-only API metadata is allowlisted; future nonempty resource maps fail closed.
  const runtimeFields = new Set(['compatibility_date', 'compatibility_flags', 'always_use_latest_compatibility_date',
    'usage_model', 'placement', 'limits', 'fail_open', 'build_image_major_version', 'wrangler_config_hash']);
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const configs = project.deployment_configs;
  assert.ok(record(configs) && record(configs.production), 'staging Pages production configuration is missing');
  for (const [context, observed] of Object.entries(configs)) {
    assert.ok(context === 'production' || context === 'preview', 'unreviewed staging Pages configuration context');
    if (context === 'preview' && observed == null) continue;
    assert.ok(record(observed), 'invalid staging Pages configuration');
    const config = context === 'production' ? withoutAreaLinks('staging', observed) : observed;
    for (const [field, value] of Object.entries(config)) {
      if (runtimeFields.has(field)) continue;
      if (field === 'env_vars' && record(value)) {
        for (const [name, entry] of Object.entries(value)) assert.ok(stagingEnvVarAllowed(name, entry, context), `staging Pages ${context}.env_vars.${name} bindings/resources must be empty unless explicitly approved by the staging environment policy`);
        continue;
      }
      if (field === 'services' && record(value)) {
        for (const [name, entry] of Object.entries(value)) assert.ok(stagingServiceBindingAllowed(name, entry, context),
          `staging Pages ${context}.services.${name} is not the approved staging AI admission binding; other bindings/resources must be empty`);
        continue;
      }
      assert.ok(value === null || value === undefined || (record(value) && Object.keys(value).length === 0),
        `staging Pages ${context}.${field} bindings/resources must be empty`);
    }
    const envVars = record(config.env_vars) ? config.env_vars : {};
    const services = record(config.services) ? config.services : {};
    const aiEnvCount = STAGING_AI_ENV_NAMES.filter(name => Object.hasOwn(envVars, name)).length;
    const aiServiceCount = Object.hasOwn(services, 'WX_AI_ADMISSION') ? 1 : 0;
    assert.ok((aiEnvCount === 0 && aiServiceCount === 0)
      || (context === 'production' && aiEnvCount === STAGING_AI_ENV_NAMES.length && aiServiceCount === 1),
    `staging Pages ${context} requires the complete staging account AI profile or none of it`);
  }
}
export function describeConfiguration(project) {
  const prod = project.deployment_configs?.production ?? {};
  const vars = Object.entries(prod.env_vars ?? {}).map(([name, entry]) => `${name}:${entry?.type ?? 'unknown'}`).sort();
  const names = map => Object.keys(map ?? {}).sort().join(',');
  return `production_branch=${project.production_branch}, domains=[${(project.domains ?? []).join(',')}], env_vars=[${vars.join(',')}], d1_databases=[${names(prod.d1_databases)}], services=[${names(prod.services)}], compatibility_date=${prod.compatibility_date}`;
}
export function validateProjectSnapshot(stage, p, expectedDigest) {
  assert.ok(Object.hasOwn(PROJECTS, stage), 'unknown UI target');
  const project = PROJECTS[stage];
  assert.equal(p.name, project); assert.equal(p.production_branch, 'main');
  assert.ok(p.source === null || p.source === undefined, 'Git-linked Pages projects cannot bypass staging/manual gates');
  if (stage === 'staging') validateStagingPagesBindings(p);
  else validateProductionPagesConfiguration(productionPagesContractFromProvider(p.deployment_configs));
  const observedDigest = configurationDigest(p);
  // The refusal names both digests and the non-sensitive shape of the change (variable names and
  // types, database and service names, domains, compatibility) so the reviewer can approve without a Cloudflare token; values
  // are never printed.
  assert.equal(observedDigest, expectedDigest, `Pages configuration changed or is not approved (observed ${observedDigest}, approved ${expectedDigest ?? 'none'}; ${describeConfiguration(p)})`);
  assert.equal(p.deployment_configs?.production?.compatibility_date, '2026-06-23', 'compile/runtime compatibility mismatch');
  assert.deepEqual(p.deployment_configs?.production?.compatibility_flags ?? [], [], 'unreviewed compatibility flags');
  assert.equal(p.canonical_deployment?.latest_stage?.status, 'success');
  return p;
}
function productionPagesContractFromProvider(deploymentConfigs) {
  const sanitized = structuredClone(deploymentConfigs);
  for (const context of ['production','preview']) {
    const config = sanitized?.[context];
    if (config && typeof config === 'object' && !Array.isArray(config)
      && Object.hasOwn(config, 'wrangler_config_hash')) {
      assert.ok(config.wrangler_config_hash === null
        || (typeof config.wrangler_config_hash === 'string'
          && /^[a-f0-9]{64}$/.test(config.wrangler_config_hash)),
      `Pages ${context}.wrangler_config_hash provider metadata is invalid`);
      delete config.wrangler_config_hash;
    }
    // An empty service map is no service: the provider may keep one after the last binding is taken away.
    if (config && typeof config === 'object' && !Array.isArray(config) && Object.hasOwn(config, 'services')
      && (config.services === null || JSON.stringify(config.services) === '{}')) delete config.services;
    const envVars = sanitized?.[context]?.env_vars;
    if (!envVars || typeof envVars !== 'object' || Array.isArray(envVars)) continue;
    for (const [name, entry] of Object.entries(envVars)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Object.hasOwn(entry, 'value')) continue;
      assert.deepEqual(Object.keys(entry).sort(), ['type','value'],
        `Pages ${context}.env_vars.${name} provider secret shape changed`);
      assert.equal(entry.type, 'secret_text',
        `Pages ${context}.env_vars.${name} provider value is not protected`);
      assert.equal(typeof entry.value, 'string',
        `Pages ${context}.env_vars.${name} provider secret value shape changed`);
      delete entry.value;
    }
  }
  return {deployment_configs:sanitized};
}
export async function pagesProjectMetadata(stage, token, {fetcher=fetch,now=()=>performance.now(),
  sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  onFailure=diagnostic=>console.error(`Pages metadata GET refused: ${JSON.stringify(diagnostic)}`)} = {}) {
  assert.ok(Object.hasOwn(PROJECTS,stage),'unknown UI target');
  const url=`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/pages/projects/${PROJECTS[stage]}`;
  // Repeat only this safe provider GET, never deployment or validation. A total
  // monotonic deadline includes backoff and body consumption; each request keeps
  // the existing 20-second ceiling and all identity/configuration gates below.
  const started=now();assert.ok(Number.isFinite(started),'Pages metadata clock is invalid');
  const remaining=()=>{const clock=now();assert.ok(Number.isFinite(clock),'Pages metadata clock is invalid');return 45000-(clock-started);};
  const transientCodes=new Set(['ECONNRESET','ETIMEDOUT','EAI_AGAIN','UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT']);
  const diagnosticCodes=new Set([...transientCodes,'EPIPE','ENOTFOUND','ECONNREFUSED','CERT_HAS_EXPIRED',
    'ERR_TLS_CERT_ALTNAME_INVALID','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE']);
  // Each request uses its own connection: the release guard blocks this process for minutes, the server
  // closes a kept connection meanwhile, and a read on it can fail with EPIPE. That code is repeated only
  // when no HTTP status was received.
  for(let attempt=0;attempt<3;attempt++){
    const budget=remaining();assert.ok(budget>0,'Pages metadata GET deadline exhausted');
    let payload,requestSignal;
    // Track only bounded response metadata and the current failure category.
    // Never include the URL, headers, bytes or exception text in this record.
    const observation={httpStatus:null,failureCategory:'request'};
    try{
      const {bytes}=await get(url,token,2*1024*1024,{observation,timeoutMs:Math.min(20000,Math.ceil(budget)),
        fetcher:(url,options)=>{requestSignal=options.signal;return fetcher(url,{...options,method:'GET',headers:{...options.headers,Connection:'close'}});}});
      observation.failureCategory='invalid-json';
      payload=JSON.parse(bytes);
    }catch(error){
      const code=error?.code??error?.cause?.code;
      const ownTimeout=requestSignal?.aborted&&requestSignal.reason?.name==='TimeoutError'
        &&(error===requestSignal.reason||error?.name==='AbortError');
      const retryEligible=Boolean(ownTimeout||transientCodes.has(code)
        ||(code==='EPIPE'&&observation.failureCategory==='request'));
      const refuse=(failure,reason)=>{
        onFailure({kind:'ui-pages-metadata-get-failure',attempt:attempt+1,maxAttempts:3,reason,
          transportCode:diagnosticCodes.has(code)?code:null,ownTimeout:Boolean(ownTimeout),retryEligible,...observation});
        throw new Error('Pages metadata GET refused',{cause:failure});
      };
      if(!retryEligible)refuse(error,'nontransient-or-unclassified');
      const left=remaining();
      if(left<=0)refuse(new Error('Pages metadata GET deadline exhausted',{cause:error}),'deadline');
      if(attempt===2)refuse(error,'attempts-exhausted');
      await sleep(Math.min((attempt+1)*250,left));continue;
    }
    assert.ok(remaining()>0,'Pages metadata GET deadline exhausted');
    return payload;
  }
}
async function projectSnapshot(stage) {
  if(stage==='production') requireUiProductionProfile(candidate().profile);
  target(stage);
  const payload = await pagesProjectMetadata(stage,process.env.CLOUDFLARE_API_TOKEN);
  assert.equal(payload.success, true);
  return validateProjectSnapshot(stage, payload.result, process.env.UI_PAGES_CONFIG_SHA256);
}
export function validatePublicModes(origin, health, data, profile=profileFor(),phase='candidate') {
  assert.ok(Object.values(ORIGINS).includes(origin));
  assert.ok(['preflight','candidate','rollback'].includes(phase), 'unknown UI verification phase');
  validateProfile(profile);
  if(origin===ORIGINS.production)requireUiProductionProfile(profile);
  // Staging has public/cacheable weather reads; production's reviewed platform
  // remains observe while its separate data Worker owns the public data routes.
  assert.equal(health.ok, true);
  assert.equal(health.authMode, origin === ORIGINS.staging ? 'public'
    : accountServingProductionProfile(profile) ? LANE_B_CONTRACT.modes.authMode : 'observe');
  assert.equal(health.billingMode, accountServingProductionProfile(profile)
    ? LANE_B_CONTRACT.modes.billingMode : profile.account ? 'enabled' : 'disabled');
  if(origin===ORIGINS.production&&accountServingProductionProfile(profile))assert.equal(
    health.billingPurchaseMode,
    LANE_B_CONTRACT.modes.billingPurchaseMode,
    'production account preparation must keep purchase creation closed',
  );
  assert.equal(data.ok, true); assert.equal(data.catalogMode, 'serve');
  if (origin === ORIGINS.production) assert.equal(data.authMode,
    accountServingProductionProfile(profile) ? LANE_B_CONTRACT.modes.dataAuthMode : 'public');
  if (origin === ORIGINS.staging) {
    assert.equal(data.authMode, 'public');
    assert.equal(data.dataSource, 'shared');
    assert.equal(data.sharedReadConfigured, true);
    // An exact rollback must remain verifiable when candidate-only catalog
    // qualification disappears. The shared/public read contract remains mandatory.
    if (phase === 'rollback') return null;
    assert.equal(data.catalog?.status, 'available');
    assert.match(data.catalog?.catalogId ?? '', SAFE_CATALOG_ID, 'staging catalog identity is invalid');
    for (const model of CORE_CATALOG_MODELS) {
      assert.equal(data.catalog?.nativeViewport?.[model], true, `${model} native viewport is not qualified`);
    }
    return data.catalog.catalogId;
  }
  return null;
}
export function standaloneWeatherFeedVerificationRequired(stage, phase) {
  assert.ok(Object.hasOwn(ORIGINS, stage), 'unknown UI target');
  assert.ok(['preflight','candidate','rollback'].includes(phase), 'unknown UI verification phase');
  // Production must already be healthy before a release starts. Candidate feed
  // checks run inside verify-platform-production.sh's bounded consecutive soak;
  // do not append a second single-shot probe that can reject a healthy soak on
  // one transient upstream response. Rollback verifies the exact prior build's
  // approved capabilities and therefore never adds a candidate-only feed probe.
  return phase === 'preflight' && stage === 'production';
}
export function verifyWeatherFeeds(stage, profile) {
  if (stage === 'production' && publicCombinedProfile(profile)) {
    // The current production Pages artifact predates USGS. Prove all its existing
    // feeds now; the pinned full verifier remains mandatory after candidate deploy.
    run('node', [resolve(ROOT,'tools/ui-weather-feed-baseline.mjs'), ORIGINS[stage]]);
  } else run('node', [resolve(CONTROL,'ops/release/verify-weather-feeds.mjs'), ORIGINS[stage]]);
}
export async function publicModes(origin,profile=profileFor(),phase='candidate') {
  assert.ok(Object.values(ORIGINS).includes(origin));
  if(origin===ORIGINS.staging&&phase==='preflight')await requireStagingData();
  const health = await json(`${origin}/api/platform/health`);
  const data = await json(`${origin}/api/platform/data-health`);
  const catalogId = validatePublicModes(origin, health, data,profile,phase);
  if (origin === ORIGINS.staging && phase !== 'rollback') {
    for (const model of CORE_CATALOG_MODELS) {
      const core = await get(`${origin}/data/_catalog/${catalogId}/${model}/index.json`);
      assert.match(core.headers.get('content-type')??'',/^application\/json(?:;|$)/i,
        `${model} immutable index must be JSON`);
      assert.equal(core.headers.get('x-weatherx-catalog'),catalogId,`${model} immutable catalog identity changed`);
      assert.equal(core.headers.get('x-weatherx-data-source'),'shared',`${model} immutable index did not use the shared source`);
      assert.equal(core.headers.get('x-weatherx-release'),null,`${model} immutable index used whole-release authority`);
      const index=JSON.parse(core.bytes.toString('utf8'));
      assert.equal(index?.schemaVersion,1,`${model} immutable index schema changed`);
      assert.equal(index?.model,model,`${model} immutable index model changed`);
      assert.ok(Array.isArray(index?.runs)&&index.runs.length>0,`${model} immutable index has no runs`);
      for(const run of index.runs){
        const time=typeof run?.init_time==='string'?Date.parse(run.init_time):Number.NaN;
        assert.ok(Number.isFinite(time),`${model} immutable index has an invalid run time`);
        const iso=new Date(time).toISOString();
        assert.equal(run.path,`runs/${iso.slice(0,4)}${iso.slice(5,7)}${iso.slice(8,10)}${iso.slice(11,13)}/`,
          `${model} immutable index run identity changed`);
      }
    }
  } else {
    // Production and an exact staging rollback retain the reviewed mutable-alias
    // probe. Candidate/preflight staging alone requires immutable catalog proof.
    const core = await get(`${origin}/data/gfs/index.json`);
    assert.ok(core.headers.get('x-weatherx-catalog'), 'core model must use catalog authority');
  }
  const ancillary = await get(`${origin}/data/ledger/index.json`);
  assert.ok(ancillary.headers.get('x-weatherx-release'), 'ledger must use whole-release authority');
}
// A build with the area links switched on goes only to a site that is connected to its own area links; anywhere else
// every link would be dead. The test-site profile names the switch; a live build's own receipt does, which
// validateCandidate has compared with the page switches. Asked once, before the upload: the later settings checks hold
// the same approved fingerprint, and going back to an earlier deployment never asks.
export function requireAreaLinksConnection(stage,c,project) {
  const receipt=c.files.find(file=>file.path==='health/release.json');
  const switchedOn=c.profile.stagingAreaLinks!==undefined
    ||(receipt!==undefined&&JSON.parse(Buffer.from(receipt.base64,'base64')).buildProfile?.areaLinks!==undefined);
  if(!switchedOn)return;
  const main=project.deployment_configs.production;
  assert.ok(areaLinksConnected(main),`this build has the area links switched on, but ${ORIGINS[stage]} is not connected to them, `
    +'so nothing was uploaded: connect the site first, or build with the switch off');
  withoutAreaLinks(stage,main);
}
async function preflight(stage) {
  // Artifact authority is checked before even a read-only production CF API call.
  const c=candidate();
  if(stage==='production') { requireUiProductionProfile(c.profile); verifyProductionGround(c.files); }
  else requireStagingApproval(c,process.env);
  releaseGate(process.env); controller();
  requireAreaLinksConnection(stage,c,await projectSnapshot(stage)); await publicModes(ORIGINS[stage],c.profile,'preflight');
  if (standaloneWeatherFeedVerificationRequired(stage, 'preflight')) verifyWeatherFeeds(stage,c.profile);
}
export function requiredSourceGuard(profile) {
  validateProfile(profile);
  if (tcGuidanceProfile(profile)) return TC_CONTROL_SHA;
  if (profile.account) return controlShaFor(profile);
  if (staticCompressionProfile(profile)) return '0eeec07e06e5e48b53d41bf3590218a856432b32';
  if (coreReleaseProfile(profile)) return '0eeec07e06e5e48b53d41bf3590218a856432b32';
  return profile.stagingOnly ? STAGING_RELEASE_GUARD_SHA : null;
}
function sourceIdentity(profile) {
  assert.match(process.env.ATMOS_SHA ?? '', /^[a-f0-9]{40}$/);
  assert.equal(git(['rev-parse','HEAD'], SOURCE), process.env.ATMOS_SHA);
  if (publicCombinedProfile(profile)) assertCombinedSource(SOURCE, process.env.ATMOS_SHA);
  else assert.equal(git(['rev-parse','origin/master'], SOURCE), process.env.ATMOS_SHA,
    'stage the exact current-master source');
  git(['diff','--exit-code','HEAD'], SOURCE);
  if(publicCombinedProfile(profile))assert.equal(process.env.ATMOS_SHA,assertPublicCombinedReady(),
    'combined production Lab source must equal the reviewed master SHA');
  else if(publicLocaleBetaProfile(profile))assert.equal(process.env.ATMOS_SHA,assertPublicLocaleBetaReady(),
    'public RU/KK beta source must equal the reviewed master SHA');
  if (requiredSourceGuard(profile)) git(['merge-base','--is-ancestor',requiredSourceGuard(profile),'HEAD'], SOURCE);
}
// The learned values (and their origin) come only from the host pinned in tools/ui-public-combined-learned.mjs.
export function receiptVerificationEnvironment(profile,env=process.env){
  validateProfile(profile);
  // Stops here, before any build, while the live host is unpinned.
  const fusionLearned=publicCombinedLearnedProfile(profile)?fusionLearnedBuildEnvironment():{};
  const publicPages=publicCombinedLearnedProfile(profile)?publicPageBuildEnvironment():{};
  const wind100=resolveWind100BuildPin(profile,env);
  const core=coreReleaseProfile(profile);
  const productionAccount=accountServingProductionProfile(profile);
  const publicLocaleBeta=publicLocaleBetaProfile(profile);
  const publicCombined=publicCombinedProfile(profile);
  const productionAccountEnvironment=productionAccount?{
    ATMOS_ROAD_PUBLIC_RELEASE:'0',
    ATMOS_FUSION_V2_STAGING_PREVIEW_RELEASE:'0',ATMOS_FUSION_V2_MAP_STAGING_RELEASE:'0',
    VITE_MODEL_EXPANSION_QUALIFICATION:'0',VITE_MODEL_LOCAL_BASE:'',
    VITE_STAGING_MODEL_ADMISSION:'0',VITE_STAGING_MODEL_SELECTION_SHA256:'',
    VITE_TC_MODELS:'0',VITE_TC_MODELS_SELECTION_SHA256:'',
    VITE_FUSION_V2_PREVIEW:'0',VITE_FUSION_V2_PREVIEW_ORIGIN:'',VITE_FUSION_V2_PREVIEW_GENERATION_SHA256:'',
    VITE_FUSION_V2_PREVIEW_TARGET_KEY:'',VITE_FUSION_V2_PREVIEW_VALID_TIME_MS:'',
    VITE_FUSION_V2_MAP:'0',VITE_FUSION_V2_MAP_ORIGIN:'',VITE_FUSION_V2_MAP_GENERATION_SHA256:'',
  }:{};
  const result={...env,...productionAccountEnvironment,ATMOS_PUBLIC_RELEASE:profile.stagingOnly?'0':'1',ATMOS_STAGING_EXPERIMENT_RELEASE:profile.stagingOnly?'1':'0',
    ATMOS_STAGING_RELEASE_ROSTER:core?'1':'0',ATMOS_STAGING_ACCOUNT_PROFILE:profile.stagingAccount?'staging-account-v1':'',
    ATMOS_PRODUCTION_ACCOUNT_PROFILE:productionAccount?PRODUCTION_ACCOUNT_APPROVAL:'',
    ATMOS_PUBLIC_LOCALE_BETA_RELEASE:publicLocaleBeta?'1':'0',VITE_LOCALE_BETA:publicLocaleBeta?'1':'0',
    ATMOS_PUBLIC_WIND100_RELEASE:publicCombined?'1':'0',VITE_PRODUCTION_WIND100:publicCombined?'1':'0',
    VITE_ACCOUNT_INTRO:publicCombined?'1':'0',
    ATMOS_STAGING_LOCALE_BETA_RELEASE:'0',VITE_PRO_PROTO:'0',
    ...(publicLocaleBeta?{VITE_PRO_BILLING:'0'}:{}),
    VITE_PRODUCT:'lab',VITE_APP:'lab',VITE_PLATFORM_ACCOUNT:profile.account?'1':'0',
    VITE_PLATFORM_DATA_AUTH:profile.account?'public':'',VITE_STAGING_WIND100:wind100?'1':'',
    VITE_STAGING_WIND100_DYNAMIC:wind100?.dynamic===true?'1':'',
    VITE_STAGING_WIND100_CATALOG_ID:wind100?.catalogId??'',VITE_STAGING_WIND100_RUN_ID:wind100?.runId??'',
    VITE_STAGING_WIND100_SELECTION_SHA256:wind100?.selectionSha256??''};
  // The ambient environment is passed through, so a learned name left in it would reach the build. Remove every
  // one for every profile; only public-combined-learned-v1 gets the four values back, with the pinned origin.
  for(const key of FUSION_LEARNED_ENVIRONMENT_NAMES)delete result[key];
  // The ambient test-site switches (member display, disaster panel, storm page) and the staging origin secret never
  // reach receipt verification, for any profile. Only public-combined-learned-v1 gets its page variables back, on or
  // '0' by its own rows (PUBLIC_PAGE_SWITCHES): the deploy guard compares the receipt with this environment.
  for(const key of STAGING_SWITCH_VARIABLES)delete result[key];
  delete result[STAGING_ORIGIN_SECRET];
  Object.assign(result,fusionLearned,publicPages);
  // A public build with the area links on needs the live site's own database in AREA_LINKS as well, never one change alone.
  requireAreaLinksDatabase('production',publicPages[STAGING_SWITCHES.stagingAreaLinks.variable]);
  return result;
}
function requireAreaLinksDatabase(site,value){
  if([undefined,'','0'].includes(value))return;
  assert.ok(areaLinksDatabase(site)!==null,`area links cannot be switched on: the AREA_LINKS entry of ${site} is empty`);
}
// The staging origin secret's one read: build() takes it first, and it is deleted from this process's environment at
// once, so no child (git, npm, Wrangler, the receipt builder) can inherit it under that name. The value itself still
// goes on, by design: publicBuildEnvironment passes it, checked, to the app build and to the receipt writer as
// VITE_FUSION_LEARNED_ORIGIN.
export function takeStagingOrigin(env=process.env){const value=env[STAGING_ORIGIN_SECRET];delete env[STAGING_ORIGIN_SECRET];return value;}
export function publicBuildEnvironment(profile,selection,env=process.env,stagingOrigin=null) {
  validateProfile(profile);
  const selected=selectionProfile(profile),core=coreReleaseProfile(profile),productionAccount=accountServingProductionProfile(profile);
  if (selected) {
    assert.ok(Buffer.isBuffer(selection?.bytes), 'staging experiment selection bytes are required');
    assert.equal(hash(selection.bytes),profile.modelSelectionSha256,'staging experiment selection differs from profile');
  } else assert.equal(selection,null,'non-selection build cannot carry a staging selection');
  const result={...receiptVerificationEnvironment(profile,env),ATMOS_CODE_ONLY_BUILD:'1',ATMOS_PUBLIC_RELEASE:profile.stagingOnly?'0':'1',
    ATMOS_STATIC_COMPRESSION_PROFILE:staticCompressionProfile(profile)?'static-br11-v1':'',
    VITE_SPRITE_WEBP_QUALIFICATION:core?'1':'0',
    ATMOS_STAGING_EXPERIMENT_RELEASE:profile.stagingOnly?'1':'0',VITE_PRODUCT:'lab',VITE_APP:'lab',VITE_PLATFORM_ACCOUNT:profile.account?'1':'0',
    ATMOS_STAGING_ACCOUNT_PROFILE:profile.stagingAccount?'staging-account-v1':'',
    ATMOS_PRODUCTION_ACCOUNT_PROFILE:productionAccount?PRODUCTION_ACCOUNT_APPROVAL:'',
    VITE_TC_MODELS:tcGuidanceProfile(profile)?'1':'0',
    VITE_TC_MODELS_SELECTION_SHA256:tcGuidanceProfile(profile)?profile.tcSelectionSha256:'',
    ...(profile.account?{VITE_PLATFORM_DATA_AUTH:'public'}:{}),
    ATMOS_STAGING_RELEASE_ROSTER:core?'1':'0',VITE_MODEL_EXPANSION_QUALIFICATION:profile.stagingOnly?'1':'0',VITE_MODEL_LOCAL_BASE:'',
    VITE_STAGING_MODEL_ADMISSION:selected?'1':'0',VITE_STAGING_MODEL_SELECTION_SHA256:profile.modelSelectionSha256??''};
  for(const key of ['STAGING_WIND100_UI_ENABLED','STAGING_WIND100_UI_CATALOG_ID','STAGING_WIND100_UI_RUN_ID','STAGING_WIND100_UI_SELECTION_SHA256','STAGING_WIND100_UI_DYNAMIC'])delete result[key];
  // staging-member-display-v1 alone: the five values the Atmos staging shell deploy sets, the origin from the build step's
  // secret as takeStagingOrigin returned it (checked, never printed). Every other profile builds without them
  // (receiptVerificationEnvironment removed them).
  if(memberDisplayProfile(profile))Object.assign(result,{ATMOS_FUSION_LEARNED_STAGING_RELEASE:'1',VITE_FUSION_LEARNED:'1',
    VITE_FUSION_AIFS_MEMBER:'1',VITE_FUSION_LEARNED_ORIGIN:stagingLearnedOrigin(stagingOrigin),VITE_MEMBER_DISPLAY:'1'});
  // Its other test-site switches, each from its own profile field (STAGING_SWITCHES), so either can be dropped alone.
  // With atmos #1308 and #1325 on Atmos master, Atmos refuses both in a build marked public, and the storm page also
  // outside a staging experiment release; this profile's build is a non-public staging experiment release
  // (ATMOS_PUBLIC_RELEASE '0', ATMOS_STAGING_EXPERIMENT_RELEASE '1', no Road public marker).
  if(memberDisplayProfile(profile)){
    for(const [field,row] of Object.entries(STAGING_SWITCHES))if(profile[field]===row.value)result[row.variable]=row.value;
    requireAreaLinksDatabase('staging',result[STAGING_SWITCHES.stagingAreaLinks.variable]);
    delete result.ATMOS_ROAD_PUBLIC_RELEASE;
  }
  return result;
}
export function validateWind100BuildReceipt(profile,receipt,env=process.env){
  const expected=resolveWind100BuildPin(profile,env),actual=receipt?.buildProfile?.wind100;
  if(publicCombinedProfile(profile)){
    assert.equal(expected,null,'combined production Wind100 cannot use a staging catalog pin');
    assert.equal(actual,PUBLIC_COMBINED_WIND100_RECEIPT,'production native Wind100 receipt differs');
    return null;
  }
  if(!expected){assert.equal(actual,undefined,'staging Wind100 receipt must be absent while disabled');return null;}
  assert.deepEqual(actual,expected,'staging Wind100 receipt differs from protected approval');
  return expected;
}
function candidateWind100(c,env=process.env){return validateWind100BuildReceipt(c.profile,validateCandidate(c),env);}
export function installPagesWorker(workerOut,dist) {
  assert.deepEqual(readdirSync(workerOut),['index.js'], 'Pages Functions build emitted unexpected modules');
  const source=readFileSync(resolve(workerOut,'index.js'));
  assert.ok(source.length>0,'Pages Functions build emitted an empty Worker');
  const prefix=source.subarray(0,1024).toString('utf8');
  assert.doesNotMatch(prefix,/Content-Disposition:\s*form-data/i,
    'Pages Functions build emitted a multipart upload bundle instead of JavaScript');
  const target=resolve(dist,'_worker.js');
  assert.equal(existsSync(target),false,'Pages Functions build must not overwrite an existing Worker');
  const syntaxProbe=resolve(workerOut,'syntax-probe.mjs');
  writeFileSync(syntaxProbe,source,{flag:'wx',mode:0o600});
  try { run(process.execPath,['--check',syntaxProbe]); } finally { unlinkSync(syntaxProbe); }
  writeFileSync(target,source,{flag:'wx',mode:0o600});
}
// The reviewed Lab Pages routes, Atmos app/pages-routes.lab.json: only the API and the proxies reach the Worker.
// Wrangler's own list is not usable: since Atmos 652e22d89c the functions tree has a root middleware, for which
// Wrangler writes "/*" and every page and asset request would run the Worker. Atmos's Lab deploy scripts install
// this same file; a candidate whose copy differs is refused here until it is reviewed.
export const LAB_PAGES_ROUTES = Object.freeze({version:1,
  include:Object.freeze(['/api/*','/cdn/*']),exclude:Object.freeze(['/data/*','/data-atmos/*'])});
export function installPagesRoutes(app,dist) {
  const source=resolve(app,'pages-routes.lab.json'),stat=lstatSync(source);
  assert.ok(stat.isFile()&&stat.size<=4096,'reviewed Lab Pages routes must be one small regular file');
  const bytes=readFileSync(source);
  assert.deepEqual(JSON.parse(bytes),LAB_PAGES_ROUTES,'Lab Pages routes differ from the reviewed routes');
  writeFileSync(resolve(dist,'_routes.json'),bytes,{flag:'wx',mode:0o600});
}
export async function packagePagesWorker(profile,{app,dist,workerOut,overlay}) {
  validateProfile(profile);
  if (!staticCompressionProfile(profile)) { installPagesWorker(workerOut,dist); return; }
  // Candidate modules run ONLY on the credential-free build runner. The publishing
  // runner independently validates the resulting opaque bytes through ui-candidate.
  assert.deepEqual(readdirSync(workerOut),['index.js'],'Pages Functions build emitted unexpected modules');
  const {packageStaticCompression}=await import(pathToFileURL(resolve(app,'scripts/package-static-compression.mjs')).href);
  const originalWorkerPath=resolve(workerOut,'index.js'),originalRoutesPath=resolve(dist,'_routes.json');
  await packageStaticCompression({originalWorkerPath,originalRoutesPath,assetRoot:dist,
    selectedPaths:selectCompressionAssets(dist),outputDir:overlay,
    origin:ORIGINS.staging,qualificationScope:'staging-only-nonpromotable'});
  installCompressionOverlay({dist,overlay,originalWorkerPath,originalRoutesPath});
}
// Reviewed against Atmos 4ec0b8baa1d33ca56d50e5e9797eca74293bd19b:
// runtime layer/menu/native consumers request WebP; these JPGs are retained
// generation sources, not runtime fallbacks. Keep the list explicit so a future
// JPG cannot be silently removed merely because a same-name WebP exists.
const STAGING_LEGACY_THUMBNAILS = Object.freeze(('aero apcp aqi aurora cape capei cat cbase cloud co ctop currents '
  + 'dewpoint drought dust fire fog frzalt frzlvl gust hcc hurricanes icing jetwind lcc mcc mslp newsnow o3 o3surf '
  + 'pm25 precip ptype radar radarGlobal rh satellite snod so2 soilm soilt solar spacewx sst swell swell2 swell3 '
  + 'tec temp thermals uv vis waccum warnings waves wetbulb wind wperiod wpower wwave').split(' '));
export function copyPublicShell(profile,{publicDir,shell}) {
  validateProfile(profile);
  assert.equal(existsSync(shell),false,'public shell destination must be new');
  const excludes=['/data/','/data-atmos/'];
  // Account and TC are independently reviewed, exact nonpromotable profiles.
  // TC uses the same WebP-only thumbnail consumers; source JPGs remain untouched.
  // Production-compatible and other qualified profiles retain their old bytes.
  if(profile.account || tcGuidanceProfile(profile))for(const name of STAGING_LEGACY_THUMBNAILS){
    const jpg=resolve(publicDir,'thumbs',`${name}.jpg`);
    if(!existsSync(jpg))continue;
    assert.ok(lstatSync(jpg).isFile(),`legacy thumbnail must be a regular file: ${name}`);
    const webp=resolve(publicDir,'thumbs',`${name}.webp`);
    assert.ok(lstatSync(webp).isFile(),`replacement thumbnail must be a regular file: ${name}`);
    const bytes=readFileSync(webp);
    assert.ok(bytes.length>=20 && bytes.subarray(0,4).toString()==='RIFF'
      && bytes.subarray(8,12).toString()==='WEBP'
      && bytes.readUInt32LE(4)===bytes.length-8,`invalid replacement WebP: ${name}`);
    excludes.push(`/thumbs/${name}.jpg`);
  }
  mkdirSync(shell,{mode:0o700});
  run('rsync',['-a',...excludes.flatMap(path=>['--exclude',path]),`${publicDir}/`,`${shell}/`]);
}
async function build() {
  const stagingOrigin=takeStagingOrigin();
  buildGate(); controller();
  const profile=profileFor(process.env.MODEL_SELECTION_SHA256),selection=readSelection(ROOT,profile),tcSelection=readTcSelection(ROOT,profile);
  const buildEnv=publicBuildEnvironment(profile,selection,process.env,stagingOrigin);
  // One line saying which test-site switches this build turns on (names only, no value of any secret).
  const switchesOn=stagingSwitchesOn(profile);console.log(`test-site switches on: ${switchesOn.length?switchesOn.join(', '):'none'}`);
  const pagesOn=publicCombinedLearnedProfile(profile)?PUBLIC_PAGE_SWITCHES.map(row=>row.name):[];
  console.log(`public page switches on: ${pagesOn.length?pagesOn.join(', '):'none'}`);
  sourceIdentity(profile);
  const app = resolve(SOURCE, 'app'), shell = resolve(process.env.RUNNER_TEMP, 'ui-public-shell');
  copyPublicShell(profile,{publicDir:resolve(app,'public'),shell});
  assert.ok(!existsSync(resolve(shell,SELECTION_ASSET)),'candidate source must not supply selection policy');
  assert.ok(!existsSync(resolve(shell,TC_SELECTION_ASSET)),'candidate source must not supply TC selection policy');
  if(selection){mkdirSync(dirname(resolve(shell,SELECTION_ASSET)),{recursive:true,mode:0o700});writeFileSync(resolve(shell,SELECTION_ASSET),selection.bytes,{flag:'wx',mode:0o600});}
  if(tcSelection){mkdirSync(dirname(resolve(shell,TC_SELECTION_ASSET)),{recursive:true,mode:0o700});writeFileSync(resolve(shell,TC_SELECTION_ASSET),tcSelection.bytes,{flag:'wx',mode:0o600});}
  // Match the reviewed Atmos CI build heap for the expanded TypeScript graph.
  run('npm',['run','build'],{cwd:app,env:{...buildEnv,ATMOS_PUBLIC_SHELL_DIR:shell,NODE_OPTIONS:'--max-old-space-size=4096'}});
  const dist = resolve(app,'dist');
  // Compile once BEFORE qualification; production must never discover/recompile functions/.
  // Wrangler 4.123+ writes a multipart upload envelope for --outfile. Build
  // through --outdir, then admit only the single executable module that Pages
  // advanced mode expects as dist/_worker.js.
  const workerOut=resolve(process.env.RUNNER_TEMP,'ui-pages-worker');mkdirSync(workerOut,{mode:0o700});
  run(resolve(CONTROL,'platform/edge/node_modules/.bin/wrangler'), ['pages','functions','build',resolve(app,'functions'),
    '--project-directory',app,'--outdir',workerOut,'--output-routes-path',resolve(process.env.RUNNER_TEMP,'ui-pages-generated-routes.json'),
    '--compatibility-date','2026-06-23','--minify','--sourcemap=false'], {cwd:app});
  installPagesRoutes(app,dist);
  await packagePagesWorker(profile,{app,dist,workerOut,overlay:resolve(process.env.RUNNER_TEMP,'ui-static-compression-overlay')});
  const receiptPath=resolve(dist,'health/release.json');
  run('node',[resolve(CONTROL,'ops/release/build-release-receipt.mjs'),dist,receiptPath],{env:buildEnv});
  validateWind100BuildReceipt(profile,JSON.parse(readFileSync(receiptPath)),process.env);
  const c = createCandidate(dist,{sourceSha:process.env.ATMOS_SHA,runId:process.env.GITHUB_RUN_ID,
    attempt:process.env.GITHUB_RUN_ATTEMPT,workflowSha:process.env.GITHUB_SHA,pipelineDigest:pipelineDigest(profile),profile});
  save(stateFile(),c);
}
function buildGate() {
  assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY,REPOSITORY);
  assert.equal(process.env.GITHUB_EVENT_NAME,'workflow_dispatch');assert.equal(process.env.GITHUB_REF,'refs/heads/main');
  assert.equal(process.env.GITHUB_JOB,'build');assert.equal(process.env.UI_BUILDS_ENABLED,'true');
  assert.ok(process.env.UI_BUILD_PUBLIC_KEY?.includes('BEGIN PUBLIC KEY'));
  for(const k of ['CLOUDFLARE_API_TOKEN','UI_BUILD_PRIVATE_KEY','UI_CANDIDATE_KEY']) assert.equal(process.env[k],undefined);
  const profile=profileFor(process.env.MODEL_SELECTION_SHA256);
  readSelection(ROOT,profile);readTcSelection(ROOT,profile);
  resolveWind100BuildPin(profile,process.env);
  if(tcGuidanceProfile(profile)){
    assert.equal(process.env.UI_STAGING_CORE_PROFILE_APPROVED,profile.releaseRosterCore,'protected staging core profile approval required');
    assert.equal(process.env.UI_STAGING_TC_PROFILE_APPROVED,profile.tcGuidance,'protected staging TC profile approval required');
  }
}
function pack() {
  buildGate();controller();
  const out=resolve(process.env.RUNNER_TEMP,'ui-build');mkdirSync(out,{mode:0o700});
  writeFileSync(resolve(out,'build.wxub'),packBuild(candidate(),process.env.UI_BUILD_PUBLIC_KEY),{flag:'wx',mode:0o600});
}
async function receiveBuild() {
  gate(process.env);controller();assert.equal(process.env.GITHUB_JOB,'qualify');
  const id=process.env.GITHUB_RUN_ID, attempt=process.env.GITHUB_RUN_ATTEMPT;
  assert.match(id??'',/^[1-9][0-9]{0,19}$/);assert.match(attempt??'',/^[1-9][0-9]{0,19}$/);
  const r=await gh(`actions/runs/${id}`), a=await gh(`actions/runs/${id}/artifacts?per_page=100`);
  const jobs=await gh(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
  assert.ok(a.total_count<=100 && jobs.total_count<=100);
  verifyAppTestReceipt(process.env.UI_APP_TEST_RECEIPT,jobs.jobs,{runId:id,attempt,
    sourceSha:process.env.ATMOS_SHA,workflowSha:process.env.GITHUB_SHA,selection:process.env.MODEL_SELECTION_SHA256,
    evidence:appTestEvidenceFromEnvironment(process.env)});
  const name=`ui-build-${id}-${attempt}`, matches=a.artifacts.filter(x=>x.name===name);
  assert.equal(matches.length,1);assert.equal(matches[0].expired,false);
  assert.ok(matches[0].size_in_bytes<MAX_BYTES*2+1024);
  const out=resolve(process.env.RUNNER_TEMP,'ui-build-download');mkdirSync(out,{mode:0o700});
  run('gh',['run','download',id,'--repo',REPOSITORY,'--name',name,'--dir',out],{env:{...process.env,GH_TOKEN:process.env.GITHUB_TOKEN}});
  assert.deepEqual(readdirSync(out),['build.wxub']);
  assert.ok(statSync(resolve(out,'build.wxub')).size<=MAX_BYTES*2+1024);
  const c=unpackBuild(readFileSync(resolve(out,'build.wxub')),process.env.UI_BUILD_PRIVATE_KEY);
  requireStagingApproval(c,process.env);
  candidateWind100(c,process.env);
  eligibleBuild(c,r,jobs.jobs,a.artifacts,{runId:id,attempt,workflowSha:process.env.GITHUB_SHA,
    sourceSha:process.env.ATMOS_SHA,pipelineDigest:pipelineDigest(c.profile),profile:profileFor(process.env.MODEL_SELECTION_SHA256)});
  // Candidate source is absent. Treat every artifact file as opaque data, never execute it.
  restore(c,resolve(process.env.RUNNER_TEMP,'ui-stage-dist'));save(stateFile(),c);
}
// The deploy guard's environment: the cleaned receipt-verification environment, never the job's own.
export function environment(c) {
  const r = validateCandidate(c);
  const receiptEnv=receiptVerificationEnvironment(c.profile,process.env);
  const adapters=resolve(process.env.RUNNER_TEMP,'ui-upload-bin'); mkdirSync(adapters,{recursive:true,mode:0o700});
  writeFileSync(resolve(adapters,'npx'),readFileSync(resolve(ROOT,'tools/ui-npx.sh')),{mode:0o700});
  chmodSync(resolve(adapters,'npx'),0o700);
  return {...receiptEnv, PATH:`${adapters}:${resolve(CONTROL,'platform/edge/node_modules/.bin')}:${process.env.PATH}`,
    UI_WRANGLER_BIN:resolve(CONTROL,'platform/edge/node_modules/.bin/wrangler'),
    RELEASE_GUARD_INCIDENT_DIR:resolve(process.env.RUNNER_TEMP,'ui-incidents'),
    RELEASE_GUARD_FUSE_MODE:'github',RELEASE_GUARD_EXPECTED_GIT_SHA:c.sourceSha,
    RELEASE_GUARD_VERIFY_REQUIRED_SUCCESSES:'3',RELEASE_GUARD_VERIFY_SLEEP_SECONDS:'15',
    UI_CONTROL_ROOT:CONTROL,UI_CYCLE_ROOT:ROOT,WEATHERX_EXPECTED_RELEASE_ID:r.releaseId};
}
export function platformVerificationEnvironment(stage,phase,env=process.env) {
  assert.ok(Object.hasOwn(ORIGINS,stage),'unknown UI target');
  assert.ok(['candidate','rollback'].includes(phase),'unknown UI verification phase');
  // The staging candidate can legitimately inherit a just-refreshed 600-second hazards document;
  // its one-shot cache-only recovery is not eligible until another 60 seconds later. Keep the
  // ordinary three-success/15-second soak intact, but give only this candidate transaction enough
  // bounded observations to see that convergence. Production and exact rollback retain the pinned
  // verifier's existing attempt policy byte-for-byte through the original environment object.
  // The whole-release data probe is the airports route on both origins (see
  // ui-required-data-preflight.mjs). The pinned verifier's default tides route requires
  // X-WeatherX-Release, but tides are a place family on both origins: a leased staging pointer,
  // and on production the places-tides catalog component (docs/production-place-renewal.md).
  if(stage==='staging'&&phase==='candidate')return {...env,RELEASE_GUARD_VERIFY_ATTEMPTS:'50',EDGE_DATA_PROBE_PATH:REQUIRED_DATA_PATH};
  return {...env,EDGE_DATA_PROBE_PATH:REQUIRED_DATA_PATH};
}
async function exactStaging(c) {
  // Conservative: promotion refuses if staging has since changed; never promote an unreviewed
  // latest build just because a previous build passed. Restage if this receipt is no longer live.
  const { bytes } = await get(`${ORIGINS.staging}/health/release.json?candidate=${c.artifactDigest}`);
  assert.equal(hash(bytes), c.files.find(f=>f.path==='health/release.json').sha256, 'staging no longer serves this candidate');
  const wind100=validateWind100BuildReceipt(c.profile,JSON.parse(bytes),process.env);
  const index = await get(`${ORIGINS.staging}/?candidate=${c.artifactDigest}`);
  assert.equal(hash(index.bytes), c.files.find(f=>f.path==='index.html').sha256);
  await publicModes(ORIGINS.staging,c.profile,'candidate');
  return wind100;
}
// Both callers authenticate the candidate and validate their deployment-specific baseline first.
export async function uploadPreparedCandidate(stage, c, {snapshot, verificationCommand, requiredPrevious}) {
  const dist = stage === 'staging' ? resolve(process.env.RUNNER_TEMP,'ui-stage-dist') : resolve(process.env.RUNNER_TEMP,'ui-promote-dist');
  assert.equal(validateSiteFiles(readSiteTree(dist,c.profile),c.profile).digest,c.artifactDigest, 'deploy bytes differ from candidate');
  const env = environment(c);
  const strictTransaction=publicCombinedProfile(c.profile);
  let previousDeploymentId,transactionPath,guardSuccessPath,transaction;
  if(strictTransaction){
    const before=await snapshot(stage);previousDeploymentId=before.canonical_deployment.id;
    if (requiredPrevious !== undefined) assert.equal(previousDeploymentId, requiredPrevious, 'approved predecessor changed');
    transactionPath=transactionReceiptPath(process.env.RUNNER_TEMP,stage);
    guardSuccessPath=guardSuccessReceiptPath(process.env.RUNNER_TEMP,stage);
    assert.equal(existsSync(guardSuccessPath),false,'guard success receipt path must be new');
    transaction=armedTransactionReceipt(stage,c,previousDeploymentId);
    save(transactionPath,transaction);
  }
  const transactionArgs=guardTransactionArguments(c.profile,previousDeploymentId,guardSuccessPath);
  // Work outside the Atmos app: no wrangler config discovery, no Functions discovery/rebuild.
  const uploadCwd=resolve(process.env.RUNNER_TEMP,'ui-upload-cwd'); mkdirSync(uploadCwd,{recursive:true,mode:0o700});
  run('bash',[resolve(CONTROL,'ops/release/guard-pages-deploy.sh'),'--project',PROJECTS[stage],
    '--branch','main','--dir',dist,'--receipt',resolve(dist,'health/release.json'),
    ...transactionArgs,'--',
    ...verificationCommand], {cwd:uploadCwd,env});
  assert.equal(validateSiteFiles(readSiteTree(dist,c.profile),c.profile).digest,c.artifactDigest, 'deployment modified artifact');
  let guardSuccess,p;
  if(strictTransaction){
    const release=validateCandidate(c),indexSha256=c.files.find(file=>file.path==='index.html').sha256;
    guardSuccess=readGuardSuccessReceipt(guardSuccessPath,{stage,previousDeploymentId,sourceSha:c.sourceSha,
      releaseId:release.releaseId,indexSha256});
    p=await snapshot(stage);
    assert.equal(p.canonical_deployment.id,guardSuccess.candidateDeploymentId,
      'Pages canonical deployment changed after guarded verification');
    save(transactionPath,completedTransactionReceipt(transaction,guardSuccess.candidateDeploymentId));
  }else p=await snapshot(stage);
  return guardSuccess?.candidateDeploymentId??p.canonical_deployment.id;
}
async function deploy(stage) {
  await preflight(stage);
  const c = candidate();
  if (stage === 'production') { await auditRun(c); await exactStaging(c); }
  const deploymentId=await uploadPreparedCandidate(stage, c, {
    snapshot: projectSnapshot,
    verificationCommand: ['bash',resolve(ROOT,'tools/ui-verify.sh'),stage],
  });
  if (stage === 'staging') {
    const wind100=await exactStaging(c);
    const selection=requireStagingApproval(c,process.env),modelProof=c.profile.stagingOnly?readFileSync(resolve(process.env.RUNNER_TEMP,'ui-model-browser.json')):null;
    if(modelProof&&selectionProfile(c.profile))validateBrowserReceipt(modelProof,selection,{sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId,selectionSha256:c.profile.modelSelectionSha256});
    if(modelProof&&coreReleaseProfile(c.profile))validateCoreBrowserReceipt(modelProof,{sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId});
    // fullTests is true only when the complete suite ran here; atmos-ci evidence is recorded exactly.
    const appTestEvidence=appTestEvidenceFromEnvironment(process.env,ciProfileFor(c.profile));
    c.qualification = {origin:ORIGINS.staging, deploymentId,
      artifactDigest:c.artifactDigest,qualifiedAt:new Date().toISOString(),fullTests:appTestEvidence.path==='full-local',
      weatherLab:true,builtRuntime:true,probes:3,appTestEvidence};
    if(wind100)Object.assign(c.qualification,{wind100});
    if(modelProof&&selectionProfile(c.profile))Object.assign(c.qualification,{modelSelectionSha256:c.profile.modelSelectionSha256,modelBrowserReceiptSha256:hash(modelProof),modelBrowserModels:selection.entries.length});
    if(modelProof&&coreReleaseProfile(c.profile))Object.assign(c.qualification,{coreProfile:c.profile.releaseRosterCore,coreBrowserReceiptSha256:hash(modelProof),coreBrowserModels:2});
    if(c.profile.account){
      const accountProof=await readAccountProof({runnerTemp:process.env.RUNNER_TEMP,controlRoot:CONTROL,
        sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId});
      Object.assign(c.qualification,accountQualificationBinding(c,accountProof));
    }
    if(publicCombinedProfile(c.profile)){
      const publicProof=readPublicJourneyProof({runnerTemp:process.env.RUNNER_TEMP,controlRoot:CONTROL,stage,
        sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId,requireFreshWind:false});
      Object.assign(c.qualification,publicJourneyBinding(publicProof));
    }
    if(staticCompressionProfile(c.profile)){
      const proof=readFileSync(resolve(process.env.RUNNER_TEMP,'ui-compression-wire.json'));
      const manifest=validateCompressionFiles(c.files,true),wire=JSON.parse(proof);
      assert.equal(wire.origin,ORIGINS.staging);assert.equal(wire.sealSha256,manifest.sealSha256);
      assert.deepEqual(wire.rows.map(r=>r.path).sort(),manifest.selectedPaths.slice().sort());
      Object.assign(c.qualification,{staticCompressionSealSha256:manifest.sealSha256,staticCompressionWireSha256:hash(proof),staticCompressionAssets:wire.rows.length});
    }
    save(stateFile(),c);
  }
}
async function verify(stage) {
  const c=candidate();
  const phase=process.env.RELEASE_GUARD_PHASE==='rollback'?'rollback':'candidate';
  if(stage==='production')requireUiProductionProfile(c.profile);
  else if(phase!=='rollback')requireStagingApproval(c,process.env);
  if(phase!=='rollback')candidateWind100(c,process.env);
  controller(); await projectSnapshot(stage); await publicModes(ORIGINS[stage],c.profile,phase);
  if (stage === 'production' && phase !== 'rollback') await exactStaging(candidate());
  await verifyPreparedSite(stage,c,phase);
}

export async function verifyPreparedSite(stage,c,phase) {
  const verifier=resolve(CONTROL,'ops/release/verify-platform-production.sh');
  if(stage==='staging'&&phase==='candidate') {
    // GNU timeout's default (non-foreground) mode owns a separate process group. A direct KILL
    // therefore bounds the read-only verifier and every curl/node descendant even when a shell
    // exits on TERM before timeout can escalate the rest of its group.
    run('/usr/bin/timeout',['--signal=KILL','15m','bash',verifier,ORIGINS[stage]],
      {env:platformVerificationEnvironment(stage,phase)});
  } else run('bash',[verifier,ORIGINS[stage]],{env:platformVerificationEnvironment(stage,phase)});
  if (phase !== 'rollback') {
    // Real built-site checks inside the rollback transaction, not after declaring success.
    if(stage==='staging'&&staticCompressionProfile(c.profile)) {
      const proof=await verifyStaticCompression(ORIGINS.staging,validateCompressionFiles(c.files,true));
      save(resolve(process.env.RUNNER_TEMP,'ui-compression-wire.json'),proof);
    }
    const browserRun=memberDisplayProfile(c.profile)?runRedacted:run;
    browserRun('node',[resolve(CONTROL,'app/e2e/weather-lab-only-runtime.mjs')], {cwd:resolve(CONTROL,'app'),env:{...process.env,BASE:ORIGINS[stage]}});
    if(publicCombinedProfile(c.profile))await runReleaseLayerGuard({stage,controlRoot:CONTROL,runnerTemp:process.env.RUNNER_TEMP,
      sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId,
      indexSha256:c.files.find(file=>file.path==='index.html').sha256,
      receiptSha256:c.files.find(file=>file.path==='health/release.json').sha256});
    else browserRun('node',[resolve(CONTROL,'app/e2e/layer-switch-tint.mjs')], {cwd:resolve(CONTROL,'app'),env:{...process.env,BASE:ORIGINS[stage]}});
    if(stage==='staging'&&selectionProfile(c.profile)){
      const selectionFile=resolve(process.env.RUNNER_TEMP,'ui-browser-selection.json');
      writeFileSync(selectionFile,Buffer.from(c.files.find(f=>f.path===SELECTION_ASSET).base64,'base64'),{mode:0o600});
      run('node',[resolve(ROOT,'tools/ui-staging-model-browser.mjs')],{cwd:ROOT,env:browserEnvironment(process.env,{
        BASE:ORIGINS.staging,UI_CONTROL_ROOT:CONTROL,UI_SELECTION_FILE:selectionFile,UI_SELECTION_SHA256:c.profile.modelSelectionSha256,
        WEATHERX_EXPECTED_RELEASE_ID:validateCandidate(c).releaseId,UI_EXPECTED_SOURCE_SHA:c.sourceSha,
        UI_MODEL_BROWSER_OUTPUT:resolve(process.env.RUNNER_TEMP,'ui-model-browser.json')})});
    }
    if(stage==='staging'&&coreReleaseProfile(c.profile))browserRun('node',[resolve(ROOT,'tools/ui-staging-core-browser.mjs')],{cwd:ROOT,env:browserEnvironment(process.env,{
      BASE:ORIGINS.staging,UI_CONTROL_ROOT:CONTROL,WEATHERX_EXPECTED_RELEASE_ID:validateCandidate(c).releaseId,UI_EXPECTED_SOURCE_SHA:c.sourceSha,
      UI_MODEL_BROWSER_OUTPUT:resolve(process.env.RUNNER_TEMP,'ui-model-browser.json'),...coreReceiptRedaction(c.profile)})});
    if(stage==='staging'&&coreReleaseProfile(c.profile))reportRepeatedCoreCheck(process.env.RUNNER_TEMP,process.env.GITHUB_STEP_SUMMARY);
    if(accountQualificationRequired(stage,phase,c.profile))await runAccountQualification({candidate:c,
      releaseId:validateCandidate(c).releaseId,runnerTemp:process.env.RUNNER_TEMP,controlRoot:CONTROL,...accountHarnessRedaction(c.profile)});
    if(publicCombinedProfile(c.profile))runPublicReleaseJourneys({runnerTemp:process.env.RUNNER_TEMP,
      controlRoot:CONTROL,stage,sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId});
  }
}
async function retain() {
  const c=candidate(), out=resolve(process.env.RUNNER_TEMP,'ui-sealed');
  let compressionProof,accountProof,publicProof;
  const selection=requireStagingApproval(c,process.env);
  const wind100=candidateWind100(c,process.env);
  assert.deepEqual(c.qualification?.wind100,wind100??undefined,'staging Wind100 qualification binding differs from receipt');
  if(selectionProfile(c.profile)){assert.equal(c.qualification?.modelSelectionSha256,c.profile.modelSelectionSha256);assert.equal(c.qualification?.modelBrowserModels,selection.entries.length);assert.match(c.qualification?.modelBrowserReceiptSha256??'',/^[a-f0-9]{64}$/);}
  if(coreReleaseProfile(c.profile)){assert.equal(c.qualification?.coreProfile,c.profile.releaseRosterCore);assert.equal(c.qualification?.coreBrowserModels,2);assert.match(c.qualification?.coreBrowserReceiptSha256??'',/^[a-f0-9]{64}$/);}
  if(c.profile.account){accountProof=await readAccountProof({runnerTemp:process.env.RUNNER_TEMP,controlRoot:CONTROL,
    sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId,requireFresh:false});requireAccountQualificationBinding(c,accountProof);}
  if(publicCombinedProfile(c.profile)){publicProof=readPublicJourneyProof({runnerTemp:process.env.RUNNER_TEMP,
    controlRoot:CONTROL,stage:'staging',sourceSha:c.sourceSha,releaseId:validateCandidate(c).releaseId,requireFreshWind:false});
    requirePublicJourneyBinding(c,publicProof);}
  if(staticCompressionProfile(c.profile)){
    const manifest=validateCompressionFiles(c.files,true);
    assert.equal(c.qualification?.staticCompressionSealSha256,manifest.sealSha256);
    assert.equal(c.qualification?.staticCompressionAssets,manifest.selectedPaths.length);
    assert.match(c.qualification?.staticCompressionWireSha256??'',/^[a-f0-9]{64}$/);
    compressionProof=readFileSync(resolve(process.env.RUNNER_TEMP,'ui-compression-wire.json'));
    assert.equal(hash(compressionProof),c.qualification.staticCompressionWireSha256,'wire receipt changed after qualification');
  }
  mkdirSync(out,{mode:0o700});
  writeFileSync(resolve(out,'candidate.wxui'),seal(c,process.env.UI_CANDIDATE_KEY),{mode:0o600});
  // Controller-produced public paths/hashes/cache observations only; no bodies, server code,
  // request headers or credentials. Preserve the exact proof bound into the encrypted candidate.
  if(compressionProof)writeFileSync(resolve(out,'compression-wire.json'),compressionProof,{mode:0o600});
  if(accountProof)writeFileSync(resolve(out,'account-qualification.json'),accountProof.bytes,{flag:'wx',mode:0o600});
  if(publicProof)writeFileSync(resolve(out,'public-release-journeys.json'),publicProof.bytes,{flag:'wx',mode:0o600});
  const summary={sourceSha:c.sourceSha,stagingRunId:c.runId,attempt:c.attempt,artifactDigest:c.artifactDigest,
    deploymentId:c.qualification.deploymentId,qualifiedAt:c.qualification.qualifiedAt,releaseProfile:releaseProfileName(c.profile)};
  save(resolve(out,'summary.json'),summary);
  if(process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### Qualified UI candidate\n\nSource: \`${c.sourceSha}\`\n\nStaging run: \`${c.runId}\`\n\nArtifact digest: \`${c.artifactDigest}\`\n\nProduction remains unchanged.\n`,{flag:'a'});
}
async function runRecords() {
  const id = process.env.STAGING_RUN_ID;
  assert.match(id ?? '', /^[1-9][0-9]{0,19}$/);
  const r=await gh(`actions/runs/${id}`), a=await gh(`actions/runs/${id}/artifacts?per_page=100`);
  // The automatic path names the attempt that just succeeded; a later re-run is never substituted.
  if(process.env.STAGING_RUN_ATTEMPT) assert.equal(String(r.run_attempt),process.env.STAGING_RUN_ATTEMPT,'staging run has a different attempt than the routed one');
  assert.ok(a.total_count<=100,'too many artifacts'); return {r,artifacts:a.artifacts};
}
async function auditRun(c) {
  const {r,artifacts}=await runRecords();
  eligibleRun(r,artifacts,{runId:process.env.STAGING_RUN_ID,sourceSha:process.env.ATMOS_SHA,
    digest:process.env.CANDIDATE_DIGEST,pipelineDigest:pipelineDigest(c.profile),candidate:c});
  git(['fetch','--no-tags','origin','main']);
  git(['merge-base','--is-ancestor',r.head_sha,'origin/main']);
}
async function download() {
  releaseGate(process.env); controller();
  const {r,artifacts}=await runRecords();
  assert.equal(r.repository?.full_name,REPOSITORY); assert.equal(r.path,'.github/workflows/ui-staging.yml');
  assert.equal(r.event,'workflow_dispatch'); assert.equal(r.head_branch,'main'); assert.equal(r.conclusion,'success');
  const name=`ui-candidate-${r.id}-${r.run_attempt}`, match=artifacts.filter(a=>a.name===name);
  assert.equal(match.length,1); assert.equal(match[0].expired,false);
  assert.ok(match[0].size_in_bytes < MAX_BYTES*2,'encrypted download exceeds limit');
  const out=resolve(process.env.RUNNER_TEMP,'ui-download'); mkdirSync(out,{mode:0o700});
  run('gh',['run','download',String(r.id),'--repo',REPOSITORY,'--name',name,'--dir',out],{env:{...process.env,GH_TOKEN:process.env.GITHUB_TOKEN}});
  const downloadedFiles=readdirSync(out).sort();
  assert.ok(downloadedFiles.every(name=>['account-qualification.json','candidate.wxui','public-release-journeys.json','summary.json'].includes(name)),
    'staging candidate artifact contains an unapproved file');
  assert.ok(statSync(resolve(out,'candidate.wxui')).size<MAX_BYTES*2);
  const c=unseal(readFileSync(resolve(out,'candidate.wxui')),process.env.UI_CANDIDATE_KEY);
  requireReleaseProfileBinding(c.profile);
  const expectedFiles=['candidate.wxui','summary.json'];
  if(c.profile.account)expectedFiles.push('account-qualification.json');
  if(publicCombinedProfile(c.profile))expectedFiles.push('public-release-journeys.json');
  assert.deepEqual(downloadedFiles,expectedFiles.sort());
  if(c.profile.account){
    const proofPath=resolve(out,'account-qualification.json'),proofStat=lstatSync(proofPath);
    assert.ok(proofStat.isFile()&&!proofStat.isSymbolicLink()&&proofStat.size>0&&proofStat.size<=1024*1024,
      'retained account qualification proof is invalid');
    const proofBytes=readFileSync(proofPath),proof=JSON.parse(proofBytes);
    assert.equal(hash(proofBytes),c.qualification?.accountProofSha256,
      'retained account qualification proof differs from candidate binding');
    assert.equal(proof.harnessSha256,c.qualification?.accountHarnessSha256,
      'retained account qualification harness differs from candidate binding');
  }
  if(publicCombinedProfile(c.profile)){
    const proofPath=resolve(out,'public-release-journeys.json'),proofStat=lstatSync(proofPath);
    assert.ok(proofStat.isFile()&&!proofStat.isSymbolicLink()&&proofStat.size>0&&proofStat.size<=PUBLIC_JOURNEY_PROOF_MAX_BYTES,
      'retained public journey proof is invalid');
    const proof=validatePublicJourneyProofBytes(readFileSync(proofPath),{stage:'staging',sourceSha:c.sourceSha,
      releaseId:validateCandidate(c).releaseId,requireFreshWind:false});
    requirePublicJourneyBinding(c,{...proof,harnessSha256:c.qualification?.publicJourneyHarnessSha256});
  }
  requireUiProductionProfile(c.profile);
  await auditRun(c); await exactStaging(c);
  save(stateFile(),c); restore(c,resolve(process.env.RUNNER_TEMP,'ui-promote-dist'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command,stage]=process.argv.slice(2);
  try {
    if(command==='gate') { releaseGate(process.env); controller(); assert.equal(git(['rev-parse','HEAD']),process.env.GITHUB_SHA); }
    else if(command==='build-gate') { buildGate(); controller(); }
    else if(command==='pack-build') pack();
    else if(command==='receive-build') await receiveBuild();
    else if(command==='preflight') await preflight(stage);
    else if(command==='build') await build();
    else if(command==='deploy') await deploy(stage);
    else if(command==='verify') await verify(stage);
    else if(command==='retain') await retain();
    else if(command==='download') await download();
    else if(command==='resolve-auto') await resolveAuto();
    else throw Error('unknown UI release command');
  } catch(error) { console.error(`UI release refused: ${error.message}`); process.exitCode=1; }
}
