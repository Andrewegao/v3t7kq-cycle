// The two release workflows offer public-combined-learned-v1 (task M4). It runs only when its host is pinned, the
// pinned Atmos commit admits that host and its own approval is set; every other selection does what it did before.
import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {APPROVED,EXISTING,WIND,evaluate,expressionsOf,selectProfile,snapshot} from './fixtures/ui-release-selections.generate.mjs';
import {PUBLIC_COMBINED_LEARNED_REQUEST as LEARNED} from '../tools/ui-public-combined-learned.mjs';
import {PUBLIC_COMBINED_REQUEST as COMBINED,PUBLIC_COMBINED_ATMOS_SHA} from '../tools/ui-public-combined.mjs';
import {RELEASE_PROFILES,profileFor} from '../tools/ui-staging-models.mjs';
import {controlShaFor,REPOSITORY} from '../tools/ui-candidate.mjs';
import {ciProfileFor} from '../tools/ui-app-test-receipt.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const read=path=>readFileSync(resolve(ROOT,path),'utf8');
const staging=read('.github/workflows/ui-staging.yml'),release=read('.github/workflows/ui-release.yml');
const job=(workflow,name)=>workflow.split(`\n  ${name}:\n`)[1].split(/\n  [a-z][a-z-]*:\n/)[0];
// The live host. The tests pin it, or a wrong one, only through the pin line of a copy of the tools.
const HOST='fusion-learned.weatherx.org';
const APPROVAL={APPROVED_PUBLIC_COMBINED_LEARNED:LEARNED};
const copies=new Map();
after(()=>{for(const copy of copies.values())rmSync(copy,{recursive:true,force:true});});
function pinned(host){
  if(copies.has(host))return copies.get(host);
  const copy=mkdtempSync(resolve(tmpdir(),'wx-ui-learned-wiring-'));
  copies.set(host,copy);mkdirSync(resolve(copy,'tools'));
  for(const name of readdirSync(resolve(ROOT,'tools')))
    if(statSync(resolve(ROOT,'tools',name)).isFile())cpSync(resolve(ROOT,'tools',name),resolve(copy,'tools',name));
  const path=resolve(copy,'tools/ui-public-combined-learned.mjs'),line=/^export const FUSION_LEARNED_LIVE_HOST = .*;$/gm;
  const before=readFileSync(path,'utf8');
  assert.equal(before.match(line).length,1);
  writeFileSync(path,before.replace(line,`export const FUSION_LEARNED_LIVE_HOST = ${JSON.stringify(host)};`));
  return copy;
}
const load=(host,name)=>import(pathToFileURL(resolve(pinned(host),'tools',name)).href);
const select=(host,env)=>selectProfile(ROOT,pinned(host),{...APPROVED,REQUESTED_SELECTION:LEARNED,...env});
const SWITCHED_OFF=/public-combined-learned-v1 is switched off: the live learned tables host is not pinned \(FUSION_LEARNED_LIVE_HOST in tools\/ui-public-combined-learned\.mjs\)/;
const NOT_APPROVED=/protected learned combined public profile approval required: UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED must be public-combined-learned-v1/;

test('every selection that existed before does exactly what it did before the learned profile was wired in',async()=>{
  const before=JSON.parse(read('tests/fixtures/ui-release-selections.json'));
  assert.deepEqual(Object.keys(before),EXISTING);
  for(const selection of EXISTING){
    assert.equal(Object.keys(before[selection].expressions).length,14,`${selection}: twelve expressions and two source conditions`);
    assert.deepEqual(Object.keys(before[selection].profileJob),['approved','wind100','armed','unapproved']);
  }
  assert.deepEqual(await snapshot(ROOT),before);
  // A pinned host and the learned approval change none of it either.
  for(const selection of EXISTING)
    assert.deepEqual(selectProfile(ROOT,pinned(HOST),{...APPROVED,...APPROVAL,REQUESTED_SELECTION:selection}),before[selection].profileJob.approved,selection);
});

test('the staging origin secret reaches only staging-member-display-v1: every other selection gets an empty value',()=>{
  const lines=staging.split('\n').filter(line=>line.includes('secrets.UI_STAGING_FUSION_LEARNED_ORIGIN'));
  assert.equal(lines.length,1,'one line names the secret');
  const expression=lines[0].match(/\$\{\{ (.+?) \}\}/)[1];
  for(const selection of [...EXISTING,LEARNED,'public-combined-learned-v1','staging-member-display-v2',''])
    assert.equal(evaluate(expression,selection,{secrets:true}),'',JSON.stringify(selection));
  assert.equal(evaluate(expression,'staging-member-display-v1',{secrets:true}),'<secret UI_STAGING_FUSION_LEARNED_ORIGIN>');
  // The fixture's expressions leave out exactly this line, nothing else.
  for(const selection of EXISTING)assert.equal(Object.keys(expressionsOf(ROOT,selection)).length,14,selection);
});

test('the learned profile takes the combined profile\'s path through both workflows',()=>{
  const learned=expressionsOf(ROOT,LEARNED);
  assert.deepEqual(learned,expressionsOf(ROOT,COMBINED));
  // The controller each job checks out is the one tools/ui-release.mjs then requires.
  assert.equal(controlShaFor(profileFor(LEARNED)),PUBLIC_COMBINED_ATMOS_SHA);
  for(const key of ['ui-staging.yml ref #1','ui-staging.yml ref #2','ui-release.yml ref #1'])
    assert.equal(learned[key],PUBLIC_COMBINED_ATMOS_SHA,key);
  assert.equal(learned['ui-staging.yml WX_CI_PROFILE #1'],ciProfileFor(profileFor(LEARNED)));
  // A near name never takes it.
  for(const near of [`${LEARNED} `,'public-combined-learned','public-combined-learned-v2'])
    assert.deepEqual(expressionsOf(ROOT,near),expressionsOf(ROOT,'unknown'),near);
  assert.throws(()=>evaluate("contains(env.MODEL_SELECTION_SHA256, 'x')",'x'),/unsupported workflow expression/);
});

test('the staging profile job selects it only with a pinned host and its own approval, and says which is missing',()=>{
  const chosen={output:`model_selection_sha256=${LEARNED}\nwind100_enabled=\nwind100_catalog_id=\nwind100_run_id=\nwind100_selection_sha256=\nwind100_dynamic=\n`};
  assert.deepEqual(select(HOST,APPROVAL),chosen);
  assert.deepEqual(select(HOST,{...APPROVAL,...WIND}),chosen,'a live staging Wind100 approval never enters it');
  assert.deepEqual(select(HOST,{...APPROVAL,UI_AUTO_PROMOTE_ENABLED:'true',UI_AUTO_PROMOTE_PROFILE:COMBINED}),chosen);
  assert.match(select(null,APPROVAL).refused,SWITCHED_OFF);
  for(const wrong of ['weatherx-fusion-learned-staging.example.workers.dev','weatherx-fusion-learned-live.example.workers.dev'])
    assert.match(select(wrong,APPROVAL).refused,/live learned tables host is not fusion-learned\.weatherx\.org/,wrong);
  for(const given of [{},{APPROVED_PUBLIC_COMBINED_LEARNED:''},{APPROVED_PUBLIC_COMBINED_LEARNED:COMBINED},
    {APPROVED_PUBLIC_COMBINED_LEARNED:`${LEARNED} `},{APPROVED_PUBLIC_COMBINED_LEARNED:'true'}])
    for(const tools of [pinned(HOST),ROOT])  // this repository's own tools too: the pinned host alone selects nothing
      assert.match(selectProfile(ROOT,tools,{...APPROVED,REQUESTED_SELECTION:LEARNED,...given}).refused,NOT_APPROVED,JSON.stringify(given));
  for(const name of ['APPROVED_PRODUCTION_ACCOUNT_PROFILE','APPROVED_PUBLIC_LOCALE_BETA','APPROVED_PUBLIC_COMBINED'])
    assert.match(select(HOST,{...APPROVAL,[name]:''}).refused,/profile approval required/,name);
  // Armed automatic promotion cannot select it by default.
  assert.match(select(HOST,{...APPROVAL,REQUESTED_SELECTION:'default',UI_AUTO_PROMOTE_ENABLED:'true',UI_AUTO_PROMOTE_PROFILE:LEARNED}).refused,
    /refusing to fall back to approved/);
});

test('the build stops in seconds, before any install, unless the pinned Atmos commit holds the same host',async()=>{
  const temp=mkdtempSync(resolve(tmpdir(),'wx-ui-learned-preflight-'));
  try{
    const preflight=async(host,receiptWriter,selection=LEARNED)=>{
      const controllerRoot=mkdtempSync(resolve(temp,'control-'));
      mkdirSync(resolve(controllerRoot,'ops/release'),{recursive:true});
      writeFileSync(resolve(controllerRoot,'ops/release/build-release-receipt.mjs'),receiptWriter);
      const {runProfileCompatibilityPreflight}=await load(host,'ui-release-profile-preflight.mjs');
      return runProfileCompatibilityPreflight({controllerRoot,runnerTemp:temp,env:{MODEL_SELECTION_SHA256:selection}});
    };
    const atmos=value=>`const FUSION_LEARNED_PRODUCTION_RELEASE = 'production-live-v1';\n// FUSION_LEARNED_LIVE_HOST. Until it is pinned\nconst FUSION_LEARNED_LIVE_HOST = ${value};\n`;
    assert.deepEqual(await preflight(HOST,atmos(`'${HOST}'`)),{profile:LEARNED,productionArtifactEvidence:'required-after-build',wind100:null});
    const refusal=held=>new RegExp(`the pinned Atmos commit ${PUBLIC_COMBINED_ATMOS_SHA} does not admit https://${HOST}: FUSION_LEARNED_LIVE_HOST in its ops/release/build-release-receipt\\.mjs is ${held}; move the combined source pin`);
    await assert.rejects(preflight(HOST,atmos('null')),refusal('null'));
    for(const held of ['weatherx-fusion-learned-live.example.workers.dev','a.fusion-learned.weatherx.org','fusion-learned.weatherx.org.example.org'])
      await assert.rejects(preflight(HOST,atmos(`'${held}'`)),error=>{
        assert.match(error.message,refusal('another host'));
        assert.ok(!error.message.includes(held),'the log is public: the refusal never prints the host it found');
        return true;
      });
    for(const unreadable of ['',atmos(`'${HOST}'`).replaceAll(/^const/gm,'// const'),atmos('null')+atmos(`'${HOST}'`),atmos('process.env.HOST')])
      await assert.rejects(preflight(HOST,unreadable),refusal('not one readable line'));
    await assert.rejects(preflight(null,atmos('null')),SWITCHED_OFF);
    // The combined profile never asks, whichever host the pinned Atmos commit holds (it pins its live host before this
    // repository does).
    for(const held of ['null',`'${HOST}'`])assert.equal((await preflight(null,atmos(held),COMBINED)).profile,COMBINED);
  }finally{rmSync(temp,{recursive:true,force:true});}
  // It runs on the build job's checkout of the combined pin, whose receipt writer is in the sparse closure.
  const build=job(staging,'build');
  assert.match(build,/^    needs: profile$/m,'and never starts when the profile job refused the selection');
  assert.ok(build.indexOf('ui-release-profile-preflight.mjs')>0&&build.indexOf('ui-release-profile-preflight.mjs')<build.indexOf('npm ci'));
});

test('both publishing jobs ask the learned approval again, so another profile\'s approval promotes nothing',async()=>{
  const now=Date.parse('2026-12-10T12:00:00Z');
  const dispatch={GITHUB_REPOSITORY:REPOSITORY,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',GITHUB_JOB:'promote',
    UI_RELEASES_ENABLED:'true',UI_ISOLATION_APPROVED:'true',UI_DEPLOYMENT_HOLD_UNTIL:'2026-09-01T00:00:00Z',
    UI_PRODUCTION_ACCOUNT_PROFILE_APPROVED:'production-account-billing-v1',UI_PUBLIC_LOCALE_BETA_PROFILE_APPROVED:'production-account-ru-kk-beta-v1',
    UI_PUBLIC_COMBINED_PROFILE_APPROVED:COMBINED};
  const approved={...dispatch,MODEL_SELECTION_SHA256:LEARNED,UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED:LEARNED};
  const gate=(await load(HOST,'ui-release.mjs')).releaseGate,unpinned=(await load(null,'ui-release.mjs')).releaseGate;
  assert.doesNotThrow(()=>gate(approved,now));
  assert.throws(()=>unpinned(approved,now),SWITCHED_OFF);
  for(const value of [undefined,'',COMBINED,`${LEARNED}\n`,'true'])
    assert.throws(()=>gate({...approved,UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED:value},now),NOT_APPROVED,JSON.stringify(value));
  // Every ordinary gate condition still holds for it.
  for(const [name,value] of [['UI_RELEASES_ENABLED','false'],['UI_ISOLATION_APPROVED',''],['UI_DEPLOYMENT_HOLD_UNTIL','2027-01-01T00:00:00Z'],['GITHUB_REF','refs/heads/x']])
    assert.throws(()=>gate({...approved,[name]:value},now),name);
  // An automatic run never carries it, armed with it or with today's profile.
  for(const armed of [LEARNED,COMBINED])
    assert.throws(()=>gate({...approved,GITHUB_EVENT_NAME:'workflow_run',UI_AUTO_PROMOTE_ENABLED:'true',UI_AUTO_PROMOTE_PROFILE:armed,
      STAGING_RUN_ID:'555',STAGING_RUN_ATTEMPT:'1'},now),/automatic promotion profile is not armed|routed profile differs/,armed);
  // Every other profile passes as before, host pinned or not, learned approval or none.
  for(const each of [gate,unpinned])for(const selection of EXISTING)for(const value of [undefined,LEARNED,'x'])
    assert.doesNotThrow(()=>each({...dispatch,MODEL_SELECTION_SHA256:selection,UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED:value},now),selection);
  // The gate runs before either job downloads, installs or deploys anything.
  for(const block of [job(staging,'qualify'),job(release,'promote')]){
    const at=block.indexOf('node cycle/tools/ui-release.mjs gate');
    assert.ok(at>0);
    for(const later of ['npm ci','ui-release.mjs receive-build','ui-release.mjs download','ui-release.mjs deploy'])
      assert.ok(!block.includes(later)||block.indexOf(later)>at,later);
  }
});

test('the approval variable reaches exactly the jobs that check it, and no workflow holds a learned value',()=>{
  const variable='${{ vars.UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED }}';
  assert.ok(job(staging,'profile').includes(`          APPROVED_PUBLIC_COMBINED_LEARNED: ${variable}\n`));
  for(const block of [job(staging,'qualify'),job(release,'promote')])
    assert.ok(block.includes(`      UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED: ${variable}\n`));
  assert.equal(staging.split(variable).length-1,2);
  assert.equal(release.split(variable).length-1,1);
  // The one counted exception: staging-member-display-v1's build step reads the staging origin from its env secret.
  const allowed="          UI_STAGING_FUSION_LEARNED_ORIGIN: ${{ needs.profile.outputs.model_selection_sha256 == 'staging-member-display-v1' && secrets.UI_STAGING_FUSION_LEARNED_ORIGIN || '' }}\n";
  const noLearned=(workflow,count)=>{
    assert.equal(workflow.split(allowed).length-1,count,'the allowed staging line, counted');
    assert.doesNotMatch(workflow.split(allowed).join(''),/UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED[^\n]*(?:\|\||'public)/,'no fallback value');
    assert.doesNotMatch(workflow.split(allowed).join(''),/FUSION_LEARNED|VITE_FUSION_AIFS_MEMBER|workers\.dev|fusion-learned\.weatherx/i);
  };
  noLearned(staging,1);noLearned(release,0);
  // The scheduler contract pins the same literal (scheduler/test-ui-release-contract.mjs): exactly once, the same bytes.
  assert.equal(read('scheduler/test-ui-release-contract.mjs').split(`const STAGING_ORIGIN_LINE = ${JSON.stringify(allowed)};`).length-1,1,
    'the scheduler contract allows the same one line');
  for(const [mutant,count] of [[staging+allowed,1],[staging+'          X: ${{ vars.UI_STAGING_FUSION_LEARNED_ORIGIN }}\n',1],
    [staging+'          Y: https://weatherx-fusion-learned-staging.example.workers.dev\n',1],[release+allowed,0],
    [staging.replace(allowed,'          UI_STAGING_FUSION_LEARNED_ORIGIN: ${{ secrets.UI_STAGING_FUSION_LEARNED_ORIGIN }}\n'),1]])
    assert.throws(()=>noLearned(mutant,count));
  // Manual promotion offers the four armable profiles and this one.
  const choices=release.split('        options:\n')[1].split('\n  workflow_run:')[0].split('\n').map(line=>line.replace(/^ {10}- /,''));
  assert.deepEqual(choices,[...RELEASE_PROFILES,LEARNED]);
  assert.equal(RELEASE_PROFILES.includes(LEARNED),false,'automatic promotion cannot be armed with it');
});
