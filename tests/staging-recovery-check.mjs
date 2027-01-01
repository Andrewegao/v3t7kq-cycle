import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Readable} from 'node:stream';
import {boundedBody, generate, keyFor, scope, stats, unpack} from '../tools/staging-recovery-check.mjs';
const env = {GITHUB_REPOSITORY:'Andrewegao/v3t7kq-cycle',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_ID:'123'};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('only an original manual run on main is eligible', () => {
  assert.equal(scope(env,'compare'),'diagnostics/synthetic-recovery/123/compare/');
  assert.equal(scope(env,'restore'),'diagnostics/synthetic-recovery/123/restore/');
  for (const field of Object.keys(env)) assert.throws(()=>scope({...env,[field]:'other'},'compare'));
  assert.throws(()=>scope(env,'delete'));
  assert.throws(()=>scope({...env,GITHUB_RUN_ATTEMPT:'2'},'compare'));
});

test('diagnostic paths cannot target an existing release or escape the run', () => {
  const prefix=scope(env,'restore');
  assert.equal(keyFor(prefix,'direct/0/0'),prefix+'direct/0/0');
  for(const key of ['../a','direct/5/1','index/1.json','shared/not-a-digest','catalogs/current.json','index/1/../2'])
    assert.throws(()=>keyFor(prefix,key));
  for(const base of ['releases/',prefix+'../',prefix+'components/']) assert.throws(()=>keyFor(base,'index/0'));
});

test('every corrected version is independently reconstructible and contents are bounded', () => {
  const bytes=generate('123');
  const {history,versions}=unpack(bytes,digest(bytes),'123');
  assert.equal(history.flat().length,10);
  assert.equal(versions.size,6);
  assert.equal(history[1][0],history[2][0]);
  assert.notEqual(history[1][1],history[2][1]);
  for(const id of history.flat())assert.equal(digest(versions.get(id)),id);
  assert.throws(()=>unpack(bytes,digest(bytes),'124'));
  assert.throws(()=>unpack(Buffer.alloc(270001),'','123'));
});

test('corrupted archives, changed ordering, missing bytes and other runs fail closed', () => {
  const bytes=generate('123');
  for(const change of [d=>d.history.reverse(),d=>d.history[1].pop(),d=>d.parts.pop(),d=>d.parts[0]=d.parts[1],d=>d.id='000']) {
    const doc=JSON.parse(bytes); change(doc);
    const bad=Buffer.from(JSON.stringify(doc));
    assert.throws(()=>unpack(bad,digest(bytes),'123'));
    assert.throws(()=>unpack(bad,digest(bad),'123'));
  }
});

test('thirty samples per mode use nearest-rank percentiles', () => {
  assert.deepEqual(stats(Array.from({length:30},(_,i)=>30-i)),{p50:15,p95:29,max:30});
  assert.throws(()=>stats([]));
});

test('workflow stays manual, staging-only and read-only on GitHub', () => {
  const source = readFileSync(new URL('../.github/workflows/staging-recovery-check.yml',import.meta.url),'utf8');
  assert.match(source,/on:\n  workflow_dispatch:\npermissions:\n  contents: read\njobs:/);
  assert.equal(source.match(/environment: staging$/gm)?.length,2);
  assert.equal(source.match(/persist-credentials: false/g)?.length,2);
  assert.equal(source.match(/github.run_attempt == 1/g)?.length,2);
  assert.equal(source.match(/retention-days: 1$/gm)?.length,1);
  assert.doesNotMatch(source,/secrets\.(?!R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY)|production|workflow_call|pull_request|schedule:/);
  const tool=readFileSync(new URL('../tools/staging-recovery-check.mjs',import.meta.url),'utf8');
  assert.match(tool,/const bucket = 'weatherx-components-staging'/);
  assert.match(tool,/IfNoneMatch: '\*'/);
  assert.doesNotMatch(tool,/DeleteObject|ListObjects|CopyObject|production|console\.log\(env/);
});

test('bounded response rejects truncated or oversized reads', async () => {
  const stream = () => Readable.from([Buffer.from('a'),Buffer.from('bc')]);
  assert.deepEqual(await boundedBody(stream(),3),Buffer.from('abc'));
  for (const size of [2,4,32769]) await assert.rejects(boundedBody(stream(),size));
});
