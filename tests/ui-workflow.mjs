import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, accessSync, symlinkSync, constants } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { CONTROL_SHA, STAGING_CONTROL_SHA } from '../tools/ui-candidate.mjs';
const root=new URL('../',import.meta.url);
const COMBINED_ATMOS_SHA='f0b7ae32fffc40ff3712f5a7ec0c9d95d075f8a3';
const BETA_ATMOS_SHA='b9db38dd22eed1da56c6c4dd4140480da7e89153';
const read=p=>readFileSync(new URL(p,root),'utf8');
const staging=read('.github/workflows/ui-staging.yml'), prod=read('.github/workflows/ui-release.yml'), source=read('tools/ui-release.mjs'), candidate=read('tools/ui-candidate.mjs');
test('compressed profile is an explicit staging request using the unchanged input and default',()=>{
  assert.match(staging,/model_selection_sha256:\n\s+description:.*release-roster-core-br11-v1/);
  assert.match(staging,/model_selection_sha256:[\s\S]*?default: default\n/);
  assert.match(staging,/APPROVED_STATIC_COMPRESSION: \$\{\{ vars\.UI_STAGING_STATIC_COMPRESSION_APPROVED \}\}/);
  assert.match(staging,/resolveSelectionRequest\(requested,process\.env\.APPROVED_SELECTION,process\.env\.APPROVED_CORE_PROFILE,process\.env\.APPROVED_STATIC_COMPRESSION,process\.env\.APPROVED_ACCOUNT_PROFILE,undefined,process\.env\.APPROVED_PRODUCTION_ACCOUNT_PROFILE,\{approvedPublicLocaleBeta:process\.env\.APPROVED_PUBLIC_LOCALE_BETA,approvedPublicCombined:process\.env\.APPROVED_PUBLIC_COMBINED,approvedPublicCombinedLearned:process\.env\.APPROVED_PUBLIC_COMBINED_LEARNED\}\)/);
  assert.doesNotMatch(prod,/UI_STAGING_STATIC_COMPRESSION_APPROVED|release-roster-core-br11-v1|static-br11-v1/);
});
test('staging private checkouts use the current Atmos repository owner',()=>{
  assert.equal((staging.match(/repository: weatherx-hq\/atmos/g)||[]).length,4);
  assert.doesNotMatch(staging,/repository: Andrewegao\/atmos/);
});
const {installPagesWorker,installPagesRoutes,LAB_PAGES_ROUTES,platformVerificationEnvironment}=await import('../tools/ui-release.mjs');
test('staging rejects stale public point data before expensive build work while production remains isolated',()=>{
  const preflight='node cycle/tools/ui-staging-preflight.mjs';
  assert.match(staging,new RegExp(preflight.replaceAll('.','\\.')));
  assert.ok(staging.indexOf(preflight)<staging.indexOf('checkout exact candidate Atmos source'));
  assert.ok(staging.indexOf(preflight)<staging.indexOf('install locked dependencies and browsers'));
  assert.doesNotMatch(prod,/ui-staging-preflight|UI_STAGING_MODEL_SELECTION_APPROVED_SHA256/);
  assert.match(prod,/MODEL_SELECTION_SHA256: \$\{\{ github\.event_name == 'workflow_run' && needs\.resolve\.outputs\.release_profile \|\| inputs\.release_profile \}\}/);
});
test('staging workflow leaves release-mode activation to the exact-profile controller',()=>{
  const build=staging.slice(staging.indexOf('\n  build:\n'),staging.indexOf('\n  app-tests:\n'));
  assert.match(build,/VITE_MODEL_EXPANSION_QUALIFICATION: '0'/);assert.match(build,/VITE_STAGING_MODEL_ADMISSION: '0'/);
  assert.match(build,/VITE_STAGING_MODEL_SELECTION_SHA256: ''/);assert.doesNotMatch(build,/ATMOS_STAGING_EXPERIMENT_RELEASE:\s*'1'/);
  assert.match(source,/publicBuildEnvironment\(profile,selection/);
  assert.match(source,/merge-base','--is-ancestor',requiredSourceGuard\(profile\),'HEAD'/);
  assert.doesNotMatch(prod,/ATMOS_STAGING_EXPERIMENT_RELEASE|ATMOS_STAGING_RELEASE_ROSTER|VITE_STAGING_MODEL_ADMISSION|UI_STAGING_CORE_PROFILE_APPROVED/);
  const stagedController="ref: ${{ (needs.profile.outputs.model_selection_sha256 == 'public-combined-learned-v1' || needs.profile.outputs.model_selection_sha256 == 'staging-member-display-v1' || needs.profile.outputs.model_selection_sha256 == 'production-account-ru-kk-wind100-onboarding-v2') && '" + COMBINED_ATMOS_SHA + "' || needs.profile.outputs.model_selection_sha256 == 'production-account-ru-kk-beta-v1' && '" + BETA_ATMOS_SHA + "' || needs.profile.outputs.model_selection_sha256 == 'production-account-billing-v1' && '6fcec22638f6696be71daa2f2e974ebc4b24318e' || needs.profile.outputs.model_selection_sha256 == 'none' && '"
    + CONTROL_SHA + "' || '" + STAGING_CONTROL_SHA + "' }}";
  assert.equal(staging.split(stagedController).length-1,2);
  assert.match(STAGING_CONTROL_SHA,/^[a-f0-9]{40}$/);
  assert.equal((staging.match(/ref: \$\{\{ \(needs\.profile\.outputs\.model_selection_sha256/g)||[]).length,2);
  assert.match(candidate,/export const CONTROL_SHA = '25c402db5149daa018e349a34a4beeba1f2dca45'/);
  assert.equal(STAGING_CONTROL_SHA,'4dafd26387d5917604deb7379a8d45a994fc5b67');
  assert.ok(prod.includes("ref: ${{ (env.MODEL_SELECTION_SHA256 == 'public-combined-learned-v1' || env.MODEL_SELECTION_SHA256 == 'production-account-ru-kk-wind100-onboarding-v2') && '" + COMBINED_ATMOS_SHA + "' || env.MODEL_SELECTION_SHA256 == 'production-account-ru-kk-beta-v1' && '" + BETA_ATMOS_SHA + "' || env.MODEL_SELECTION_SHA256 == 'production-account-billing-v1'"));
  assert.doesNotMatch(prod,/ref: \$\{\{ inputs\./);
  assert.match(prod,/repository: weatherx-hq\/atmos/);
  assert.doesNotMatch(prod,/ref: a58eff158b56ef2ba25189d2b859315b00893a14/);
  assert.doesNotMatch(prod,/STAGING_CONTROL_SHA|stagingOnly/);
});
test('actual pinned receipt profile is checked before expensive staging build work',()=>{
  const build=staging.slice(staging.indexOf('\n  build:\n'),staging.indexOf('\n  app-tests:\n'));
  const preflight='node cycle/tools/ui-release-profile-preflight.mjs';
  assert.equal((build.match(new RegExp(preflight.replaceAll('.','\\.'),'g'))||[]).length,1);
  const preflightStep=build.slice(build.indexOf('- name: check pinned receipt profile compatibility before build work'),
    build.indexOf('- name: preflight public staging data before expensive build or deployment'));
  assert.match(preflightStep,/if: \$\{\{ needs\.profile\.outputs\.model_selection_sha256 != 'none' \}\}/,
    'baseline must retain its pre-verification production controller path');
  assert.match(preflightStep,/run: node cycle\/tools\/ui-release-profile-preflight\.mjs/);
  for(const prerequisite of ['checkout reviewed release controller','uses: actions/setup-node@','enforce manually enabled isolated build']){
    assert.ok(build.indexOf(prerequisite)>=0,`missing ${prerequisite}`);
    assert.ok(build.indexOf(preflight)>build.indexOf(prerequisite),`profile preflight must follow ${prerequisite}`);
  }
  for(const expensive of ['preflight public staging data before expensive build or deployment',
    'checkout exact candidate Atmos source','install locked dependencies and browsers','Weather Lab release gate']){
    assert.ok(build.indexOf(expensive)>=0,`missing ${expensive}`);
    assert.ok(build.indexOf(preflight)<build.indexOf(expensive),`profile preflight must precede ${expensive}`);
  }
  for(const suffix of ['ENABLED','CATALOG_ID','RUN_ID','SELECTION_SHA256','DYNAMIC'])
    assert.match(build,new RegExp(`STAGING_WIND100_UI_${suffix}: \\$\\{\\{ needs\\.profile\\.outputs\\.wind100_${suffix.toLowerCase()} \\}\\}`));
});
test('staging Wind100 pin comes only from protected profile outputs and production has no flags',()=>{
  const profile=staging.slice(staging.indexOf('\n  profile:\n'),staging.indexOf('\n  build:\n'));
  const build=staging.slice(staging.indexOf('\n  build:\n'),staging.indexOf('\n  app-tests:\n'));
  const qualify=staging.slice(staging.indexOf('\n  qualify:\n'));
  for(const suffix of ['ENABLED','CATALOG_ID','RUN_ID','SELECTION_SHA256']){
    assert.match(profile,new RegExp(`STAGING_WIND100_UI_${suffix}: \\\$\\{\\{ vars\\.STAGING_WIND100_UI_${suffix} \\}\\}`));
    assert.match(build,new RegExp(`STAGING_WIND100_UI_${suffix}: \\\$\\{\\{ needs\\.profile\\.outputs\\.wind100_${suffix.toLowerCase()} \\}\\}`));
    assert.match(qualify,new RegExp(`STAGING_WIND100_UI_${suffix}: \\\$\\{\\{ needs\\.profile\\.outputs\\.wind100_${suffix.toLowerCase()} \\}\\}`));
  }
  assert.match(profile,/\['production-account-billing-v1', 'production-account-ru-kk-beta-v1', 'production-account-ru-kk-wind100-onboarding-v2', 'public-combined-learned-v1', 'staging-member-display-v1'\]\.includes\(selection\)[\s\S]*?STAGING_WIND100_UI_ENABLED: ''[\s\S]*?resolveWind100BuildPin\(profileFor\(selection\), windEnvironment\)/,
    'the production-account profile must clear ambient staging-only Wind100 approvals');
  assert.match(source,/validateWind100BuildReceipt\(c\.profile,JSON\.parse\(bytes\),process\.env\)/,
    'the deployed live release receipt must be compared with the current protected tuple');
  assert.match(source,/if\(wind100\)Object\.assign\(c\.qualification,\{wind100\}\)/);
  assert.match(source,/assert\.deepEqual\(c\.qualification\?\.wind100,wind100\?\?undefined/);
  assert.doesNotMatch(prod,/STAGING_WIND100_UI_|VITE_STAGING_WIND100/);
});
test('guard upload adapter preserves args and disables rebundling without invoking a real CLI',t=>{
  const temp=mkdtempSync(resolve(tmpdir(),'wx-ui-adapter-test-'));t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const bin=resolve(temp,'fake-cli');writeFileSync(bin,'#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n',{mode:0o700});
  const script=new URL('../tools/ui-npx.sh',import.meta.url).pathname;
  const args=['wrangler','pages','deploy','/isolated/dist','--project-name','weatherx-platform-staging','--branch','main','--commit-dirty=true'];
  const result=execFileSync('bash',[script,...args],{env:{...process.env,UI_WRANGLER_BIN:bin},encoding:'utf8'});
  assert.deepEqual(JSON.parse(result),[...args.slice(1),'--no-bundle','--upload-source-maps=false']);
  assert.notEqual(spawnSync('bash',[script,'wrangler','deploy'],{env:{...process.env,UI_WRANGLER_BIN:bin}}).status,0);
});
test('Pages Functions build installs executable JavaScript and rejects upload envelopes or extra modules',t=>{
  const temp=mkdtempSync(resolve(tmpdir(),'wx-ui-worker-build-'));t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const workerOut=resolve(temp,'worker'),dist=resolve(temp,'dist');mkdirSync(workerOut);mkdirSync(dist);
  writeFileSync(resolve(workerOut,'index.js'),'export default { fetch(){ return new Response("ok") } };\n');
  installPagesWorker(workerOut,dist);
  assert.match(readFileSync(resolve(dist,'_worker.js'),'utf8'),/export default/);

  const multipart=resolve(temp,'multipart'),multipartDist=resolve(temp,'multipart-dist');mkdirSync(multipart);mkdirSync(multipartDist);
  writeFileSync(resolve(multipart,'index.js'),'------formdata\r\nContent-Disposition: form-data; name="metadata"\r\n');
  assert.throws(()=>installPagesWorker(multipart,multipartDist),/multipart upload bundle/);

  const modules=resolve(temp,'modules'),modulesDist=resolve(temp,'modules-dist');mkdirSync(modules);mkdirSync(modulesDist);
  writeFileSync(resolve(modules,'index.js'),'export default {};\n');writeFileSync(resolve(modules,'extra.js'),'export {};\n');
  assert.throws(()=>installPagesWorker(modules,modulesDist),/unexpected modules/);
});
test('Pages Functions compilation uses module output, never deprecated multipart outfile',()=>{
  assert.match(source,/pages','functions','build'[\s\S]*?'--outdir',workerOut/);
  assert.doesNotMatch(source,/pages','functions','build'[\s\S]{0,300}?'--outfile'/);
  assert.match(source,/installPagesWorker\(workerOut,dist\)/);
});
test('the candidate carries the reviewed Lab Pages routes, never the list Wrangler generates',()=>{
  const temp=mkdtempSync(resolve(tmpdir(),'wx-ui-routes-'));
  const prepare=(name,bytes)=>{const app=resolve(temp,name,'app'),dist=resolve(temp,name,'dist');mkdirSync(app,{recursive:true});mkdirSync(dist);
    if(bytes!==undefined)writeFileSync(resolve(app,'pages-routes.lab.json'),bytes);return {app,dist};};
  const reviewed='{\n  "version": 1,\n  "include": ["/api/*", "/cdn/*"],\n  "exclude": ["/data/*", "/data-atmos/*"]\n}\n';
  try{
    const good=prepare('good',reviewed);installPagesRoutes(good.app,good.dist);
    assert.equal(readFileSync(resolve(good.dist,'_routes.json'),'utf8'),reviewed);
    assert.throws(()=>installPagesRoutes(good.app,good.dist),/EEXIST/,'an existing route list is never overwritten');
    assert.deepEqual(JSON.parse(reviewed),LAB_PAGES_ROUTES);
    assert.ok(Object.isFrozen(LAB_PAGES_ROUTES)&&Object.isFrozen(LAB_PAGES_ROUTES.include)&&Object.isFrozen(LAB_PAGES_ROUTES.exclude));
    // What Wrangler generates for a root middleware, and other lists nobody reviewed.
    for(const [name,routes] of Object.entries({wildcard:{version:1,description:'Generated by wrangler',include:['/*'],exclude:[]},
      wider:{...LAB_PAGES_ROUTES,include:['/*']},assets:{...LAB_PAGES_ROUTES,include:['/api/*','/assets/*','/cdn/*']},
      narrower:{...LAB_PAGES_ROUTES,include:['/api/*']},unexcluded:{...LAB_PAGES_ROUTES,exclude:[]},extra:{...LAB_PAGES_ROUTES,description:'x'}})){
      const bad=prepare(name,JSON.stringify(routes));
      assert.throws(()=>installPagesRoutes(bad.app,bad.dist),/differ from the reviewed routes/,name);
      assert.equal(existsSync(resolve(bad.dist,'_routes.json')),false,name);
    }
    const missing=prepare('missing');assert.throws(()=>installPagesRoutes(missing.app,missing.dist),/ENOENT/);
    const big=prepare('big',reviewed+' '.repeat(4096));assert.throws(()=>installPagesRoutes(big.app,big.dist),/one small regular file/);
    const linked=prepare('linked');symlinkSync(resolve(good.app,'pages-routes.lab.json'),resolve(linked.app,'pages-routes.lab.json'));
    assert.throws(()=>installPagesRoutes(linked.app,linked.dist),/one small regular file/);
  }finally{rmSync(temp,{recursive:true,force:true});}
  // The build sends Wrangler's own list outside the artifact and installs the reviewed one.
  const build=source.slice(source.indexOf('async function build() {'),source.indexOf('\nfunction buildGate() {'));
  assert.match(build,/'--output-routes-path',resolve\(process\.env\.RUNNER_TEMP,'ui-pages-generated-routes\.json'\)/);
  assert.equal(build.split('installPagesRoutes(app,dist);').length-1,1);
  assert.ok(build.indexOf('installPagesRoutes(app,dist);')>build.indexOf("'pages','functions','build'"));
  assert.doesNotMatch(build,/resolve\(dist,'_routes\.json'\)/);
});
test('guard is pinned, both candidate verification paths are inside automatic rollback',()=>{
  assert.match(source,/guard-pages-deploy\.sh/);
  assert.match(source,/ui-verify\.sh/);
  assert.match(source,/RELEASE_GUARD_VERIFY_REQUIRED_SUCCESSES:'3'/);
  assert.match(source,/RELEASE_GUARD_VERIFY_SLEEP_SECONDS:'15'/);
  assert.match(source,/const phase=process\.env\.RELEASE_GUARD_PHASE==='rollback'\?'rollback':'candidate'/);
  assert.match(source,/standaloneWeatherFeedVerificationRequired\(stage, 'preflight'\)/);
  assert.match(source,/verifyWeatherFeeds\(stage,c\.profile\)/);
  assert.match(source,/ui-weather-feed-baseline\.mjs/);
  assert.doesNotMatch(source,/if \(standaloneWeatherFeedVerificationRequired\(stage, phase\)\)/);
  assert.match(source,/weather-lab-only-runtime\.mjs/);assert.match(source,/layer-switch-tint\.mjs/);
  assert.match(source,/guardTransactionArguments\(c\.profile,previousDeploymentId,guardSuccessPath\)/);
  assert.match(source,/if\(!publicCombinedProfile\(profile\)\)[\s\S]*?return \[\]/);
  assert.match(source,/return \['--expected-previous-id',previousDeploymentId,'--success-receipt',successReceiptPath\]/);
  assert.match(source,/p\.canonical_deployment\.id,guardSuccess\.candidateDeploymentId/);
  assert.match(source,/if\(publicCombinedProfile\(c\.profile\)\)runPublicReleaseJourneys/);
  assert.equal((source.match(/controlRoot:CONTROL/g)||[]).length,7);
  assert.match(source,/runReleaseLayerGuard\(\{stage,controlRoot:CONTROL/);
  assert.doesNotMatch(source,/PublicJourneyProof\(\{[^}]*sourceRoot|runPublicReleaseJourneys\(\{[^}]*sourceRoot/s);
  assert.match(candidate,/publicJourneyProofSha256/);
  assert.match(source,/cwd:uploadCwd/);assert.doesNotMatch(source,/cwd:dirname\(dist\)/);
  assert.match(staging,/ui-deploy-transactions\/staging\.json/);
  assert.match(staging,/ui-deploy-transactions\/staging-guard-success\.json/);
  assert.match(staging,/ui-public-release-journeys\/staging\.json/);
  assert.match(prod,/ui-deploy-transactions\/production\.json/);
  assert.match(prod,/ui-deploy-transactions\/production-guard-success\.json/);
  assert.match(prod,/ui-public-release-journeys\/production\.json/);
});
test('only a staging candidate receives the bounded degraded-cache convergence window',()=>{
  const base={RELEASE_GUARD_VERIFY_REQUIRED_SUCCESSES:'3',RELEASE_GUARD_VERIFY_SLEEP_SECONDS:'15'};
  const staging=platformVerificationEnvironment('staging','candidate',base);
  assert.notEqual(staging,base);
  assert.deepEqual(staging,{...base,RELEASE_GUARD_VERIFY_ATTEMPTS:'50',EDGE_DATA_PROBE_PATH:'/data-atmos/airports/airports.json'});
  // 600 s ordinary outer refresh + 60 s cache-only recovery + two more 15 s
  // observations for the required three consecutive successes fit before attempt 50.
  assert.ok((Number(staging.RELEASE_GUARD_VERIFY_ATTEMPTS)-1)*Number(staging.RELEASE_GUARD_VERIFY_SLEEP_SECONDS)>=690);
  // Exact staging rollback probes the same shared-read route without the widened attempt window.
  assert.deepEqual(platformVerificationEnvironment('staging','rollback',base),{...base,EDGE_DATA_PROBE_PATH:'/data-atmos/airports/airports.json'});
  // Production keeps the verifier's own attempt policy; only its data probe leaves the tides route,
  // which the places-tides catalog component serves (docs/production-place-renewal.md).
  for(const [stage,phase] of [['production','candidate'],['production','rollback']]){
    assert.deepEqual(platformVerificationEnvironment(stage,phase,base),{...base,EDGE_DATA_PROBE_PATH:'/data-atmos/airports/airports.json'});
    assert.equal(base.RELEASE_GUARD_VERIFY_ATTEMPTS,undefined);
  }
  assert.equal(base.EDGE_DATA_PROBE_PATH,undefined);
  const verify=source.slice(source.indexOf('async function verify(stage)'),source.indexOf('function retain()'));
  assert.match(verify,/stage==='staging'&&phase==='candidate'[\s\S]*?run\('\/usr\/bin\/timeout',[\s\S]*?'--signal=KILL','15m','bash'[\s\S]*?platformVerificationEnvironment\(stage,phase\)[\s\S]*?else run\('bash'/);
  assert.ok(verify.indexOf('verify-platform-production.sh')<verify.indexOf("if (phase !== 'rollback')"));
  assert.doesNotMatch(verify,/catch\s*\(/); // exhaustion still throws into the rollback guard
});
const localGnuTimeout=['/opt/homebrew/bin/gtimeout','/usr/local/bin/gtimeout'].find(path=>
  existsSync(path)&&spawnSync(path,['--version'],{encoding:'utf8'}).stdout?.startsWith('timeout (GNU coreutils)'));
// Linux must exercise the exact deployed binary on the qualification runner.
// Its behavior is the contract; a vendor-specific version banner is not.
const verifierTimeout=process.platform==='linux'?'/usr/bin/timeout':localGnuTimeout;
test('the candidate wallclock propagates failures and kills the whole verifier process group',
  {skip:process.platform!=='linux'&&!verifierTimeout},()=>{
  assert.ok(verifierTimeout,'timeout is required on the Linux release runner');
  accessSync(verifierTimeout,constants.X_OK);
  const ordinary=spawnSync(verifierTimeout,['5s','bash','-c','exit 23'],{stdio:'pipe'});
  assert.equal(ordinary.status,23,'an ordinary verifier failure must remain visible');
  const temp=mkdtempSync(resolve(tmpdir(),'wx-ui-timeout-')),script=resolve(temp,'hold.sh');
  const survived=resolve(temp,'survived');
  try{
    writeFileSync(script,"#!/usr/bin/env bash\nset -euo pipefail\ntrap '' TERM\nout=$1\n( trap '' TERM; sleep 3; printf survived > \"$out\" ) &\nwait $!\n",{mode:0o700});
    const started=Date.now();
    const result=spawnSync(verifierTimeout,['--signal=KILL','0.1s','bash',script,survived],{stdio:'pipe'});
    assert.ok(result.signal==='SIGKILL'||result.status===137,'the deadline must kill the verifier, not merely reject its arguments');
    assert.ok(Date.now()-started<2000,'descendant kept the verifier process group alive');
    assert.equal(existsSync(survived),false);
  }finally{rmSync(temp,{recursive:true,force:true});}
});
test('only successful staging retains encrypted output; production has no build step',()=>{
  const order=['bash ops/weather-lab-ready.sh','ui-release.mjs build\n',
    'ui-release.mjs deploy staging','ui-release.mjs retain','path: ${{ runner.temp }}/ui-sealed/*'];
  for(let i=1;i<order.length;i++)assert.ok(staging.indexOf(order[i])>staging.indexOf(order[i-1]),order[i]);
  assert.doesNotMatch(prod,/ui-release.mjs build|npm run build|deploy-code-only.sh/);
  assert.match(prod,/ui-release.mjs download[\s\S]+ui-release.mjs deploy production/);
  assert.match(source,/if \(stage === 'production'\) \{ await auditRun\(c\); await exactStaging\(c\); \}/);
  assert.match(source,/assert.equal\(validateSiteFiles\(readSiteTree\(dist,c.profile\),c.profile\).digest,c.artifactDigest/);
});
test('secret exposure is step-local and no implicit production key fallback exists',()=>{
  assert.doesNotMatch(staging,/secrets\.UI_PRODUCTION_PAGES_TOKEN/);
  assert.doesNotMatch(prod,/secrets\.UI_STAGING_PAGES_TOKEN/);
  for(const wf of [staging,prod]){
    assert.doesNotMatch(wf,/secrets\.CLOUDFLARE_API_TOKEN/);
    assert.doesNotMatch(wf,/^      (CLOUDFLARE_API_TOKEN|UI_CANDIDATE_KEY):/m);
    assert.match(wf,/persist-credentials: false/);
  }
});
