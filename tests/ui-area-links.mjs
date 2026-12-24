import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as shippedContract from '../tools/production-account-contract.mjs';
import * as shippedRelease from '../tools/ui-release.mjs';
import * as shippedModels from '../tools/ui-staging-models.mjs';
import * as shippedFingerprint from '../tools/ui-pages-settings-fingerprint.mjs';

// Made-up database identities. The real ones are written into AREA_LINKS only after the owner's setup has made them.
const TEST_ID='11111111-aaaa-4bbb-8ccc-000000000001',LIVE_ID='22222222-aaaa-4bbb-8ccc-000000000002',OTHER_ID='33333333-aaaa-4bbb-8ccc-000000000003';
const WORKER={staging:'weatherx-platform-edge-staging',production:'weatherx-platform-edge-production'};
const ORIGIN='https://weatherx-fusion-learned-staging.example-account.workers.dev';
const SITES=['staging','production'];
const root=new URL('../',import.meta.url);

// A copy of the release tools with exactly these database identities in the list, whatever the shipped list holds, and
// further one-line changes when named. So every rule below is tested the same before and after the owner's setup.
const copies=[];
after(()=>{for(const copy of copies)rmSync(copy,{recursive:true,force:true});});
async function filled({staging='',production=''}={},changes=[]){
  const copy=mkdtempSync(resolve(tmpdir(),'wx-ui-area-links-')),tools=resolve(copy,'tools');copies.push(copy);mkdirSync(tools);
  for(const name of readdirSync(new URL('tools/',root)))
    if(statSync(new URL(`tools/${name}`,root)).isFile())copyFileSync(new URL(`tools/${name}`,root),resolve(tools,name));
  const list=resolve(tools,'production-account-contract.mjs');let text=readFileSync(list,'utf8');
  for(const [site,id] of Object.entries({staging,production})){
    const line=new RegExp(`^(  ${site}: Object\\.freeze\\(\\{databaseId: )'[^']*'`,'gm');
    assert.equal(text.match(line)?.length,1,`exactly one line of ${site}`);
    text=text.replace(line,(_,start)=>`${start}'${id}'`);
  }
  writeFileSync(list,text);
  for(const [file,before,now] of changes){
    const path=resolve(tools,file),text=readFileSync(path,'utf8');
    assert.equal(text.split(before).length,2,`exactly one place: ${before}`);
    writeFileSync(path,text.replace(before,()=>now));
  }
  const load=name=>import(pathToFileURL(resolve(tools,name)).href);
  return {contract:await load('production-account-contract.mjs'),release:await load('ui-release.mjs'),
    models:await load('ui-staging-models.mjs'),fingerprint:await load('ui-pages-settings-fingerprint.mjs')};
}
const shipped={contract:shippedContract,release:shippedRelease,models:shippedModels,fingerprint:shippedFingerprint};
const empty=await filled();
const both=()=>filled({staging:TEST_ID,production:LIVE_ID});

function today(site){
  const exact=context=>({...structuredClone(shippedContract.LANE_B_CONTRACT.pagesRuntime),compatibility_date:'2026-06-23',
    compatibility_flags:[],fail_open:false,...structuredClone(shippedContract.LANE_B_CONTRACT.pagesBindings[context])});
  const live=site==='production';
  return {name:live?'atmos-platform':'weatherx-platform-staging',production_branch:'main',source:null,
    domains:[live?'weatherx.org':'staging.weatherx.org'],canonical_deployment:{latest_stage:{status:'success'}},
    deployment_configs:live?{production:exact('production'),preview:exact('preview')}
      :{production:{compatibility_date:'2026-06-23',compatibility_flags:[],env_vars:{},d1_databases:{}},preview:{}}};
}
const PARTS={
  env_vars:()=>({WX_ADMIN_EMAILS:{type:'secret_text',value:''}}),
  d1_databases:site=>({WX_AREAS:{id:site==='staging'?TEST_ID:LIVE_ID}}),
  services:site=>({WX_ACCOUNT:{service:WORKER[site],environment:'production'}}),
};
function connected(site,fields=Object.keys(PARTS),context='production'){
  const project=today(site),config=project.deployment_configs[context];
  for(const field of fields)config[field]={...config[field],...PARTS[field](site)};
  return project;
}
const check=(tools,site,project)=>tools.release.validateProjectSnapshot(site,project,tools.release.configurationDigest(project));
const ai=project=>{const main=project.deployment_configs.production;
  main.env_vars={...main.env_vars,AI_API_KEY:{type:'secret_text'},AI_AUTH_POLICY:{type:'plain_text',value:shippedRelease.STAGING_AI_AUTH_POLICY}};
  main.services={...main.services,WX_AI_ADMISSION:{...shippedRelease.STAGING_AI_SERVICE}};return project;};

test('each shipped entry is empty or a usable database, in the form the setup reads, and not in the account contract',()=>{
  const text=readFileSync(new URL('tools/production-account-contract.mjs',root),'utf8');
  for(const site of SITES){
    const {databaseId,...rest}=shippedContract.AREA_LINKS[site];
    assert.deepEqual(rest,{worker:WORKER[site]});
    // Throws for an entry that is no identity, the other site's, or a database that already has another use.
    assert.equal(shippedContract.areaLinksDatabase(site),databaseId===''?null:databaseId);
    // ops/areas/setup.mjs of Atmos looks for this very line once it is filled in; an empty one is not known to it.
    const line=new RegExp(`^  ${site}: Object\\.freeze\\(\\{databaseId: '([0-9a-f-]{36})'`,'m');
    assert.equal(line.exec(text)?.[1]??'',databaseId);
    const now=text.replace(`  ${site}: Object.freeze({databaseId: '${databaseId}'`,`  ${site}: Object.freeze({databaseId: '${OTHER_ID}'`);
    assert.equal(line.exec(now)?.[1],OTHER_ID);
    // The shipped tools take today's settings, and the new form only with the shipped entry's own database.
    assert.doesNotThrow(()=>check(shipped,site,today(site)));
    assert.throws(()=>check(shipped,site,connected(site)),databaseId===''?/AREA_LINKS entry is empty/:/not the approved area links database/);
    const own=connected(site);own.deployment_configs.production.d1_databases.WX_AREAS.id=databaseId;
    if(databaseId==='')assert.throws(()=>check(shipped,site,own),/AREA_LINKS entry is empty/);
    else assert.doesNotThrow(()=>check(shipped,site,own));
  }
  assert.doesNotMatch(JSON.stringify(shippedContract.LANE_B_CONTRACT),/WX_AREAS|WX_ACCOUNT|WX_ADMIN_EMAILS/);
});

test("today's settings pass unchanged, with an empty and with a filled list",async()=>{
  const full=await both();
  for(const tools of [shipped,empty,full])for(const site of SITES)for(const project of [today(site),...(site==='staging'?[ai(today(site))]:[])]){
    const before=structuredClone(project);
    assert.equal(check(tools,site,project),project);assert.deepEqual(project,before);
    assert.equal(tools.release.configurationDigest(project),shippedRelease.configurationDigest(before));
  }
  assert.equal(full.contract.LANE_B_CONTRACT_DIGEST,shippedContract.LANE_B_CONTRACT_DIGEST,'filling the list keeps every profile');
});

test('an empty entry refuses the new form; each site opens on its own',async()=>{
  for(const site of SITES)assert.throws(()=>check(empty,site,connected(site)),/AREA_LINKS entry is empty/);
  const one={staging:await filled({staging:TEST_ID}),production:await filled({production:LIVE_ID})};
  for(const site of SITES)for(const other of SITES){
    if(site===other)assert.doesNotThrow(()=>check(one[site],other,connected(other)));
    else assert.throws(()=>check(one[site],other,connected(other)),/AREA_LINKS entry is empty/);
  }
});

test("exactly today's settings plus the three names pass, as the provider may write them",async()=>{
  const tools=await both();
  for(const site of SITES){
    const project=connected(site),before=structuredClone(project);
    assert.equal(check(tools,site,project),project);assert.deepEqual(project,before);
    assert.throws(()=>tools.release.validateProjectSnapshot(site,project,tools.release.configurationDigest(today(site))),
      error=>/configuration changed/.test(error.message)&&/WX_ADMIN_EMAILS:secret_text/.test(error.message)
        &&/d1_databases=\[[^\]]*WX_AREAS/.test(error.message)&&/services=\[WX_ACCOUNT\]/.test(error.message)
        &&![TEST_ID,LIVE_ID].some(id=>error.message.includes(id)),'the new fingerprint still needs its own approval');
    for(const service of [{service:WORKER[site]},{service:WORKER[site],environment:null},{service:WORKER[site],environment:'',entrypoint:null}]){
      const same=connected(site);same.deployment_configs.production.services.WX_ACCOUNT=service;
      assert.doesNotThrow(()=>check(tools,site,same));
    }
  }
  assert.doesNotThrow(()=>check(tools,'staging',ai(connected('staging'))),'beside the complete AI settings');
});

test('every mixture is refused',async()=>{
  const tools=await both(),fields=Object.keys(PARTS);
  for(const site of SITES){
    for(let mask=1;mask<7;mask++)assert.throws(()=>check(tools,site,connected(site,fields.filter((_,i)=>mask&(1<<i)))),
      /complete area links settings or none/,`${site} ${mask}`);
    for(let mask=1;mask<8;mask++){const some=fields.filter((_,i)=>mask&(1<<i));
      assert.throws(()=>check(tools,site,connected(site,some,'preview')),undefined,`${site} preview ${some}`);
      const and=connected(site);for(const field of some)and.deployment_configs.preview[field]={...and.deployment_configs.preview[field],...PARTS[field](site)};
      assert.throws(()=>check(tools,site,and),undefined,`${site} both contexts ${some}`);}
    const cases={
      'readable address':main=>{main.env_vars.WX_ADMIN_EMAILS={type:'plain_text',value:'sensitive-fixture'};},
      'extra secret field':main=>{main.env_vars.WX_ADMIN_EMAILS.extra='sensitive-fixture';},
      'secret value of another kind':main=>{main.env_vars.WX_ADMIN_EMAILS.value={text:'sensitive-fixture'};},
      'no secret entry':main=>{main.env_vars.WX_ADMIN_EMAILS=null;},
      'another database':main=>{main.d1_databases.WX_AREAS.id=OTHER_ID;},
      'the analytics database':main=>{main.d1_databases.WX_AREAS.id=shippedContract.PRODUCTION_ANALYTICS_D1_ID;},
      'the test platform database':main=>{main.d1_databases.WX_AREAS.id=shippedContract.STAGING_PLATFORM_D1_ID;},
      'extra database field':main=>{main.d1_databases.WX_AREAS.name='x';},
      'second database':main=>{main.d1_databases.OTHER={id:main.d1_databases.WX_AREAS.id};},
      'another service':main=>{main.services.WX_ACCOUNT.service='other-worker';},
      'another environment':main=>{main.services.WX_ACCOUNT.environment='preview';},
      'an entrypoint':main=>{main.services.WX_ACCOUNT.entrypoint='Other';},
      'extra service field':main=>{main.services.WX_ACCOUNT.extra='sensitive-fixture';},
      'second service':main=>{main.services.OTHER={...main.services.WX_ACCOUNT};},
      'extra variable':main=>{main.env_vars.WX_OTHER={type:'secret_text'};},
      'another resource':main=>{main.kv_namespaces={X:{id:'x'}};},
    };
    for(const [name,change] of Object.entries(cases)){
      const project=connected(site);change(project.deployment_configs.production);
      assert.throws(()=>check(tools,site,project),error=>!error.message.includes('sensitive-fixture'),`${site} ${name}`);
    }
    // Each setting of today is still required beside the area links.
    if(site==='production')for(const name of Object.keys(shippedContract.LANE_B_CONTRACT.pagesBindings.production.env_vars)){
      const project=connected(site);delete project.deployment_configs.production.env_vars[name];
      assert.throws(()=>check(tools,site,project),/exact production allowlist/,name);
    }
  }
  const half=connected('staging');half.deployment_configs.production.env_vars.AI_API_KEY={type:'secret_text'};
  assert.throws(()=>check(tools,'staging',half),/complete staging account AI profile/);
  const raw=connected('production').deployment_configs;
  assert.throws(()=>tools.contract.validateProductionPagesConfiguration({deployment_configs:raw}),/protected type reference/);
});

test("live never takes the test site's database or service, nor the test site live's, whatever the list says",async()=>{
  const tools=await both();
  for(const [site,other,id] of [['production','staging',TEST_ID],['staging','production',LIVE_ID]]){
    for(const change of [main=>{main.d1_databases.WX_AREAS.id=id;},main=>{main.services.WX_ACCOUNT.service=WORKER[other];}]){
      const project=connected(site);change(project.deployment_configs.production);assert.throws(()=>check(tools,site,project));
    }
  }
  // A list that gives both sites one database, or one a database that already has another use, does not open for it.
  const {PRODUCTION_ANALYTICS_D1_ID:analytics,STAGING_PLATFORM_D1_ID:platform}=shippedContract;
  for(const list of [{staging:TEST_ID,production:TEST_ID},{staging:analytics,production:LIVE_ID},{staging:TEST_ID,production:analytics},
    {staging:platform,production:LIVE_ID},{staging:TEST_ID,production:platform}]){
    const wrong=await filled(list);
    for(const site of SITES){
      const project=connected(site);project.deployment_configs.production.d1_databases.WX_AREAS.id=list[site];
      if([TEST_ID,LIVE_ID].includes(list[site])&&list.staging!==list.production)assert.doesNotThrow(()=>check(wrong,site,project));
      else assert.throws(()=>check(wrong,site,project),undefined,`${site} ${JSON.stringify(list)}`);
      assert.doesNotThrow(()=>check(wrong,site,today(site)));
    }
  }
  const malformed=await filled({staging:'not-a-database',production:LIVE_ID.toUpperCase()});
  for(const site of SITES)assert.throws(()=>malformed.contract.areaLinksDatabase(site),/not a database identity/);
});

test("taking the area links away leaves today's settings, also when an empty service map stays",()=>{
  for(const site of SITES)for(const services of [{},null]){
    const project=today(site);project.deployment_configs.production.services=services;
    assert.doesNotThrow(()=>check(empty,site,project));
  }
  const project=today('production');project.deployment_configs.production.services={OTHER:{service:'x'}};
  assert.throws(()=>check(empty,'production',project),/exact runtime schema/);
});

const LEARNED='public-combined-learned-v1',MEMBERS='staging-member-display-v1';
const FIELD=['ui-staging-models.mjs',"stagingStormPage:'v6'});","stagingStormPage:'v6',stagingAreaLinks:'1'});"];
const PAGE_ROW=['ui-public-combined-learned.mjs',"value: '1', receipt: 'memberDisplay'}),",
  "value: '1', receipt: 'memberDisplay'}),\n  Object.freeze({name: 'area links', variable: 'VITE_AREAS', value: '1', receipt: 'areaLinks'}),"];
const build=(tools,name,env={})=>tools.release.publicBuildEnvironment(tools.models.profileFor(name),null,env,ORIGIN);

test('no profile carries the switch yet, and a value in the shell reaches none of them',async()=>{
  const full=await both();
  for(const tools of [shipped,empty,full]){
    let seen=0;
    for(const name of ['none','release-roster-core-v1','release-roster-core-br11-v1','release-roster-core-account-v1',MEMBERS,...shippedModels.RELEASE_PROFILES]){
      const profile=tools.models.profileFor(name);
      assert.equal(Object.hasOwn(profile,'stagingAreaLinks'),false,name);
      assert.equal(Object.hasOwn(tools.release.receiptVerificationEnvironment(profile,{VITE_AREAS:'1'}),'VITE_AREAS'),false,name);
      if(profile.modelSelectionSha256)continue;
      assert.equal(Object.hasOwn(build(tools,name,{VITE_AREAS:'1'}),'VITE_AREAS'),false,name);seen+=1;
    }
    assert.ok(seen>=5);
    assert.equal(tools.models.stagingSwitchesOn(tools.models.MEMBER_DISPLAY_PROFILE).includes('area links'),false);
  }
});

test('the test site gets the switch from its one field, only with its database known; no public profile follows',async()=>{
  const early=await filled({production:LIVE_ID},[FIELD]);
  assert.throws(()=>build(early,MEMBERS),/AREA_LINKS entry of staging is empty/);
  const on=await filled({staging:TEST_ID},[FIELD]);
  const env=build(on,MEMBERS);
  assert.equal(env.VITE_AREAS,'1');assert.equal(env.ATMOS_PUBLIC_RELEASE,'0');assert.equal(env.ATMOS_STAGING_EXPERIMENT_RELEASE,'1');
  assert.ok(on.models.stagingSwitchesOn(on.models.MEMBER_DISPLAY_PROFILE).includes('area links'));
  assert.throws(()=>on.models.requireUiProductionProfile(on.models.MEMBER_DISPLAY_PROFILE),/staging experiment cannot enter production/);
  assert.throws(()=>on.models.validateProfile({...on.models.profileFor(LEARNED),stagingAreaLinks:'1'}));
  assert.equal(Object.hasOwn(build(on,LEARNED,{VITE_AREAS:'1'}),'VITE_AREAS'),false);
});

test('one change alone does not bring the switch to the live site',async()=>{
  // Only the list, only the test site's field: the public build carries no switch (Atmos also refuses it, in two places).
  for(const tools of [await both(),await filled({staging:TEST_ID,production:LIVE_ID},[FIELD])])
    assert.equal(Object.hasOwn(build(tools,LEARNED,{VITE_AREAS:'1'}),'VITE_AREAS'),false);
  // Only the live row: refused before any build, also with the test site's database known.
  for(const list of [{},{staging:TEST_ID}]){
    const tools=await filled(list,[PAGE_ROW]);
    assert.throws(()=>build(tools,LEARNED),/AREA_LINKS entry of production is empty/);
    assert.throws(()=>tools.release.receiptVerificationEnvironment(tools.models.profileFor(LEARNED),{}),/AREA_LINKS entry of production is empty/);
  }
  // Both changes together are the owner's later step in this repository.
  const later=await filled({staging:TEST_ID,production:LIVE_ID},[PAGE_ROW]);
  assert.equal(build(later,LEARNED).VITE_AREAS,'1');
});

test('the fingerprint is the one a release compares, printed with names only',async()=>{
  const tools=await both();
  for(const site of SITES)for(const [project,state] of [[today(site),'not connected'],[connected(site),'connected']]){
    const main=project.deployment_configs.production;
    main.env_vars=Object.fromEntries(Object.entries(main.env_vars).map(([name,entry])=>[name,{...entry,value:'sensitive-fixture'}]));
    const lines=tools.fingerprint.settingsFingerprint(site,project),text=lines.join('\n');
    const digest=/([a-f0-9]{64})$/.exec(text)?.[1];
    assert.equal(tools.release.validateProjectSnapshot(site,project,digest),project);
    assert.ok(lines.includes(`area links: ${state}`));
    assert.ok(text.includes(`in ui-${site}: ${digest}`));
    for(const map of ['env_vars','d1_databases','services'])for(const name of Object.keys(main[map]??{}))assert.ok(text.includes(name),name);
    for(const value of ['sensitive-fixture',TEST_ID,LIVE_ID,shippedContract.PRODUCTION_ANALYTICS_D1_ID,...Object.values(WORKER)])
      assert.equal(text.includes(value),false,'no value');
  }
  for(const site of SITES)assert.throws(()=>empty.fingerprint.settingsFingerprint(site,connected(site)),/AREA_LINKS entry is empty/,'no fingerprint for refused settings');
  assert.throws(()=>tools.fingerprint.settingsFingerprint('other',today('staging')),/name one site/);
});
