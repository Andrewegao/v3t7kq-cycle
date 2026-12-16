// Exact, encrypted UI artifacts. No source trees, plaintext Worker bundles, or data archives
// may be uploaded to this public repository's Actions artifacts.
import assert from 'node:assert/strict';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import {BASELINE_PROFILE,validateProfile,validateCandidateSelection,validateCandidateTcSelection,requireUiProductionProfile,
  productionAccountProfile,publicLocaleBetaProfile,publicCombinedProfile,memberDisplayProfile,publicCombinedLearnedProfile,staticCompressionProfile,tcGuidanceProfile,validateWind100BuildProfile} from './ui-staging-models.mjs';
import {LANE_B_CONTRACT} from './production-account-contract.mjs';
import {PUBLIC_LOCALE_BETA_ATMOS_SHA,PUBLIC_LOCALE_BETA_RECEIPT,assertPublicLocaleBetaReady} from './ui-public-locale-beta.mjs';
import {PUBLIC_COMBINED_ATMOS_SHA,assertPublicCombinedReady,validateCombinedBuild} from './ui-public-combined.mjs';
import {fusionLearnedBuildReceipt,publicPageBuildReceipt} from './ui-public-combined-learned.mjs';
import {validateCompressionFiles} from './ui-static-compression.mjs';
import {requireAppTestQualification} from './ui-app-test-receipt.mjs';

export const CONTROL_SHA = '25c402db5149daa018e349a34a4beeba1f2dca45';
// Reviewed staging controller with the MapLibre 6-compatible exact Deck-layer diagnostic.
// This stays behind the candidate source so qualification executes trusted code while retaining
// the reviewed hazard-fallback and account-profile contracts.
export const STAGING_CONTROL_SHA = '4dafd26387d5917604deb7379a8d45a994fc5b67';
// Exact reviewed Atmos controller containing the TC release guard and browser harness.
// Candidate source must both descend from this commit and equal origin/master.
export const TC_CONTROL_SHA = 'f23664837274fc06a4a94b9bb0fc8d7fa1ee8c58';
export const REPOSITORY = 'Andrewegao/v3t7kq-cycle';
export const FREEZE_UNTIL = '2026-08-31T11:00:00Z';
export const MAX_BYTES = 96 * 1024 * 1024;
export const MAX_FILES = 5000;
// The retained z0-z5 basemap pyramid is a separately reviewed, fixed-shape package.
// Keep it outside the ordinary shell budget so adding application chunks cannot make
// an unchanged ground pyramid consume the shell's safety allowance.
export const MAX_GROUND_FILES = 1365;
// The staging-only compression manifest authenticates at most 512 sidecars.
// They do not consume the ordinary shell budget; the combined byte cap remains.
const MAX_COMPRESSION_SIDECARS = 512;
function retainedGroundTile(path) {
  const match = /^basemap-ground\/([0-5])\/(0|[1-9]\d*)\/(0|[1-9]\d*)\.jpg$/.exec(path);
  if (!match) return false;
  const z = Number(match[1]), edge = 2 ** z;
  return Number(match[2]) < edge && Number(match[3]) < edge;
}
function fileBudget(profile) {
  const compressed = staticCompressionProfile(profile);
  const ordinaryLimit = MAX_FILES;
  let ordinary = 0, ground = 0, sidecars = 0, manifests = 0;
  return path => {
    if (retainedGroundTile(path)) {
      assert.ok(++ground <= MAX_GROUND_FILES,
        `artifact exceeds retained ground file limit (${MAX_GROUND_FILES}): ${path}`);
    } else if (compressed && /^__wx_encoded\/[a-f0-9]{64}\.br$/.test(path)) {
      assert.ok(++sidecars <= MAX_COMPRESSION_SIDECARS, 'artifact exceeds compression sidecar file limit (512)');
    } else if (compressed && path === 'static-compression-manifest.json') {
      assert.ok(++manifests <= 1, 'artifact exceeds compression manifest file limit (1)');
    } else {
      assert.ok(++ordinary <= ordinaryLimit, `artifact exceeds ordinary file limit (${ordinaryLimit}): ${path}`);
    }
  };
}
export const hash = value => createHash('sha256').update(value).digest('hex');
export const PROFILE = BASELINE_PROFILE;
export function controlShaFor(profile = PROFILE) {
  validateProfile(profile);
  if(publicCombinedProfile(profile)) return assertPublicCombinedReady();
  // The staging-only member display profile runs its qualify harnesses from the combined profile's reviewed controller,
  // the one the source pin moves (with its controller inventory), not from the September staging controller.
  if(memberDisplayProfile(profile)) return assertPublicCombinedReady();
  if(publicLocaleBetaProfile(profile)) return assertPublicLocaleBetaReady();
  if(productionAccountProfile(profile)) return LANE_B_CONTRACT.requiredAtmosControllerSha;
  return tcGuidanceProfile(profile) ? TC_CONTROL_SHA : profile.stagingOnly ? STAGING_CONTROL_SHA : CONTROL_SHA;
}
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[1-9][0-9]{0,19}$/;
const MAGIC = Buffer.from('WXUI1\0');
const FORBIDDEN_DIRECTORIES = new Set([
  'data', 'data-atmos', 'point-series', 'functions', 'node_modules', '.git', '.hg', '.svn',
  '.github', '.codex', 'src', 'source', 'docs', 'ops', 'platform', 'tools', 'test', 'tests', 'scripts',
]);
const FORBIDDEN_BASENAME = /^(?:readme|dockerfile(?:\.[^/]*)?|makefile|rakefile|procfile|package(?:-lock)?\.json|(?:ts|js)config(?:\.[^/]*)?\.json|(?:vite|vitest|rollup|webpack|babel|eslint|prettier|postcss|tailwind)\.config\.[^/]+|wrangler(?:\.[^/]+)?|requirements(?:-[^/]+)?\.txt|gemfile(?:\.lock)?|pipfile(?:\.lock)?|go\.(?:mod|sum)|composer\.(?:json|lock)|bun\.lockb)$/i;
const FORBIDDEN_FILE = /(?:^|\/)(?:\.env(?:\..*)?|\.DS_Store|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:map|ts|tsx|jsx|mts|cts|mjs|cjs|vue|svelte|py|pyc|rb|php|go|rs|java|kt|swift|c|cc|cpp|cxx|h|hh|hpp|hxx|cs|fs|fsx|vb|scala|lua|pl|pm|r|dart|ex|exs|erl|hrl|clj|cljs|groovy|gradle|sh|bash|zsh|ps1|bat|cmd|sql|md|mdx|markdown|ya?ml|toml|ini|cfg|conf|jsonc|lock|diff|patch|pem|key|p12|pfx|crt|log|bak|orig|swp|tar|tgz|zip))(?:\.(?:br|gz))*$/i;
const COMPRESSION_SUFFIXES = /(?:\.(?:br|gz))+$/i;
const TEXT_FILE = /\.(?:css|csv|geojson|html?|js|json|svg|txt|webmanifest|xml)$/i;
const FORBIDDEN_CREDENTIAL_SIGNATURES = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/],
  ['stripe-live-secret', /\bsk_live_[A-Za-z0-9]{16,}\b/],
  ['openai-project-key', /\bsk-proj-[A-Za-z0-9_-]{20,}\b/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/],
];

function validatePublicFile(path, bytes) {
  if (/\.(?:js|css)$/i.test(path) && bytes.includes(Buffer.from('sourceMappingURL='))) {
    throw new Error(`public UI artifact must not reference source maps: ${path}`);
  }
  if (!TEXT_FILE.test(path)) return;
  const text = bytes.toString('utf8');
  const leaked = FORBIDDEN_CREDENTIAL_SIGNATURES.find(([, signature]) => signature.test(text));
  if (leaked) throw new Error(`public UI artifact contains a ${leaked[0]} signature: ${path}`);
}

export function gate(env, now = Date.now()) {
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'UI deployment must be manually requested');
  assert.equal(env.GITHUB_REF, 'refs/heads/main', 'only the protected workflow branch is permitted');
  assert.equal(env.UI_RELEASES_ENABLED, 'true', 'UI environment has not been explicitly enabled');
  assert.equal(env.UI_ISOLATION_APPROVED, 'true', 'credential and staging isolation review is required');
  const until = Date.parse(env.UI_DEPLOYMENT_HOLD_UNTIL);
  assert.ok(Number.isFinite(until), 'deployment hold must be explicitly configured');
  assert.ok(now >= Math.max(until, Date.parse(FREEZE_UNTIL)), 'deployment freeze is still active');
}

export function safePath(path, allowSecurityContact = false) {
  assert.ok(typeof path === 'string' && path.length <= 240 && /^[A-Za-z0-9_./@+-]+$/.test(path), 'unsafe artifact path');
  const parts = path.split('/');
  assert.ok(!path.startsWith('/') && parts.every(p => p && p !== '.' && p !== '..'), 'path traversal');
  assert.ok(!parts.some(part => part.startsWith('.')) || (allowSecurityContact && path === '.well-known/security.txt'), 'hidden artifact path prohibited');
  assert.ok(!parts.some(part => FORBIDDEN_DIRECTORIES.has(part.toLowerCase())), 'source/data archive prohibited');
  const basename = parts.at(-1).replace(COMPRESSION_SUFFIXES, '');
  assert.ok(!FORBIDDEN_BASENAME.test(basename) && !FORBIDDEN_FILE.test(path) && !/\.env/i.test(path),
    'private source/secret file prohibited');
  return path;
}

export function readTree(root, profile = PROFILE, allowSecurityContact = false) {
  assert.ok(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink(), 'artifact root must be a real directory');
  const files = [], countFile = fileBudget(profile); let total = 0;
  function walk(dir, prefix = '') {
    for (const name of readdirSync(dir).sort()) {
      const path = prefix + name, full = resolve(dir, name), stat = lstatSync(full);
      assert.ok(!stat.isSymbolicLink(), 'symlink prohibited');
      if (stat.isDirectory()) {
        if (!(allowSecurityContact && path === '.well-known')) safePath(path);
        walk(full, path + '/');
      }
      else {
        safePath(path, allowSecurityContact);
        assert.ok(stat.isFile(), 'special file prohibited');
        total += stat.size;
        assert.ok(total <= MAX_BYTES, `artifact exceeds byte limit (${MAX_BYTES}): ${path}`);
        countFile(path);
        const bytes = readFileSync(full);
        validatePublicFile(path, bytes);
        files.push({ path, bytes: bytes.length, sha256: hash(bytes), base64: bytes.toString('base64') });
      }
    }
  }
  walk(root);
  return files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function validateFiles(files, profile = PROFILE, allowSecurityContact = false) {
  const compressed = staticCompressionProfile(profile), countFile = fileBudget(profile);
  const ordinaryLimit=MAX_FILES;
  assert.ok(Array.isArray(files) && files.length > 0
    && files.length <= ordinaryLimit + MAX_GROUND_FILES + (compressed ? MAX_COMPRESSION_SIDECARS + 1 : 0),
  'invalid file inventory');
  const seen = new Set(); let total = 0;
  for (const file of files) {
    safePath(file.path, allowSecurityContact);
    countFile(file.path);
    assert.ok(!seen.has(file.path), 'duplicate path'); seen.add(file.path);
    assert.ok(Number.isSafeInteger(file.bytes) && file.bytes >= 0, 'invalid file size');
    total += file.bytes; assert.ok(total <= MAX_BYTES, 'artifact exceeds byte limit');
    assert.ok(typeof file.base64 === 'string' && file.base64.length <= Math.ceil(MAX_BYTES / 3) * 4);
    const raw = Buffer.from(file.base64, 'base64');
    assert.equal(raw.toString('base64'), file.base64, 'noncanonical file encoding');
    assert.equal(raw.length, file.bytes); assert.equal(hash(raw), file.sha256, 'file hash mismatch');
    validatePublicFile(file.path, raw);
    for (const parent of file.path.split('/').slice(0,-1).map((_,i,a) => a.slice(0,i+1).join('/'))) {
      assert.ok(!files.some(f => f.path === parent), 'file/directory collision');
    }
  }
  for (const path of ['index.html', '_worker.js', '_routes.json', 'health/release.json']) assert.ok(seen.has(path), `missing ${path}`);
  const inventory = files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })).sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { inventory, digest: hash(JSON.stringify(inventory)) };
}

// Main-site candidates (weatherx.org and its staging) carry one reviewed dot path, the public contact at
// .well-known/security.txt, as Road, Sea and Air do. Build, seal, unseal, restore, upload and promotion all read
// through these two, so no later step refuses a candidate an earlier one accepted. Every other dot path stays refused.
export const readSiteTree = (root, profile = PROFILE) => readTree(root, profile, true);
export const validateSiteFiles = (files, profile = PROFILE) => validateFiles(files, profile, true);

export function createCandidate(root, context) {
  const profile = context.profile ?? PROFILE;
  const files = readSiteTree(root, profile), { digest } = validateSiteFiles(files, profile);
  const candidate = { schemaVersion: 1, controlSha: controlShaFor(profile), profile,
    sourceSha: context.sourceSha, runId: context.runId, attempt: context.attempt,
    workflowSha: context.workflowSha, pipelineDigest: context.pipelineDigest, artifactDigest: digest, files };
  validateCandidate(candidate);
  return candidate;
}

export function validateCandidate(candidate) {
  assert.equal(candidate.schemaVersion, 1);
  validateProfile(candidate.profile);
  assert.equal(candidate.controlSha, controlShaFor(candidate.profile), 'unreviewed release controller');
  assert.match(candidate.sourceSha, SHA); assert.match(candidate.workflowSha, SHA);
  assert.match(candidate.runId, ID); assert.match(candidate.attempt, ID);
  assert.match(candidate.pipelineDigest, DIGEST);
  assert.equal(validateSiteFiles(candidate.files, candidate.profile).digest, candidate.artifactDigest, 'inventory mismatch');
  validateCandidateSelection(candidate);
  validateCandidateTcSelection(candidate);
  validateCompressionFiles(candidate.files,staticCompressionProfile(candidate.profile));
  const receipt = JSON.parse(Buffer.from(candidate.files.find(f => f.path === 'health/release.json').base64, 'base64'));
  if(publicCombinedProfile(candidate.profile)){
    assertPublicCombinedReady();
    assert.equal(candidate.sourceSha,PUBLIC_COMBINED_ATMOS_SHA,'combined production Lab source differs from reviewed pin');
    const learned=publicCombinedLearnedProfile(candidate.profile);
    validateCombinedBuild(receipt,candidate.files,learned?fusionLearnedBuildReceipt():null,
      learned?publicPageBuildReceipt():{});
  }else if(publicLocaleBetaProfile(candidate.profile)){
    assertPublicLocaleBetaReady();
    assert.equal(candidate.sourceSha,PUBLIC_LOCALE_BETA_ATMOS_SHA,'public RU/KK beta source differs from reviewed pin');
    assert.deepEqual(receipt.buildProfile,{...LANE_B_CONTRACT.buildReceipt,localeBeta:PUBLIC_LOCALE_BETA_RECEIPT},
      'public RU/KK beta build receipt differs from the approved account beta profile');
  }else if(productionAccountProfile(candidate.profile)){
    assert.deepEqual(receipt.buildProfile,LANE_B_CONTRACT.buildReceipt,
      'production account build receipt differs from the Lane B contract');
  }else if(candidate.profile.account){
    const expected={product:'lab',platformAccount:'1',platformDataAuth:'public'};
    if(Object.hasOwn(receipt.buildProfile??{},'wind100'))expected.wind100=validateWind100BuildProfile(receipt.buildProfile.wind100);
    assert.deepEqual(receipt.buildProfile,expected,'account staging build receipt differs from approved profile');
  }else if(receipt.buildProfile!==undefined){
    assert.equal(receipt.buildProfile?.wind100,undefined,'staging Wind100 receipt cannot enter another profile');
    assert.ok(['0','unspecified'].includes(receipt.buildProfile?.platformAccount),
      'account-enabled receipt cannot be relabeled as an account-off candidate');
  }
  assert.equal(receipt.gitSha, candidate.sourceSha);
  assert.equal(receipt.workflowRunId, candidate.runId);
  assert.equal(receipt.releaseId, `git-${candidate.sourceSha.slice(0,12)}-run-${candidate.runId}`);
  // build-release-receipt intentionally excludes the retained ground package from
  // its shell timing digest. The candidate inventory still hashes and authenticates
  // every ground tile through artifactDigest; mirror only the receipt's scope here.
  const shell = candidate.files.filter(f => f.path !== 'health/release.json' && !f.path.startsWith('basemap-ground/'))
    .sort((a,b) => a.path < b.path ? -1 : 1);
  const digest = createHash('sha256');
  for (const f of shell) digest.update(f.path).update('\0').update(String(f.bytes)).update('\0').update(Buffer.from(f.base64,'base64')).update('\0');
  assert.equal(digest.digest('hex'), receipt.shellSha256, 'source receipt shell hash mismatch');
  assert.equal(receipt.shellFileCount, shell.length); assert.equal(receipt.shellBytes, shell.reduce((n,f)=>n+f.bytes,0));
  assert.equal(receipt.indexSha256, candidate.files.find(f => f.path === 'index.html').sha256);
  return receipt;
}

function keyBytes(key) {
  // A dedicated random key shared only by the two UI environments. Never a CF/API token.
  assert.ok(typeof key === 'string' && /^[a-f0-9]{64}$/.test(key), 'UI_CANDIDATE_KEY must be a 32-byte hex key');
  return Buffer.from(key, 'hex');
}
export function seal(candidate, key) {
  validateCandidate(candidate);
  assert.ok(candidate.qualification, 'cannot retain an unqualified candidate');
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', keyBytes(key), iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(JSON.stringify(candidate)), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}
export function unseal(bytes, key) {
  assert.ok(bytes.length > 34 && bytes.length <= MAX_BYTES * 2, 'invalid encrypted artifact size');
  assert.ok(bytes.subarray(0,6).equals(MAGIC), 'invalid encrypted artifact format');
  const cipher = createDecipheriv('aes-256-gcm', keyBytes(key), bytes.subarray(6,18));
  cipher.setAAD(MAGIC); cipher.setAuthTag(bytes.subarray(18,34));
  const candidate = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(34)), cipher.final()]));
  validateCandidate(candidate); return candidate;
}

export function restore(candidate, root) {
  validateCandidate(candidate);
  // Refuse an existing destination. No overlays, stale files, symlink ancestors or partial reuse.
  assert.ok(lstatSync(dirname(root)).isDirectory() && !lstatSync(dirname(root)).isSymbolicLink());
  mkdirSync(root, { mode: 0o700 });
  for (const file of candidate.files) {
    const full = resolve(root, file.path);
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    writeFileSync(full, Buffer.from(file.base64,'base64'), { flag: 'wx', mode: 0o600 });
  }
  assert.equal(validateSiteFiles(readSiteTree(root, candidate.profile), candidate.profile).digest, candidate.artifactDigest);
}

export function eligibleRun(run, artifacts, { runId, sourceSha, digest, pipelineDigest, candidate }, now = Date.now()) {
  requireUiProductionProfile(candidate.profile);
  assert.match(runId, ID); assert.match(sourceSha, SHA); assert.match(digest, DIGEST);
  assert.equal(String(run.id), runId); assert.equal(run.repository?.full_name, REPOSITORY);
  assert.equal(run.path, '.github/workflows/ui-staging.yml');
  assert.equal(run.event, 'workflow_dispatch'); assert.equal(run.head_branch, 'main');
  assert.equal(run.status, 'completed'); assert.equal(run.conclusion, 'success');
  assert.equal(candidate.runId, runId); assert.equal(candidate.attempt, String(run.run_attempt));
  assert.equal(candidate.workflowSha, run.head_sha); assert.equal(candidate.sourceSha, sourceSha);
  assert.equal(candidate.artifactDigest, digest); assert.equal(candidate.pipelineDigest, pipelineDigest, 'release policy changed: stage again');
  const matches = artifacts.filter(a => a.name === `ui-candidate-${runId}-${run.run_attempt}`);
  assert.equal(matches.length, 1, 'a unique exact-attempt candidate is required');
  assert.equal(matches[0].expired, false); assert.ok(Date.parse(matches[0].expires_at) > now, 'candidate expired');
  const q = candidate.qualification;
  assert.equal(q?.origin, 'https://staging.weatherx.org'); assert.equal(q?.artifactDigest, digest);
  requireAppTestQualification(q, candidate.profile); assert.equal(q?.weatherLab, true); assert.equal(q?.builtRuntime, true);
  assert.equal(q?.probes, 3); assert.match(q?.deploymentId ?? '', /^[a-f0-9-]{36}$/);
  assert.ok(Date.parse(q.qualifiedAt) <= now && now - Date.parse(q.qualifiedAt) < 30 * 86400000, 'staging qualification is stale');
  if(publicCombinedProfile(candidate.profile)){
    assert.match(q?.publicJourneyProofSha256 ?? '', DIGEST, 'public journey proof binding is missing');
    assert.match(q?.publicJourneyHarnessSha256 ?? '', DIGEST, 'public journey harness binding is missing');
    assert.deepEqual(q?.publicJourneyViewports, ['desktop','mobile'], 'public journey viewport coverage is missing');
    assert.deepEqual(q?.publicJourneyIdentity, {
      sourceSha:candidate.sourceSha,releaseId:validateCandidate(candidate).releaseId,
      indexSha256:candidate.files.find(file=>file.path==='index.html').sha256,
      billingUiEnabled:false,introEnabled:true,
    }, 'public journey identity differs from the retained candidate');
  }
  return matches[0];
}
