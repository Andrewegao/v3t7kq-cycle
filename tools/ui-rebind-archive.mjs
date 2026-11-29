// One approved, previously promoted artifact. None of the identifiers are caller inputs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPOSITORY, MAX_BYTES, hash, unseal, eligibleRun, validateCandidate } from './ui-candidate.mjs';
import { profileFor } from './ui-staging-models.mjs';
import { requireAccountQualificationBinding } from './ui-staging-account-proof.mjs';
import { requirePublicJourneyBinding, validatePublicJourneyProofBytes } from './ui-public-release-journeys.mjs';
import { validateGuardSuccessReceiptBytes } from './ui-release.mjs';

export const REBIND = Object.freeze({
  sourceSha: '43a451dfa423600c1bbe376ce3c0f26ce491a769',
  releaseId: 'git-43a451dfa423-run-44914682406',
  profileName: 'production-account-ru-kk-wind100-onboarding-v2',
  artifactDigest: 'd86fc69c3101b3766d58018150b116b2cc109ff6a02d5b2590bc230f47cc6139',
  indexSha256: 'c91527183dce9785ca92a1a630daee3561e5b5f89a3132481e4a344ad6d97f59',
  receiptSha256: '0288003e0c0409ee09f9d47346b0d93576833a18cab87ff80df7a3c644c8fd11',
  previousDeploymentId: 'e79c8dcc-84db-4a1b-b248-959319786b1a',
  stagingDeploymentId: '16ff957e-df19-40f6-a52f-b778f34e8985',
  productionImmutableOrigin: 'https://e79c8dcc.atmos-platform-dnp.pages.dev',
  stagingImmutableOrigin: 'https://16ff957e.weatherx-platform-staging.pages.dev',
  stagingRunId: '44914682406',
  productionRunId: '44916506833',
  workflowSha: '8f18f61f36eb13fe87c3116ef5f7263c94993530',
  // Independently computed over the 36 policy blobs at workflowSha + the canonical public profile.
  historicalPipelineDigest: '456a55f01d274096d532345a7ba59ee69044f99b163a1831eb16b0302bb111be',
});
const archiveInputs = Object.freeze({
  candidate: { id: 14711742127, stage: 'staging', name: 'ui-candidate-44914682406-1', size: 57627436, digest: 'f4d89e0551d95f9cf6cbb97329b622af4b022482f3b262af16b722978b530a39' },
  staging: { id: 14711747096, stage: 'staging', name: 'ui-staging-incidents-44914682406-1', size: 6429, digest: '606136a84e3de633c12978e00095fd82e55358d8ef2f74ed1da62e81134d1b01' },
  production: { id: 14712406878, stage: 'production', name: 'ui-production-incidents-44916506833-1', size: 6451, digest: 'c030a1f8daffe09f45a4e618fa63ae9ff2b8a63775f048abff7d584ad533fd79' },
});
const repoId = 1301196656;
const workflowRef = REPOSITORY + '/.github/workflows/ui-rebind-current.yml@refs/heads/main';
const previous = { production: '4b2cba05-3cc8-4d60-8ea9-90b0b3e3de78', staging: '379dad39-aec1-4801-aca9-83e36073b7b1' };
const target = { production: 'atmos-platform', staging: 'weatherx-platform-staging' };
const deployment = { production: REBIND.previousDeploymentId, staging: REBIND.stagingDeploymentId };
const runId = { production: REBIND.productionRunId, staging: REBIND.stagingRunId };
const jobId = { production: 136883252878, staging: 136880866919 };
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function validateArchiveContext(env) {
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_REF_PROTECTED, 'true');
  assert.equal(env.GITHUB_WORKFLOW_REF, workflowRef);
  assert.equal(env.GITHUB_JOB, 'rebind');
  assert.match(env.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
  assert.ok(env.GITHUB_TOKEN && env.UI_CANDIDATE_KEY && env.RUNNER_TEMP, 'protected archive inputs are missing');
  assert.ok(!env.CLOUDFLARE_API_TOKEN, 'archive preparation must not have Pages write access');
}

// Keep the candidate decryption key outside all child processes, including git and unzip.
function childEnvironment() {
  return { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C', LC_ALL: 'C' };
}
function github(path, limit = 1024 * 1024) {
  try {
    return execFileSync('gh', ['api', 'repos/' + REPOSITORY + '/' + path], {
      env: { ...childEnvironment(), GH_TOKEN: process.env.GITHUB_TOKEN }, timeout: 180000,
      stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: limit,
    });
  } catch { throw new Error('Unable to read fixed GitHub release evidence: ' + path); }
}
const metadata = path => JSON.parse(github(path));
const eq = (actual, expected, message) => assert.deepEqual(actual, expected, message);

export function validateArchiveRun(stage, run, job) {
  assert.ok(Object.hasOwn(target, stage));
  eq([String(run.id), run.repository?.id, run.repository?.full_name, run.head_repository?.id,
      run.head_branch, run.head_sha, run.run_attempt, run.status, run.conclusion],
    [runId[stage], repoId, REPOSITORY, repoId, 'main', REBIND.workflowSha, 1, 'completed', 'success'], 'historical workflow identity changed');
  eq([run.path, run.event], stage === 'production' ? ['.github/workflows/ui-release.yml', 'workflow_run']
    : ['.github/workflows/ui-staging.yml', 'workflow_dispatch'], 'wrong historical workflow');
  eq([job.id, String(job.run_id), job.run_attempt, job.head_sha, job.name, job.status, job.conclusion],
    [jobId[stage], runId[stage], 1, REBIND.workflowSha, stage === 'production' ? 'promote' : 'qualify', 'completed', 'success'],
    'historical protected job differs');
}

export function validateOriginalApproval(approvals, envDeployment, statuses) {
  assert.ok(approvals.some(a => a.state === 'approved' && a.user?.id === 68912443 &&
    a.environments?.some(e => e.name === 'ui-production')), 'original ui-production approval absent');
  eq([envDeployment.id, envDeployment.repository_url, envDeployment.environment, envDeployment.task, envDeployment.ref, envDeployment.sha],
    [7964999749, 'https://api.github.com/repos/' + REPOSITORY, 'ui-production', 'deploy', 'main', REBIND.workflowSha]);
  const logUrl = 'https://github.com/' + REPOSITORY + '/actions/runs/' + REBIND.productionRunId + '/job/' + jobId.production;
  assert.ok(statuses.some(s => s.environment === 'ui-production' && s.state === 'success' && s.log_url === logUrl),
    'previous successful production environment deployment is not tied to the protected promote job');
}

export function validateArchiveMetadata(kind, art, now = Date.now()) {
  assert.ok(Object.hasOwn(archiveInputs, kind));
  const pin = archiveInputs[kind];
  eq([art.id, art.name, art.size_in_bytes, art.digest, art.expired, String(art.workflow_run?.id),
      art.workflow_run?.head_sha, art.workflow_run?.head_branch, art.workflow_run?.repository_id, art.workflow_run?.head_repository_id],
    [pin.id, pin.name, pin.size, 'sha256:' + pin.digest, false, runId[pin.stage], REBIND.workflowSha, 'main', repoId, repoId],
    'artifact metadata differs from reviewed archive');
  assert.ok(Date.parse(art.expires_at) > now, 'artifact retention expired');
}

// The entire ZIP must match its reviewed hash before unzip sees any bytes. All reads select
// literal, code-owned member names and return bounded bytes, never extracting paths to disk.
function readArchive(kind, scratch) {
  const pin = archiveInputs[kind];
  const art = metadata('actions/artifacts/' + pin.id);
  validateArchiveMetadata(kind, art);
  const bytes = github('actions/artifacts/' + pin.id + '/zip', pin.size + 1);
  assert.equal(bytes.length, pin.size, 'unexpected artifact download size');
  assert.equal(hash(bytes), pin.digest, 'GitHub artifact ZIP digest mismatch');
  const zip = join(scratch, kind + '.zip');
  writeFileSync(zip, bytes, { flag: 'wx', mode: 0o600 });
  function unzip(args, maxBuffer) {
    return execFileSync('unzip', args, { env: childEnvironment(), maxBuffer, timeout: 60000,
      stdio: ['ignore','pipe','pipe'] });
  }
  return { art, members: unzip(['-Z1', zip], 4096).toString().trimEnd().split('\n'),
    read: (name, limit = 1024 * 1024) => unzip(['-p', zip, name], limit) };
}

export function validateOriginalTransaction(stage, txn, guardBytes) {
  assert.ok(Object.hasOwn(target, stage));
  eq([txn.schemaVersion, txn.stage, txn.project, txn.status, txn.sourceSha, txn.releaseId, txn.artifactDigest,
      txn.candidateDeploymentId, txn.expectedPreviousDeploymentId, txn.rollbackDeploymentId],
    [1, stage, target[stage], 'healthy', REBIND.sourceSha, REBIND.releaseId, REBIND.artifactDigest, deployment[stage], previous[stage], previous[stage]],
    'original guarded transaction is not the approved deployment');
  const guard = validateGuardSuccessReceiptBytes(guardBytes, { stage, sourceSha: REBIND.sourceSha,
    previousDeploymentId: previous[stage], releaseId: REBIND.releaseId, indexSha256: REBIND.indexSha256 });
  assert.equal(guard.candidateDeploymentId, deployment[stage], 'guard succeeded for a different deployment');
}

function verifyPastProductionAndStaging(scratch) {
  for (const stage of ['production','staging']) {
    const a = readArchive(stage, scratch);
    const tx = 'ui-deploy-transactions/' + stage;
    validateOriginalTransaction(stage, JSON.parse(a.read(tx + '.json')), a.read(tx + '-guard-success.json'));
    validatePublicJourneyProofBytes(a.read('ui-public-release-journeys/' + stage + '.json'), {
      stage, sourceSha: REBIND.sourceSha, releaseId: REBIND.releaseId, requireFreshWind: false,
    });
  }
}
export async function verifyRebindOrigins(fetcher = fetch) {
  for (const origin of ['https://weatherx.org', REBIND.productionImmutableOrigin, REBIND.stagingImmutableOrigin]) {
    for (const [path, digest] of [['/', REBIND.indexSha256], ['/health/release.json', REBIND.receiptSha256]]) {
      const response = await fetcher(origin + path, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000) });
      assert.ok(response.ok && !response.redirected && response.body, 'fixed release identity is unavailable at ' + origin + path);
      let length = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        length += chunk.length;
        assert.ok(length <= 1024 * 1024, 'public release identity exceeds byte limit');
        chunks.push(chunk);
      }
      assert.equal(hash(Buffer.concat(chunks)), digest, 'public bytes differ at ' + origin + path);
    }
  }
}
export async function prepareRebindArchive() {
  validateArchiveContext(process.env);
  const git = args => execFileSync('git', args, {cwd: repoRoot, env: childEnvironment(),
    stdio:['ignore','pipe','pipe'],timeout:30000}).toString().trim();
  assert.equal(git(['rev-parse','HEAD']), process.env.GITHUB_SHA);
  git(['merge-base','--is-ancestor', REBIND.workflowSha, 'HEAD']);
  const stagingRun = metadata('actions/runs/' + REBIND.stagingRunId);
  validateArchiveRun('staging', stagingRun, metadata('actions/jobs/' + jobId.staging));
  validateArchiveRun('production', metadata('actions/runs/' + REBIND.productionRunId), metadata('actions/jobs/' + jobId.production));
  validateOriginalApproval(metadata('actions/runs/' + REBIND.productionRunId + '/approvals'), metadata('deployments/7964999749'),
    metadata('deployments/7964999749/statuses'));
  const scratch = mkdtempSync(join(realpathSync(process.env.RUNNER_TEMP), 'wx-rebind-'));
  try {
    verifyPastProductionAndStaging(scratch);
    const a = readArchive('candidate', scratch);
    eq(a.members.sort(), ['account-qualification.json','candidate.wxui','public-release-journeys.json','summary.json'],
      'unexpected members in the candidate archive');
    const ciphertext = a.read('candidate.wxui', MAX_BYTES * 2);
    assert.equal(hash(ciphertext), 'e63274e3ae767b8090ac2f0ceca2f0c2ad53e78153642579162d4d2a9b5214df', 'sealed candidate changed');
    const c = unseal(ciphertext, process.env.UI_CANDIDATE_KEY);
    const receipt = validateCandidate(c);
    eq(c.profile, profileFor(REBIND.profileName));
    eligibleRun(stagingRun, [a.art], {runId: REBIND.stagingRunId, sourceSha: REBIND.sourceSha,
      digest: REBIND.artifactDigest, pipelineDigest: REBIND.historicalPipelineDigest, candidate:c});
    eq([c.qualification.deploymentId, receipt.releaseId, receipt.indexSha256,
        c.files.find(f=>f.path==='health/release.json')?.sha256],
      [REBIND.stagingDeploymentId, REBIND.releaseId, REBIND.indexSha256, REBIND.receiptSha256],
      'sealed files do not match the original release');
    const summary = JSON.parse(a.read('summary.json'));
    eq(summary, {sourceSha:REBIND.sourceSha,stagingRunId:REBIND.stagingRunId,attempt:'1',artifactDigest:REBIND.artifactDigest,
      deploymentId:REBIND.stagingDeploymentId,qualifiedAt:c.qualification.qualifiedAt,releaseProfile:REBIND.profileName});
    const account = a.read('account-qualification.json');
    requireAccountQualificationBinding(c, {sha256:hash(account), harnessSha256:JSON.parse(account).harnessSha256});
    const journeys = validatePublicJourneyProofBytes(a.read('public-release-journeys.json'), {
      stage:'staging',sourceSha:REBIND.sourceSha,releaseId:REBIND.releaseId,requireFreshWind:false,
    });
    requirePublicJourneyBinding(c,{...journeys,harnessSha256:c.qualification.publicJourneyHarnessSha256});
    return c;
  } finally { rmSync(scratch, { recursive:true, force:true }); }
}
