// The combined production Lab profile plus the learned temperature correction on the live site (task M4).
// Promoted only by hand: ui-staging.yml and ui-release.yml offer it behind UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED,
// it is never the armed auto-promotion profile, and while FUSION_LEARNED_LIVE_HOST below is null every use stops.
import assert from 'node:assert/strict';

export const PUBLIC_COMBINED_LEARNED_REQUEST = 'public-combined-learned-v1';
export const PUBLIC_COMBINED_LEARNED_APPROVAL = PUBLIC_COMBINED_LEARNED_REQUEST;
// Atmos ops/release/build-release-receipt.mjs writes buildProfile.fusionLearned = {release, origin}.
export const FUSION_LEARNED_RECEIPT = 'production-live-v1';
// The shape of the live tables Worker's host, as in Atmos app/src/build/publicReleaseGuard.ts. A shape admits nothing.
export const FUSION_LEARNED_LIVE_HOST_SHAPE = /^weatherx-fusion-learned-live\.[a-z0-9-]+\.workers\.dev$/;
// The account's workers.dev subdomain is not known until the live Worker's first deploy. Pin the exact host here,
// once, as 'weatherx-fusion-learned-live.<account subdomain>.workers.dev', equal to FUSION_LEARNED_LIVE_HOST in
// Atmos app/src/build/publicReleaseGuard.ts and ops/release/build-release-receipt.mjs. Never read it from the
// environment, a workflow input or an API.
export const FUSION_LEARNED_LIVE_HOST = null;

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
    'the pinned live learned tables host is not a weatherx-fusion-learned-live workers.dev host');
  return `https://${host}`;
}
export function fusionLearnedBuildEnvironment() {
  return {ATMOS_FUSION_LEARNED_PRODUCTION_RELEASE: '1', VITE_FUSION_LEARNED: '1', VITE_FUSION_AIFS_MEMBER: '1',
    VITE_FUSION_LEARNED_ORIGIN: fusionLearnedLiveOrigin()};
}
export function fusionLearnedBuildReceipt() {
  return {release: FUSION_LEARNED_RECEIPT, origin: fusionLearnedLiveOrigin()};
}
