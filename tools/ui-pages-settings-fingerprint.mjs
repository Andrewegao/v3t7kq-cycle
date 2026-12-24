#!/usr/bin/env node
// Prints the fingerprint of a site's Pages settings, for the owner to compare before approving it as
// UI_PAGES_CONFIG_SHA256. Reads only. It prints the names of the settings, never a value.
//
//   node tools/ui-pages-settings-fingerprint.mjs staging|production [--wrangler <path to wrangler>]
//
// The sign-in is CLOUDFLARE_API_TOKEN when set, else the one that the named Wrangler already holds. The rules and the
// fingerprint are the release's own (ui-release.mjs): settings that a release would refuse get no fingerprint.
import {execFileSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {areaLinksConnected} from './production-account-contract.mjs';
import {configurationDigest,pagesProjectMetadata,validateProjectSnapshot} from './ui-release.mjs';

const ENVIRONMENTS=Object.freeze({staging:'ui-staging',production:'ui-production'});
export function settingsFingerprint(site,project){
  if(!Object.hasOwn(ENVIRONMENTS,site))throw new Error('name one site: staging or production');
  const digest=configurationDigest(project);
  validateProjectSnapshot(site,project,digest);
  const main=project.deployment_configs.production;
  const list=(label,names)=>`${label}: ${names.length?names.sort().join(', '):'none'}`;
  return [`${project.name}: a release accepts these settings`,
    `area links: ${areaLinksConnected(main)?'connected':'not connected'}`,
    list('variables',Object.entries(main.env_vars??{}).map(([name,entry])=>`${name} (${entry.type==='secret_text'?'secret':'readable'})`)),
    list('databases',Object.keys(main.d1_databases??{})),
    list('services',Object.keys(main.services??{})),
    `fingerprint, for UI_PAGES_CONFIG_SHA256 in ${ENVIRONMENTS[site]}: ${digest}`];
}
function token(wrangler){
  if(process.env.CLOUDFLARE_API_TOKEN)return process.env.CLOUDFLARE_API_TOKEN;
  if(!wrangler)throw new Error('no sign-in: set CLOUDFLARE_API_TOKEN or name a signed-in Wrangler with --wrangler');
  // Wrangler runs where it finds no project, writes no log, and its error text is not repeated.
  let answer=null;
  try{answer=JSON.parse(execFileSync(resolve(wrangler),['auth','token','--json'],{cwd:tmpdir(),encoding:'utf8',
    stdio:['ignore','pipe','ignore'],env:{...process.env,WRANGLER_WRITE_LOGS:'false',WRANGLER_SEND_METRICS:'false'}})).token;}catch{}
  if(typeof answer!=='string'||answer==='')throw new Error('this Wrangler is not signed in');
  return answer;
}
async function main([site,flag,wrangler,...more]){
  if(!Object.hasOwn(ENVIRONMENTS,site??'')||more.length||(flag!==undefined&&(flag!=='--wrangler'||!wrangler)))
    throw new Error('usage: ui-pages-settings-fingerprint.mjs staging|production [--wrangler <path>]');
  const answer=await pagesProjectMetadata(site,token(wrangler));
  if(answer.success!==true)throw new Error('Cloudflare did not return the project');
  for(const line of settingsFingerprint(site,answer.result))console.log(line);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href)
  main(process.argv.slice(2)).catch(error=>{console.error(`no fingerprint: ${error.message}`);process.exitCode=1;});
