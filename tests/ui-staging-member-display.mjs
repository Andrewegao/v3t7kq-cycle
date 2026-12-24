import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {ACCOUNT_CORE_PROFILE,ACCOUNT_APPROVAL,CORE_RELEASE_REQUEST,MEMBER_DISPLAY_REQUEST,MEMBER_DISPLAY_PROFILE,
  RELEASE_PROFILES,STAGING_ORIGIN_SECRET,STAGING_SWITCHES,STAGING_SWITCH_VARIABLES,stagingSwitchesOn,memberDisplayProfile,profileFor,validateProfile,resolveSelectionRequest,
  resolveDispatchSelection,requireUiProductionProfile,requireStagingApproval,resolveWind100BuildPin,
  stagingLearnedOrigin} from '../tools/ui-staging-models.mjs';
import {publicBuildEnvironment,receiptVerificationEnvironment,releaseProfileName,releaseGate,autoRouteSummary,
  takeStagingOrigin,redactStagingHosts,runRedacted} from '../tools/ui-release.mjs';
import {controlShaFor,STAGING_CONTROL_SHA} from '../tools/ui-candidate.mjs';
import {PUBLIC_COMBINED_ATMOS_SHA} from '../tools/ui-public-combined.mjs';

// A made-up account label. The real value is only the build step's environment secret.
const ORIGIN='https://weatherx-fusion-learned-staging.example-account.workers.dev';
const OTHERS=['none','release-roster-core-v1','release-roster-core-br11-v1','release-roster-core-account-v1'];
const SECRET={[STAGING_ORIGIN_SECRET]:ORIGIN};
const select=(core=CORE_RELEASE_REQUEST,account=ACCOUNT_APPROVAL)=>
  resolveSelectionRequest(MEMBER_DISPLAY_REQUEST,undefined,core,undefined,account,undefined,undefined,{});
const BAD=['',' ','http://weatherx-fusion-learned-staging.example-account.workers.dev',`${ORIGIN}/`,`${ORIGIN}/x`,`${ORIGIN}?a=1`,
  `${ORIGIN}#a`,`${ORIGIN}:443`,`${ORIGIN}:8443`,'https://user@weatherx-fusion-learned-staging.example-account.workers.dev',
  'https://user:pw@weatherx-fusion-learned-staging.example-account.workers.dev','https://WEATHERX-fusion-learned-staging.example-account.workers.dev',
  'https://weatherx-fusion-learned-live.example-account.workers.dev','https://evil.weatherx-fusion-learned-staging.example-account.workers.dev',
  `${ORIGIN}.evil.com`,'https://fusion-learned.weatherx.org','https://weatherx.org','weatherx-fusion-learned-staging.example-account.workers.dev',
  'not a url',
  // DNS bounds: a label over 63 characters, a name over 253, an empty label, and any punycode (xn--) label
  `https://weatherx-fusion-learned-staging.${'a'.repeat(64)}.workers.dev`,
  `https://weatherx-fusion-learned-staging.${'a'.repeat(63)}.workers.dev`.replace('staging.','staging.'+'b'.repeat(190)+'.'),
  'https://weatherx-fusion-learned-staging..workers.dev','https://weatherx-fusion-learned-staging.xn--80ak6aa92e.workers.dev',
  'https://weatherx-fusion-learned-staging.XN--80ak6aa92e.workers.dev','https://weatherx-fusion-learned-staging.example-account.xn--workers.dev',
  'https://weatherx-fusion-learned-staging.ex\u00e4mple.workers.dev'];

test('the profile is the staging account roster plus one exact marker and two named switches, staging-only',()=>{
  assert.deepEqual(MEMBER_DISPLAY_PROFILE,{...ACCOUNT_CORE_PROFILE,memberDisplay:MEMBER_DISPLAY_REQUEST,
    stagingDisasterPanel:'1',stagingStormPage:'v6'});
  assert.equal(profileFor(MEMBER_DISPLAY_REQUEST),MEMBER_DISPLAY_PROFILE);
  assert.equal(validateProfile(MEMBER_DISPLAY_PROFILE),MEMBER_DISPLAY_PROFILE);
  assert.equal(memberDisplayProfile(MEMBER_DISPLAY_PROFILE),true);
  assert.equal(memberDisplayProfile(ACCOUNT_CORE_PROFILE),false);
  for(const near of [{...MEMBER_DISPLAY_PROFILE,memberDisplay:'other'},{...MEMBER_DISPLAY_PROFILE,stagingOnly:false},
    {...MEMBER_DISPLAY_PROFILE,account:false},{...MEMBER_DISPLAY_PROFILE,extra:true},
    {...MEMBER_DISPLAY_PROFILE,stagingStormPage:'1'},{...MEMBER_DISPLAY_PROFILE,stagingDisasterPanel:'v6'},
    {...ACCOUNT_CORE_PROFILE,stagingStormPage:'v6'},{...ACCOUNT_CORE_PROFILE,stagingDisasterPanel:'1'}])
    assert.throws(()=>validateProfile(near),undefined,JSON.stringify(near));
  assert.equal(MEMBER_DISPLAY_PROFILE.stagingOnly,true);
  // Its qualify harnesses run from the combined profile's reviewed controller (moved with each source pin), not the
  // September staging controller every other staging-only profile keeps.
  assert.equal(controlShaFor(MEMBER_DISPLAY_PROFILE),PUBLIC_COMBINED_ATMOS_SHA);
  assert.notEqual(controlShaFor(MEMBER_DISPLAY_PROFILE),STAGING_CONTROL_SHA);
  assert.equal(controlShaFor(ACCOUNT_CORE_PROFILE),STAGING_CONTROL_SHA);
  assert.equal(select(),MEMBER_DISPLAY_REQUEST);
  assert.throws(()=>select(null),/core profile approval/);
  assert.throws(()=>select(CORE_RELEASE_REQUEST,null),/account profile approval/);
});

test('the build is non-public and alone gets the display and the staging tables; it fails closed without the secret',()=>{
  const env=publicBuildEnvironment(MEMBER_DISPLAY_PROFILE,null,{...SECRET,VITE_MEMBER_DISPLAY:'0'},ORIGIN);
  for(const [key,value] of Object.entries({ATMOS_PUBLIC_RELEASE:'0',ATMOS_STAGING_EXPERIMENT_RELEASE:'1',ATMOS_STAGING_RELEASE_ROSTER:'1',
    ATMOS_STAGING_ACCOUNT_PROFILE:'staging-account-v1',VITE_PLATFORM_ACCOUNT:'1',VITE_PLATFORM_DATA_AUTH:'public',
    VITE_MODEL_EXPANSION_QUALIFICATION:'1',ATMOS_FUSION_LEARNED_STAGING_RELEASE:'1',VITE_FUSION_LEARNED:'1',
    VITE_FUSION_AIFS_MEMBER:'1',VITE_FUSION_LEARNED_ORIGIN:ORIGIN,VITE_MEMBER_DISPLAY:'1',
    VITE_DISASTER_PANEL:'1',VITE_STORM_PAGE:'v6'}))assert.equal(env[key],value,key);
  for(const key of ['ATMOS_FUSION_LEARNED_PRODUCTION_RELEASE','ATMOS_ROAD_PUBLIC_RELEASE',STAGING_ORIGIN_SECRET])
    assert.equal(Object.hasOwn(env,key),false,key);
  for(const missing of [undefined,null,''])
    assert.throws(()=>publicBuildEnvironment(MEMBER_DISPLAY_PROFILE,null,{},missing),
      /^Error: the staging origin secret UI_STAGING_FUSION_LEARNED_ORIGIN is not set$/);
  // The value comes only from the argument build() passes (takeStagingOrigin's one read), never from the environment.
  assert.throws(()=>publicBuildEnvironment(MEMBER_DISPLAY_PROFILE,null,SECRET),/is not set$/);
  // Receipt verification (profile preflight, qualify) never needs or carries the secret, for this or any profile.
  for(const profile of [MEMBER_DISPLAY_PROFILE,...OTHERS.map(profileFor)]){
    const verify=receiptVerificationEnvironment(profile,{...SECRET,VITE_MEMBER_DISPLAY:'1'});
    for(const key of [STAGING_ORIGIN_SECRET,'VITE_MEMBER_DISPLAY','VITE_FUSION_LEARNED_ORIGIN','VITE_DISASTER_PANEL','VITE_STORM_PAGE'])
      assert.equal(Object.hasOwn(verify,key),false,key);
  }
  // Every other profile: a secret, flag, origin or learned switch in the environment never reaches the build.
  const ambient={...SECRET,VITE_MEMBER_DISPLAY:'1',VITE_FUSION_LEARNED:'1',VITE_FUSION_LEARNED_ORIGIN:ORIGIN,
    ATMOS_FUSION_LEARNED_STAGING_RELEASE:'1',VITE_FUSION_AIFS_MEMBER:'1',VITE_DISASTER_PANEL:'1',VITE_STORM_PAGE:'v6'};
  for(const name of OTHERS){
    const built=publicBuildEnvironment(profileFor(name),null,ambient,ORIGIN);
    for(const key of [STAGING_ORIGIN_SECRET,...Object.keys(ambient)])assert.equal(Object.hasOwn(built,key),false,`${name} ${key}`);
  }
});

test('a wrong origin is refused with a fixed message that never carries the value or any part of it',()=>{
  assert.equal(stagingLearnedOrigin(ORIGIN),ORIGIN);
  for(const value of [undefined,null,...BAD]){
    let message=null;
    try{publicBuildEnvironment(MEMBER_DISPLAY_PROFILE,null,{},value);}catch(error){message=String(error.message);}
    assert.ok(message,`refused: ${JSON.stringify(value)}`);
    assert.match(message,/^the staging origin secret UI_STAGING_FUSION_LEARNED_ORIGIN (?:is not set|is not an exact https origin on the staging learned tables Worker host)$/);
    for(const part of [value,'example-account','weatherx-fusion-learned','workers.dev','evil','user','xn--'])
      if(typeof part==='string'&&part.trim()!=='')assert.equal(message.includes(part),false,`${JSON.stringify(value)} leaks ${part}`);
  }
  // The checker's own source: every message is a fixed template naming only the secret's name.
  const source=readFileSync(new URL('../tools/ui-staging-models.mjs',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('export function stagingLearnedOrigin('),source.indexOf('const rawSelectionProfile='));
  assert.deepEqual([...body.matchAll(/\$\{([^}]*)\}/g)].map(m=>m[1]),['STAGING_ORIGIN_SECRET','STAGING_ORIGIN_SECRET']);
  assert.doesNotMatch(body,/console\.|process\.stdout|process\.stderr|\+\s*value|value\s*\+|url\.(?:host|href)\b/);
});

test('it can never be promoted, armed or routed to the live site',()=>{
  assert.equal(RELEASE_PROFILES.includes(MEMBER_DISPLAY_REQUEST),false);
  assert.equal(releaseProfileName(MEMBER_DISPLAY_PROFILE),null);
  assert.throws(()=>requireUiProductionProfile(MEMBER_DISPLAY_PROFILE),/staging experiment cannot enter production/);
  assert.throws(()=>resolveDispatchSelection('default','true',MEMBER_DISPLAY_REQUEST),/refusing to fall back/);
  assert.throws(()=>releaseGate({GITHUB_EVENT_NAME:'workflow_run',GITHUB_JOB:'promote',UI_AUTO_PROMOTE_ENABLED:'true',
    UI_AUTO_PROMOTE_PROFILE:MEMBER_DISPLAY_REQUEST,MODEL_SELECTION_SHA256:MEMBER_DISPLAY_REQUEST}),/not armed/);
  const route={sourceSha:'a'.repeat(40),id:'1',attempt:'1'};
  const summary=Buffer.from(JSON.stringify({sourceSha:route.sourceSha,stagingRunId:'1',attempt:'1',artifactDigest:'b'.repeat(64),
    releaseProfile:releaseProfileName(MEMBER_DISPLAY_PROFILE)}));
  for(const armed of RELEASE_PROFILES)assert.equal(autoRouteSummary(route,summary,armed).promote,false,armed);
  const release=readFileSync(new URL('../.github/workflows/ui-release.yml',import.meta.url),'utf8');
  assert.doesNotMatch(release,/staging-member-display|UI_STAGING_FUSION_LEARNED_ORIGIN/,'the release workflow neither offers it nor sees the secret');
  const staging=readFileSync(new URL('../.github/workflows/ui-staging.yml',import.meta.url),'utf8');
  assert.match(staging,/^on:\n  workflow_dispatch:\n/m,'staging runs only on dispatch');
  assert.doesNotMatch(staging,/^\s+(?:push|pull_request|pull_request_target|workflow_run|schedule):/m);
});

test('the disaster panel and the storm page: each from its own field, droppable alone, and for no other staging profile',()=>{
  assert.deepEqual(Object.keys(STAGING_SWITCHES),['stagingDisasterPanel','stagingStormPage','stagingAreaLinks']);
  assert.deepEqual(STAGING_SWITCH_VARIABLES,['VITE_MEMBER_DISPLAY','VITE_DISASTER_PANEL','VITE_STORM_PAGE','VITE_AREAS']);
  assert.deepEqual(stagingSwitchesOn(MEMBER_DISPLAY_PROFILE),['member display','disaster panel','storm page v6']);
  for(const name of OTHERS)assert.deepEqual(stagingSwitchesOn(profileFor(name)),[],name);
  // Each variable comes from its own field and table row only (validateProfile admits exactly this profile, so dropping a
  // switch is a later commit removing its field and its row together; nothing else names the variable).
  const built=profile=>publicBuildEnvironment(profile,null,{},ORIGIN);
  const all=built(MEMBER_DISPLAY_PROFILE);
  for(const [field,row] of Object.entries(STAGING_SWITCHES)){
    // The area links have their row but no field yet: off, and absent from the build (tests/ui-area-links.mjs).
    if(field==='stagingAreaLinks'){assert.equal(Object.hasOwn(MEMBER_DISPLAY_PROFILE,field),false);assert.equal(Object.hasOwn(all,row.variable),false);continue;}
    assert.equal(MEMBER_DISPLAY_PROFILE[field],row.value,field);assert.equal(all[row.variable],row.value,field);
  }
  const release=readFileSync(new URL('../tools/ui-release.mjs',import.meta.url),'utf8');
  for(const variable of ['VITE_DISASTER_PANEL','VITE_STORM_PAGE','VITE_AREAS'])assert.equal(release.includes(variable),false,`${variable} is named only in the table`);
  // The build is the non-public staging experiment shape that Atmos's guards ask for: public markers off, experiment on.
  assert.equal(all.ATMOS_PUBLIC_RELEASE,'0');assert.equal(all.ATMOS_STAGING_EXPERIMENT_RELEASE,'1');
  assert.equal(Object.hasOwn(built(MEMBER_DISPLAY_PROFILE),'ATMOS_ROAD_PUBLIC_RELEASE'),false);
  assert.equal(Object.hasOwn(publicBuildEnvironment(MEMBER_DISPLAY_PROFILE,null,{ATMOS_ROAD_PUBLIC_RELEASE:'1'},ORIGIN),'ATMOS_ROAD_PUBLIC_RELEASE'),false);
  // Every other profile never gets any switch, even from the ambient environment, except public-combined-learned-v1:
  // it gets the storm page, the disaster panel and the member display from its own rows (PUBLIC_PAGE_SWITCHES), the last
  // two as '1' only, whatever the shell says.
  for(const name of [...OTHERS,...RELEASE_PROFILES]){
    let env=null;try{env=publicBuildEnvironment(profileFor(name),null,{VITE_DISASTER_PANEL:'1',VITE_STORM_PAGE:'v6',VITE_MEMBER_DISPLAY:'1'},ORIGIN);}catch{continue;}
    for(const key of ['VITE_DISASTER_PANEL','VITE_STORM_PAGE','VITE_MEMBER_DISPLAY'])assert.equal(Object.hasOwn(env,key),false,`${name} ${key}`);
  }
  for(const shell of ['1','true','0',undefined]){
    const live=publicBuildEnvironment(profileFor('public-combined-learned-v1'),null,
      {...(shell===undefined?{}:{VITE_MEMBER_DISPLAY:shell,VITE_DISASTER_PANEL:shell}),VITE_STORM_PAGE:'other'},ORIGIN);
    assert.equal(live.VITE_STORM_PAGE,'v6');
    for(const key of ['VITE_DISASTER_PANEL','VITE_MEMBER_DISPLAY'])assert.equal(live[key],'1',`${key} from its row, the shell's ${shell} aside`);
    assert.equal(live.ATMOS_PUBLIC_RELEASE,'1');
  }
  assert.deepEqual(stagingSwitchesOn(profileFor('public-combined-learned-v1')),[],'none of its switches is a test-site switch');
  // The build step prints one line naming what is on.
  assert.match(release,/console\.log\(`test-site switches on: \$\{switchesOn\.length\?switchesOn\.join\(', '\):'none'\}`\);/);
});

test('staging approval and Wind100 follow the staging account profile; Wind100 stays off',()=>{
  const candidate={profile:MEMBER_DISPLAY_PROFILE,files:[]};
  const env={MODEL_SELECTION_SHA256:MEMBER_DISPLAY_REQUEST,UI_STAGING_CORE_PROFILE_APPROVED:CORE_RELEASE_REQUEST,
    UI_STAGING_ACCOUNT_PROFILE_APPROVED:ACCOUNT_APPROVAL};
  assert.equal(requireStagingApproval(candidate,env),null);
  assert.throws(()=>requireStagingApproval(candidate,{...env,UI_STAGING_ACCOUNT_PROFILE_APPROVED:''}),/account profile approval/);
  assert.equal(resolveWind100BuildPin(MEMBER_DISPLAY_PROFILE,{}),null);
  const workflow=readFileSync(new URL('../.github/workflows/ui-staging.yml',import.meta.url),'utf8');
  assert.match(workflow,/'public-combined-learned-v1', 'staging-member-display-v1'\]\.includes\(selection\)/,
    'the protected Wind100 approval is cleared for this profile');
});

test('the label bound is exact (63 characters pass, 64 fail), the 253 name bound is in the rule, and xn-- labels fail',()=>{
  const at=label=>`https://weatherx-fusion-learned-staging.${label}.workers.dev`;
  assert.equal(stagingLearnedOrigin(at('a'.repeat(63))),at('a'.repeat(63)));
  assert.throws(()=>stagingLearnedOrigin(at('a'.repeat(64))),/is not an exact https origin/);
  // weatherx-fusion-learned-staging. (32) + label + .workers.dev (12): the shape has one account label, so its 63-character
  // bound keeps the name at 107; the 253 bound is checked by the name rule itself.
  assert.ok(at('a'.repeat(63)).length-'https://'.length<=253);
  for(const label of ['xn--abc','Xn--abc','xN--abc','xn--'])assert.throws(()=>stagingLearnedOrigin(at(label)),/is not an exact https origin/,label);
  for(const label of ['xn-abc','axn--b','a-xn--b'])assert.equal(stagingLearnedOrigin(at(label)),at(label),label);
  const source=readFileSync(new URL('../tools/ui-staging-models.mjs',import.meta.url),'utf8');
  assert.equal(source.split("url.hostname.length<=253&&labels.every(label=>label.length>=1&&label.length<=63&&!/^xn--/i.test(label))").length-1,1);
});

test('build takes the secret once and deletes it, so no child process of the build step inherits it',()=>{
  const env={[STAGING_ORIGIN_SECRET]:ORIGIN,KEEP:'1'};
  assert.equal(takeStagingOrigin(env),ORIGIN);
  assert.deepEqual(env,{KEEP:'1'});
  assert.equal(takeStagingOrigin(env),undefined,'a second read finds nothing');
  // In a real process: after the take, a child sees no such variable, and the parent's own environment lacks it.
  const script=`import {takeStagingOrigin} from ${JSON.stringify(new URL('../tools/ui-release.mjs',import.meta.url).href)};
import {execFileSync} from 'node:child_process';
const value=takeStagingOrigin();
const child=execFileSync(process.execPath,['-e','process.stdout.write(String(Object.keys(process.env).includes(${JSON.stringify(STAGING_ORIGIN_SECRET)})))'],{encoding:'utf8'});
process.stdout.write(JSON.stringify({taken:value===process.argv.at(-1),parent:Object.hasOwn(process.env,${JSON.stringify(STAGING_ORIGIN_SECRET)}),child}));`;
  const run=spawnSync(process.execPath,['--input-type=module','-',ORIGIN],{input:script,encoding:'utf8',
    env:{PATH:process.env.PATH,[STAGING_ORIGIN_SECRET]:ORIGIN}});
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(JSON.parse(run.stdout),{taken:true,parent:false,child:'false'});
});

test('for this profile the qualify browser harnesses print every workers.dev host redacted, and fail with a fixed message',()=>{
  const lines=['Error: Failed to fetch https://weatherx-fusion-learned-staging.example-account.workers.dev/tables/x.json',
    'at https://WEATHERX-FUSION-LEARNED-STAGING.Example-Account.WORKERS.DEV:443/a','host=weatherx-fusion-learned-staging%2Eexample-account%2Eworkers%2Edev',
    'other.example-account.workers.dev and example-account.workers.dev'];
  for(const line of lines){
    const out=redactStagingHosts(line);
    assert.doesNotMatch(out,/example-account|weatherx-fusion-learned/i,out);
    assert.match(out,/:redacted\.workers\.dev/,out);
  }
  assert.equal(redactStagingHosts('https://staging.weatherx.org/ ok'),'https://staging.weatherx.org/ ok','other hosts unchanged');
  // A real child: a page error on stdout and stderr, then a failing exit.
  const written={out:'',err:''};
  const sink=key=>({write:text=>{written[key]+=text;}});
  const page="console.log('PAGE ERROR '+process.argv[1]);console.error('stack at '+process.argv[1]+'/x.js:1');process.exit(Number(process.argv[2]))";
  assert.throws(()=>runRedacted(process.execPath,['-e',page,ORIGIN,'1'],{},{stdout:sink('out'),stderr:sink('err')}),
    /^Error: -e failed \(output redacted\)$/);
  assert.equal(written.out,'PAGE ERROR https://:redacted.workers.dev\n');
  assert.equal(written.err,'stack at https://:redacted.workers.dev/x.js:1\n');
  written.out='';written.err='';
  runRedacted(process.execPath,['-e',page,ORIGIN,'0'],{},{stdout:sink('out'),stderr:sink('err')});
  assert.doesNotMatch(written.out+written.err,/example-account/);
  // The harness runs: this profile through runRedacted, every other profile through the unchanged run.
  const source=readFileSync(new URL('../tools/ui-release.mjs',import.meta.url),'utf8');
  assert.equal(source.split('    const browserRun=memberDisplayProfile(c.profile)?runRedacted:run;\n').length-1,1);
  for(const call of ["browserRun('node',[resolve(CONTROL,'app/e2e/weather-lab-only-runtime.mjs')]",
    "else browserRun('node',[resolve(CONTROL,'app/e2e/layer-switch-tint.mjs')]",
    "coreReleaseProfile(c.profile))browserRun('node',[resolve(ROOT,'tools/ui-staging-core-browser.mjs')]"])
    assert.equal(source.split(call).length-1,1,call);
  assert.equal(source.split('browserRun(').length-1,3);
});

// The two other places this profile's page text can reach a public log or artifact, and how each is wired. The core
// browser receipt (ui-model-browser.json, uploaded for 90 days when the qualify job fails) and the account harness, which
// this profile runs because it is an account profile.
const CORE_RECEIPT_WIRING=[
  ['tools/ui-staging-core-browser.mjs',"  const written=env.UI_REDACT_STAGING_HOSTS==='1'?redactReceiptStrings(receipt):receipt;\n",1],
  ['tools/ui-staging-core-browser.mjs',"  writeFileSync(env.UI_MODEL_BROWSER_OUTPUT,JSON.stringify(written)+'\\n',{mode:0o600});\n",1],
  ['tools/ui-staging-core-browser.mjs','writeFileSync(',1],
  ['tools/ui-staging-core-browser.mjs','    const written=writeCoreReceipt(env,receipt);\n',1],
  ['tools/ui-staging-core-browser.mjs','writeCoreReceipt(',2],
  ['tools/ui-release.mjs',"      UI_MODEL_BROWSER_OUTPUT:resolve(process.env.RUNNER_TEMP,'ui-model-browser.json'),...coreReceiptRedaction(c.profile)})});\n",1],
  ['tools/ui-release.mjs',"'ui-model-browser.json'",3],
  ['tools/ui-release.mjs',"export function coreReceiptRedaction(profile){return memberDisplayProfile(profile)?{UI_REDACT_STAGING_HOSTS:'1'}:{};}\n",1],
  ['tools/ui-release.mjs','      releaseId:validateCandidate(c).releaseId,runnerTemp:process.env.RUNNER_TEMP,controlRoot:CONTROL,...accountHarnessRedaction(c.profile)});\n',1],
  ['tools/ui-release.mjs','runAccountQualification(',1],
  ['tools/ui-release.mjs','  return memberDisplayProfile(profile)?{execute:runRedacted,logger:value=>console.error(redactStagingHosts(value))}:{};\n',1],
];
function assertRedactionWired(readText){
  for(const [path,needle,count] of CORE_RECEIPT_WIRING)
    assert.equal(readText(path).split(needle).length-1,count,`${path}: ${JSON.stringify(needle.trim())} exactly ${count} time(s)`);
}
test('for this profile the core browser receipt and the account harness output are redacted, and every other profile is unchanged',async()=>{
  const {mkdtempSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const {writeCoreReceipt}=await import('../tools/ui-staging-core-browser.mjs');
  const {coreReceiptRedaction,accountHarnessRedaction}=await import('../tools/ui-release.mjs');
  const {accountQualificationRequired}=await import('../tools/ui-staging-account-proof.mjs');
  const host=ORIGIN.slice('https://'.length);
  // What a failed model check records: an assert diff of raw page errors, a stack, a host after a line break, a host as a key.
  const receipt={schemaVersion:1,origin:'https://staging.weatherx.org',models:[{model:'aifs',status:'error',
    error:`browser emitted core model errors\n+ actual - expected\n\n+ [\n+   'TypeError: Failed to fetch ${ORIGIN}/tables/x.json\\n    at ${ORIGIN}/assets/a.js:1:2'\n+ ]\n- []`}],
    errors:[{model:'aifs',error:`${host}\nat ${host.toUpperCase()}:443`},{model:'hrrr',error:`host=${host.replaceAll('.','%2E')}`}],
    seen:{[host]:1},count:2,ok:false,none:null};
  const dir=mkdtempSync(join(tmpdir(),'core-receipt-'));
  try{
    const out=join(dir,'ui-model-browser.json');
    // This profile: the receipt object and the file carry the marker, never the host, and the file is still valid JSON.
    const env={UI_MODEL_BROWSER_OUTPUT:out,...coreReceiptRedaction(MEMBER_DISPLAY_PROFILE)};
    assert.deepEqual(coreReceiptRedaction(MEMBER_DISPLAY_PROFILE),{UI_REDACT_STAGING_HOSTS:'1'});
    const written=writeCoreReceipt(env,receipt),bytes=readFileSync(out,'utf8');
    for(const text of [JSON.stringify(written),bytes]){
      assert.doesNotMatch(text,/example-account|weatherx-fusion-learned/i,text);
      assert.equal(text.split(':redacted.workers.dev').length-1,6,text);
    }
    assert.equal(bytes,JSON.stringify(written)+'\n');
    assert.deepEqual(JSON.parse(bytes),written);
    assert.equal(written.origin,'https://staging.weatherx.org');assert.equal(written.count,2);assert.equal(written.none,null);
    // Every other profile: no flag, and the same input is written byte for byte as main writes it.
    for(const profile of [...RELEASE_PROFILES,...OTHERS].map(name=>profileFor(name)).concat([ACCOUNT_CORE_PROFILE])){
      assert.deepEqual(coreReceiptRedaction(profile),{},JSON.stringify(profile));
      assert.deepEqual(accountHarnessRedaction(profile),{},JSON.stringify(profile));
    }
    const plain=writeCoreReceipt({UI_MODEL_BROWSER_OUTPUT:out},receipt);
    assert.equal(plain,receipt,'the same object');
    assert.equal(readFileSync(out,'utf8'),JSON.stringify(receipt)+'\n','exactly main\'s bytes');
    assert.match(readFileSync(out,'utf8'),/example-account/,'unredacted for every other profile, as on main');
  }finally{rmSync(dir,{recursive:true,force:true});}
  // The account harness: this profile runs it, so its output goes through runRedacted and its diagnostic through the
  // same redaction.
  assert.equal(accountQualificationRequired('staging','candidate',MEMBER_DISPLAY_PROFILE),true,'this profile runs the account harness');
  const account=accountHarnessRedaction(MEMBER_DISPLAY_PROFILE);
  assert.deepEqual(Object.keys(account),['execute','logger']);assert.equal(account.execute,runRedacted);
  const seen={out:'',err:''},sink=key=>({write:text=>{seen[key]+=text;}});
  const page="console.log('PAGE ERROR '+process.argv[1]);console.error('stack at '+process.argv[1]);process.exit(Number(process.argv[2]))";
  assert.throws(()=>account.execute(process.execPath,['-e',page,ORIGIN,'1'],{stdio:'inherit'},{stdout:sink('out'),stderr:sink('err')}),
    /^Error: -e failed \(output redacted\)$/);
  assert.equal(seen.out+seen.err,'PAGE ERROR https://:redacted.workers.dev\nstack at https://:redacted.workers.dev\n');
  const logged=[],original=console.error;console.error=value=>logged.push(value);
  try{account.logger(`diagnostic ${ORIGIN}`);}finally{console.error=original;}
  assert.deepEqual(logged,['diagnostic https://:redacted.workers.dev']);
  // Wired at both call sites and in the writer: removing any of it fails.
  const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
  assertRedactionWired(read);
  const replaced=(target,from,to)=>path=>{const text=read(path);if(path!==target)return text;
    assert.equal(text.split(from).length-1,1,from);return text.replace(from,()=>to);};
  for(const mutant of [
    replaced('tools/ui-staging-core-browser.mjs',"?redactReceiptStrings(receipt):receipt;",':receipt;'),
    replaced('tools/ui-staging-core-browser.mjs',"env.UI_REDACT_STAGING_HOSTS==='1'?","false?"),
    replaced('tools/ui-staging-core-browser.mjs','    const written=writeCoreReceipt(env,receipt);\n',
      "    const written=receipt;writeFileSync(env.UI_MODEL_BROWSER_OUTPUT,JSON.stringify(receipt)+'\\n',{mode:0o600});\n"),
    replaced('tools/ui-staging-core-browser.mjs','JSON.stringify(written)',"JSON.stringify(receipt)"),
    replaced('tools/ui-release.mjs',",...coreReceiptRedaction(c.profile)})});\n",'})});\n'),
    replaced('tools/ui-release.mjs',",...accountHarnessRedaction(c.profile)});\n",'});\n'),
    replaced('tools/ui-release.mjs','{execute:runRedacted,','{'),
    replaced('tools/ui-release.mjs',"{UI_REDACT_STAGING_HOSTS:'1'}:{}","{}:{}"),
  ])assert.throws(()=>assertRedactionWired(mutant),assert.AssertionError);
});
