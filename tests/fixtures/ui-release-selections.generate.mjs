#!/usr/bin/env node
// What ui-staging.yml and ui-release.yml do for one profile selection: every workflow expression that reads the
// selection, both source-guard shell conditions and the staging `profile` job's own script, all evaluated.
//   node tests/fixtures/ui-release-selections.generate.mjs [checkout] > tests/fixtures/ui-release-selections.json
// writes that for every selection that existed before public-combined-learned-v1. The committed fixture was generated
// from d329641ac579edee1c1c544fc25d66a0abd924cc (the combined source re-pin, before any workflow named that profile);
// the same command on the commit that wired the profile prints the same bytes. The combined pin is written as a name,
// so a source re-pin does not change it. tests/ui-release-learned-wiring.mjs compares it with deepEqual.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const HASH='a'.repeat(64);
// Every selection ui-staging.yml accepted and every release_profile ui-release.yml offered before the learned one.
export const EXISTING=['none','approved',HASH,'release-roster-core-v1','release-roster-core-br11-v1','release-roster-core-account-v1',
  'release-roster-core-tc-v1','production-account-billing-v1','production-account-ru-kk-beta-v1',
  'production-account-ru-kk-wind100-onboarding-v2','default','unknown'];
// The `profile` job's environment when every existing approval is given, with and without a live Wind100 approval.
export const APPROVED={APPROVED_SELECTION:HASH,APPROVED_CORE_PROFILE:'release-roster-core-v1',APPROVED_STATIC_COMPRESSION:'static-br11-v1',
  APPROVED_ACCOUNT_PROFILE:'staging-account-v1',APPROVED_PRODUCTION_ACCOUNT_PROFILE:'production-account-billing-v1',
  APPROVED_PUBLIC_LOCALE_BETA:'production-account-ru-kk-beta-v1',APPROVED_PUBLIC_COMBINED:'production-account-ru-kk-wind100-onboarding-v2'};
export const WIND={STAGING_WIND100_UI_ENABLED:'true',STAGING_WIND100_UI_CATALOG_ID:'stage-wind100-recurring-34657769540-1',
  STAGING_WIND100_UI_RUN_ID:'2026091112',STAGING_WIND100_UI_SELECTION_SHA256:'b'.repeat(64),STAGING_WIND100_UI_DYNAMIC:'true'};
const CONTEXT=/needs\.profile\.outputs\.model_selection_sha256|env\.MODEL_SELECTION_SHA256/g;

// GitHub's expression language, for the few operators these lines use. Anything else is refused, never guessed.
// With secrets, a secret reads as the marker '<secret NAME>' (the staging origin line, tested on its own).
export function evaluate(expression,selection,{secrets=false}={}){
  if(secrets)expression=expression.replace(/\bsecrets\.([A-Z0-9_]+)\b/g,"'<secret $1>'");
  const rest=expression.replace(/'[^']*'/g,'').replace(CONTEXT,'').replace(/==|!=|&&|\|\||[()\s]/g,'');
  assert.equal(rest,'',`unsupported workflow expression: ${expression}`);
  const value=Function('selection',`return (${expression.replace(CONTEXT,'selection').replace(/==/g,'===').replace(/!=/g,'!==')});`)(selection);
  assert.ok(['string','boolean'].includes(typeof value),expression);
  return value;
}
const read=(root,name)=>readFileSync(resolve(root,'.github/workflows',name),'utf8');
export function expressionsOf(root,selection){
  const seen={};
  for(const name of ['ui-staging.yml','ui-release.yml'])for(const line of read(root,name).split('\n'))
    for(const match of line.matchAll(/\$\{\{ (.+?) \}\}/g)){
      if(!/==|!=/.test(match[1])||!/needs\.profile\.outputs\.model_selection_sha256|env\.MODEL_SELECTION_SHA256 /.test(match[1]))continue;
      // The staging origin secret's one line is not a selection behaviour of the existing profiles: it gives each of them
      // '', which tests/ui-release-learned-wiring.mjs checks, so the committed fixture stays the bytes it was.
      if(match[1].includes('secrets.UI_STAGING_FUSION_LEARNED_ORIGIN'))continue;
      const label=`${name} ${line.trim().match(/^([\w-]+):/)?.[1]??'sparse-checkout'}`,count=Object.keys(seen).filter(key=>key.startsWith(`${label} #`)).length;
      seen[`${label} #${count+1}`]=evaluate(match[1],selection);
    }
  const branches=[...read(root,'ui-staging.yml').matchAll(/^ +if (\[ "\$MODEL_SELECTION_SHA256" = [^\n]+); then$/gm)];
  branches.forEach((match,index)=>{
    const run=spawnSync('bash',['-c',`set -u\nif ${match[1]}; then echo combined-source-guard; else echo current-master; fi`],
      {encoding:'utf8',env:{PATH:process.env.PATH,MODEL_SELECTION_SHA256:selection}});
    assert.equal(run.status,0,run.stderr);
    seen[`ui-staging.yml source #${index+1}`]=run.stdout.trim();
  });
  return seen;
}
// Runs the staging `profile` job's real script against `tools` (a checkout whose tools/ it imports).
export function selectProfile(root,tools,env){
  const script=read(root,'ui-staging.yml').match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n +NODE\n/)[1];
  const work=mkdtempSync(resolve(tmpdir(),'wx-ui-profile-job-'));
  try{
    symlinkSync(tools,resolve(work,'cycle'));
    const output=resolve(work,'output');writeFileSync(output,'');
    const run=spawnSync(process.execPath,['--input-type=module'],{cwd:work,input:script,encoding:'utf8',
      env:{PATH:process.env.PATH,GITHUB_OUTPUT:output,...env}});
    const message=/AssertionError[^:]*: ([^\n]*)|Error: ([^\n]*)/.exec(run.stderr);
    return run.status===0?{output:readFileSync(output,'utf8')}:{refused:message?.[1]??message?.[2]??run.stderr};
  }finally{rmSync(work,{recursive:true,force:true});}
}
// The combined pin by name (a re-pin moves it), every other controller pin by its first twelve digits.
export async function pinName(root){
  const {PUBLIC_COMBINED_ATMOS_SHA}=await import(pathToFileURL(resolve(root,'tools/ui-public-combined.mjs')).href);
  return value=>value===PUBLIC_COMBINED_ATMOS_SHA?'combined source pin':/^[a-f0-9]{40}$/.test(value)?`pin ${value.slice(0,12)}`:value;
}
export async function snapshot(root){
  const name=await pinName(root);
  const named=seen=>Object.fromEntries(Object.entries(seen).map(([key,value])=>[key,name(value)]));
  return Object.fromEntries(EXISTING.map(selection=>[selection,{expressions:named(expressionsOf(root,selection)),
    profileJob:{approved:selectProfile(root,root,{...APPROVED,REQUESTED_SELECTION:selection}),
      wind100:selectProfile(root,root,{...APPROVED,...WIND,REQUESTED_SELECTION:selection}),
      armed:selectProfile(root,root,{...APPROVED,REQUESTED_SELECTION:selection,UI_AUTO_PROMOTE_ENABLED:'true',
        UI_AUTO_PROMOTE_PROFILE:'production-account-ru-kk-wind100-onboarding-v2'}),
      unapproved:selectProfile(root,root,{REQUESTED_SELECTION:selection})}}]));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const root=resolve(process.argv[2]??fileURLToPath(new URL('../../',import.meta.url)));
  process.stdout.write(`${JSON.stringify(await snapshot(root),null,1)}\n`);
}
