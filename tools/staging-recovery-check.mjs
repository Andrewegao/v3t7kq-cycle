// Manual staging diagnostic. No deployed readers, customer inputs, catalog writes or deletion.
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync, statSync, writeFileSync, appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const size = 32768;
const layout = [[0,1], [1,2], [1,3], [3,4], [4,5]];
const sha = data => createHash('sha256').update(data).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value));
const bucket = 'weatherx-components-staging';
const mime = 'application/octet-stream';

export function scope(env, phase) {
  assert.equal(env.GITHUB_REPOSITORY, 'Andrewegao/v3t7kq-cycle');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]{0,19}$/);
  assert.ok(phase === 'compare' || phase === 'restore');
  return 'diagnostics/synthetic-recovery/' + env.GITHUB_RUN_ID + '/' + phase + '/';
}

export function generate(id) {
  const parts = Array.from({length: 6}, () => randomBytes(size));
  // These bytes are generated independently of storage. Never archive the result of a remote read.
  const history = layout.map(pair => pair.map(n => sha(parts[n])));
  return encode({id, history, parts: parts.map(b => b.toString('base64'))});
}

export function unpack(bytes, expected, id) {
  assert.ok(bytes.length <= 270000 && sha(bytes) === expected);
  const doc = JSON.parse(bytes);
  assert.equal(doc.id, id);
  assert.ok(Array.isArray(doc.parts) && doc.parts.length === 6);
  const parts = doc.parts.map(text => {
    const data = Buffer.from(text, 'base64');
    assert.ok(data.length === size && data.toString('base64') === text);
    return data;
  });
  const versions = new Map(parts.map(b => [sha(b), b]));
  assert.equal(versions.size, 6);
  const history = layout.map(pair => pair.map(n => sha(parts[n])));
  assert.deepEqual(doc.history, history);
  return {versions, history};
}

export function keyFor(prefix, key) {
  assert.match(prefix, /^diagnostics\/synthetic-recovery\/[1-9][0-9]{0,19}\/(compare|restore)\/$/);
  assert.match(key, /^(?:direct\/[0-4]\/[01]|shared\/[a-f0-9]{64}|index\/[0-4])$/);
  return prefix + key;
}

export async function boundedBody(stream, expected) {
  assert.ok(Number.isSafeInteger(expected) && expected > 0 && expected <= size);
  const deadline = setTimeout(() => stream.destroy(Error('body timeout')), 10000);
  try {
    const body = Buffer.alloc(expected);
    let offset = 0;
    for await (const chunk of stream) {
      assert.ok(Buffer.isBuffer(chunk) && offset + chunk.length <= expected);
      offset += chunk.copy(body, offset);
    }
    assert.equal(offset, expected);
    return body;
  } finally {
    clearTimeout(deadline);
    stream.destroy();
  }
}

function storage(env, prefix) {
  const require = createRequire(new URL('../staging-controller/package.json', import.meta.url));
  const {S3Client, GetObjectCommand, PutObjectCommand, HeadObjectCommand} = require('@aws-sdk/client-s3');
  assert.ok(env.STAGING_ACCESS && env.STAGING_SECRET);
  const s3 = new S3Client({
    endpoint: 'https://a89f9a1af485021fbc60a68b163c7c6e.r2.cloudflarestorage.com',
    region: 'auto', forcePathStyle: true, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: {accessKeyId: env.STAGING_ACCESS, secretAccessKey: env.STAGING_SECRET},
  });
  const location = key => ({Bucket: bucket, Key: keyFor(prefix, key)});
  const counts = {writes: 0, bytesWritten: 0, reads: 0, heads: 0};
  const send = command => s3.send(command, {abortSignal: AbortSignal.timeout(10000)});
  return {
    counts,
    async put(key, data) {
      assert.ok(++counts.writes <= 22 && data.length <= size);
      counts.bytesWritten += data.length;
      const response = await send(new PutObjectCommand({...location(key), IfNoneMatch: '*', Body: data,
        ContentType: mime, ContentMD5: createHash('md5').update(data).digest('base64')}));
      assert.equal(response.$metadata.httpStatusCode, 200);
    },
    async head(key) {
      assert.ok(++counts.heads <= 22);
      const r = await send(new HeadObjectCommand(location(key)));
      assert.equal(r.ContentLength, size);
      assert.equal(r.ContentType, mime);
      assert.equal(r.ContentEncoding, undefined);
      assert.ok(r.ETag);
      return r.ETag;
    },
    async get(key, length, range = false) {
      assert.ok(++counts.reads <= 250);
      const r = await send(new GetObjectCommand({...location(key), ...(range ? {Range:'bytes=17-80'} : {})}));
      try {
        assert.equal(r.$metadata.httpStatusCode, range ? 206 : 200);
        assert.equal(r.ContentType, mime);
        assert.equal(r.ContentEncoding, undefined);
        assert.equal(r.ContentLength, range ? 64 : length);
        if (range) assert.equal(r.ContentRange, 'bytes 17-80/' + length);
        const body = await boundedBody(r.Body, r.ContentLength);
        assert.equal(body.length, r.ContentLength);
        return {body, etag: r.ETag};
      } finally { r.Body?.destroy(); }
    },
    close: () => s3.destroy()
  };
}

async function roundTrip(io, fixture, phase) {
  const {history, versions} = fixture;
  const shared = new Set();
  const seals = history.map(pair => sha(encode(pair)));
  async function keyAt(release, slot) {
    const {body} = await io.get('index/' + release, encode(history[release]).length);
    assert.ok(sha(body) === seals[release]);
    return 'shared/' + JSON.parse(body)[slot];
  }
  for (const [release, pair] of history.entries()) {
    for (const [slot, digest] of pair.entries()) {
      const body = versions.get(digest);
      if (phase === 'compare') await io.put('direct/'+release+'/'+slot, body);
      if (!shared.has(digest)) {
        await io.put('shared/'+digest, body);
        shared.add(digest);
      }
    }
    await io.put('index/'+release, encode(pair));
  }
  const first = 'shared/' + history[0][0];
  await assert.rejects(io.put(first, randomBytes(size)), e => e.$metadata?.httpStatusCode === 412);
  // Reconstruct the entire history through R2 indexes in reverse order, including the corrected version.
  for (let i = history.length - 1; i >= 0; --i) {
    for (const slot of [0,1]) {
      const digest = history[i][slot], key = await keyAt(i, slot);
      const paths = phase === 'compare' ? [key, 'direct/'+i+'/'+slot] : [key];
      for (const path of paths) {
        const etag = await io.head(path);
        const full = await io.get(path, size), part = await io.get(path, size, true);
        assert.ok(sha(full.body) === digest && part.body.equals(full.body.subarray(17,81)));
        assert.ok(etag === full.etag && etag === part.etag);
      }
    }
  }
  return keyAt;
}

export function stats(samples) {
  assert.equal(samples.length, 30);
  const sorted = [...samples].sort((a,b) => a-b);
  return Object.fromEntries([50,95,99].map(p => [p === 99 ? 'max' : 'p'+p, +sorted[Math.ceil(p*sorted.length/100)-1].toFixed(2)]));
}

async function timing(io, fixture, keyAt) {
  const {history} = fixture;
  const samples = {direct: [], sharedWithIndex: [], sharedResolved: []};
  for (let n = 0; n < 30; n++) {
    const i = n % 5, j = n % 2, digest = history[i][j];
    const resolved = await keyAt(i,j);
    const order = Object.keys(samples);
    for (const mode of order.slice(n%3).concat(order.slice(0,n%3))) {
      const start = performance.now();
      const key = mode === 'direct' ? 'direct/'+i+'/'+j : mode === 'sharedResolved' ? resolved : await keyAt(i,j);
      const {body} = await io.get(key,size);
      assert.ok(sha(body) === digest);
      samples[mode].push(performance.now() - start);
    }
  }
  return Object.fromEntries(Object.entries(samples).map(([key,values]) => [key,stats(values)]));
}

async function run(env, phase) {
  const prefix = scope(env, phase);
  const file = join(env.RUNNER_TEMP, phase === 'compare' ? '.' : 'restore', 'synthetic-only.json');
  if (phase === 'restore') assert.ok(statSync(file).size <= 270000);
  const bytes = phase === 'compare' ? generate(env.GITHUB_RUN_ID) : readFileSync(file);
  const fixture = unpack(bytes, phase === 'compare' ? sha(bytes) : env.EXPECTED_ARCHIVE, env.GITHUB_RUN_ID);
  const io = storage(env, prefix);
  try {
    const keyAt = await roundTrip(io, fixture, phase);
    const times = phase === 'compare' ? await timing(io, fixture, keyAt) : null;
    if (phase === 'compare') {
      writeFileSync(file, bytes, {flag:'wx',mode:0o600});
      appendFileSync(env.GITHUB_OUTPUT, 'digest='+sha(bytes)+'\n');
    }
    console.log(JSON.stringify({phase, logical:10, unique:6, collisionRefused:true, attempted:io.counts, r2Milliseconds:times}));
  } finally { io.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.env, process.argv[2]).catch(() => {
    console.error('Synthetic staging check failed. No catalog or publication actions are available.');
    process.exitCode=1;
  });
}
