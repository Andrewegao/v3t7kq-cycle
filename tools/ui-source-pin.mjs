#!/usr/bin/env node
// One tool for the reviewed combined UI source pin (profile production-account-ru-kk-wind100-onboarding-v2).
// GitHub needs literal checkout refs, so the pin lives in many files. `--check` proves every pin site
// names the same Atmos commit. `--set <sha> --atmos <dir>` re-pins only when Atmos Git itself shows the move is
// mechanical: the new commit is an ancestor of origin/master, every controller-inventory file and sparse
// staging-build path is the same blob at both pins, and every reviewed account/onboarding digest is still
// declared in app/src/build/publicReleaseGuard.ts at the new commit. A changed closure needs a human review,
// so it is refused and listed. Read-only toward Atmos: git rev-parse, ls-tree, cat-file, rev-list, diff only.
// It refuses a dirty bake checkout, writes nothing until every check has passed, and restores every pin file if
// anything fails after the first write.
// A changed closure moves only with `--reviewed ops/ui-source-reviews/<file>.json`: a committed human review that
// names, for every changed closure file and every changed reviewed digest, the exact old and new Git blob ids (and
// SHA-256 digests). The tool checks each against Atmos Git and refuses a record that misses, adds or misstates any
// change. Without that record nothing about the mechanical rule changes.
import {existsSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {driftTolerated} from './ui-combined-source-guard.mjs';
import {PUBLIC_COMBINED_ACCOUNT_SOURCES, PUBLIC_COMBINED_ONBOARDING_SOURCES, PUBLIC_COMBINED_INTRO_SOURCE_SHA256} from './ui-public-combined.mjs';
import {checkPins, strayPins} from './atmos-source-pin.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const PROFILE = 'production-account-ru-kk-wind100-onboarding-v2';
export const FIXTURE = 'tests/fixtures/ui-controller-dependencies.json';
export const DECLARATION = 'ops/atmos-production-source.json';
export const DOC = 'docs/ui-public-combined.md';
export const RELEASE_GUARD = 'app/src/build/publicReleaseGuard.ts';
const COMMIT = /^[a-f0-9]{40}$/;
const H = '([a-f0-9]{40})';
const esc = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const read = (root, path) => readFileSync(resolve(root, path), 'utf8');
// Ordinary combined release sites; additional independent registrations at the same SHA stay fixed.
export const LISTED_FILES = ['.github/workflows/ui-release.yml', '.github/workflows/ui-staging.yml',
  'tools/ui-combined-source-guard.mjs', 'tools/ui-public-combined.mjs'];

// Text pin sites: each regex captures the pin in group 1 and must match exactly `count` times.
export const TEXT_SITES = [
  {path: 'tools/ui-combined-source-guard.mjs', label: 'UI_SOURCE', re: new RegExp(`^export const UI_SOURCE = '${H}';$`, 'gm'), count: 1},
  {path: 'tools/ui-public-combined.mjs', label: 'PUBLIC_COMBINED_ATMOS_SHA', re: new RegExp(`^export const PUBLIC_COMBINED_ATMOS_SHA = '${H}';$`, 'gm'), count: 1},
  {path: '.github/workflows/ui-staging.yml', label: 'build and qualify controller refs', re: new RegExp(`== '${esc(PROFILE)}'\\) && '${H}'`, 'g'), count: 2},
  {path: '.github/workflows/ui-release.yml', label: 'promote controller ref', re: new RegExp(`== '${esc(PROFILE)}'\\) && '${H}'`, 'g'), count: 1},
  {path: 'tests/ui-controller-checkout.mjs', label: 'combined inventory lookup', re: new RegExp(`row\\.pin==='${H}'`, 'g'), count: 1},
  {path: 'tests/ui-controller-checkout.mjs', label: 'controllerRefs entry', re: new RegExp(`\\['${esc(PROFILE)}','${H}'\\]`, 'g'), count: 1},
  {path: 'tests/ui-public-combined.mjs', label: 'PUBLIC_COMBINED_ATMOS_SHA assertion', re: new RegExp(`assert\\.equal\\(PUBLIC_COMBINED_ATMOS_SHA,'${H}'\\)`, 'g'), count: 1},
  {path: 'tests/ui-workflow.mjs', label: 'COMBINED_ATMOS_SHA', re: new RegExp(`^const COMBINED_ATMOS_SHA='${H}';$`, 'gm'), count: 1},
  {path: DOC, label: 'current Pin line', re: new RegExp(`^Pin \\([^)\\n]*\\): Merged Atmos source ${H},`, 'gm'), count: 1, moved: true},
  {path: DOC, label: 'source guard paragraph', re: new RegExp(`requires a clean candidate checkout at the reviewed merged \`${H}\` commit`, 'g'), count: 1},
  // Generated from the workflows; --set regenerates it instead of editing it.
  {path: 'docs/WORKFLOWS.md', label: 'generated checkout rows', re: new RegExp(`== '${esc(PROFILE)}'\\) &amp;&amp; '${H}'`, 'g'), count: 3, generated: true},
];

// Every pin site as [where, sha]; a site that cannot be found is reported with sha null.
export function pinSites(root = ROOT) {
  const sites = [];
  for (const {path, label, re, count} of TEXT_SITES) {
    const found = [...read(root, path).matchAll(re)].map(match => match[1]);
    if (found.length !== count) sites.push([`${path} (${label}): expected ${count} site(s), found ${found.length}`, null]);
    for (const sha of found) sites.push([`${path} (${label})`, sha]);
  }
  const declaration = JSON.parse(read(root, DECLARATION));
  const keys = Object.entries(declaration.otherAtmosCommits?.commits ?? {})
    .filter(([, files]) => files.includes('tools/ui-combined-source-guard.mjs'));
  if (keys.length !== 1) sites.push([`${DECLARATION}: expected one otherAtmosCommits key listing the guard, found ${keys.length}`, null]);
  for (const [sha, files] of keys) {
    const missing = LISTED_FILES.filter(file => !files.includes(file));
    sites.push([`${DECLARATION} (otherAtmosCommits key)`, missing.length ? null : sha]);
    if (missing.length) sites.push([`${DECLARATION}: key ${sha} does not list ${missing.join(', ')}`, null]);
  }
  const fixture = JSON.parse(read(root, FIXTURE));
  const staging = fixture.stagingBuild ?? {};
  if (staging.profile !== PROFILE) sites.push([`${FIXTURE}: stagingBuild.profile is not ${PROFILE}`, null]);
  sites.push([`${FIXTURE} (stagingBuild.pin)`, COMMIT.test(staging.pin ?? '') ? staging.pin : null]);
  const provenance = /^Merged Atmos source ([a-f0-9]{40}),/.exec(staging.provenance ?? '')?.[1] ?? null;
  sites.push([`${FIXTURE} (stagingBuild.provenance)`, provenance]);
  const records = (fixture.controllers ?? []).filter(row => row.pin === staging.pin);
  sites.push([`${FIXTURE} (controllers[].pin, the combined inventory)`, records.length === 1 ? records[0].pin : null]);
  return sites;
}

export function checkSites(root = ROOT) {
  const sites = pinSites(root);
  const problems = sites.filter(([, sha]) => !sha).map(([where]) => `${where}: pin site missing or malformed`);
  const values = [...new Set(sites.map(([, sha]) => sha).filter(Boolean))];
  if (values.length > 1) {
    const counts = values.map(value => [value, sites.filter(([, sha]) => sha === value).length]).sort((a, b) => b[1] - a[1]);
    for (const [where, sha] of sites) if (sha && sha !== counts[0][0]) problems.push(`${where}: ${sha} disagrees with ${counts[0][0]} (${counts[0][1]} sites)`);
  }
  return {pin: values.length === 1 ? values[0] : null, sites, problems};
}

function git(atmos, args, {allowFail = false} = {}) {
  const run = spawnSync('git', ['-C', atmos, ...args], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  if (run.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')} failed in the Atmos repository: ${(run.stderr || '').trim()}`);
  return run.status === 0 ? run.stdout : null;
}
const blobs = (atmos, sha, paths) => {
  const map = new Map();
  const out = git(atmos, ['ls-tree', '-r', '-z', '--full-tree', sha, '--', ...paths]);
  for (const entry of out.split('\0').filter(Boolean)) {
    const [meta, path] = entry.split('\t');
    map.set(path, meta);
  }
  return map;
};

export function closurePaths(root = ROOT, pin) {
  const fixture = JSON.parse(read(root, FIXTURE));
  const record = fixture.controllers.find(row => row.pin === pin);
  if (!record) throw new Error(`${FIXTURE} has no controller inventory for ${pin}`);
  return {inventory: [...record.files], sparse: [...fixture.stagingBuild.paths]};
}

// Atmos master is always the remote-tracking ref, spelled in full so a local branch named
// "origin/master" cannot stand in for it.
export const MASTER_REF = 'refs/remotes/origin/master';
export const GUARD_MAPS = {account: 'STAGING_ACCOUNT_SOURCE_SHA256', onboarding: 'PRODUCTION_ONBOARDING_SOURCE_SHA256'};
export const GUARD_INTRO = 'PRODUCTION_INTRO_SOURCE_SHA256';

// One `export const NAME ... = Object.freeze({ ... });` map from publicReleaseGuard.ts, parsed strictly:
// every non-comment line inside it must be a `'name': '<sha256>',` entry, so nothing is inferred.
export function guardMap(source, name) {
  const start = new RegExp(`^export const ${name}\\b[^=\\n]*= Object\\.freeze\\(\\{\\s*$`, 'm').exec(source);
  if (!start) throw new Error(`${RELEASE_GUARD} declares no ${name} map`);
  const body = source.slice(start.index + start[0].length);
  const end = body.search(/^\}\);\s*$/m);
  if (end < 0) throw new Error(`${RELEASE_GUARD}: ${name} map is not closed`);
  const map = {};
  for (const raw of body.slice(0, end).replace(/\/\*[\s\S]*?\*\//g, '').split('\n')) {
    const line = raw.replace(/^\s*\/\/.*$/, '').trim();
    if (!line) continue;
    const entry = /^'([^'\n]+)':\s*'([a-f0-9]{64})',?(?:\s*\/\/.*)?$/.exec(line);
    if (!entry) throw new Error(`${RELEASE_GUARD}: unrecognised line in ${name}: ${line}`);
    if (Object.hasOwn(map, entry[1])) throw new Error(`${RELEASE_GUARD}: duplicate ${name} entry ${entry[1]}`);
    map[entry[1]] = entry[2];
  }
  return map;
}
export function guardIntro(source) {
  const found = [...source.matchAll(new RegExp(`^export const ${GUARD_INTRO}\\b[^=\\n]*= '([a-f0-9]{64})';\\s*$`, 'gm'))];
  if (found.length !== 1) throw new Error(`${RELEASE_GUARD} must declare ${GUARD_INTRO} exactly once, found ${found.length}`);
  return found[0][1];
}
// Exact equality both ways: a missing, extra or different entry is listed.
export function compareDigests(source) {
  const problems = [];
  const pairs = [[GUARD_MAPS.account, PUBLIC_COMBINED_ACCOUNT_SOURCES], [GUARD_MAPS.onboarding, PUBLIC_COMBINED_ONBOARDING_SOURCES]];
  for (const [name, bake] of pairs) {
    let atmos;
    try { atmos = guardMap(source, name); } catch (error) { problems.push(error.message); continue; }
    for (const key of new Set([...Object.keys(bake), ...Object.keys(atmos)])) {
      if (!Object.hasOwn(atmos, key)) problems.push(`${name}: ${key} ${bake[key]} missing in Atmos`);
      else if (!Object.hasOwn(bake, key)) problems.push(`${name}: ${key} ${atmos[key]} declared in Atmos but not in tools/ui-public-combined.mjs`);
      else if (atmos[key] !== bake[key]) problems.push(`${name}: ${key} is ${atmos[key]} in Atmos, ${bake[key]} in tools/ui-public-combined.mjs`);
    }
  }
  try {
    const intro = guardIntro(source);
    if (intro !== PUBLIC_COMBINED_INTRO_SOURCE_SHA256) problems.push(`${GUARD_INTRO} is ${intro} in Atmos, ${PUBLIC_COMBINED_INTRO_SOURCE_SHA256} in tools/ui-public-combined.mjs`);
  } catch (error) { problems.push(error.message); }
  return problems;
}

// ---- Reviewed (non-mechanical) re-pin -------------------------------------------------------------------------
export const REVIEW_DIR = 'ops/ui-source-reviews';
export const REVIEW_PATH = /^ops\/ui-source-reviews\/[a-z0-9][a-z0-9.-]*\.json$/;
export const LAYER_GUARD = 'tools/ui-release-layer-guard.mjs';
export const JOURNEY_HARNESS = 'app/e2e/public-release-journeys.mjs';
export const INTRO_SOURCE = 'onboarding/ProductionAccountIntro.tsx';
// Where Atmos app/vite.config.ts reads each reviewed source from (account names under app/src/platform/).
export const DIGEST_SOURCES = Object.freeze({
  [GUARD_MAPS.account]: name => `app/src/platform/${name}`,
  [GUARD_MAPS.onboarding]: name => `app/src/${name}`,
  [GUARD_INTRO]: name => `app/src/${name}`,
});
const BAKE_MAPS = Object.freeze({[GUARD_MAPS.account]: 'PUBLIC_COMBINED_ACCOUNT_SOURCES', [GUARD_MAPS.onboarding]: 'PUBLIC_COMBINED_ONBOARDING_SOURCES'});
const BAKE_INTRO = 'PUBLIC_COMBINED_INTRO_SOURCE_SHA256';
const SHA256 = /^[a-f0-9]{64}$/;
const REVIEW_TEXT = /^[^\x00-\x1f\x7f]{20,}$/;
const exactKeys = (value, keys, where) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where} must be an object`);
  const extra = Object.keys(value).filter(key => !keys.includes(key)), missing = keys.filter(key => !Object.hasOwn(value, key));
  if (extra.length || missing.length) throw new Error(`${where} must have exactly ${keys.join(', ')}${extra.length ? `; unexpected ${extra.join(', ')}` : ''}${missing.length ? `; missing ${missing.join(', ')}` : ''}`);
};
const blobOrNull = (value, where) => { if (value !== null && !COMMIT.test(value ?? '')) throw new Error(`${where} must be a 40-hex Git blob id or null`); };
const reviewText = (value, where) => { if (typeof value !== 'string' || !REVIEW_TEXT.test(value.trim())) throw new Error(`${where} must be one line of review text (at least 20 characters)`); };

// The review record, parsed strictly. Shape:
// {schemaVersion: 1, profile, from, to,
//  files: {<closure path>: {from: <blob|null>, to: <blob|null>, review}},
//  inventory: {add: [<path>], remove: [<path>]},
//  digests: {<Atmos guard map name>: {<name>: {path, from: <sha256>, to: <sha256>, fromBlob, toBlob, review}}},
//  mustResolve: [<what must be settled before any staging run of this pin>],
//  resolved: [<what was settled, by whom and when>]}  (either list may be empty)
export function readReview(root, path) {
  if (!REVIEW_PATH.test(path ?? '')) throw new Error(`--reviewed must name a file ${REVIEW_DIR}/<name>.json`);
  if (spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', path], {stdio: 'ignore'}).status !== 0)
    throw new Error(`${path} is not committed: commit the review before re-pinning`);
  let record;
  try { record = JSON.parse(read(root, path)); } catch (error) { throw new Error(`${path} is not valid JSON: ${error.message}`); }
  exactKeys(record, ['schemaVersion', 'profile', 'from', 'to', 'files', 'inventory', 'digests', 'mustResolve', 'resolved'], path);
  if (record.schemaVersion !== 1 || record.profile !== PROFILE) throw new Error(`${path}: schemaVersion must be 1 and profile ${PROFILE}`);
  for (const key of ['from', 'to']) if (!COMMIT.test(record[key] ?? '')) throw new Error(`${path}: ${key} must be a full Atmos commit`);
  exactKeys(record.files, Object.keys(record.files ?? {}), `${path} files`);
  for (const [file, entry] of Object.entries(record.files)) {
    exactKeys(entry, ['from', 'to', 'review'], `${path} files.${file}`);
    blobOrNull(entry.from, `${path} files.${file}.from`); blobOrNull(entry.to, `${path} files.${file}.to`);
    if (entry.from === null && entry.to === null) throw new Error(`${path} files.${file}: from and to cannot both be null`);
    reviewText(entry.review, `${path} files.${file}.review`);
  }
  exactKeys(record.inventory, ['add', 'remove'], `${path} inventory`);
  for (const key of ['add', 'remove']) {
    const list = record.inventory[key];
    if (!Array.isArray(list) || list.some(item => typeof item !== 'string' || !item || item.startsWith('/') || item.includes('..'))
      || new Set(list).size !== list.length) throw new Error(`${path} inventory.${key} must be a list of distinct relative paths`);
  }
  exactKeys(record.digests, Object.keys(record.digests ?? {}).filter(name => Object.hasOwn(DIGEST_SOURCES, name)), `${path} digests`);
  for (const [map, entries] of Object.entries(record.digests)) {
    exactKeys(entries, Object.keys(entries ?? {}), `${path} digests.${map}`);
    for (const [name, entry] of Object.entries(entries)) {
      exactKeys(entry, ['path', 'from', 'to', 'fromBlob', 'toBlob', 'review'], `${path} digests.${map}.${name}`);
      if (map === GUARD_INTRO && name !== INTRO_SOURCE) throw new Error(`${path} digests.${map} names only ${INTRO_SOURCE}`);
      for (const key of ['from', 'to']) if (!SHA256.test(entry[key] ?? '')) throw new Error(`${path} digests.${map}.${name}.${key} must be a SHA-256`);
      for (const key of ['fromBlob', 'toBlob']) if (!COMMIT.test(entry[key] ?? '')) throw new Error(`${path} digests.${map}.${name}.${key} must be a Git blob id`);
      reviewText(entry.review, `${path} digests.${map}.${name}.review`);
    }
  }
  for (const key of ['mustResolve', 'resolved']) {
    if (!Array.isArray(record[key])) throw new Error(`${path} ${key} must be a list`);
    record[key].forEach((item, index) => reviewText(item, `${path} ${key}[${index}]`));
  }
  return record;
}

const REGULAR_FILE = /^100(?:644|755) blob /;
const blobId = meta => meta?.split(/\s+/)[2] ?? null;
const blobSha256 = (atmos, commit, path) => {
  const run = spawnSync('git', ['-C', atmos, 'cat-file', 'blob', `${commit}:${path}`], {maxBuffer: 64 * 1024 * 1024});
  return run.status === 0 ? createHash('sha256').update(run.stdout).digest('hex') : null;
};
const sortedPaths = paths => [...paths].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);

// Checks a review record against Atmos Git. Every changed closure file (the inventory before and after, the sparse
// build paths and the release guard), every inventory addition or removal, and every changed reviewed digest must
// be in the record with its exact old and new blob ids; nothing else may be. Returns the values --set writes.
export function verifyReview(atmos, from, to, root, record) {
  const problems = [];
  if (record.from !== from || record.to !== to) problems.push(`the review covers ${record.from} -> ${record.to}, not ${from} -> ${to}`);
  const {inventory, sparse} = closurePaths(root, from);
  const {add, remove} = record.inventory;
  for (const path of add) if (inventory.includes(path)) problems.push(`inventory.add ${path} is already in the controller inventory`);
  for (const path of remove) if (!inventory.includes(path)) problems.push(`inventory.remove ${path} is not in the controller inventory`);
  const nextInventory = sortedPaths(new Set([...inventory.filter(path => !remove.includes(path)), ...add]));
  if (!nextInventory.length) problems.push('the reviewed controller inventory would be empty');
  const paths = [...new Set([...inventory, ...add, ...sparse, RELEASE_GUARD])];
  const before = blobs(atmos, from, paths), after = blobs(atmos, to, paths);
  const changed = paths.filter(path => before.get(path) !== after.get(path));
  const expected = new Set([...changed, ...add, ...remove]);
  for (const path of expected) {
    const entry = record.files[path];
    const was = blobId(before.get(path)), now = blobId(after.get(path));
    if (!entry) { problems.push(`files.${path} is missing: it ${add.includes(path) ? 'joins' : remove.includes(path) ? 'leaves' : 'changed in'} the closure (${was} -> ${now})`); continue; }
    if (entry.from !== was || entry.to !== now) problems.push(`files.${path} records ${entry.from} -> ${entry.to}, Atmos Git has ${was} -> ${now}`);
  }
  for (const path of Object.keys(record.files)) if (!expected.has(path))
    problems.push(`files.${path} is not a changed, added or removed closure file between the pins`);
  // The controller is checked out from these files: a record may not carry one away, however exactly it says so.
  for (const path of nextInventory) if (!REGULAR_FILE.test(after.get(path) ?? ''))
    problems.push(`controller inventory file ${path} is not a regular file at ${to}`);
  for (const path of sparse) if (!after.has(path)) problems.push(`sparse build path ${path} does not exist at ${to}`);

  const guard = git(atmos, ['cat-file', 'blob', `${to}:${RELEASE_GUARD}`], {allowFail: true});
  const digestChanges = [];
  if (guard === null) problems.push(`${RELEASE_GUARD} does not exist at ${to}`);
  else {
    const bakeSource = read(root, 'tools/ui-public-combined.mjs');
    const pairs = [[GUARD_MAPS.account, guardMap(bakeSource, BAKE_MAPS[GUARD_MAPS.account])],
      [GUARD_MAPS.onboarding, guardMap(bakeSource, BAKE_MAPS[GUARD_MAPS.onboarding])]];
    let introBake = null;
    try { introBake = bakeIntro(bakeSource); } catch (error) { problems.push(error.message); }
    const seen = new Set();
    const check = (map, name, was, now) => {
      seen.add(`${map}\0${name}`);
      const entry = record.digests[map]?.[name], path = DIGEST_SOURCES[map](name);
      if (!entry) { problems.push(`digests.${map}.${name} is missing: ${was} -> ${now}`); return; }
      const fromBlob = git(atmos, ['rev-parse', '--verify', '--quiet', `${from}:${path}`], {allowFail: true})?.trim() ?? null;
      const toBlob = git(atmos, ['rev-parse', '--verify', '--quiet', `${to}:${path}`], {allowFail: true})?.trim() ?? null;
      if (entry.path !== path) problems.push(`digests.${map}.${name}.path is ${entry.path}, the build reads ${path}`);
      if (entry.from !== was || entry.to !== now) problems.push(`digests.${map}.${name} records ${entry.from} -> ${entry.to}, the move is ${was} -> ${now}`);
      if (entry.fromBlob !== fromBlob || entry.toBlob !== toBlob) problems.push(`digests.${map}.${name} records blobs ${entry.fromBlob} -> ${entry.toBlob}, Atmos Git has ${fromBlob} -> ${toBlob}`);
      if (blobSha256(atmos, from, path) !== was) problems.push(`digests.${map}.${name}: ${path} at ${from} does not hash to the reviewed ${was}`);
      if (blobSha256(atmos, to, path) !== now) problems.push(`digests.${map}.${name}: ${path} at ${to} does not hash to ${now}, which Atmos declares`);
      digestChanges.push({map, name, from: was, to: now});
    };
    for (const [map, bake] of pairs) {
      let atmosMap;
      try { atmosMap = guardMap(guard, map); } catch (error) { problems.push(error.message); continue; }
      for (const key of new Set([...Object.keys(bake), ...Object.keys(atmosMap)])) {
        if (!Object.hasOwn(atmosMap, key) || !Object.hasOwn(bake, key))
          problems.push(`${map}: ${key} is ${Object.hasOwn(bake, key) ? 'missing in Atmos' : 'new in Atmos'}; a reviewed re-pin moves digests, it never adds or drops one`);
        else if (atmosMap[key] !== bake[key]) check(map, key, bake[key], atmosMap[key]);
      }
    }
    try {
      const intro = guardIntro(guard);
      if (introBake !== null && intro !== introBake) check(GUARD_INTRO, INTRO_SOURCE, introBake, intro);
    } catch (error) { problems.push(error.message); }
    for (const [map, entries] of Object.entries(record.digests))
      for (const name of Object.keys(entries)) if (!seen.has(`${map}\0${name}`)) problems.push(`digests.${map}.${name} did not change between the pins`);
  }
  if (!expected.size && !digestChanges.length) problems.push('the review covers no change: the move is mechanical, run --set without --reviewed');
  // Harness hashes the bake records independently, re-derived from the Git blobs at the new pin.
  const fixture = JSON.parse(read(root, FIXTURE)), row = fixture.controllers.find(item => item.pin === from);
  const harness = {releaseLayerFiles: {}, publicJourneyHarnessSha256: null};
  for (const path of Object.keys(row?.releaseLayerFiles ?? {})) {
    if (blobSha256(atmos, from, path) !== row.releaseLayerFiles[path]) problems.push(`${FIXTURE}: releaseLayerFiles ${path} does not match its blob at ${from}`);
    harness.releaseLayerFiles[path] = blobSha256(atmos, to, path);
    if (!harness.releaseLayerFiles[path]) problems.push(`${path} does not exist at ${to}`);
  }
  if (!row?.publicJourneyHarnessSha256 || blobSha256(atmos, from, JOURNEY_HARNESS) !== row.publicJourneyHarnessSha256)
    problems.push(`${FIXTURE}: publicJourneyHarnessSha256 does not match ${JOURNEY_HARNESS} at ${from}`);
  harness.publicJourneyHarnessSha256 = blobSha256(atmos, to, JOURNEY_HARNESS);
  if (!harness.publicJourneyHarnessSha256) problems.push(`public journey harness ${JOURNEY_HARNESS} does not exist at ${to}`);
  return {problems, mustResolve: record.mustResolve, resolved: record.resolved, inventory: nextInventory, previousInventory: inventory, changed: sortedPaths(expected), digestChanges, harness,
    unchanged: paths.length - changed.length};
}

export function bakeIntro(source) {
  const found = [...source.matchAll(new RegExp(`^export const ${BAKE_INTRO} = '([a-f0-9]{64})';$`, 'gm'))];
  if (found.length !== 1) throw new Error(`tools/ui-public-combined.mjs must declare ${BAKE_INTRO} exactly once, found ${found.length}`);
  return found[0][1];
}

// All refusals at once, so one run lists everything a reviewer must look at.
export function verifyAtmos(atmos, from, to, root = ROOT, record = null) {
  const problems = [];
  for (const sha of [from, to]) if (git(atmos, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], {allowFail: true}) === null)
    problems.push(`${sha} is not a commit in the Atmos repository`);
  if (problems.length) return {problems};
  const master = git(atmos, ['rev-parse', '--verify', '--quiet', `${MASTER_REF}^{commit}`], {allowFail: true})?.trim();
  if (!master) problems.push(`${MASTER_REF} does not resolve in the Atmos repository (git fetch origin master first)`);
  else if (spawnSync('git', ['-C', atmos, 'merge-base', '--is-ancestor', to, master]).status !== 0)
    problems.push(`${to} is not an ancestor of ${MASTER_REF} (${master}): only merged Atmos master can be pinned`);
  if (spawnSync('git', ['-C', atmos, 'merge-base', '--is-ancestor', from, to]).status !== 0)
    problems.push(`${to} does not descend from the pinned ${from}: the pin moves forward only`);
  const {inventory, sparse} = closurePaths(root, from);
  if (!inventory.length || !sparse.length)
    problems.push(`${FIXTURE}: the combined controller inventory (${inventory.length} files) and stagingBuild.paths (${sparse.length}) must both be non-empty`);
  const digests = Object.keys(PUBLIC_COMBINED_ACCOUNT_SOURCES).length + Object.keys(PUBLIC_COMBINED_ONBOARDING_SOURCES).length;
  if (record) {
    const reviewed = verifyReview(atmos, from, to, root, record);
    return {...reviewed, problems: [...problems, ...reviewed.problems], master, sparse: sparse.length, digests};
  }
  const paths = [...new Set([...inventory, ...sparse])];
  if (paths.length) {
    const before = blobs(atmos, from, paths), after = blobs(atmos, to, paths);
    const changed = paths.filter(path => !before.has(path) || !after.has(path) || before.get(path) !== after.get(path));
    if (changed.length) problems.push(`controller closure changed between ${from} and ${to}; a human must review these before re-pinning:\n  ${changed.join('\n  ')}`);
  }
  const guard = git(atmos, ['cat-file', 'blob', `${to}:${RELEASE_GUARD}`], {allowFail: true});
  if (guard === null) problems.push(`${RELEASE_GUARD} does not exist at ${to}`);
  else {
    const differ = compareDigests(guard);
    if (differ.length) problems.push(`reviewed digests in tools/ui-public-combined.mjs differ from Atmos ${RELEASE_GUARD} at ${to}:\n  ${differ.join('\n  ')}`);
  }
  return {problems, master, inventory: inventory.length, sparse: sparse.length, digests};
}

export function describe(atmos, from, to) {
  const [tree, time, ...subject] = git(atmos, ['log', '-1', '--format=%T%n%ct%n%s', to]).trim().split('\n');
  const changed = git(atmos, ['diff', '--name-only', from, to]).split('\n').filter(Boolean);
  return {
    tree, subject: subject.join(' ').replace(/\.$/, ''),
    committed: new Date(Number(time) * 1000).toISOString().replace('.000Z', 'Z'),
    commits: Number(git(atmos, ['rev-list', '--count', `${from}..${to}`]).trim()),
    files: changed.length, closureFiles: changed.filter(path => !driftTolerated(path)).length,
  };
}

const replaceSite = (text, re, from, to) => text.replace(re, match => match.replace(from, to));
const json = value => `${JSON.stringify(value, null, 2)}\n`;
function replaceComment(text, declaration, comment) {
  const lines = text.split('\n'), index = lines.findIndex(line => line.startsWith(declaration));
  if (index > 0 && lines[index - 1].startsWith('// ')) lines[index - 1] = comment;
  else lines.splice(index, 0, comment);
  return lines.join('\n');
}

// Every file --set may write (docs/WORKFLOWS.md is written by the inventory generator).
export const WRITTEN_FILES = [...new Set([...TEXT_SITES.map(site => site.path), DECLARATION, FIXTURE])].sort();

// A release and its archived deployment may share a SHA. Only the ordinary combined
// release sites move. Historical sites and pins for other profiles retain their identity.
export function moveCombinedRegistrations(registry, from, to) {
  if (from === to) return registry;
  const fromPaths = registry[from];
  if (!Array.isArray(fromPaths) || !LISTED_FILES.every(path => fromPaths.includes(path))) {
    throw new Error('registered combined source does not cover its ordinary sites');
  }
  const result = {};
  for (const [sha, paths] of Object.entries(registry)) {
    if (sha === to) continue;
    if (sha !== from) {
      result[sha] = paths;
      continue;
    }
    const retained = paths.filter(path => !LISTED_FILES.includes(path));
    if (retained.length) result[from] = retained;
    result[to] = [...new Set([...LISTED_FILES, ...(registry[to] ?? [])])].sort();
  }
  return result;
}

// New contents for every pin site, computed in memory; nothing touches disk here.
export function rewrite(files, from, to, {provenance, history, summary}) {
  const out = {...files};
  // The Pin line is not edited in place: it becomes the Historical line below with its old SHA intact.
  for (const {path, re, generated, moved} of TEXT_SITES) if (!generated && !moved) out[path] = replaceSite(out[path], re, from, to);
  out['tools/ui-combined-source-guard.mjs'] = replaceComment(out['tools/ui-combined-source-guard.mjs'], 'export const UI_SOURCE = ',
    `// ${summary}; fresh staging qualification remains required.`);
  out['tools/ui-public-combined.mjs'] = replaceComment(out['tools/ui-public-combined.mjs'], 'export const PUBLIC_COMBINED_ATMOS_SHA = ',
    `// ${summary}; new-source staging acceptance remains pending.`);
  const declaration = JSON.parse(out[DECLARATION]);
  declaration.otherAtmosCommits.commits = moveCombinedRegistrations(declaration.otherAtmosCommits.commits, from, to);
  out[DECLARATION] = json(declaration);
  const fixture = JSON.parse(out[FIXTURE]);
  fixture.controllers.find(row => row.pin === from).pin = to;
  fixture.stagingBuild.pin = to;
  fixture.stagingBuild.provenance = provenance;
  out[FIXTURE] = json(fixture);
  // The current Pin line becomes the first Historical pin line, the way each re-pin since #466 recorded it.
  out[DOC] = out[DOC].replace(/^Pin \([^)\n]*\): (Merged Atmos source [^\n]*)$/m,
    (_, old) => `Pin (fresh staging qualification pending): ${provenance}\n\nHistorical pin (${history}): ${old}`);
  return out;
}

// Replace exactly one line; anything else is a refusal, never a guess.
function replaceLine(text, before, after, where) {
  const count = text.split(before).length - 1;
  if (count !== 1) throw new Error(`${where}: expected one line ${JSON.stringify(before)}, found ${count}`);
  return text.replace(before, () => after);
}
// The reviewed re-pin's extra writes, on top of rewrite(): the controller inventory, the harness hashes the bake
// records (both copies) and the reviewed digests, each from values verifyReview read from Atmos Git.
export function rewriteReviewed(files, from, to, {inventory, digestChanges, harness}) {
  const out = {...files};
  const fixture = JSON.parse(out[FIXTURE]), row = fixture.controllers.find(item => item.pin === to);
  if (!row) throw new Error(`${FIXTURE}: no controller inventory at ${to} after the pin swap`);
  row.files = [...inventory];
  if (row.releaseLayerFiles) row.releaseLayerFiles = {...harness.releaseLayerFiles};
  for (const value of [...Object.values(harness.releaseLayerFiles), harness.publicJourneyHarnessSha256])
    if (!SHA256.test(value ?? '')) throw new Error(`${FIXTURE}: refusing to write harness hash ${value}`);
  row.publicJourneyHarnessSha256 = harness.publicJourneyHarnessSha256;
  out[FIXTURE] = json(fixture);
  let layer = out[LAYER_GUARD];
  const declared = /^export const RELEASE_LAYER_FILES=Object\.freeze\(\{\n((?: '[^'\n]+':'[a-f0-9]{64}',\n)+)\}\);$/m.exec(layer);
  if (!declared) throw new Error(`${LAYER_GUARD}: RELEASE_LAYER_FILES is not in its reviewed one-entry-per-line form`);
  const lines = declared[1].split('\n').filter(Boolean);
  if (lines.length !== Object.keys(harness.releaseLayerFiles).length) throw new Error(`${LAYER_GUARD}: RELEASE_LAYER_FILES and the fixture name different files`);
  for (const line of lines) {
    const [, path] = /^ '([^']+)':'([a-f0-9]{64})',$/.exec(line);
    if (!Object.hasOwn(harness.releaseLayerFiles, path)) throw new Error(`${LAYER_GUARD}: ${path} is not in the fixture's releaseLayerFiles`);
    layer = replaceLine(layer, line, ` '${path}':'${harness.releaseLayerFiles[path]}',`, LAYER_GUARD);
  }
  out[LAYER_GUARD] = layer;
  let combined = out['tools/ui-public-combined.mjs'];
  for (const {map, name, from: was, to: now} of digestChanges) {
    if (map === GUARD_INTRO) combined = replaceLine(combined, `export const ${BAKE_INTRO} = '${was}';`, `export const ${BAKE_INTRO} = '${now}';`, 'tools/ui-public-combined.mjs');
    else {
      const start = combined.indexOf(`export const ${BAKE_MAPS[map]} = Object.freeze({\n`), end = combined.indexOf('\n});', start);
      if (start < 0 || end < 0) throw new Error(`tools/ui-public-combined.mjs: ${BAKE_MAPS[map]} not found`);
      const body = replaceLine(combined.slice(start, end), `\n  '${name}': '${was}',`, `\n  '${name}': '${now}',`, `tools/ui-public-combined.mjs ${BAKE_MAPS[map]}`);
      combined = combined.slice(0, start) + body + combined.slice(end);
    }
  }
  out['tools/ui-public-combined.mjs'] = combined;
  return out;
}
export const REVIEWED_WRITTEN_FILES = [...new Set([...WRITTEN_FILES, LAYER_GUARD])].sort();

// After a reviewed rewrite, re-read what was written and compare it with Atmos Git once more.
export function checkReviewedWrite(root, atmos, to, {inventory, harness}) {
  const problems = [];
  const guard = git(atmos, ['cat-file', 'blob', `${to}:${RELEASE_GUARD}`]);
  const bake = read(root, 'tools/ui-public-combined.mjs');
  for (const [map, name] of Object.entries(BAKE_MAPS)) {
    const left = guardMap(bake, name), right = guardMap(guard, map);
    if (JSON.stringify(Object.entries(left).sort()) !== JSON.stringify(Object.entries(right).sort())) problems.push(`${name} does not equal Atmos ${map} at ${to}`);
  }
  if (bakeIntro(bake) !== guardIntro(guard)) problems.push(`${BAKE_INTRO} does not equal Atmos ${GUARD_INTRO} at ${to}`);
  const row = JSON.parse(read(root, FIXTURE)).controllers.find(item => item.pin === to);
  if (JSON.stringify(row?.files) !== JSON.stringify(inventory)) problems.push(`${FIXTURE}: the combined inventory was not written as reviewed`);
  if (!SHA256.test(row?.publicJourneyHarnessSha256 ?? '') || row.publicJourneyHarnessSha256 !== blobSha256(atmos, to, JOURNEY_HARNESS))
    problems.push(`${FIXTURE}: publicJourneyHarnessSha256 does not match ${JOURNEY_HARNESS} at ${to}`);
  const layer = Object.fromEntries([...read(root, LAYER_GUARD).matchAll(/^ '([^']+)':'([a-f0-9]{64})',$/gm)].map(match => [match[1], match[2]]));
  if (JSON.stringify(layer) !== JSON.stringify(row?.releaseLayerFiles ?? {}) || JSON.stringify(layer) !== JSON.stringify(harness.releaseLayerFiles))
    problems.push(`${LAYER_GUARD} RELEASE_LAYER_FILES and ${FIXTURE} releaseLayerFiles disagree with the Git blobs at ${to}`);
  return problems;
}

const run = (root, command, args) => {
  const result = spawnSync(command, args, {cwd: root, encoding: 'utf8'});
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.error?.message ?? ''}${result.stderr || result.stdout}`);
  return result.stdout;
};
// Untracked inventory dependencies are expected (npm ci installs them); anything else must be committed.
export function assertClean(root) {
  const status = spawnSync('git', ['-C', root, 'status', '--porcelain=v1', '-z'], {encoding: 'utf8'});
  if (status.status !== 0) throw new Error(`${root} is not a Git working tree; --set needs a clean checkout of this repository`);
  const dirty = status.stdout.split('\0').filter(Boolean).map(entry => entry.slice(3))
    .filter(path => !path.startsWith('tools/inventory/node_modules'));
  if (dirty.length) throw new Error(`refusing to re-pin over uncommitted changes:\n  ${dirty.join('\n  ')}`);
}
const TEXT_OPTION = /^[^\x00-\x1f\x7f]*$/;

export function setPin({to, atmos, root = ROOT, note = '', history, summary, npmCi = true, reviewed}) {
  if (!COMMIT.test(to ?? '')) throw new Error('--set needs a full lowercase 40-character Atmos SHA');
  if (!atmos || !existsSync(atmos)) throw new Error('--atmos needs a path to an Atmos checkout or bare Git directory');
  for (const [name, value] of [['--note', note], ['--history', history], ['--summary', summary]])
    if (value !== undefined && (typeof value !== 'string' || !TEXT_OPTION.test(value)))
      throw new Error(`${name} must be one line of text without newlines or control characters`);
  assertClean(root);
  const current = checkSites(root);
  if (current.problems.length) throw new Error(`refusing to move inconsistent pins:\n${current.problems.join('\n')}`);
  const from = current.pin;
  if (from === to) throw new Error(`the combined UI source is already pinned to ${to}`);
  const others = JSON.parse(read(root, FIXTURE)).controllers.filter(row => row.pin !== from).map(row => row.pin);
  if (others.includes(to)) throw new Error(`${to} is another profile's controller pin; the combined inventory must stay distinct`);
  const record = reviewed === undefined ? null : readReview(root, reviewed);
  const verified = verifyAtmos(atmos, from, to, root, record);
  if (verified.problems.length) throw new Error(`refusing to re-pin ${from} -> ${to}:\n${verified.problems.join('\n')}`);
  const facts = {...describe(atmos, from, to), masterRef: MASTER_REF, master: verified.master};
  const equal = `the intro digest and all ${verified.digests} account/onboarding source digests equal ${GUARD_INTRO}, ${GUARD_MAPS.account} and ${GUARD_MAPS.onboarding} in Atmos ${RELEASE_GUARD} at this commit (tools/ui-source-pin.mjs).`;
  const closure = record
    ? `It is an ancestor of Atmos ${MASTER_REF} (${verified.master}). Reviewed, not mechanical: ${verified.changed.length} controller closure files changed, joined or left the closure (${verified.changed.join(', ')}) and ${verified.digestChanges.length} reviewed source digests moved (${verified.digestChanges.map(change => change.name).join(', ') || 'none'}); ${reviewed} reviews each one and records its old and new Git blob ids, which tools/ui-source-pin.mjs checked against Atmos Git, with every SHA-256 recomputed from the blobs. The controller inventory now lists ${verified.inventory.length} files and the release layer and public journey harness hashes are re-derived from the blobs at this commit; ${equal}`
    : `It is an ancestor of Atmos ${MASTER_REF} (${verified.master}); all ${verified.inventory} controller inventory files and ${verified.sparse} sparse build paths are the same Git blobs as at the prior pin, and ${equal}`;
  const provenance = [`Merged Atmos source ${to}, tree ${facts.tree}, committed ${facts.committed}; ${facts.subject}.`,
    `Supersedes ${from}.`,
    `Between pins, ${facts.commits} commits and ${facts.files} files changed, ${facts.closureFiles} of them inside the UI closure.`,
    note.trim(), closure,
    'Fresh controller CI, clean exact-source admission and a new guarded staging run remain required.'].filter(Boolean).join(' ');
  const date = new Date().toISOString().slice(0, 10);
  const written = record ? REVIEWED_WRITTEN_FILES : WRITTEN_FILES;
  // Dependencies first: nothing is written until every step that can fail without writing has passed.
  if (npmCi) run(root, 'npm', ['ci', '--ignore-scripts', '--prefix', 'tools/inventory']);
  const originals = Object.fromEntries([...written].map(path => [path, read(root, path)]));
  let next = rewrite(originals, from, to, {provenance, history: history || `superseded on ${date} by ${to}`,
    summary: summary || `Reviewed merged source: ${facts.subject}`});
  if (record) next = rewriteReviewed(next, from, to, verified);
  try {
    for (const path of written) if (next[path] !== originals[path]) writeFileSync(resolve(root, path), next[path]);
    run(root, process.execPath, ['tools/workflow-inventory.mjs', '--write']);
    run(root, process.execPath, ['tools/workflow-inventory.mjs', '--check']);
    const after = checkSites(root);
    const problems = [...after.problems, ...checkPins(root), ...strayPins(root)];
    if (after.pin !== to) problems.push(`pin sites name ${after.pin} after the rewrite, not ${to}`);
    if (record) problems.push(...checkReviewedWrite(root, atmos, to, verified));
    if (problems.length) throw new Error(`rewrite left inconsistent pins:\n${problems.join('\n')}`);
  } catch (error) {
    for (const [path, text] of Object.entries(originals)) writeFileSync(resolve(root, path), text);
    throw new Error(`${error.message}\nevery pin file was restored; nothing changed`);
  }
  return {from, to, facts, verified, files: written, reviewed: record ? reviewed : null};
}

export function prSummary({from, to, facts, verified, files, reviewed = null}) {
  const checked = reviewed
    ? `Checked from Git blobs: ${to.slice(0, 8)} is an ancestor of Atmos ${facts.masterRef} (${facts.master}). This is a reviewed re-pin: ${reviewed} reviews the ${verified.changed.length} changed closure files (${verified.changed.join(', ')}) and the ${verified.digestChanges.length} moved source digests (${verified.digestChanges.map(change => change.name).join(', ') || 'none'}), and the tool matched every recorded old and new Git blob id and SHA-256 with Atmos Git. After the move the intro digest and all ${verified.digests} account and onboarding digests in tools/ui-public-combined.mjs equal ${GUARD_INTRO}, ${GUARD_MAPS.account} and ${GUARD_MAPS.onboarding} in Atmos ${RELEASE_GUARD} at ${to.slice(0, 8)}, with no extra or missing entries.`
    : `Checked from Git blobs: ${to.slice(0, 8)} is an ancestor of Atmos ${facts.masterRef} (${facts.master}); the ${verified.inventory} controller inventory files and ${verified.sparse} sparse build paths are byte-identical between ${from.slice(0, 8)} and ${to.slice(0, 8)}; the intro digest and all ${verified.digests} account and onboarding digests in tools/ui-public-combined.mjs equal ${GUARD_INTRO}, ${GUARD_MAPS.account} and ${GUARD_MAPS.onboarding} in Atmos ${RELEASE_GUARD} at ${to.slice(0, 8)}, with no extra or missing entries.`;
  return [`Pin the combined UI source to reviewed Atmos ${to.slice(0, 8)}`, '',
    `Moves every reviewed combined-UI pin (profile \`${PROFILE}\`) from ${from.slice(0, 8)} to Atmos master ${to} (${facts.subject}), using \`node tools/ui-source-pin.mjs --set\`${reviewed ? ` --reviewed ${reviewed}` : ''}.`, '',
    checked, '',
    ...(verified.mustResolve?.length ? ['Must be resolved before any staging run:', ...verified.mustResolve.map(item => `- ${item}`), ''] : []),
    ...(verified.resolved?.length ? ['Already resolved:', ...verified.resolved.map(item => `- ${item}`), ''] : []),
    `Between pins: ${facts.commits} commits, ${facts.files} files, ${facts.closureFiles} inside the UI closure. Tree ${facts.tree}, committed ${facts.committed}.`, '',
    `Files: ${files.join(', ')}.`, '',
    'Fresh staging qualification remains required.'].join('\n');
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (['--check', '--no-npm-ci'].includes(arg)) options[arg.slice(2)] = true;
    else if (['--set', '--atmos', '--note', '--history', '--summary', '--reviewed'].includes(arg) && index + 1 < argv.length) options[arg.slice(2)] = argv[++index];
    else throw new Error(`unknown or incomplete argument: ${arg}`);
  }
  return options;
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const usage = 'usage: ui-source-pin.mjs --check\n       ui-source-pin.mjs --set <40-hex Atmos SHA> --atmos <Atmos checkout or bare Git dir>'
    + ' [--reviewed ops/ui-source-reviews/<file>.json] [--note "<what the new source changes>"] [--history "<outcome of the old pin>"] [--summary "<one-line code comment>"] [--no-npm-ci]';
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.check && !options.set) {
      const {pin, sites, problems} = checkSites();
      if (problems.length) throw new Error(problems.join('\n'));
      console.log(`combined UI source pins agree at ${sites.length} sites: ${pin}`);
    } else if (options.set && !options.check) {
      const result = setPin({to: options.set, atmos: options.atmos, note: options.note, history: options.history,
        summary: options.summary, npmCi: !options['no-npm-ci'], reviewed: options.reviewed});
      console.log(prSummary(result));
    } else throw new Error(usage);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
