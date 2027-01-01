// Cloud-only replay of already published bytes. NO collector, processor, current-pointer
// mutation, catalog promotion, UI deployment, or production write operation exists here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { constants, closeSync, createReadStream, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ACCOUNT = 'a89f9a1af485021fbc60a68b163c7c6e';
export const MODELS = ['aifs', 'ecmwf', 'gfs', 'hrrr'];
// Point-series admission for the whole-release descriptor and for `point-<model>` catalog
// components. Membership is a contract allowlist, not proof that a producer exists.
export const POINT_MODELS = ['aifs', 'ecmwf', 'gfs', 'icon'];
export const REQUIRED_POINT_MODELS = ['ecmwf', 'gfs'];
const POINT_FRESHNESS_MARGIN_MS = 30 * 60_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const SHA = /^[a-f0-9]{64}$/;
const MAX_OBJECTS = 100_000, MAX_BYTES = 40 * 1024 ** 3;
// Each prefix still finishes and verifies before the next begins. Bound file-level
// parallelism here (not a caller/env knob); the 100k-object gate also bounds the
// recursive listing's metadata memory. Source and readback byte gates are unchanged.
const BULK_TRANSFERS = '16', BULK_CHECKERS = '16';
const checks = ['manifest', 'inventory', 'remote_bytes', 'coverage', 'freshness', 'live_superset', 'horizon', 'cadence', 'grid', 'referenced_bytes'];
const pointChecks = ['manifest', 'inventory', 'remote_bytes', 'point_series'];
export const hash = x => createHash('sha256').update(x).digest('hex');
export function identifier(value) { assert.match(value ?? '', ID); assert.ok(!value.includes('..')); return value; }
export function safePath(value) {
  assert.ok(typeof value === 'string' && value.length <= 1024 && /^[A-Za-z0-9_./@+-]+$/.test(value), 'unsafe object key');
  assert.ok(value.split('/').every(p => p && p !== '.' && p !== '..'), 'object key traversal');
  return value;
}
export function selection(env) {
  const value = { releaseId: identifier(env.RELEASE_ID), releaseManifestSha256: env.RELEASE_MANIFEST_SHA256,
    catalogId: identifier(env.CATALOG_ID), catalogSha256: env.CATALOG_SHA256 };
  assert.match(value.releaseManifestSha256 ?? '', SHA); assert.match(value.catalogSha256 ?? '', SHA);
  return value;
}
export function gate(env) {
  assert.equal(env.GITHUB_ACTIONS, 'true', 'shared-data preparation is cloud-only');
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(env.GITHUB_REPOSITORY, 'Andrewegao/v3t7kq-cycle');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch'); assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.STAGING_DATA_ENABLED, 'true', 'staging data lane remains disabled');
  assert.equal(env.STAGING_DATA_ISOLATION_APPROVED, 'true', 'effective bucket-scoped credentials must be audited');
  assert.equal(env.STAGING_R2_ACCOUNT_ID, ACCOUNT, 'same-account storage only');
  const pin = selection(env);
  assert.equal(hash(JSON.stringify(pin)), env.STAGING_DATA_APPROVED_SELECTION_SHA256, 'snapshot differs from reviewed selection');
  return pin;
}
function date(value, now) {
  const time = Date.parse(value);
  assert.ok(typeof value === 'string' && Number.isFinite(time) && time <= now + 300_000, 'invalid/future timestamp');
  return time;
}
function inventory(items, sizeKey) {
  assert.ok(Array.isArray(items) && items.length > 0 && items.length <= MAX_OBJECTS, 'invalid inventory count');
  const seen = new Set(); let total = 0;
  for (const item of items) {
    safePath(item.path); assert.ok(!seen.has(item.path), 'duplicate inventory path'); seen.add(item.path);
    assert.ok(Number.isSafeInteger(item[sizeKey]) && item[sizeKey] >= 0, 'invalid object size');
    total += item[sizeKey]; assert.ok(total <= MAX_BYTES, 'snapshot exceeds disk budget');
    assert.match(item.sha256 ?? '', SHA);
  }
  for (const key of seen) {
    const parts = key.split('/'); parts.pop();
    while (parts.length) { assert.ok(!seen.has(parts.join('/')), 'file/directory collision'); parts.pop(); }
  }
  return total;
}
export function pointModelSet(models) {
  const ids = Object.keys(models ?? {}).sort();
  assert.ok(REQUIRED_POINT_MODELS.every(model => ids.includes(model)), 'required point-series models missing');
  assert.ok(ids.every(model => POINT_MODELS.includes(model)), 'unqualified point-series model expansion');
  return ids;
}
function assertPointFreshness(descriptor, model, now) {
  assert.ok(descriptor && Date.parse(descriptor.freshUntil) > now + POINT_FRESHNESS_MARGIN_MS, `point source lacks freshness margin: ${model}`);
}
function compactRun(value) {
  const d = new Date(value);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}${String(d.getUTCHours()).padStart(2, '0')}`;
}
// Mirrors the upstream catalog promotion rule for a point-series route: canonical
// `point-<model>` identity, its own mount, a WXPS1 descriptor bound to the generation run.
function validatePointComponent(model, c, now) {
  assert.deepEqual(c.mounts, [`point-series/v2/${model}/`], 'point-series component mount');
  assert.ok(pointChecks.every(x => c.quality.checks?.includes(x)), 'missing original point-series component gates');
  const p = c.pointSeries;
  assert.ok(p && p.schemaVersion === 1 && p.modelId === model && p.descriptor, 'point-series component descriptor identity');
  assert.equal(p.descriptor.storage?.format, 'WXPS1', 'point-series component storage format');
  assert.equal(p.descriptor.runId, compactRun(c.generationTime), 'point-series component run identity');
  assertPointFreshness(p.descriptor, model, now);
}
export function validateRelease(pointer, manifest, pin, now = Date.now()) {
  assert.equal(pointer.schemaVersion, 1); assert.equal(pointer.releaseId, pin.releaseId);
  assert.equal(pointer.manifestSha256, pin.releaseManifestSha256);
  assert.equal(hash(JSON.stringify(manifest)), pin.releaseManifestSha256, 'whole manifest hash mismatch');
  assert.equal(manifest.schemaVersion, 1); assert.equal(manifest.releaseId, pin.releaseId);
  assert.ok(now - date(pointer.publishedAt, now) <= 48 * 3600_000, 'published snapshot is too old');
  date(manifest.createdAt, now);
  const bytes = inventory(manifest.objects, 'bytes');
  assert.equal(pointer.objectCount, manifest.objects.length); assert.equal(manifest.objectCount, pointer.objectCount);
  for (const item of manifest.objects) assert.match(item.path, /^(data|data-atmos|point-series)\//);
  // The pinned upstream validator also checks every WXPS descriptor and its complete
  // inventory. These preliminary checks refuse missing point products before transfer.
  assert.equal(manifest.pointSeries?.schemaVersion, 2, 'qualified v2 point products required');
  assert.deepEqual(pointer.pointSeries, manifest.pointSeries);
  const pointModels = pointModelSet(manifest.pointSeries.models);
  for (const model of pointModels) assertPointFreshness(manifest.pointSeries.models[model], model, now);
  const paths = new Set(manifest.objects.filter(o => o.bytes > 0).map(o => o.path));
  for (const path of ['data/ledger/index.json', 'data/verify/index.json', 'data/ledger/accuracy/current.json', 'data/ledger/accuracy/current.txt'])
    assert.ok(paths.has(path), `required whole-release product missing: ${path}`);
  return bytes;
}
export function validateCatalog(pointer, raw, pin, now = Date.now(), { allowMapReferences = false } = {}) {
  assert.equal(typeof allowMapReferences, 'boolean');
  assert.equal(pointer.schemaVersion, 2); assert.equal(pointer.catalogId, pin.catalogId);
  assert.equal(pointer.catalogSha256, pin.catalogSha256); assert.equal(hash(raw), pin.catalogSha256, 'catalog hash mismatch');
  const catalog = JSON.parse(raw);
  assert.equal(catalog.schemaVersion, 2); assert.ok(Number.isSafeInteger(catalog.sequence) && catalog.sequence > 0);
  assert.equal(catalog.sequence, pointer.sequence); assert.equal(catalog.createdAt, pointer.publishedAt);
  assert.equal(catalog.parentCatalogId, pointer.previousCatalogId);
  assert.equal(catalog.rollbackOfCatalogId ?? null, pointer.rollbackOfCatalogId ?? null);
  date(catalog.createdAt, now);
  // Exactly the four model components, plus optional `point-<model>` components published
  // atomically with a model by the fast lane. Point components carry no map mount.
  const ids = Object.keys(catalog.components ?? {}).sort();
  const pointIds = ids.filter(id => id.startsWith('point-'));
  assert.deepEqual(ids.filter(id => !pointIds.includes(id)), MODELS, 'unqualified model/catalog expansion');
  assert.ok(pointIds.every(id => POINT_MODELS.includes(id.slice('point-'.length))), 'unqualified point-series component expansion');
  for (const [id, c] of Object.entries(catalog.components)) {
    assert.equal(c.componentId, id); identifier(c.artifactId);
    if (c.schemaVersion === 2) {
      assert.equal(allowMapReferences, true, 'routed map copies remain disabled');
      assert.ok(['ecmwf', 'gfs'].includes(id), 'unqualified routed map model');
      routedLayout(c);
    } else { assert.equal(c.schemaVersion, 1); }
    assert.equal(c.rootPrefix, `components/${id}/${c.artifactId}/`);
    assert.equal(c.manifestKey, `${c.rootPrefix}component.json`);
    assert.match(c.manifestSha256, SHA); assert.match(c.inventorySha256, SHA);
    assert.ok(Number.isSafeInteger(c.objectCount) && c.objectCount > 0 && c.objectCount <= MAX_OBJECTS);
    assert.ok(now - date(c.generationTime, now) <= 48 * 3600_000, 'component generation too old'); date(c.completedAt, now);
    assert.equal(c.quality?.status, 'passed');
    if (pointIds.includes(id)) { validatePointComponent(id.slice('point-'.length), c, now); continue; }
    assert.deepEqual(c.mounts, [`data/${id}/`]);
    assert.ok(checks.every(x => c.quality.checks?.includes(x)), 'missing original component gates');
  }
  return catalog;
}
export function validateComponent(c, raw) {
  assert.equal(hash(raw), c.manifestSha256, 'component manifest hash mismatch');
  const m = JSON.parse(raw), { manifestKey, manifestSha256, ...descriptor } = c;
  assert.deepEqual(m, descriptor, 'component descriptor changed'); return m;
}
// References are an authenticated logical inventory, never an instruction to mirror
// a predecessor prefix. Colocated here to preserve the existing pinned import closure.
const ROUTING_NAME = '.weatherx-object-references-v1.json';
const ROUTING_LIMIT = 4 * 1024 ** 2, COMPONENT_LIMIT = 256 * 1024;
function referenceKey(value) {
  assert.ok(typeof value === 'string' && value.length <= 512 && /^[A-Za-z0-9._/-]+$/.test(value), 'unsafe reference key');
  assert.ok(value.split('/').every(part => part && part !== '.' && part !== '..'), 'reference traversal');
  return value;
}
function routedLayout(c) {
  assert.equal(c.schemaVersion, 2); assert.ok(['ecmwf', 'gfs'].includes(c.componentId));
  identifier(c.artifactId); assert.equal(c.rootPrefix, `components/${c.componentId}/${c.artifactId}/`);
  assert.equal(c.manifestKey, `${c.rootPrefix}component.json`);
  assert.equal(c.pointSeries ?? null, null, 'map references cannot carry point products');
  const layout = c.objectLayout;
  assert.equal(layout?.schemaVersion, 1); assert.equal(layout.kind, 'references-v1');
  assert.equal(layout.manifestKey, `${c.rootPrefix}${ROUTING_NAME}`); assert.match(layout.manifestSha256 ?? '', SHA);
  assert.equal(layout.objectCount, c.objectCount);
  assert.ok(Number.isSafeInteger(c.objectCount) && c.objectCount > 0 && c.objectCount <= 20_000);
  assert.ok(Array.isArray(c.quality?.checks) && c.quality.checks.includes('object_references'), 'missing reference quality gate');
  return layout;
}
export function admitRoutedComponent(c, manifestRaw, routingRaw) {
  const layout = routedLayout(c);
  assert.ok(manifestRaw instanceof Uint8Array && manifestRaw.length > 0 && manifestRaw.length <= COMPONENT_LIMIT, 'component control budget');
  assert.ok(routingRaw instanceof Uint8Array && routingRaw.length > 0 && routingRaw.length <= ROUTING_LIMIT, 'routing control budget');
  validateComponent(c, manifestRaw); assert.equal(hash(routingRaw), layout.manifestSha256, 'routing manifest hash mismatch');
  const routing = JSON.parse(routingRaw);
  assert.equal(routing.schemaVersion, 1); assert.equal(routing.kind, 'weatherx-map-object-references-v1');
  assert.equal(routing.componentId, c.componentId); assert.equal(routing.artifactId, c.artifactId);
  assert.equal(routing.generationTime, c.generationTime); assert.equal(routing.logicalInventorySha256, c.inventorySha256);
  assert.equal(routing.objectCount, c.objectCount);
  assert.ok(Array.isArray(routing.sourceRoots) && routing.sourceRoots.length <= 16, 'source root budget');
  const roots = new Set([c.rootPrefix]);
  for (const source of routing.sourceRoots) {
    assert.ok(source && typeof source === 'object');
    referenceKey(source.rootPrefix.slice(0, -1));
    const parts = source.rootPrefix.split('/');
    assert.equal(parts.length, 4); assert.equal(parts[0], 'components'); assert.equal(parts[1], c.componentId);
    identifier(parts[2]); assert.equal(parts[3], '');
    assert.ok(!roots.has(source.rootPrefix), 'duplicate/current source root');
    assert.equal(source.manifestKey, `${source.rootPrefix}component.json`); assert.match(source.manifestSha256 ?? '', SHA);
    roots.add(source.rootPrefix);
  }
  assert.ok(Array.isArray(routing.objects)); assert.equal(routing.objects.length, c.objectCount);
  const values = routing.objects.map(entry => {
    referenceKey(entry.path); referenceKey(entry.objectKey);
    assert.ok(!['component.json', ROUTING_NAME].some(name => entry.path === name || entry.path.startsWith(name + '/')), 'reference collides with component controls');
    assert.ok(Number.isSafeInteger(entry.size) && entry.size >= 0 && entry.size <= 2 * 1024 ** 2, 'reference object budget');
    assert.match(entry.sha256 ?? '', SHA);
    assert.ok([...roots].some(prefix => entry.objectKey === prefix + entry.path), 'reference outside authenticated same-path roots');
    return { path: entry.path, size: entry.size, sha256: entry.sha256 };
  });
  const bytes = inventory(values, 'size');
  assert.equal(hash(JSON.stringify(values)), c.inventorySha256, 'logical inventory hash mismatch');
  return { objects: routing.objects, values, bytes };
}
// The caller owns a private scratch parent. Refuse overlays and symlinks even when
// an IO callback changes the tree between reads. No source control is rewritten.
function exclusiveRoutedFile(root, key, body) {
  const parts = referenceKey(key).split('/'); let dir = root;
  for (const part of parts.slice(0, -1)) {
    const parent = lstatSync(dir); assert.ok(parent.isDirectory() && !parent.isSymbolicLink(), 'real routed directory required');
    dir = resolve(dir, part);
    try { mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = lstatSync(dir); assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'real routed directory required');
  const file = resolve(dir, parts.at(-1)); writeFileSync(file, body, { flag: 'wx', mode: 0o600 }); return file;
}
function readRoutedFile(root, item) {
  const parts = referenceKey(item.key).split('/'); let full = root;
  for (const part of ['', ...parts.slice(0, -1)]) {
    if (part) full = resolve(full, part);
    const stat = lstatSync(full); assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'real routed directory required');
  }
  full = resolve(full, parts.at(-1)); assert.equal(full, item.file);
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd); assert.ok(stat.isFile() && stat.nlink === 1 && stat.size === item.size, 'routed local file changed');
    const body = readFileSync(fd); assert.equal(body.length, item.size); assert.equal(hash(body), item.sha256, 'routed local bytes changed');
    return body;
  } finally { closeSync(fd); }
}
// Restrict the bulk transfer primitive to this module's real transport. The CLI
// never opts in. A staged component may span several roots, so never mirror any
// physical prefix, even for a readback.
const routedTransport = new WeakMap();
const BATCH_FILES = 256, BATCH_BYTES = 32 * 1024 ** 2;
function* routedBatches(items) {
  let part = [], bytes = 0;
  for (const item of items) {
    if (part.length === BATCH_FILES || bytes + item.size > BATCH_BYTES) {
      yield {part, bytes}; part = []; bytes = 0;
    }
    part.push(item); bytes += item.size;
  }
  if (part.length) yield {part, bytes};
}

function transferRoutedBatch(call, model, dir, batch, role) {
  assert.ok(['gfs', 'ecmwf'].includes(model) && ['read','write'].includes(role));
  const {part, bytes} = batch, prefix = 'components/' + model;
  const keys = part.map(item => {
    const key = referenceKey(item.key);
    assert.ok(key.startsWith(prefix + '/'));
    remote('components', key, 'write'); // keep the current-pointer exclusion
    return key.slice(prefix.length + 1);
  });
  assert.ok(part.length > 0 && part.length <= BATCH_FILES && bytes <= BATCH_BYTES);
  assert.equal(new Set(keys).size, keys.length);
  // Re-read into a new private directory for every batch. A missing file must
  // never be satisfied by an earlier download or the local upload source.
  const scratch = mkdtempSync(resolve(dir, '..', '.map-batch-'));
  try {
    const list = resolve(scratch, 'keys');
    writeFileSync(list, keys.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    const target = remote('components', prefix, role) + '/';
    const flags = ['--files-from-raw', list, '--no-traverse', '--immutable',
      '--transfers', '4', '--checkers', '4', '--max-transfer', (bytes + 1) + 'B',
      '--cutoff-mode', 'HARD', '--max-duration', '5m'];
    if (role === 'write') {
      const sending = resolve(scratch, 'sending'); mkdirSync(sending, {mode:0o700});
      for (const item of part) exclusiveRoutedFile(sending, item.key, readRoutedFile(dir, item));
      // Existing keys are checked below. A concurrent create must never be
      // overwritten between the destination existence check and the PUT.
      call('write', ['copy', resolve(sending, prefix), target, '--ignore-existing',
        '--header-upload', 'If-None-Match: *', ...flags]);
    }
    const received = resolve(scratch, 'received');
    call(role, ['copy', target, resolve(received, prefix), '--local-no-preallocate', '--multi-thread-streams', '0', ...flags]);
    // Only requested files belong here. Do not trust a successful command to
    // prove an exact inventory, even when the declared sizes match.
    const expected = new Set(part.map(item => item.key));
    function inspect(folder, parent = '') {
      const stat = lstatSync(folder);
      assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'invalid batch directory');
      for (const entry of readdirSync(folder, {withFileTypes:true})) {
        const key = referenceKey(parent + entry.name);
        if (entry.isDirectory()) inspect(resolve(folder, entry.name), key + '/');
        else assert.ok(entry.isFile() && expected.delete(key), 'unexpected batch member');
      }
    }
    inspect(received);
    assert.equal(expected.size, 0, 'missing batch member');
    for (const item of part) {
      const body = readRoutedFile(received, { ...item, file: resolve(received, item.key) });
      if (role === 'read') exclusiveRoutedFile(dir, item.key, body);
    }
  } finally {
    rmSync(scratch, {recursive:true, force:true});
  }
}

export async function materializeRoutedComponent(c, manifestRaw, routingRaw, io, dir) {
  return materializeMap(c, manifestRaw, routingRaw, io, dir);
}
async function materializeMap(c, manifestRaw, routingRaw, io, dir, batchCall) {
  const admitted = admitRoutedComponent(c, manifestRaw, routingRaw);
  mkdirSync(dir, { mode: 0o700 }); // existing roots are never accepted
  const uploads = [];
  if (batchCall) {
    for (const {objectKey:key, size, sha256} of admitted.objects) {
      remote('components', key, 'write');
      uploads.push({key, size, sha256, file:resolve(dir, key)});
    }
    for (const batch of routedBatches(uploads)) transferRoutedBatch(batchCall, c.componentId, dir, batch, 'read');
  } else {
    for (const object of admitted.objects) {
      const body = await io.get('components', object.objectKey, { maxBytes: object.size });
      assert.ok(body instanceof Uint8Array); assert.equal(body.length, object.size, 'routed object size mismatch');
      assert.equal(hash(body), object.sha256, 'routed object hash mismatch');
      uploads.push({ key: object.objectKey, file: exclusiveRoutedFile(dir, object.objectKey, body), size: object.size, sha256: object.sha256 });
    }
  }
  for (const [key, body] of [[c.manifestKey, manifestRaw], [c.objectLayout.manifestKey, routingRaw]])
    uploads.push({ key, file: exclusiveRoutedFile(dir, key, body), size: body.length, sha256: hash(body) });
  // Recheck both authenticated controls after the complete source read, before any writes.
  assert.equal(hash(await io.get('components', c.manifestKey, { maxBytes: COMPONENT_LIMIT })), c.manifestSha256, 'component control changed during copy');
  assert.equal(hash(await io.get('components', c.objectLayout.manifestKey, { maxBytes: ROUTING_LIMIT })), c.objectLayout.manifestSha256, 'routing control changed during copy');
  return { ...admitted, uploads };
}
export async function localInventory(root) {
  const files = [];
  async function visit(dir, prefix = '') {
    const stat = lstatSync(dir); assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'real directory required');
    for (const name of readdirSync(dir).sort((a,b) => a.localeCompare(b))) {
      const path = safePath(prefix + name), full = resolve(dir, name), s = lstatSync(full);
      if (s.isDirectory() && !s.isSymbolicLink()) await visit(full, path + '/');
      else {
        assert.ok(s.isFile() && !s.isSymbolicLink(), 'non-regular object');
        const digest = createHash('sha256'); for await (const chunk of createReadStream(full)) digest.update(chunk);
        files.push({ path, size: s.size, sha256: digest.digest('hex') });
      }
    }
  }
  await visit(root); inventory(files, 'size'); return files;
}
export function compareInventory(actual, expected) {
  const ordered = values => [...values].sort((a,b) => a.path < b.path ? -1 : 1);
  assert.deepEqual(ordered(actual), ordered(expected), 'downloaded inventory/bytes differ');
}
const byPath = (a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
function listing(items) {
  assert.ok(Array.isArray(items) && items.length <= MAX_OBJECTS + 1, 'oversized listing');
  const seen = new Set(); let total = 0;
  return items.map(item => {
    const path = safePath(item.Path);
    assert.equal(item.IsDir, false); assert.ok(!seen.has(path), 'duplicate listed path'); seen.add(path);
    assert.ok(Number.isSafeInteger(item.Size) && item.Size >= 0); total += item.Size;
    assert.ok(total <= MAX_BYTES, 'listed tree exceeds disk budget');
    return {path, size:item.Size};
  }).sort(byPath);
}

// rclone uses the S3 endpoint, not Cloudflare REST. Build its environment from an
// allowlist: neither inherited remotes nor broad Cloudflare credentials are passed.
export function transferEnvironment(env, role) {
  assert.ok(['read', 'write'].includes(role));
  const prefix = role === 'read' ? 'SHARED_R2_READ' : 'STAGING_R2_WRITE';
  assert.ok(env[`${prefix}_ACCESS_KEY_ID`] && env[`${prefix}_SECRET_ACCESS_KEY`], 'missing scoped S3 credentials');
  return { PATH: env.PATH, HOME: env.HOME, RCLONE_CONFIG: '/dev/null',
    RCLONE_CONFIG_OBJECTS_TYPE: 's3', RCLONE_CONFIG_OBJECTS_PROVIDER: 'Cloudflare',
    RCLONE_CONFIG_OBJECTS_REGION: 'auto', RCLONE_CONFIG_OBJECTS_ENDPOINT: `https://${ACCOUNT}.r2.cloudflarestorage.com`,
    RCLONE_CONFIG_OBJECTS_ACCESS_KEY_ID: env[`${prefix}_ACCESS_KEY_ID`],
    RCLONE_CONFIG_OBJECTS_SECRET_ACCESS_KEY: env[`${prefix}_SECRET_ACCESS_KEY`] };
}
function remote(kind, key, role) {
  assert.ok(['data', 'components'].includes(kind)); safePath(key);
  assert.ok(kind === 'components' ? key.startsWith('components/') :
    key.startsWith('releases/') || key.startsWith('catalogs/') || key.startsWith('staging-candidates/'));
  if (role === 'write') assert.ok(!key.endsWith('/current.json'), 'current pointers are never written by preparation');
  return `objects:weatherx-${kind}-${role === 'read' ? 'production' : 'staging'}/${key}`;
}
// Log only controller-owned labels/numbers. Never serialize subprocess stderr,
// request headers, credentials, local paths, or arbitrary remote error messages.
function failureFields(error) {
  return { exitCode: Number.isInteger(error?.status) ? error.status : null,
    signal: ['SIGTERM', 'SIGKILL', 'SIGINT'].includes(error?.signal) ? error.signal : null,
    timedOut: error?.code === 'ETIMEDOUT' };
}
export function createTransport(env, execute = execFileSync, emit = () => {}) {
  function call(role, args, maxBuffer = 32 * 1024 ** 2) {
    const started = performance.now(), operation = args[0];
    assert.ok(['cat', 'lsjson', 'copy', 'check', 'copyto'].includes(operation));
    emit({ event: 'transfer-start', role, operation });
    try {
      const result = execute('rclone', [...args, '--s3-no-check-bucket', '--retries', '1', '--low-level-retries', '2', '--contimeout', '15s', '--timeout', '60s'],
        { env: transferEnvironment(env, role), maxBuffer, timeout: args.includes('--files-from-raw') ? 6 * 60_000 : 45 * 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
      emit({ event: 'transfer-complete', role, operation, elapsedMs: Math.round(performance.now() - started) });
      return result;
    } catch (error) {
      emit({ event: 'transfer-failed', role, operation, elapsedMs: Math.round(performance.now() - started), ...failureFields(error) });
      throw Error(`S3 ${role} ${operation} failed; snapshot not activated`);
    }
  }
  const transport = {
    get: (kind, key, { maxBytes = 32 * 1024 ** 2 } = {}) => {
      assert.ok(Number.isSafeInteger(maxBytes) && maxBytes >= 0 && maxBytes <= 32 * 1024 ** 2, 'invalid object read budget');
      const body = call('read', ['cat', remote(kind, key, 'read')], Math.max(1, maxBytes));
      assert.ok(body.length <= maxBytes, 'object read budget exceeded'); return body;
    },
    // Only Path/Size/IsDir feed the inventory gate. Asking S3 for unused ModTime
    // or MimeType adds a HEAD per object; full byte hashing/readback stays below.
    list: (kind, prefix) => JSON.parse(call('read', ['lsjson', remote(kind, prefix, 'read'), '--recursive', '--files-only', '--no-modtime', '--no-mimetype'])),
    download: (kind, prefix, dir) => call('read', ['copy', remote(kind, prefix, 'read'), dir, '--fast-list', '--transfers', BULK_TRANSFERS, '--checkers', BULK_CHECKERS, '--max-transfer', '40Gi', '--cutoff-mode', 'HARD']),
    upload: (kind, prefix, dir) => {
      const target = remote(kind, prefix, 'write');
      call('write', ['copy', dir, target, '--immutable', '--fast-list', '--transfers', BULK_TRANSFERS, '--checkers', BULK_CHECKERS]);
      // --immutable alone does not prove bytes for equal-size objects or multipart ETags.
      call('write', ['check', dir, target, '--download', '--fast-list', '--checkers', BULK_CHECKERS]);
    },
    put: (kind, key, file) => {
      const target = remote(kind, key, 'write');
      call('write', ['copyto', file, target, '--immutable']);
      assert.equal(hash(call('write', ['cat', target])), hash(readFileSync(file)), 'staging control object byte mismatch');
    },
  };
  routedTransport.set(transport, call);
  return transport;
}
export async function prepare(pin, io, root, validatePoints, clock = Date.now, emit = () => {},
  { allowMapReferences = false, batchMapReferences = false } = {}) {
  assert.equal(typeof batchMapReferences, 'boolean');
  const batchCall = batchMapReferences ? routedTransport.get(io) : undefined;
  if (batchMapReferences) assert.ok(allowMapReferences === true && batchCall, 'batching requires map opt-in and verified transport');
  // A fixed timestamp remains a fixture seam; the cloud entrypoint always uses
  // the live clock, including after long transfers and before the final receipt.
  const currentTime = typeof clock === 'function' ? clock : () => clock;
  const now = currentTime();
  async function phase(name, fn) {
    const started = performance.now(); emit({ event: 'phase-start', phase: name });
    try {
      const result = await fn();
      emit({ event: 'phase-complete', phase: name, elapsedMs: Math.round(performance.now() - started) });
      return result;
    } catch (error) {
      emit({ event: 'phase-failed', phase: name, elapsedMs: Math.round(performance.now() - started) });
      throw error;
    }
  }
  mkdirSync(root, { mode: 0o700 }); // existing/stale trees are refused, never overlaid
  emit({ event: 'phase-start', phase: 'source-controls' });
  const releaseRaw = io.get('data', 'releases/current.json'), release = JSON.parse(releaseRaw);
  const catalogPointerRaw = io.get('data', 'catalogs/current.json'), catalogPointer = JSON.parse(catalogPointerRaw);
  const manifestRaw = io.get('data', `releases/${pin.releaseId}/manifest.json`), manifest = JSON.parse(manifestRaw);
  const catalogRaw = io.get('data', `catalogs/snapshots/${pin.catalogId}.json`);
  let total = validateRelease(release, manifest, pin, now);
  await validatePoints(manifest); // exact pinned v2 schema/inventory validator, before transfer
  const catalog = validateCatalog(catalogPointer, catalogRaw, pin, now, { allowMapReferences });
  emit({ event: 'phase-complete', phase: 'source-controls', objects: manifest.objectCount, bytes: total });
  const save = (name, bytes) => { const p = resolve(root, name); writeFileSync(p, bytes, { flag: 'wx', mode: 0o600 }); return p; };
  const manifestFile = save('manifest.json', manifestRaw), releaseFile = save('release-pointer.json', releaseRaw);
  const catalogFile = save('catalog.json', catalogRaw), catalogPointerFile = save('catalog-pointer.json', catalogPointerRaw);
  const whole = resolve(root, 'whole'); mkdirSync(whole);
  // Audit the entire listing before downloading, not after an unexpected tree fills disk.
  // Prefixes must contain exactly the manifest allowlist; no bucket/vault mirroring.
  for (const top of ['data', 'data-atmos', 'point-series']) {
    const dir = resolve(whole, top); mkdirSync(dir);
    const listed = listing(await phase(`whole-${top}-list`, () => io.list('data', `releases/${pin.releaseId}/${top}`)));
    assert.deepEqual(listed, manifest.objects.filter(o => o.path.startsWith(top + '/')).map(o =>
      ({path:o.path.slice(top.length + 1), size:o.bytes})).sort(byPath), 'unexpected source objects');
    emit({ event: 'inventory', phase: `whole-${top}`, objects: listed.length, bytes: listed.reduce((n,o) => n + o.size, 0) });
    await phase(`whole-${top}-download`, () => io.download('data', `releases/${pin.releaseId}/${top}`, dir));
  }
  await phase('whole-sha256', async () => compareInventory(await localInventory(whole), manifest.objects.map(({path, bytes, sha256}) => ({path, size: bytes, sha256}))));
  const components = [];
  const routedCount = Object.values(catalog.components).filter(c => c.schemaVersion === 2).length;
  const diskLimit = batchCall && routedCount ? MAX_BYTES - 2 * BATCH_BYTES - routedCount * (COMPONENT_LIMIT + ROUTING_LIMIT) : MAX_BYTES;
  for (const c of Object.values(catalog.components)) {
    const raw = io.get('components', c.manifestKey, c.schemaVersion === 2 ? { maxBytes: COMPONENT_LIMIT } : undefined);
    if (c.schemaVersion === 2) assert.ok(raw.length <= COMPONENT_LIMIT, 'component control budget');
    validateComponent(c, raw);
    const dir = resolve(root, c.componentId);
    if (c.schemaVersion === 2) {
      const routingRaw = await io.get('components', c.objectLayout.manifestKey, { maxBytes: ROUTING_LIMIT });
      const admitted = admitRoutedComponent(c, raw, routingRaw);
      assert.ok(total + admitted.bytes <= diskLimit, 'combined snapshot exceeds disk budget');
      const materialized = await phase(`${c.componentId}-routed-copy`, () => materializeMap(c, raw, routingRaw, io, dir, batchCall));
      total += materialized.bytes; components.push({ descriptor: c, dir, uploads: materialized.uploads }); continue;
    }
    mkdirSync(dir);
    const listed = listing(await phase(`${c.componentId}-list`, () => io.list('components', c.rootPrefix.slice(0,-1))));
    assert.equal(listed.length, c.objectCount + 1, 'unexpected component object count');
    assert.equal(listed.find(o => o.path === 'component.json')?.size, raw.length, 'component metadata size changed');
    const componentBytes = listed.reduce((n,o) => n + (o.path === 'component.json' ? 0 : o.size), 0);
    assert.ok(total + componentBytes <= diskLimit, 'combined snapshot exceeds disk budget');
    emit({ event: 'inventory', phase: c.componentId, objects: listed.length, bytes: componentBytes });
    await phase(`${c.componentId}-download`, () => io.download('components', c.rootPrefix.slice(0,-1), dir));
    const all = await phase(`${c.componentId}-sha256`, () => localInventory(dir)), values = all.filter(f => f.path !== 'component.json');
    assert.equal(hash(readFileSync(resolve(dir, 'component.json'))), c.manifestSha256);
    assert.equal(values.length, c.objectCount); assert.equal(hash(JSON.stringify(values)), c.inventorySha256, 'component inventory hash mismatch');
    total += inventory(values, 'size'); assert.ok(total <= diskLimit, 'combined snapshot exceeds disk budget');
    components.push({ descriptor: c, dir });
  }
  // No controller fields are rewritten: source IDs, timestamps, hashes and quality receipts
  // retain their original meaning. A copy is NOT a new model issue or accuracy claim.
  const freshness = () => {
    const time = currentTime(); validateRelease(release, manifest, pin, time); validateCatalog(catalogPointer, catalogRaw, pin, time, { allowMapReferences });
  };
  await phase('pre-upload-freshness', freshness);
  for (const { descriptor: c, dir, uploads } of components) await phase(`${c.componentId}-upload-readback`, async () => {
    if (!uploads) return io.upload('components', c.rootPrefix.slice(0,-1), dir);
    if (batchCall) {
      assert.equal(uploads.length, c.objectCount + 2);
      const payloads = uploads.slice(0, c.objectCount), controls = uploads.slice(c.objectCount);
      for (const batch of routedBatches(payloads)) transferRoutedBatch(batchCall, c.componentId, dir, batch, 'write');
      // The controls travel separately, after every payload passed staged SHA-256 readback.
      for (const batch of routedBatches(controls)) transferRoutedBatch(batchCall, c.componentId, dir, batch, 'write');
      return;
    }
    // Use immutable single-key staging puts: a reference root is deliberately partial,
    // so exact prefix mirroring/checking would either fail or copy unrelated history.
    for (const item of uploads) {
      readRoutedFile(dir, item);
      await io.put('components', item.key, item.file);
    }
  });
  for (const top of ['data', 'data-atmos', 'point-series']) await phase(`whole-${top}-upload-readback`, () => io.upload('data', `releases/${pin.releaseId}/${top}`, resolve(whole, top)));
  io.put('data', `releases/${pin.releaseId}/manifest.json`, manifestFile);
  // Catalog metadata is prepared under the candidate, not a serving snapshot key: the
  // activation controller must install its verified sha256 metadata before selecting it.
  const candidateId = hash(JSON.stringify(pin)), prefix = `staging-candidates/${candidateId}`;
  io.put('data', `${prefix}/release-pointer.json`, releaseFile);
  io.put('data', `${prefix}/catalog.json`, catalogFile);
  io.put('data', `${prefix}/catalog-pointer.json`, catalogPointerFile);
  // Deterministic receipt makes repeated preparation of identical bytes idempotent.
  // The workflow run records the execution time; upstream timestamps are preserved.
  const receipt = { schemaVersion: 1, candidateId, selection: pin,
    objects: manifest.objectCount + components.reduce((n,c) => n + c.descriptor.objectCount, 0), bytes: total,
    collected: false, processed: false, activated: false, productionWritten: false,
    producerSource: 'preserved upstream receipts; no new collector-source attestation',
    components: components.map(({descriptor:c}) => ({model:c.componentId, artifactId:c.artifactId, manifestSha256:c.manifestSha256})) };
  await phase('pre-receipt-freshness', freshness);
  await phase('completed-receipt', () => io.put('data', `${prefix}/receipt.json`, save('receipt.json', JSON.stringify(receipt) + '\n')));
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const pin = gate(process.env);
    if (process.argv[2] === 'gate') console.log(JSON.stringify({selection:pin, collects:false, activates:false}));
    else {
      assert.equal(process.argv[2], 'prepare');
      const control = resolve(process.env.GITHUB_WORKSPACE, 'control');
      assert.equal(execFileSync('git', ['rev-parse','HEAD'], {cwd:control,encoding:'utf8'}).trim(), 'dbc97a26bc239398ffa9ec157a094148961b6451');
      execFileSync('git', ['diff','--exit-code','HEAD'], {cwd:control,stdio:'pipe'});
      const { validatePointSeriesDescriptor } = await import(pathToFileURL(resolve(control, 'ops/platform/validate-point-series.mjs')));
      const emit = event => console.log(JSON.stringify({ time: new Date().toISOString(), ...event }));
      const receipt = await prepare(pin, createTransport(process.env, execFileSync, emit), resolve(process.env.RUNNER_TEMP, 'shared-staging-snapshot'),
        m => validatePointSeriesDescriptor(m.pointSeries, m.objects), Date.now, emit);
      console.log(JSON.stringify(receipt));
    }
  } catch (error) { console.error(`Shared-data preparation refused: ${error.message}`); process.exitCode = 1; }
}
