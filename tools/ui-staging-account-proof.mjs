import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants, closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hash } from './ui-candidate.mjs';
import { ACCOUNT_APPROVAL, browserEnvironment } from './ui-staging-models.mjs';

export const ACCOUNT_PROOF_FILE = 'ui-staging-account-proof.json';
export const ACCOUNT_PROOF_MAX_BYTES = 1024 * 1024;
export const ACCOUNT_FAILURE_RECEIPT_MAX_BYTES = 32 * 1024;
export const ACCOUNT_PROOF_MAX_AGE_MS = 10 * 60 * 1000;
export const ACCOUNT_PROOF_MAX_DURATION_MS = 16 * 60 * 1000;
export const ACCOUNT_QUALIFICATION_TIMEOUT_MS = 15 * 60 * 1000;
const HARNESS_RELATIVE = 'app/e2e/staging-account-qualification.mjs';
const STAGING_ORIGIN = 'https://staging.weatherx.org';
const ACCOUNT_CASES = Object.freeze(['live','fixture-401','fixture-503','fixture-timeout']);
const FAILURE_KINDS = /^(?:Error|AssertionError|TimeoutError|AbortError|TypeError|DOMException|TargetClosedError):(timeout|closed|qualification|other)$/;
const FAILURE_CHECKS = new Set([
  'release receipt returned','release receipt must be JSON','release receipt must identify Lab',
  'release receipt must identify account=1','release receipt must keep public weather data',
  'account qualification requires the Lab product lock','account surface was not exercised after weather readiness',
  'must issue exactly one bounded session request','live anonymous session must return 200',
  'timeout account request did not start','timeout account dialog opened too late',
  'timeout client deadline was not observed','timeout transport failure was not observed',
  'timeout transport failure was not an abort','timeout failure and unavailable UI were not synchronized',
  'timeout transport failure was not observed before dialog close',
  'qualification attempted a mutating request','uncaught page errors were observed',
  'console errors were observed','unexpected failed requests were observed',
  'weather cancellation count exceeded the bound',
  'account dialog retained heap exceeded the bound','account dialog retained documents exceeded the bound',
  'account dialog retained nodes exceeded the bound','account dialog retained listeners exceeded the bound',
  'repeated open/close must not refresh the session','cold+warm pair must issue one session read per navigation',
  'timing account session did not settle before the navigation boundary',
  'timing account session did not return anonymous success',
  'cold+warm pair requires anonymous session success',
  'warm page did not reuse a cached same-origin script or stylesheet',
  'Timeout',
]);
const FAILURE_CATEGORIES = new Set(['invalid-url','external','account-session','platform-api','weather-data','asset',
  'optional-overview-pbf','document','stylesheet','image','media','font','script','texttrack','xhr','fetch','eventsource',
  'websocket','manifest','other']);
const FAILURE_RESOURCE_TYPES = new Set(['document','stylesheet','image','media','font','script','texttrack','xhr','fetch',
  'eventsource','websocket','manifest','other']);
const FAILURE_NETWORK_KINDS = new Set(['timed-out','aborted','reset','refused','other']);
// Where a failed request went, for a public log. The harness already reduces these; every value is checked again here,
// and one that does not match is dropped, never shortened. Hosts: only names this repository already publishes, and the
// harness's fixed ':redacted' forms (an access-login redirect shows its provider, never the team). Any other host-shaped value prints as ':other', so no external name is ever shown.
const FAILURE_HOSTS = new Set(['weatherx.org','staging.weatherx.org','fusion-learned.weatherx.org','road.weatherx.org',
  ':redacted',':redacted.weatherx.org',':redacted.pages.dev',':redacted.workers.dev',':redacted.cloudflareaccess.com']);
const FAILURE_HOST_SHAPE = /^(?:(?:[a-z0-9-]{1,30}|:redacted)\.){1,8}[a-z][a-z0-9-]{1,29}(?::[0-9]{1,5})?$/;
// Paths: the harness's fixed words, run stamps, small numbers and tile names; anything else arrives as ':redacted'.
const FAILURE_PATH_WORDS = new Set([':redacted','api','assets','basemap-overview','data','data-atmos','ecmwf',
  'fusion-correction','fusion-learned','gfs','health','hrrr','icon','index.json','live-index.json',
  'live-members-index.json','members','members-index.json','platform','point-series','release.json','run','runs','v1','verify']);
const FAILURE_PATH_STAMP = /^20[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])(?:[01][0-9]|2[0-3])?$/;
const FAILURE_PATH_NUMBER = /^(?:[0-9]{1,3}|tile-[0-9]{1,5}(?:-[0-9]{1,5})?)(?:\.(?:bin|gz|json|pbf|png|wxb)){0,2}$/;
const FAILURE_PATH_TRUNCATED = '/:truncated';
const FAILURE_PATH_MAX_CHARS = 160;
const FAILURE_PATH_MAX_SEGMENTS = 8;
const FAILURE_PATH_MAX_NUMBERS = 3;
const LIFECYCLE_FIELDS = Object.freeze(['usedSize','backingStorageSize','documents','nodes','jsEventListeners']);
const LIFECYCLE_STAGES = /^(?:warm-baseline|after-[0-9]{1,3}-measured-cycles)$/;

function boundedRegularFile(path, limit, label) {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = fstatSync(descriptor, { bigint: true });
    assert.ok(before.isFile() && before.nlink === 1n && before.size > 0n && before.size <= BigInt(limit),
      `${label} must be one bounded regular file`);
    const allocation = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < allocation.length) {
      const count = readSync(descriptor, allocation, length, allocation.length - length, length);
      if (count === 0) break;
      length += count;
    }
    assert.ok(length <= limit, `${label} grew beyond its byte bound`);
    const after = fstatSync(descriptor, { bigint: true });
    assert.ok(before.dev === after.dev && before.ino === after.ino && before.size === after.size
      && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs,
    `${label} changed while it was read`);
    assert.equal(BigInt(length), before.size, `${label} byte count changed`);
    return Buffer.from(allocation.subarray(0, length));
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function instant(value, label) {
  assert.ok(typeof value === 'string', `${label} is missing`);
  const milliseconds = Date.parse(value);
  assert.ok(Number.isFinite(milliseconds), `${label} is invalid`);
  return milliseconds;
}

export function accountQualificationRequired(stage, phase, profile) {
  assert.ok(stage === 'staging' || stage === 'production', 'unknown UI target');
  assert.ok(phase === 'candidate' || phase === 'rollback', 'unknown UI verification phase');
  return stage === 'staging' && phase === 'candidate' && profile?.account === true;
}

export function accountProofPath(runnerTemp) {
  assert.ok(typeof runnerTemp === 'string' && resolve(runnerTemp) === runnerTemp,
    'account qualification requires an absolute runner temp');
  return resolve(runnerTemp, ACCOUNT_PROOF_FILE);
}

export function readAccountProofBytes(path) {
  return boundedRegularFile(path, ACCOUNT_PROOF_MAX_BYTES, 'account qualification proof');
}

export function accountQualificationEnvironment(env, { sourceSha, releaseId, outputPath }) {
  assert.match(sourceSha ?? '', /^[a-f0-9]{40}$/, 'account qualification source SHA is invalid');
  assert.match(releaseId ?? '', /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/,
    'account qualification release ID is invalid');
  assert.equal(resolve(outputPath), outputPath, 'account qualification output must be absolute');
  return browserEnvironment(env, {
    BASE: STAGING_ORIGIN,
    EXPECTED_SOURCE_SHA: sourceSha,
    EXPECTED_RELEASE_ID: releaseId,
    OUT: outputPath,
    QUALIFICATION_PROFILES: 'normal,slow',
    REPEATS: '2',
    LIFECYCLE_CYCLES: '30',
    WEATHER_TIMEOUT_MS: '90000',
    MAX_WEATHER_ABORTS: '20',
    WEATHER_EVIDENCE: 'live staging read-only transport',
  });
}

function expectedContext({ sourceSha, releaseId, harnessSha256 }) {
  return {
    candidateSourceSha: sourceSha,
    candidateReleaseId: releaseId,
    candidateOrigin: STAGING_ORIGIN,
    harnessSha256,
    profiles: ['normal', 'slow'],
    repeats: 2,
    minLifecycleCycles: 30,
    maxWeatherAborts: 20,
  };
}

function sanitizedReceipt(receipt) {
  // The pinned harness and validator define the nested metadata contract. Project its documented
  // top-level evidence fields so known browser and any future top-level diagnostics are not retained.
  const safe = {
    schemaVersion: receipt.schemaVersion,
    startedAt: receipt.startedAt,
    completedAt: receipt.completedAt,
    ok: receipt.ok,
    harnessSha256: receipt.harnessSha256,
    safety: receipt.safety,
    configuration: receipt.configuration,
    evidenceLabels: receipt.evidenceLabels,
    releaseProfiles: receipt.releaseProfiles,
    accountCases: receipt.accountCases,
    lifecycle: receipt.lifecycle,
    timings: receipt.timings,
    timingSummary: receipt.timingSummary,
    timingComparisons: receipt.timingComparisons,
    comparisonLimitation: receipt.comparisonLimitation,
    failures: receipt.failures,
  };
  return Buffer.from(`${JSON.stringify(safe, null, 2)}\n`);
}

function safeInstant(value) {
  if (typeof value !== 'string') return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function safeFailureHost(value) {
  if (typeof value !== 'string') return null;
  if (FAILURE_HOSTS.has(value)) return value;
  return FAILURE_HOST_SHAPE.test(value) ? ':other' : null;
}

function safeFailurePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/')
    || value.length > FAILURE_PATH_MAX_CHARS + FAILURE_PATH_TRUNCATED.length) return null;
  if (value === '/') return value;
  const kept=value.endsWith(FAILURE_PATH_TRUNCATED)?value.slice(0,-FAILURE_PATH_TRUNCATED.length):value;
  const segments=kept.slice(1).split('/');
  return kept.length <= FAILURE_PATH_MAX_CHARS && segments.length <= FAILURE_PATH_MAX_SEGMENTS
    && segments.every(segment=>FAILURE_PATH_WORDS.has(segment) || FAILURE_PATH_STAMP.test(segment)
      || FAILURE_PATH_NUMBER.test(segment))
    && segments.filter(segment=>/^[0-9]/.test(segment)).length <= FAILURE_PATH_MAX_NUMBERS ? value : null;
}

function boundedInteger(value, minimum, maximum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : null;
}

function safeFailureDetail(detail) {
  if (detail === null || typeof detail !== 'object' || Array.isArray(detail)
    || !FAILURE_CATEGORIES.has(detail.category) || !FAILURE_NETWORK_KINDS.has(detail.kind)
    || !FAILURE_RESOURCE_TYPES.has(detail.resourceType)) return null;
  const host=safeFailureHost(detail.host),path=safeFailurePath(detail.path);
  const status=boundedInteger(detail.status,100,599),locationHost=safeFailureHost(detail.locationHost);
  const elapsedMs=boundedInteger(detail.elapsedMs,0,ACCOUNT_PROOF_MAX_DURATION_MS);
  return {category:detail.category,kind:detail.kind,resourceType:detail.resourceType,
    ...(host===null?{}:{host}),...(path===null?{}:{path}),...(status===null?{}:{status}),
    ...(locationHost===null?{}:{locationHost}),...(elapsedMs===null?{}:{elapsedMs})};
}

function safeFailure(failure) {
  const kind=typeof failure?.kind === 'string' && FAILURE_KINDS.test(failure.kind)
    ? failure.kind : 'Error:other';
  const check=typeof failure?.check === 'string'
    && (FAILURE_CHECKS.has(failure.check) || FAILURE_KINDS.test(failure.check))
    ? failure.check : 'unclassified';
  const details=Array.isArray(failure?.details)
    ? failure.details.slice(0,8).map(safeFailureDetail).filter(Boolean) : [];
  return {kind,check,...(details.length?{details}:{})};
}

// Numbers only, under fixed names: without them a growth refusal cannot be told from a leak.
function safeLifecycle(lifecycle) {
  if (lifecycle === null || typeof lifecycle !== 'object' || Array.isArray(lifecycle)) return null;
  const counts=value=>Object.fromEntries(LIFECYCLE_FIELDS.map(field=>
    [field,Number.isSafeInteger(value?.[field])?value[field]:null]));
  return {
    measuredCycles:Number.isSafeInteger(lifecycle.measuredCycles)?lifecycle.measuredCycles:null,
    growth:counts(lifecycle.growth),bounds:counts(lifecycle.bounds),
    samples:(Array.isArray(lifecycle.samples)?lifecycle.samples:[]).slice(0,8).map(sample=>({
      stage:typeof sample?.stage === 'string' && LIFECYCLE_STAGES.test(sample.stage) ? sample.stage : null,
      ...counts(sample)})),
  };
}

export function sanitizeAccountFailureReceipt(bytes, context) {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= ACCOUNT_PROOF_MAX_BYTES,
    'failed account proof exceeds its byte bound');
  assert.match(context?.sourceSha ?? '', /^[a-f0-9]{40}$/,
    'account failure source SHA is invalid');
  assert.match(context?.releaseId ?? '', /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/,
    'account failure release ID is invalid');
  assert.match(context?.harnessSha256 ?? '', /^[a-f0-9]{64}$/,
    'account failure harness SHA-256 is invalid');
  let receipt;
  try { receipt=JSON.parse(bytes); }
  catch { throw new Error('failed account proof is not JSON'); }
  assert.ok(receipt !== null && typeof receipt === 'object' && !Array.isArray(receipt),
    'failed account proof must be an object');
  const expectedIdentity=receipt?.configuration?.expectedIdentity;
  const release=receipt?.releaseProfiles?.candidate;
  const completed=new Set(Array.isArray(receipt.accountCases)
    ? receipt.accountCases.map(row=>row?.name).filter(name=>ACCOUNT_CASES.includes(name)) : []);
  const diagnostic={
    schemaVersion:1,kind:'staging-account-qualification-failure',
    startedAt:safeInstant(receipt.startedAt),completedAt:safeInstant(receipt.completedAt),ok:false,
    harnessSha256:context.harnessSha256,
    identity:{candidateSourceSha:context.sourceSha,candidateReleaseId:context.releaseId,
      candidateOrigin:STAGING_ORIGIN},
    observed:{
      receiptSchemaMatches:receipt.schemaVersion===1,
      receiptReportedFailure:receipt.ok===false,
      harnessMatches:receipt.harnessSha256===context.harnessSha256,
      safetyAccountMutationsZero:receipt?.safety?.accountMutations===0,
      safetyScreenshotsZero:receipt?.safety?.screenshots===0,
      configuredOriginMatches:receipt?.configuration?.base===STAGING_ORIGIN,
      configuredIdentityMatches:expectedIdentity?.candidateSourceSha===context.sourceSha
        && expectedIdentity?.candidateReleaseId===context.releaseId
        && expectedIdentity?.baselineSourceSha===null && expectedIdentity?.baselineReleaseId===null,
      releaseProfileMatches:release?.sourceSha===context.sourceSha && release?.releaseId===context.releaseId
        && release?.product==='lab' && release?.platformAccount==='1' && release?.platformDataAuth==='public',
    },
    completedAccountCases:ACCOUNT_CASES.filter(name=>completed.has(name)),
    lifecycle:safeLifecycle(receipt.lifecycle),
    failures:(Array.isArray(receipt.failures)?receipt.failures:[]).slice(0,4).map(safeFailure),
  };
  const safe=Buffer.from(`${JSON.stringify(diagnostic,null,2)}\n`);
  assert.ok(safe.length>0 && safe.length<=ACCOUNT_FAILURE_RECEIPT_MAX_BYTES,
    'account failure receipt exceeds its byte bound');
  return {bytes:safe,sha256:hash(safe)};
}

export function validateAccountProofBytes(bytes, context, validateQualificationReceipt, now = Date.now()) {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= ACCOUNT_PROOF_MAX_BYTES,
    'account qualification proof exceeds its byte bound');
  assert.equal(typeof validateQualificationReceipt, 'function', 'pinned account qualification validator is missing');
  assert.match(context?.sourceSha ?? '', /^[a-f0-9]{40}$/, 'account qualification source SHA is invalid');
  assert.match(context?.releaseId ?? '', /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/,
    'account qualification release ID is invalid');
  assert.match(context?.harnessSha256 ?? '', /^[a-f0-9]{64}$/,
    'account qualification harness SHA-256 is invalid');
  let receipt;
  try { receipt = JSON.parse(bytes); }
  catch { throw new Error('account qualification proof is not JSON'); }
  assert.equal(receipt?.harnessSha256, context.harnessSha256,
    'account qualification proof names a different harness');
  const startedAt = instant(receipt.startedAt, 'account qualification start');
  const completedAt = instant(receipt.completedAt, 'account qualification completion');
  assert.ok(startedAt <= completedAt && completedAt - startedAt <= ACCOUNT_PROOF_MAX_DURATION_MS,
    'account qualification proof duration is invalid');
  assert.ok(completedAt <= now + 60_000, 'account qualification proof is from the future');
  if (context.requireFresh !== false) assert.ok(now - completedAt <= ACCOUNT_PROOF_MAX_AGE_MS,
    'account qualification proof is stale');
  validateQualificationReceipt(receipt, expectedContext(context));
  const sanitized = sanitizedReceipt(receipt);
  assert.ok(sanitized.length > 0 && sanitized.length <= ACCOUNT_PROOF_MAX_BYTES,
    'sanitized account qualification proof exceeds its byte bound');
  return { bytes: sanitized, sha256: hash(sanitized), harnessSha256: context.harnessSha256, receipt };
}

async function harness(controlRoot) {
  const path = resolve(controlRoot, HARNESS_RELATIVE);
  const bytes = boundedRegularFile(path, ACCOUNT_PROOF_MAX_BYTES, 'account qualification harness');
  const harnessSha256 = hash(bytes);
  const module = await import(pathToFileURL(path).href);
  assert.equal(typeof module.validateQualificationReceipt, 'function',
    'pinned account qualification validator is missing');
  return { path, harnessSha256, validateQualificationReceipt: module.validateQualificationReceipt };
}

export async function readAccountProof({ runnerTemp, controlRoot, sourceSha, releaseId, now = Date.now(), requireFresh = true }) {
  const fixed = await harness(controlRoot);
  const bytes = readAccountProofBytes(accountProofPath(runnerTemp));
  return validateAccountProofBytes(bytes, { sourceSha, releaseId, harnessSha256: fixed.harnessSha256, requireFresh },
    fixed.validateQualificationReceipt, now);
}

export async function runAccountQualification({ candidate, releaseId, runnerTemp, controlRoot,
  env = process.env, execute = execFileSync, logger = console.error }) {
  assert.equal(candidate?.profile?.account, true, 'account qualification requires the account profile');
  const outputPath = accountProofPath(runnerTemp);
  assert.equal(existsSync(outputPath), false, 'account qualification proof already exists');
  const fixed = await harness(controlRoot);
  try {
    execute(process.execPath, [fixed.path], {
      cwd: resolve(controlRoot, 'app'),
      env: accountQualificationEnvironment(env, { sourceSha: candidate.sourceSha, releaseId, outputPath }),
      stdio: 'inherit',
      timeout: ACCOUNT_QUALIFICATION_TIMEOUT_MS,
    });
  } catch (error) {
    const safeLog=value=>{try{logger(value);}catch{}};
    try {
      if (existsSync(outputPath)) {
        const diagnostic=sanitizeAccountFailureReceipt(readAccountProofBytes(outputPath),{
          sourceSha:candidate.sourceSha,releaseId,harnessSha256:fixed.harnessSha256});
        safeLog(diagnostic.bytes.toString('utf8').trimEnd());
      }
    } catch { safeLog('account failure diagnostic could not be projected'); }
    throw error;
  }
  const bytes = readAccountProofBytes(outputPath);
  return validateAccountProofBytes(bytes, {
    sourceSha: candidate.sourceSha, releaseId, harnessSha256: fixed.harnessSha256,
  }, fixed.validateQualificationReceipt);
}

export function accountQualificationBinding(candidate, proof) {
  assert.equal(candidate?.profile?.account, true, 'account proof cannot bind to an account-off candidate');
  assert.match(proof?.sha256 ?? '', /^[a-f0-9]{64}$/, 'account qualification proof hash is invalid');
  assert.match(proof?.harnessSha256 ?? '', /^[a-f0-9]{64}$/, 'account qualification harness hash is invalid');
  return {
    accountProfile: ACCOUNT_APPROVAL,
    accountProofSha256: proof.sha256,
    accountHarnessSha256: proof.harnessSha256,
  };
}

export function requireAccountQualificationBinding(candidate, proof) {
  const binding = accountQualificationBinding(candidate, proof);
  assert.equal(candidate.qualification?.accountProfile, binding.accountProfile,
    'candidate account qualification profile differs from proof');
  assert.equal(candidate.qualification?.accountProofSha256, binding.accountProofSha256,
    'candidate account qualification proof hash differs from retained proof');
  assert.equal(candidate.qualification?.accountHarnessSha256, binding.accountHarnessSha256,
    'candidate account qualification harness differs from retained proof');
  return binding;
}
