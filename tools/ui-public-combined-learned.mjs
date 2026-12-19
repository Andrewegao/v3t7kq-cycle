// The combined production Lab profile plus the learned temperature correction on the live site (task M4), and three
// pages: the storm page v6, the disaster panel and the regional models' own display (PUBLIC_PAGE_SWITCHES below).
// Promoted only by hand: ui-staging.yml and ui-release.yml offer it behind UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED,
// it is never the armed auto-promotion profile, and without that approval every run stops before any build.
import assert from 'node:assert/strict';

export const PUBLIC_COMBINED_LEARNED_REQUEST = 'public-combined-learned-v1';
export const PUBLIC_COMBINED_LEARNED_APPROVAL = PUBLIC_COMBINED_LEARNED_REQUEST;
// Atmos ops/release/build-release-receipt.mjs writes buildProfile.fusionLearned = {release, origin}.
export const FUSION_LEARNED_RECEIPT = 'production-live-v1';
// The shape of the live tables Worker's host, as in Atmos app/src/build/publicReleaseGuard.ts: the one product
// address. A shape admits nothing.
export const FUSION_LEARNED_LIVE_HOST_SHAPE = /^fusion-learned\.weatherx\.org$/;
// The live tables Worker's custom domain, pinned here once, equal to FUSION_LEARNED_LIVE_HOST in Atmos
// app/src/build/publicReleaseGuard.ts and ops/release/build-release-receipt.mjs. null switches the profile off. Never
// read it from the environment, a workflow input or an API.
export const FUSION_LEARNED_LIVE_HOST = 'fusion-learned.weatherx.org';

// Every name that selects or feeds a learned build. The release tool removes all of them from the ambient
// environment for every profile and sets the first four only for this profile.
export const FUSION_LEARNED_ENVIRONMENT_NAMES = Object.freeze(['ATMOS_FUSION_LEARNED_PRODUCTION_RELEASE',
  'VITE_FUSION_LEARNED', 'VITE_FUSION_AIFS_MEMBER', 'VITE_FUSION_LEARNED_ORIGIN', 'ATMOS_FUSION_LEARNED_STAGING_RELEASE']);

// No function here takes a host: the constant above is the only source. Tests pin a host in a copy of the tools.
export function fusionLearnedLiveOrigin() {
  const host = FUSION_LEARNED_LIVE_HOST;
  if (host === null) throw new Error(`${PUBLIC_COMBINED_LEARNED_REQUEST} is switched off: `
    + 'the live learned tables host is not pinned (FUSION_LEARNED_LIVE_HOST in tools/ui-public-combined-learned.mjs)');
  assert.ok(typeof host === 'string' && FUSION_LEARNED_LIVE_HOST_SHAPE.test(host),
    'the pinned live learned tables host is not fusion-learned.weatherx.org');
  return `https://${host}`;
}
export function fusionLearnedBuildEnvironment() {
  return {ATMOS_FUSION_LEARNED_PRODUCTION_RELEASE: '1', VITE_FUSION_LEARNED: '1', VITE_FUSION_AIFS_MEMBER: '1',
    VITE_FUSION_LEARNED_ORIGIN: fusionLearnedLiveOrigin()};
}
export function fusionLearnedBuildReceipt() {
  return {release: FUSION_LEARNED_RECEIPT, origin: fusionLearnedLiveOrigin()};
}

// The pages this profile alone turns on in a public build. Each row is one switch: the build variable, its one value,
// and the receipt entry (buildProfile[receipt] === value) the Atmos receipt writer records for it. Both environments
// and the expected receipt are read from these rows, so removing a row turns that page off and expects no entry for
// it. A page without a row is set to '0', not left out: Vite prefers the shell's value to a .env file's, so no file of
// the app can turn it on. The pinned Atmos commit must admit each row's variable in this profile, or the build stops:
// the storm page v6 and the disaster panel from atmos #1372, the regional models' own display (the member display,
// '1' only) from atmos #1444. That display's data reaches the live site only through the bake's own switch
// (FUSION_MEMBERS_DISPLAY_LIVE_SERVE); without it the app finds no index and shows no regional model.
export const PUBLIC_PAGE_VARIABLES = Object.freeze(['VITE_STORM_PAGE', 'VITE_DISASTER_PANEL', 'VITE_MEMBER_DISPLAY']);
export const PUBLIC_PAGE_SWITCHES = Object.freeze([
  Object.freeze({name: 'storm page v6', variable: 'VITE_STORM_PAGE', value: 'v6', receipt: 'stormPage'}),
  Object.freeze({name: 'disaster panel', variable: 'VITE_DISASTER_PANEL', value: '1', receipt: 'disasterPanel'}),
  Object.freeze({name: 'member display', variable: 'VITE_MEMBER_DISPLAY', value: '1', receipt: 'memberDisplay'}),
]);
export function publicPageBuildEnvironment() {
  const values = {};
  for (const name of PUBLIC_PAGE_VARIABLES) values[name] = '0';
  for (const row of PUBLIC_PAGE_SWITCHES) values[row.variable] = row.value;
  return values;
}
export function publicPageBuildReceipt() {
  const entries = {};
  for (const row of PUBLIC_PAGE_SWITCHES) entries[row.receipt] = row.value;
  return entries;
}
