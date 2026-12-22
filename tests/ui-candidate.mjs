import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync as makeTemp, mkdirSync, rmSync, writeFileSync, symlinkSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createCipheriv, createHash, generateKeyPairSync } from 'node:crypto';
import { gate, FREEZE_UNTIL, REPOSITORY, hash, createCandidate, validateCandidate, readTree,
  validateFiles, safePath, seal, unseal, restore, eligibleRun, MAX_GROUND_FILES, readSiteTree, validateSiteFiles } from '../tools/ui-candidate.mjs';
import { packBuild, unpackBuild } from '../tools/ui-build-transfer.mjs';
import { configurationDigest, pipelineDigest, POLICY_FILES, uploadPreparedCandidate } from '../tools/ui-release.mjs';
import { CORE_RELEASE_PROFILE } from '../tools/ui-staging-models.mjs';

// Scratch folders are removed when the tests end, also after a failure.
const tempDirs=[];after(()=>{for(const dir of tempDirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const mkdtempSync=prefix=>{const dir=makeTemp(prefix);tempDirs.push(dir);return dir;};
const key='ab'.repeat(32), sha='c'.repeat(40), workflow='d'.repeat(40), now=Date.parse('2026-09-01T12:00Z');
const uncheckedSeal=candidate=>{
  const magic=Buffer.from('WXUI1\0'),iv=Buffer.alloc(12,7),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);
  cipher.setAAD(magic);const body=Buffer.concat([cipher.update(JSON.stringify(candidate)),cipher.final()]);
  return Buffer.concat([magic,iv,cipher.getAuthTag(),body]);
};
const fileRecord=(path,value)=>{
  const raw=Buffer.from(value);return {path,bytes:raw.length,sha256:hash(raw),base64:raw.toString('base64')};
};
function siteRoot({ ground = false, extra = {} } = {}) {
  const root=mkdtempSync(resolve(tmpdir(),'wx-ui-artifact-test-'));
  const content={'index.html':'<title>WeatherX</title><div id="root"></div>',
    '_worker.js':'export default {fetch: () => new Response("private function implementation")}',
    '_routes.json':'{"version":1,"include":["/api/*"],"exclude":[]}', 'assets/app.js':'public app',...extra};
  const digest=createHash('sha256');
  for(const path of Object.keys(content).sort()){
    const raw=Buffer.from(content[path]);digest.update(path).update('\0').update(String(raw.length)).update('\0').update(raw).update('\0');
    mkdirSync(resolve(root,path,'..'),{recursive:true});writeFileSync(resolve(root,path),raw);
  }
  if (ground) {
    mkdirSync(resolve(root,'basemap-ground/0/0'),{recursive:true});
    writeFileSync(resolve(root,'basemap-ground/0/0/0.jpg'),Buffer.from('reviewed-staging-ground'));
  }
  const receipt={schemaVersion:1,gitSha:sha,workflowRunId:'123',releaseId:`git-${sha.slice(0,12)}-run-123`,
    shellSha256:digest.digest('hex'),indexSha256:hash(content['index.html']),shellFileCount:Object.keys(content).length,
    shellBytes:Object.values(content).reduce((n,v)=>n+Buffer.byteLength(v),0)};
  mkdirSync(resolve(root,'health'));writeFileSync(resolve(root,'health/release.json'),JSON.stringify(receipt));
  return root;
}
const buildContext=()=>({sourceSha:sha,runId:'123',attempt:'1',workflowSha:workflow,pipelineDigest:pipelineDigest()});
function fixture(options) {
  const root=siteRoot(options),c=createCandidate(root,buildContext());
  c.qualification={origin:'https://staging.weatherx.org',artifactDigest:c.artifactDigest,
    qualifiedAt:new Date(now-60000).toISOString(),deploymentId:'12345678-1234-1234-1234-123456789abc',
    fullTests:true,weatherLab:true,builtRuntime:true,probes:3};
  return {root,c};
}
const runFixture=()=>({id:123,repository:{full_name:REPOSITORY},path:'.github/workflows/ui-staging.yml',
  event:'workflow_dispatch',head_branch:'main',status:'completed',conclusion:'success',run_attempt:1,head_sha:workflow});
const artifactsFixture=()=>[{id:456,name:'ui-candidate-123-1',expired:false,expires_at:'2026-10-01T00:00Z'}];
const check=(c,r=runFixture(),a=artifactsFixture())=>eligibleRun(r,a,{runId:'123',sourceSha:sha,digest:c.artifactDigest,pipelineDigest:pipelineDigest(),candidate:c},now);
test('pipeline digest binds the executable staging data preflight policy',()=>{
  assert.ok(POLICY_FILES.includes('tools/ui-staging-preflight.mjs'));
  assert.ok(POLICY_FILES.includes('tools/ui-staging-core-browser.mjs'));
  const copy=mkdtempSync(resolve(tmpdir(),'wx-ui-policy-test-'));
  for(const path of POLICY_FILES){mkdirSync(resolve(copy,path,'..'),{recursive:true});copyFileSync(new URL('../'+path,import.meta.url),resolve(copy,path));}
  const before=pipelineDigest(undefined,copy);writeFileSync(resolve(copy,'tools/ui-staging-preflight.mjs'),'changed policy\n');assert.notEqual(pipelineDigest(undefined,copy),before);
  assert.notEqual(pipelineDigest(CORE_RELEASE_PROFILE),pipelineDigest(),'staging-only core profile identity must be bound');
});
test('disabled, missing or pre-expiry activation fails closed even with all other inputs',()=>{
  const env={GITHUB_REPOSITORY:REPOSITORY,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',
    UI_RELEASES_ENABLED:'true',UI_ISOLATION_APPROVED:'true',UI_DEPLOYMENT_HOLD_UNTIL:FREEZE_UNTIL};
  gate(env,now);
  for(const [k,v] of Object.entries({GITHUB_REPOSITORY:'other/repo',GITHUB_EVENT_NAME:'schedule',GITHUB_REF:'refs/heads/feature',
    UI_RELEASES_ENABLED:'false',UI_ISOLATION_APPROVED:'false',UI_DEPLOYMENT_HOLD_UNTIL:''}))assert.throws(()=>gate({...env,[k]:v},now));
  assert.throws(()=>gate(env,Date.parse(FREEZE_UNTIL)-1));
  assert.throws(()=>gate({...env,UI_DEPLOYMENT_HOLD_UNTIL:'2026-01-01T00:00Z'},Date.parse(FREEZE_UNTIL)-1));
  assert.throws(()=>gate({...env,UI_DEPLOYMENT_HOLD_UNTIL:'2026-10-01T00:00Z'},now));
});
test('ciphertext round-trip restores exact tested bytes, not rebuilt source',()=>{
  const {root,c}=fixture(), blob=seal(c,key), decoded=unseal(blob,key);
  assert.deepEqual(decoded,c); assert.ok(!blob.includes(Buffer.from('private function implementation')));
  const dest=resolve(mkdtempSync(resolve(tmpdir(),'wx-ui-restore-test-')),'dist');restore(decoded,dest);
  assert.deepEqual(readTree(dest),readTree(root));assert.throws(()=>restore(decoded,dest));check(decoded);
});
test('ground files remain artifact-authenticated but outside the shell timing receipt',()=>{
  const {c}=fixture({ground:true});
  assert.ok(c.files.some(file=>file.path==='basemap-ground/0/0/0.jpg'));
  assert.doesNotThrow(()=>validateCandidate(c));
  const changed=structuredClone(c),tile=changed.files.find(file=>file.path==='basemap-ground/0/0/0.jpg');
  tile.base64=Buffer.from('changed-ground').toString('base64');tile.bytes=14;tile.sha256=hash(Buffer.from('changed-ground'));
  assert.throws(()=>validateCandidate(changed),'ground bytes remain bound by artifactDigest');
});
test('the canonical retained ground pyramid has a dedicated bounded file budget',()=>{
  const required=['index.html','_worker.js','_routes.json','health/release.json'].map(path=>fileRecord(path,''));
  const ground=[];
  for(let z=0;z<=5;z++)for(let x=0;x<2**z;x++)for(let y=0;y<2**z;y++)
    ground.push(fileRecord(`basemap-ground/${z}/${x}/${y}.jpg`,''));
  assert.equal(ground.length,MAX_GROUND_FILES);
  assert.doesNotThrow(()=>validateFiles([...required,...ground]));
  assert.throws(()=>validateFiles([...required,...ground,ground[0]]),/retained ground file limit/);
});
test('encryption is randomized and authenticates contents, header, IV and key',()=>{
  const {c}=fixture(), blob=seal(c,key);assert.ok(!blob.equals(seal(c,key)));
  assert.throws(()=>unseal(blob,'cd'.repeat(32)));assert.throws(()=>seal(c,'bad'));
  for(const index of [0,6,18,34,blob.length-1]){const corrupt=Buffer.from(blob);corrupt[index]^=1;assert.throws(()=>unseal(corrupt,key));}
  assert.throws(()=>unseal(blob.subarray(0,20),key));delete c.qualification;assert.throws(()=>seal(c,key));
});
test('path policy excludes traversal, source, data, secrets and source maps',()=>{
  for(const path of ['/etc/passwd','../x','a/../x','a//x','a\\x','a\0x','.env','a/.env.production',
    'data/a.png','data-atmos/a.json','point-series/x','node_modules/x','functions/x.js','src/a.ts','key.pem','assets/a.js.map',
    'assets/.git/config','assets/.GIT/config','assets/functions/handler.js','assets/FUNCTIONS/handler.js',
    'assets/debug.MAP','assets/view.TS','assets/key.PEM','assets/key.KEY','assets/debug.map.br','assets/source.TS.gz',
    'assets/source.jsx','assets/source.mts','assets/source.cts','assets/source.mjs','assets/source.cjs','assets/source.vue',
    'assets/source.svelte','assets/tool.py','assets/tool.pyc','assets/tool.rb','assets/tool.php','assets/tool.go',
    'assets/tool.rs','assets/tool.java','assets/tool.kt','assets/tool.swift','assets/tool.sh','assets/tool.bash',
    'assets/tool.zsh','assets/query.sql','assets/key.p12','assets/key.pfx','assets/key.crt','assets/debug.log',
    'assets/copy.bak','assets/copy.orig','assets/copy.swp','assets/source.tar','assets/source.tgz','assets/source.zip',
    'assets/.npmrc','assets/.netrc','assets/.pypirc','assets/.gitconfig','.well-known/assetlinks.json',
    'src/generated/app.js','docs/private-architecture.json','ops/release.json','platform/worker.js','tools/helper.js',
    'tests/fixture.json','.github/workflows/release.yml','README.md','package.json','package-lock.json','wrangler.toml',
    'config.yaml','Dockerfile','Makefile','requirements.txt','assets/source.cpp','assets/source.ts.gz.br',
    'assets/config.ENV.production','package.json.gz.br','Dockerfile.gz'])
    assert.throws(()=>safePath(path),path);
  for(const path of ['_worker.js','_routes.json','assets/app-1.js','assets/compiled_worker.js','health/release.json',
    'assets/compiled_worker.js.br','assets/app.css.gz',`__wx_encoded/${'a'.repeat(64)}.br`])assert.equal(safePath(path),path);
});
const CONTACT='.well-known/security.txt',CONTACT_TEXT='Contact: https://weatherx.org/security\nExpires: 2027-01-01T00:00:00.000Z\n';
// Every other dot path, and every other spelling of that one. Case variants are their own names even where the
// disk folds case, because a fresh tree holds only the one spelling written into it.
const HIDDEN=['.well-known','.well-known/other','.well-known/security.txt.bak','.well-known/security.txt.br','.well-known/security.txt/x',
  '.well-known/.security.txt','.well-known/Security.txt','.well-known/SECURITY.TXT','.Well-Known/security.txt','.WELL-KNOWN/security.txt',
  '.well-known/x/security.txt','.well-known/assetlinks.json','x/.well-known/security.txt','assets/.well-known/security.txt',
  '.security.txt','.env','.env.production','.git/x','.git/config','.github/x','.npmrc','assets/.hidden','.hidden/security.txt'];
test('a main-site candidate carries the public security contact from build to upload',async()=>{
  const keys=generateKeyPairSync('rsa',{modulusLength:3072,
    publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  const root=siteRoot({extra:{[CONTACT]:CONTACT_TEXT}});
  // Build and the build job's encrypted transfer.
  const built=createCandidate(root,buildContext());
  assert.deepEqual(built.files.filter(f=>f.path.startsWith('.')),[fileRecord(CONTACT,CONTACT_TEXT)]);
  const moved=unpackBuild(packBuild(built,keys.publicKey),keys.privateKey);
  assert.deepEqual(moved,built);
  // Restore for the staging upload, and that upload's own byte check. The snapshot comes right after it.
  const runnerTemp=mkdtempSync(resolve(tmpdir(),'wx-ui-contact-')),dist=resolve(runnerTemp,'ui-stage-dist');
  restore(moved,dist);
  assert.equal(readFileSync(resolve(dist,CONTACT),'utf8'),CONTACT_TEXT);
  assert.equal(validateSiteFiles(readSiteTree(dist)).digest,built.artifactDigest);
  // Seal, promotion's unseal and restore.
  const qualified={...moved,qualification:fixture().c.qualification};
  const promoted=unseal(seal({...qualified,qualification:{...qualified.qualification,artifactDigest:built.artifactDigest}},key),key);
  check(promoted);
  const promoteDist=resolve(runnerTemp,'ui-promote-dist');restore(promoted,promoteDist);
  assert.deepEqual(readSiteTree(promoteDist),readSiteTree(root));
  // The deploy step's own check of the bytes it is about to upload, up to the point where it would start the deploy.
  const previous=process.env.RUNNER_TEMP;process.env.RUNNER_TEMP=runnerTemp;
  try{
    const upload=stage=>uploadPreparedCandidate(stage,promoted,{snapshot:()=>assert.fail('unused'),
      verificationCommand:{[Symbol.iterator](){throw new Error('reached the deploy command');}}});
    for(const stage of ['staging','production'])await assert.rejects(upload(stage),/^Error: reached the deploy command$/,stage);
    writeFileSync(resolve(promoteDist,CONTACT),'Contact: https://evil.example/\n');
    await assert.rejects(upload('production'),/deploy bytes differ from candidate/);
    writeFileSync(resolve(dist,'.well-known/other'),'hidden');
    await assert.rejects(upload('staging'),/hidden artifact path prohibited/);
  }finally{if(previous===undefined)delete process.env.RUNNER_TEMP;else process.env.RUNNER_TEMP=previous;}
  // The strict defaults are unchanged for every other reader.
  assert.throws(()=>readTree(root),/hidden artifact path prohibited/);
  assert.throws(()=>validateFiles(built.files),/hidden artifact path prohibited/);
  assert.throws(()=>safePath(CONTACT),/hidden artifact path prohibited/);
});
test('a main-site candidate refuses every other hidden path, on disk and in a decoded candidate',()=>{
  const {c}=fixture({extra:{[CONTACT]:CONTACT_TEXT}});
  for(const path of HIDDEN){
    const disk=siteRoot({extra:{[path]:'hidden'}});
    assert.throws(()=>createCandidate(disk,buildContext()),/hidden artifact path prohibited/,`build accepted ${path}`);
    assert.throws(()=>readSiteTree(disk),/hidden artifact path prohibited/,`readSiteTree accepted ${path}`);
    // A packed candidate whose own digest covers the hidden file, so only the path rule can refuse it.
    const packed=structuredClone(c);packed.files.push(fileRecord(path,'hidden'));
    packed.files.sort((a,b)=>a.path<b.path?-1:1);
    packed.artifactDigest=hash(JSON.stringify(packed.files.map(({path,bytes,sha256})=>({path,bytes,sha256}))));
    packed.qualification.artifactDigest=packed.artifactDigest;
    assert.throws(()=>validateSiteFiles(packed.files),/hidden artifact path prohibited/,`validateSiteFiles accepted ${path}`);
    assert.throws(()=>validateCandidate(packed),/hidden artifact path prohibited/,`validateCandidate accepted ${path}`);
    assert.throws(()=>unseal(uncheckedSeal(packed),key),/hidden artifact path prohibited/,`unseal accepted ${path}`);
    assert.throws(()=>restore(packed,resolve(mkdtempSync(resolve(tmpdir(),'wx-ui-hidden-')),'dist')),/hidden artifact path prohibited/,`restore accepted ${path}`);
  }
  // A link is refused even under the admitted name.
  const linked=siteRoot();mkdirSync(resolve(linked,'.well-known'));symlinkSync(resolve(linked,'index.html'),resolve(linked,CONTACT));
  assert.throws(()=>createCandidate(linked,buildContext()),/symlink prohibited/);
});
test('disk collection and encrypted-candidate verification reject source-map references and credential signatures',()=>{
  const rejected=[
    ['assets/injected.js','console.log("built");\n//# sourceMappingURL=injected.js.map',/reference source maps/],
    ['assets/app.css','body{}\n/*# sourceMappingURL=app.css.map */',/reference source maps/],
    ['assets/config.json',`{"token":"sk_live_${'a'.repeat(24)}"}`,/stripe-live-secret signature/],
  ];
  for(const [path,value,message] of rejected){
    const disk=fixture();mkdirSync(resolve(disk.root,path,'..'),{recursive:true});writeFileSync(resolve(disk.root,path),value);
    assert.throws(()=>readTree(disk.root),message,`readTree accepted ${path}`);
    const packed=fixture().c;packed.files.push(fileRecord(path,value));
    assert.throws(()=>unseal(uncheckedSeal(packed),key),message,`unseal accepted ${path}`);
  }
});
test('disk inventory rejects symlinks and untracked data',()=>{
  const {root}=fixture();symlinkSync(resolve(root,'index.html'),resolve(root,'alias.html'));assert.throws(()=>readTree(root));
  const other=fixture();mkdirSync(resolve(other.root,'data'));assert.throws(()=>readTree(other.root));
});
test('inventory rejects hash, byte, encoding, duplicate, missing and file/directory collisions',()=>{
  const {c}=fixture();
  const mutations=[f=>f[0].sha256='0'.repeat(64),f=>f[0].bytes++,f=>f[0].base64+='!',
    f=>f.push(f[0]),f=>f.splice(f.findIndex(x=>x.path==='_worker.js'),1),
    f=>f.push({path:'assets',base64:'',bytes:0,sha256:hash('')})];
  for(const mutate of mutations){const files=structuredClone(c.files);mutate(files);assert.throws(()=>validateFiles(files));}
});
test('receipt, profile, exact source and policy are mandatory',()=>{
  const {c}=fixture();
  for(const mutate of [x=>x.sourceSha='e'.repeat(40),x=>x.runId='124',x=>x.controlSha='a'.repeat(40),
    x=>x.profile.account=true,x=>x.profile.expandedModels=true,x=>x.artifactDigest='0'.repeat(64),
    x=>x.pipelineDigest='invalid',x=>x.attempt='$(echo hi)']){
    const bad=structuredClone(c);mutate(bad);assert.throws(()=>validateCandidate(bad));
  }
  const bad=structuredClone(c), f=bad.files.find(f=>f.path==='health/release.json');
  const receipt=JSON.parse(Buffer.from(f.base64,'base64'));receipt.shellSha256='0'.repeat(64);
  const raw=Buffer.from(JSON.stringify(receipt));Object.assign(f,{base64:raw.toString('base64'),bytes:raw.length,sha256:hash(raw)});
  bad.artifactDigest=validateFiles(bad.files).digest;assert.throws(()=>validateCandidate(bad));
});
for(const [field,value] of Object.entries({event:'push',path:'.github/workflows/bake.yml',head_branch:'evil',status:'in_progress',
  conclusion:'failure',run_attempt:2,head_sha:'f'.repeat(40),id:999,repository:{full_name:'attacker/repo'}})){
  test(`promotion rejects wrong run ${field}`,()=>{const {c}=fixture();assert.throws(()=>check(c,{...runFixture(),[field]:value}));});
}
test('missing, duplicate, expired and wrong-attempt artifacts cannot be promoted',()=>{
  const {c}=fixture(), a=artifactsFixture();
  for(const artifacts of [[],[...a,...a],[{...a[0],expired:true}],[{...a[0],expires_at:'2026-01-01T00:00Z'}],[{...a[0],name:'ui-candidate-123-2'}]])
    assert.throws(()=>check(c,runFixture(),artifacts));
});
test('staging gate evidence, freshness and exact artifact binding required',()=>{
  const {c}=fixture();
  for(const [field,value] of Object.entries({origin:'https://evil.example',artifactDigest:'0'.repeat(64),fullTests:false,weatherLab:false,
    builtRuntime:false,probes:1,deploymentId:'unknown',qualifiedAt:'2025-01-01T00:00Z'})){
    const bad=structuredClone(c);bad.qualification[field]=value;assert.throws(()=>check(bad),field);
  }
  const bad=structuredClone(c);bad.pipelineDigest='0'.repeat(64);assert.throws(()=>check(bad));
});
test('Pages config hash ignores deployment pointer but binds settings, domains and source',()=>{
  const p={name:'staging',production_branch:'main',source:null,domains:['staging.weatherx.org'],deployment_configs:{production:{env_vars:{X:{value:'secret'}}}}};
  const original=configurationDigest(p);
  assert.equal(configurationDigest({...p,canonical_deployment:{id:'new'}}),original);
  assert.equal(configurationDigest({...p,domains:[...p.domains]}),original);
  for(const delta of [{source:{type:'github'}},{domains:['weatherx.org']},{deployment_configs:{production:{}}}])
    assert.notEqual(configurationDigest({...p,...delta}),original);
});
