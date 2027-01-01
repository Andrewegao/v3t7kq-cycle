// Synthetic protocol rehearsal: no transport adapter, network, credentials or weather claims.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rmSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fixture } from './shared-data.mjs';
import { hash, prepare, validateCatalog, admitRoutedComponent, materializeRoutedComponent, localInventory, createTransport } from '../tools/shared-data.mjs';
import { inspectPrepared, activatePrepared, STAGING_DATA_BUCKET as DATA, STAGING_COMPONENT_BUCKET as COMPONENTS } from '../tools/staging-activate.mjs';
const now = Date.parse('2026-08-31T15:00:00Z');
const encoded = value => Buffer.from(JSON.stringify(value) + '\n');
const temporary = new Set();
function scratch() {
  const root = mkdtempSync(resolve(tmpdir(), 'wx-routed-copy-test-'));
  temporary.add(root);
  return resolve(root, 'snapshot');
}
test.after(() => {
  for (const root of temporary) rmSync(root, {recursive:true, force:true});
});
function routedFixture() {
  const f = fixture(), c = f.catalog.components.gfs, oldRoot = 'components/gfs/gfs-predecessor/';
  const bodies = [Buffer.from('unchanged old bytes'), Buffer.from('corrected new bytes')];
  const values = [{path:'grid/0.bin',size:bodies[0].length,sha256:hash(bodies[0])}, {path:'grid.json',size:bodies[1].length,sha256:hash(bodies[1])}];
  const routing = {schemaVersion:1,kind:'weatherx-map-object-references-v1',componentId:'gfs',artifactId:c.artifactId,generationTime:c.generationTime,
    logicalInventorySha256:hash(JSON.stringify(values)),objectCount:2,
    sourceRoots:[{rootPrefix:oldRoot,manifestKey:oldRoot+'component.json',manifestSha256:hash('authenticated prior control identity')}],
    objects:values.map((v,i)=>({...v,objectKey:(i?c.rootPrefix:oldRoot)+v.path}))};
  Object.assign(c,{schemaVersion:2,objectCount:2,inventorySha256:routing.logicalInventorySha256,
    objectLayout:{schemaVersion:1,kind:'references-v1',manifestKey:c.rootPrefix+'.weatherx-object-references-v1.json',manifestSha256:'',objectCount:2}});
  c.quality.checks.push('object_references');
  function seal() {
    const routeRaw=encoded(routing);c.objectLayout.manifestSha256=hash(routeRaw);
    const {manifestKey,manifestSha256,...m}=c, manifestRaw=encoded(m);c.manifestSha256=hash(manifestRaw);
    f.store.set('components/'+c.objectLayout.manifestKey,routeRaw);f.store.set('components/'+c.manifestKey,manifestRaw);
    const raw=encoded(f.catalog);f.catalogRaw=raw;f.pin.catalogSha256=hash(raw);f.catalogPointer.catalogSha256=hash(raw);
    f.store.set(`data/catalogs/snapshots/${f.pin.catalogId}.json`,raw);f.store.set('data/catalogs/current.json',encoded(f.catalogPointer));
    return {manifestRaw,routeRaw};
  }
  routing.objects.forEach((o,i)=>f.store.set('components/'+o.objectKey,bodies[i]));
  // An unrelated predecessor object must never be listed, copied, removed or claimed as complete.
  f.store.set('components/'+oldRoot+'unrelated-history.bin',Buffer.from('historical bytes'));
  const controls = seal(); return {...f,c,routing,bodies,oldRoot,seal,...controls};
}
function stageAdapter(f) {
  const staged=new Map(), reads=[], writes=[];
  const bucket=kind=>kind==='components'?COMPONENTS:DATA;
  function save(kind,key,body) {
    const name=bucket(kind)+'/'+key, previous=staged.get(name);
    if(previous)assert.deepEqual(body,previous,'immutable staging conflict');
    staged.set(name,Buffer.from(body));writes.push([kind,key]);
  }
  const source={...f.io,
    upload:async(kind,prefix,dir)=>{for(const item of await localInventory(dir))save(kind,prefix+'/'+item.path,readFileSync(resolve(dir,item.path)));},
    put:(kind,key,file)=>save(kind,key,readFileSync(file))};
  const inspection={
    get:async(bucket,key,{maxBytes})=>{reads.push(['get',bucket,key]);const body=staged.get(bucket+'/'+key);if(!body)return null;
      assert.ok(body.length<=maxBytes);return{body,etag:'"'+hash(body)+'"'};},
    list:async(bucket,prefix)=>{reads.push(['list',bucket,prefix]);return [...staged].filter(([key])=>key.startsWith(bucket+'/'+prefix)).map(([key,body])=>({key:key.slice(bucket.length+1),bytes:body.length}));},
    hashObject:async(bucket,key,{maxBytes})=>{reads.push(['hash',bucket,key]);const body=staged.get(bucket+'/'+key);assert.ok(body,'missing staged member');assert.ok(body.length<=maxBytes);return{bytes:body.length,sha256:hash(body)};},
  };
  return {staged,reads,writes,source,inspection};
}
async function prepared(f=routedFixture()) {
  const s=stageAdapter(f),receipt=await prepare(f.pin,s.source,scratch(),async()=>{},now,()=>{},{allowMapReferences:true});
  const candidateId=hash(JSON.stringify(f.pin)),body=s.staged.get(DATA+`/staging-candidates/${candidateId}/receipt.json`);
  const ctx={selection:f.pin,candidateId,activationId:'100-1',sourceSha:'a'.repeat(40),receiptSha256:hash(body)};
  return {f,s,receipt,ctx};
}
test('routed admission is explicit; schema1 preparation remains unchanged',async()=>{
  const f=routedFixture();assert.throws(()=>validateCatalog(f.catalogPointer,f.catalogRaw,f.pin,now),/disabled/);
  validateCatalog(f.catalogPointer,f.catalogRaw,f.pin,now,{allowMapReferences:true});
  await assert.rejects(prepare(f.pin,f.io,scratch(),async()=>{},now),/disabled/);assert.equal(f.writes.length,0);
  const legacy=fixture();await prepare(legacy.pin,legacy.io,scratch(),async()=>{},now);assert.ok(legacy.writes.length>0);
});
test('real prepare preserves authenticated controls and exact reused keys; independent readback verifies every member',async()=>{
  const {f,s,receipt,ctx}=await prepared();
  for(const o of f.routing.objects)assert.deepEqual(s.staged.get(COMPONENTS+'/'+o.objectKey),f.store.get('components/'+o.objectKey));
  assert.deepEqual(s.staged.get(COMPONENTS+'/'+f.c.manifestKey),f.manifestRaw);
  assert.deepEqual(s.staged.get(COMPONENTS+'/'+f.c.objectLayout.manifestKey),f.routeRaw);
  assert.equal(s.staged.has(COMPONENTS+'/'+f.oldRoot+'unrelated-history.bin'),false);
  assert.equal(s.staged.has(COMPONENTS+'/'+f.oldRoot+'component.json'),false,'never synthesize an incomplete predecessor manifest');
  assert.equal(receipt.productionWritten,false);assert.equal(receipt.activated,false);
  await assert.rejects(inspectPrepared(ctx,s.inspection,{validatePoints:async()=>{},now:()=>now}),/disabled/);
  await inspectPrepared(ctx,s.inspection,{validatePoints:async()=>{},now:()=>now,allowMapReferences:true});
  for(const o of f.routing.objects)assert.ok(s.reads.some(([op,b,k])=>op==='hash'&&b===COMPONENTS&&k===o.objectKey));
  assert.equal(s.reads.some(([op,b,p])=>op==='list'&&b===COMPONENTS&&p===f.c.rootPrefix),false);
  assert.equal(s.writes.some(([,key])=>['releases/current.json','catalogs/current.json'].includes(key)),false);
  await assert.rejects(activatePrepared(ctx,{...s.inspection,validateRestore:()=>{}},{validatePoints:async()=>{},now:()=>now,allowMapReferences:true,
    validateServingPointers:()=>{},verifyLive:()=>{},verifyConsumer:()=>({origin:'https://staging.weatherx.org',authMode:'public',billingMode:'disabled',dataMode:'serve',ok:true})}),/disabled/);
});
test('routing structure, authenticated identities, boundaries and path substitutions fail before source members or writes',async()=>{
  const mutations=[
    r=>r.objects[0].path='../escape',r=>r.objects[0].path='x?token=private',r=>r.objects[0].path='x%2Fy',r=>r.objects[0].path='x\\y',
    r=>r.objects[0].path='component.json',r=>r.objects[0].path='.weatherx-object-references-v1.json',
    r=>r.objects[0].objectKey='components/ecmwf/foreign/grid/0.bin',r=>r.objects[0].objectKey='components/gfs/gfs-predecessor/other.bin',
    r=>r.sourceRoots[0].rootPrefix='components/ecmwf/foreign/',r=>r.sourceRoots.push({...r.sourceRoots[0]}),
    r=>r.sourceRoots[0].manifestKey='private/metadata',r=>r.sourceRoots[0].manifestSha256='x'.repeat(64),
    r=>r.objects.push({...r.objects[0]}),r=>r.objects[1]={...r.objects[0]},r=>r.objects[0].size=2*1024**2+1,
    r=>r.objects[0].size=-1,r=>r.objects[0].sha256='x'.repeat(64),r=>r.objectCount=1,r=>r.generationTime='2026-08-30T00:00:00Z',
    r=>r.logicalInventorySha256='a'.repeat(64),r=>r.artifactId='another',r=>r.objects.reverse(),
    r=>r.sourceRoots=Array.from({length:17},(_,i)=>({rootPrefix:`components/gfs/old-${i}/`,manifestKey:`components/gfs/old-${i}/component.json`,manifestSha256:'a'.repeat(64)})),
  ];
  for(const mutate of mutations){const f=routedFixture();mutate(f.routing);const controls=f.seal();
    assert.throws(()=>admitRoutedComponent(f.c,controls.manifestRaw,controls.routeRaw));
    await assert.rejects(prepare(f.pin,f.io,scratch(),async()=>{},now,()=>{},{allowMapReferences:true}));assert.equal(f.writes.length,0);
    assert.equal(f.reads.some(([,key])=>key===f.oldRoot+'grid/0.bin'),false);
  }
});
test('raw control substitution, malformed controls and bounds are refused',()=>{
  const f=routedFixture();
  for(const [m,r] of [[Buffer.concat([f.manifestRaw,Buffer.from(' ')]),f.routeRaw],[f.manifestRaw,Buffer.concat([f.routeRaw,Buffer.from(' ')])],
    [Buffer.alloc(256*1024+1),f.routeRaw],[f.manifestRaw,Buffer.alloc(4*1024**2+1)]])assert.throws(()=>admitRoutedComponent(f.c,m,r));
  for(const patch of [{componentId:'aifs'},{pointSeries:{}},{objectLayout:{...f.c.objectLayout,kind:'packed-v1'}}])
    assert.throws(()=>admitRoutedComponent({...f.c,...patch},f.manifestRaw,f.routeRaw));
});
test('missing, corrupt, same-size corrected and enlarged source bytes cannot produce writes or a receipt',async()=>{
  for(const mode of ['missing','same-size','enlarged']){const f=routedFixture(),key='components/'+f.routing.objects[0].objectKey;
    if(mode==='missing')f.store.delete(key);else f.store.set(key,Buffer.alloc(f.routing.objects[0].size+(mode==='enlarged'?1:0),0));
    await assert.rejects(prepare(f.pin,f.io,scratch(),async()=>{},now,()=>{},{allowMapReferences:true}));assert.equal(f.writes.length,0);
  }
});
test('late source control mutation is refused before any staging upload',async()=>{
  for(const control of ['manifestKey','routing']){const f=routedFixture(),base=f.io.get;
    f.io.get=(kind,key,...args)=>{const body=base(kind,key,...args);if(key===f.routing.objects[1].objectKey){
      const target=control==='manifestKey'?f.c.manifestKey:f.c.objectLayout.manifestKey;f.store.set('components/'+target,Buffer.from('corrupt'));}return body;};
    await assert.rejects(prepare(f.pin,f.io,scratch(),async()=>{},now,()=>{},{allowMapReferences:true}));assert.equal(f.writes.length,0);
  }
});
test('materialization refuses stale directories, symlink parents and file/directory collisions',async()=>{
  const f=routedFixture(),dir=scratch();mkdirSync(dir);
  await assert.rejects(materializeRoutedComponent(f.c,f.manifestRaw,f.routeRaw,f.io,dir),/EEXIST/);
  const fresh=scratch(),outside=scratch();mkdirSync(outside);const base=f.io.get;
  const io={...f.io,get:(kind,key,...args)=>{if(key===f.routing.objects[0].objectKey)symlinkSync(outside,resolve(fresh,'components'));return base(kind,key,...args);}};
  await assert.rejects(materializeRoutedComponent(f.c,f.manifestRaw,f.routeRaw,io,fresh),/real routed directory/);
  const bad=routedFixture();bad.routing.objects[1].path='grid';bad.routing.objects[1].objectKey=bad.c.rootPrefix+'grid';
  const values=bad.routing.objects.map(({path,size,sha256})=>({path,size,sha256}));bad.c.inventorySha256=bad.routing.logicalInventorySha256=hash(JSON.stringify(values));
  const controls=bad.seal();assert.throws(()=>admitRoutedComponent(bad.c,controls.manifestRaw,controls.routeRaw),/collision/);
});
test('staging inspection fails closed for absent, corrupt and changed controls or routed members',async()=>{
  for(const mode of ['member-missing','member-corrupt','manifest','routing','late-routing']){const {f,s,ctx}=await prepared();
    const member=COMPONENTS+'/'+f.routing.objects[0].objectKey;
    if(mode==='member-missing')s.staged.delete(member);
    if(mode==='member-corrupt')s.staged.set(member,Buffer.alloc(f.routing.objects[0].size));
    if(mode==='manifest')s.staged.set(COMPONENTS+'/'+f.c.manifestKey,Buffer.from('corrupt'));
    if(mode==='routing')s.staged.set(COMPONENTS+'/'+f.c.objectLayout.manifestKey,Buffer.from('corrupt'));
    if(mode==='late-routing'){const base=s.inspection.hashObject;s.inspection.hashObject=async(...args)=>{const result=await base(...args);
      if(args[1]===f.routing.objects[1].objectKey)s.staged.set(COMPONENTS+'/'+f.c.objectLayout.manifestKey,Buffer.from('corrupt'));return result;};}
    await assert.rejects(inspectPrepared(ctx,s.inspection,{validatePoints:async()=>{},now:()=>now,allowMapReferences:true}));
  }
});
test('immutable staging copy failures remain fatal with no completed receipt',async()=>{
  const f=routedFixture(),s=stageAdapter(f);s.source.put=()=>{throw Error('synthetic immutable conflict');};
  await assert.rejects(prepare(f.pin,s.source,scratch(),async()=>{},now,()=>{},{allowMapReferences:true}),/immutable conflict/);
  assert.equal([...s.staged.keys()].some(k=>k.endsWith('/receipt.json')),false);
});
test('late local payload substitution cannot reach a staging put or completed receipt',async()=>{
  for(const mode of ['symlink','bytes']){const f=routedFixture(),s=stageAdapter(f),root=scratch(),outside=scratch();writeFileSync(outside,'private synthetic bytes');
    const original=s.source.upload;s.source.upload=async(...args)=>{const result=await original(...args);
      if(args[1].startsWith('components/aifs/')){const file=resolve(root,'gfs',f.routing.objects[0].objectKey);
        if(mode==='symlink'){const {unlinkSync}=await import('node:fs');unlinkSync(file);symlinkSync(outside,file);}else writeFileSync(file,Buffer.alloc(f.routing.objects[0].size));}
      return result;};
    await assert.rejects(prepare(f.pin,s.source,root,async()=>{},now,()=>{},{allowMapReferences:true}));
    assert.equal(s.writes.some(([kind,key])=>kind==='components'&&key===f.routing.objects[0].objectKey),false);
    assert.equal([...s.staged].some(([key])=>key.endsWith('/receipt.json')),false);
  }
});
test('the actual existing immutable transport reads back routed staging bytes and propagates failures',()=>{
  const f=routedFixture(),body=f.bodies[0],file=scratch();writeFileSync(file,body);
  const env={PATH:process.env.PATH,HOME:process.env.HOME,
    SHARED_R2_READ_ACCESS_KEY_ID:'synthetic-read',SHARED_R2_READ_SECRET_ACCESS_KEY:'synthetic',
    STAGING_R2_WRITE_ACCESS_KEY_ID:'synthetic-write',STAGING_R2_WRITE_SECRET_ACCESS_KEY:'synthetic'};
  for(const mode of ['ok','corrupt','failure']){const calls=[];const io=createTransport(env,(exe,args,options)=>{
      calls.push({args,options});if(args[0]==='cat'){if(mode==='failure')throw Error('synthetic readback failure');return mode==='corrupt'?Buffer.alloc(body.length):body;}return Buffer.alloc(0);});
    const invoke=()=>io.put('components',f.routing.objects[0].objectKey,file);
    if(mode==='ok')invoke();else assert.throws(invoke);
    assert.deepEqual(calls.map(c=>c.args[0]),['copyto','cat']);assert.ok(calls[0].args.includes('--immutable'));
    for(const call of calls){assert.equal(call.options.env.RCLONE_CONFIG_OBJECTS_ACCESS_KEY_ID,'synthetic-write');
      assert.ok(call.args.some(arg=>arg.startsWith('objects:weatherx-components-staging/')));assert.ok(!call.args.some(arg=>arg.includes('-production/')));}
  }
});
test('routed object read budgets reach the real subprocess boundary; unbounded or excess reads fail',()=>{
  const env={PATH:process.env.PATH,HOME:process.env.HOME,SHARED_R2_READ_ACCESS_KEY_ID:'synthetic-read',SHARED_R2_READ_SECRET_ACCESS_KEY:'synthetic'};
  const calls=[],io=createTransport(env,(exe,args,options)=>{calls.push(options);return Buffer.from('12');});
  assert.equal(io.get('components','components/gfs/prior/grid.bin',{maxBytes:2}).length,2);assert.equal(calls.at(-1).maxBuffer,2);
  assert.throws(()=>io.get('components','components/gfs/prior/grid.bin',{maxBytes:1}),/budget exceeded/);
  for(const maxBytes of [-1,NaN,Infinity,33*1024**2])assert.throws(()=>io.get('components','components/gfs/prior/grid.bin',{maxBytes}),/invalid object read budget/);
});

// Inspect the actual rclone argv without executing a subprocess. The tests
// delegate unrelated staging trees to the original in-memory fixture.
function batched(f, mode = 'ok') {
  const s = stageAdapter(f), calls = [];
  const env = {PATH:process.env.PATH, HOME:process.env.HOME,
    SHARED_R2_READ_ACCESS_KEY_ID:'synthetic-read', SHARED_R2_READ_SECRET_ACCESS_KEY:'synthetic',
    STAGING_R2_WRITE_ACCESS_KEY_ID:'synthetic-write', STAGING_R2_WRITE_SECRET_ACCESS_KEY:'synthetic'};
  const run = (binary, args, options) => {
    assert.equal(binary, 'rclone');
    const [op, from, to] = args;
    assert.equal(op, 'copy');
    const role = options.env.RCLONE_CONFIG_OBJECTS_ACCESS_KEY_ID;
    const upload = to.startsWith('objects:'), staging = role === 'synthetic-write';
    assert.ok(staging || role === 'synthetic-read' && !upload);
    const remote = 'objects:weatherx-components-' + (staging ? 'staging' : 'production') + '/components/gfs/';
    assert.equal(upload ? to : from, remote);
    const value = flag => { const index = args.indexOf(flag); assert.ok(index > 0, flag); return args[index + 1]; };
    assert.ok(args.includes('--immutable') && args.includes('--no-traverse'));
    assert.equal(value('--cutoff-mode'), 'HARD'); assert.equal(value('--transfers'), '4');
    if (upload) {
      assert.ok(args.includes('--ignore-existing'));
      assert.equal(value('--header-upload'), 'If-None-Match: *');
    } else {
      assert.ok(!args.includes('--header-upload'));
      assert.ok(args.includes('--local-no-preallocate'));
      assert.equal(value('--multi-thread-streams'), '0');
    }
    assert.equal(options.timeout,360_000);
    const paths = readFileSync(value('--files-from-raw'), 'utf8').trimEnd().split('\n');
    assert.ok(paths.length <= 256);
    const names = paths.map(path => 'components/gfs/' + path);
    const allowed = new Set([...f.routing.objects.map(x => x.objectKey), f.c.manifestKey, f.c.objectLayout.manifestKey]);
    assert.ok(names.every(key => allowed.has(key)));
    const cap = Number(value('--max-transfer').slice(0, -1));
    assert.ok(cap > 0 && cap <= 32 * 1024 ** 2 + 1);
    calls.push({op:upload ? 'write' : staging ? 'verify' : 'source', names});
    for (const path of paths) {
      const key = 'components/gfs/' + path, stored = COMPONENTS + '/' + key;
      if (upload) {
        if (mode === 'race') throw Error('synthetic precondition conflict');
        if (!s.staged.has(stored)) s.staged.set(stored,readFileSync(resolve(from,path)));
        continue;
      }
      const original = staging ? s.staged.get(stored) : f.store.get('components/' + key);
      assert.ok(original);
      const fail = (staging ? 'verify' : 'source');
      if (mode === fail + '-omit') continue;
      if (mode === fail + '-extra') {
        mkdirSync(to, {recursive:true}); writeFileSync(resolve(to, 'unexpected-file'), 'extra');
      }
      const body = mode === fail + '-corrupt' || mode === 'control-corrupt' && staging && key === f.c.manifestKey
        ? Buffer.alloc(original.length, 0xff) : original;
      const target = resolve(to,path);
      mkdirSync(resolve(target,'..'), { recursive:true });
      if (mode === fail + '-symlink') symlinkSync('/dev/null',target);
      else writeFileSync(target,body,{flag:'wx'});
    }
    return Buffer.alloc(0);
  };
  return {...s,calls,source:Object.assign(createTransport(env,run),s.source)};
}
const batchOptions = { allowMapReferences:true, batchMapReferences:true };
const copyBatches = (f,s,dir=scratch()) => prepare(f.pin,s.source,dir,async()=>{},now,()=>{},batchOptions);
const hasReceipt = s => [...s.staged.keys()].some(key => key.endsWith('/receipt.json'));

test('batching requires explicit routed preparation and a bounded transport', async () => {
  const f = routedFixture(), s = batched(f);
  await assert.rejects(prepare(f.pin,s.source,scratch(),async()=>{},now,()=>{},{batchMapReferences:true}), /opt-in/);
  await assert.rejects(prepare(f.pin,f.io,scratch(),async()=>{},now,()=>{},batchOptions), /verified transport/);
  await assert.rejects(prepare(f.pin,s.source,scratch(),async()=>{},now,()=>{},{...batchOptions,batchMapReferences:'yes'}));
  assert.equal(s.calls.length,0); assert.equal(s.staged.size,0);
});

test('exact-key batches keep unrelated history intact, verify every payload before controls and preserve receipts',async()=>{
  const f=routedFixture(),s=batched(f);
  const unrelated = COMPONENTS + '/' + f.oldRoot + 'unrelated-history.bin';
  s.staged.set(unrelated, Buffer.from('unrelated staging history'));
  const existing = COMPONENTS + '/' + f.routing.objects[0].objectKey;
  s.staged.set(existing, f.bodies[0]);
  const receipt = await copyBatches(f,s);
  assert.deepEqual(s.calls.map(c=>c.op), ['source','write','verify','write','verify']);
  assert.deepEqual(s.calls[0].names, f.routing.objects.map(o=>o.objectKey));
  assert.deepEqual(s.calls[0].names,s.calls[2].names);
  assert.deepEqual(s.calls[3].names,[f.c.manifestKey,f.c.objectLayout.manifestKey]);
  assert.deepEqual(s.calls[3].names,s.calls[4].names);
  assert.equal(s.staged.get(unrelated).toString(),'unrelated staging history');
  assert.equal(s.staged.get(existing), f.bodies[0]);
  const serial = await prepared(f);
  assert.deepEqual(receipt,serial.receipt);
  await inspectPrepared(serial.ctx,s.inspection,{validatePoints:async()=>{},now:()=>now,allowMapReferences:true});
  assert.ok(hasReceipt(s)); assert.equal(receipt.activated,false); assert.equal(receipt.productionWritten,false);
});

test('a missing, corrupt or substituted batch member refuses completion including staged readback',async()=>{
  for(const mode of ['source-omit','source-corrupt','source-symlink','source-extra','verify-omit','verify-corrupt','verify-symlink','verify-extra','race','control-corrupt']){
    const f=routedFixture(),s=batched(f,mode);
    await assert.rejects(copyBatches(f,s));
    assert.equal(hasReceipt(s),false,mode);
    if(mode.startsWith('source-'))assert.equal(s.staged.size,0,mode);
    if(mode.startsWith('verify-'))assert.ok(!s.staged.has(COMPONENTS+'/'+f.c.manifestKey));
  }
});
test('preexisting same-size corruption is never overwritten or accepted',async()=>{
  const f=routedFixture(),s=batched(f),key=COMPONENTS+'/'+f.routing.objects[0].objectKey;
  const conflict=Buffer.alloc(f.routing.objects[0].size,0xff);s.staged.set(key,conflict);
  await assert.rejects(copyBatches(f,s),/bytes changed/);
  assert.equal(s.staged.get(key),conflict);assert.equal(hasReceipt(s),false);
});
test('batching refuses changed local files before the staged transfer and excludes current pointers',async()=>{
  const f=routedFixture(),s=batched(f),root=scratch();
  const base=s.source.upload;
  s.source.upload=async(...args)=>{
    await base(...args);
    if(args[1].startsWith('components/aifs/'))writeFileSync(resolve(root,'gfs',f.routing.objects[0].objectKey),'changed');
  };
  await assert.rejects(copyBatches(f,s,root));assert.deepEqual(s.calls.map(c=>c.op),['source']);assert.equal(hasReceipt(s),false);
  const invalid=routedFixture(),first=invalid.routing.objects[0];
  first.path='current.json';first.objectKey=invalid.oldRoot+first.path;
  invalid.c.inventorySha256=invalid.routing.logicalInventorySha256=hash(JSON.stringify(invalid.routing.objects.map(({path,size,sha256})=>({path,size,sha256}))));
  invalid.seal();
  const off=batched(invalid);await assert.rejects(copyBatches(invalid,off),/current pointers/);
  assert.equal(off.calls.length,0);assert.equal(off.staged.size,0);
});
test('authenticated inputs are split at the file count boundary with complete readback',async()=>{
  const f=routedFixture();
  const values=[];
  f.routing.objects=Array.from({length:257},(_,i)=>{
    const body=Buffer.from(String(i)),path='grid/'+String(i).padStart(4,'0')+'.bin',objectKey=f.oldRoot+path;
    f.store.set('components/'+objectKey,body);
    const row={path,size:body.length,sha256:hash(body)};values.push(row);
    return {...row,objectKey};
  });
  f.c.objectCount=f.c.objectLayout.objectCount=f.routing.objectCount=values.length;
  f.c.inventorySha256=f.routing.logicalInventorySha256=hash(JSON.stringify(values));f.seal();
  const s=batched(f);
  await copyBatches(f,s);
  assert.deepEqual(s.calls.map(c=>[c.op,c.names.length]),[
    ['source',256],['source',1],['write',256],['verify',256],['write',1],['verify',1],['write',2],['verify',2]]);
});
test('the byte limit splits large entries before any transfer and caps damaged downloads', async()=>{
  const f=routedFixture(),values=[];
  f.routing.objects=Array.from({length:17},(_,i)=>{
    const path='grid/'+String(i).padStart(3,'0')+'.bin';
    const row={path,size:2*1024**2,sha256:hash(path)};
    values.push(row);return {...row,objectKey:f.oldRoot+path};
  });
  f.c.objectCount=f.c.objectLayout.objectCount=f.routing.objectCount=values.length;
  f.c.inventorySha256=f.routing.logicalInventorySha256=hash(JSON.stringify(values));f.seal();
  // The adapter deliberately omits the large objects. Inspect the requested
  // first batch instead of constructing 34 MiB of synthetic data.
  const s=batched(f,'source-omit');
  await assert.rejects(copyBatches(f,s));
  assert.equal(s.calls.length,1);assert.equal(s.calls[0].names.length,16);
  assert.equal(s.staged.size,0);
});
