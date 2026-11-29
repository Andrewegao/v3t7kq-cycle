// Reapply Pages bindings to one previously promoted build. Normal promotions stay on ui-release.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gate, restore, validateCandidate } from './ui-candidate.mjs';
import { profileFor } from './ui-staging-models.mjs';
import { verifyProductionGround } from './ui-production-ground.mjs';
import {
  controller, pagesProjectMetadata, publicModes, uploadPreparedCandidate,
  validateProjectSnapshot, validateWind100BuildReceipt, verifyPreparedSite, verifyWeatherFeeds,
} from './ui-release.mjs';

const workflow = 'Andrewegao/v3t7kq-cycle/.github/workflows/ui-rebind-current.yml@refs/heads/main';
const profile = 'production-account-ru-kk-wind100-onboarding-v2';
const origin = 'https://weatherx.org';
const project = 'atmos-platform';
const previous = 'e79c8dcc-84db-4a1b-b248-959319786b1a';
const source = '43a451dfa423600c1bbe376ce3c0f26ce491a769';
const digest = 'd86fc69c3101b3766d58018150b116b2cc109ff6a02d5b2590bc230f47cc6139';

export function checkRebindContext(env, now = Date.now()) {
  gate(env, now);
  assert.equal(env.GITHUB_WORKFLOW_REF, workflow);
  assert.equal(env.GITHUB_JOB, 'rebind');
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(env.GITHUB_WORKFLOW_SHA, env.GITHUB_SHA);
  assert.match(env.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
  assert.equal(env.STAGING_RUN_ID, '44914682406');
  assert.equal(env.STAGING_RUN_ATTEMPT, '1');
  assert.equal(env.MODEL_SELECTION_SHA256, profile);
  assert.equal(env.ATMOS_SHA, source);
  assert.equal(env.CANDIDATE_DIGEST, digest);
  assert.equal(env.REBIND_PREVIOUS, previous);
  assert.equal(env.REBIND_CONFIRM, 'REBIND-CENTRAL:' + previous);
}

function checkCandidate(c) {
  const receipt = validateCandidate(c);
  assert.deepEqual(c.profile, profileFor(profile));
  assert.equal(c.sourceSha, source);
  assert.equal(c.artifactDigest, digest);
  assert.equal(receipt.releaseId, 'git-43a451dfa423-run-44914682406');
  validateWind100BuildReceipt(c.profile, receipt);
  verifyProductionGround(c.files);
}

async function snapshot(stage) {
  assert.equal(stage, 'production');
  assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID, 'a89f9a1af485021fbc60a68b163c7c6e');
  assert.ok(process.env.CLOUDFLARE_API_TOKEN);
  assert.match(process.env.UI_PAGES_CONFIG_SHA256 ?? '', /^[a-f0-9]{64}$/);
  const metadata = await pagesProjectMetadata(stage, process.env.CLOUDFLARE_API_TOKEN);
  assert.equal(metadata.success, true);
  return validateProjectSnapshot(stage, metadata.result, process.env.UI_PAGES_CONFIG_SHA256);
}

async function main(command) {
  checkRebindContext(process.env);
  controller();
  if (command === 'gate') return;
  const {prepareRebindArchive, verifyRebindOrigins} = await import('./ui-rebind-archive.mjs');
  const temp = process.env.RUNNER_TEMP;
  const state = resolve(temp, 'ui-candidate.json');
  if (command === 'prepare') {
    assert.ok(!process.env.CLOUDFLARE_API_TOKEN);
    const c = await prepareRebindArchive();
    checkCandidate(c);
    await verifyRebindOrigins();
    restore(c, resolve(temp, 'ui-promote-dist'));
    writeFileSync(state, JSON.stringify(c), {mode:0o600, flag:'wx'});
    return;
  }
  assert.ok(['publish','verify'].includes(command), 'unknown maintenance step');
  assert.ok(!process.env.UI_CANDIDATE_KEY, 'archive key present during publication');
  const c = JSON.parse(readFileSync(state));
  checkCandidate(c);
  const current = await snapshot('production');
  const id = current.canonical_deployment.id;
  await verifyRebindOrigins();
  if (command === 'verify') {
    const phase = process.env.RELEASE_GUARD_PHASE;
    assert.ok(phase === 'rollback' || phase === 'candidate', 'requires a guarded verification phase');
    if (phase === 'rollback') assert.equal(id, previous);
    else assert.notEqual(id, previous);
    await publicModes(origin,c.profile,phase);
    await verifyPreparedSite('production',c,phase);
    return;
  }
  assert.equal(id, previous, 'maintenance authorization no longer matches the live deployment');
  await publicModes(origin,c.profile,'preflight');
  verifyWeatherFeeds('production',c.profile);
  const newId = await uploadPreparedCandidate('production',c,{
    snapshot, requiredPrevious:previous,
    verificationCommand:[process.execPath,fileURLToPath(import.meta.url),'verify'],
  });
  const dir = resolve(temp,'ui-rebind');
  mkdirSync(dir,{recursive:true,mode:0o700});
  writeFileSync(resolve(dir,'success.json'), JSON.stringify({
    source,artifactDigest:digest,project,previousDeploymentId:previous,candidateDeploymentId:newId,
  }), {mode:0o600,flag:'wx'});
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv[2]).catch(error => { console.error('Central binding maintenance refused:',error.message); process.exitCode=1; });
}
