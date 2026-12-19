// Exact production Lab UI candidate: public RU/KK, dynamic native Wind100, reviewed onboarding.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { LANE_B_CONTRACT } from './production-account-contract.mjs';

export const PUBLIC_COMBINED_REQUEST = 'production-account-ru-kk-wind100-onboarding-v2';
export const PUBLIC_COMBINED_APPROVAL = PUBLIC_COMBINED_REQUEST;
export const PUBLIC_COMBINED_WIND100_RECEIPT = 'production-native-dynamic-v2';
export const PUBLIC_COMBINED_LOCALE_RECEIPT = 'ru-kk-public-beta-v1';
export const PUBLIC_COMBINED_INTRO_SOURCE_SHA256 = '727d639dd16b3969df385fb3b41ec99141feb8d8ded460aa5e4366723fc265ff';
export const PUBLIC_COMBINED_ACCOUNT_SOURCES = Object.freeze({
  'client.ts': '5e92d1ca5cc17937723cc680a49b3f49beb31573964b97e4d1779abaf1cc27d6',
  'pointSeriesContract.ts': '79ba3804276045cb20fa923559bcf7c702c598c573fa5100ee33639e7754da10',
  'session.ts': '571f26de7db5783b848555639f9eb60e2aceed3c9effab040e378feb6025d9ba',
  'PlatformAccount.tsx': 'a2f0c92093b4b7f77b04a42e9991e6d8e78166d1259fa9e8c59b547db4fefc64',
  'accountEntry.ts': '5e168d190409e503cf12ef3501893bf6a757c37fe3558d8e29e018fbbdab532c',
  'accountDoor.ts': '14acf20279baf760cbf5a6890dfcb66d7330b5a353a69f80e802ec34f3d22bcf',
  'PlatformAccountBoundary.tsx': '796337fb0db7a6bb0d9cbbc56b3820a26e263b9107b8f296f8fa0b0a8e9c9580',
  'challenges.ts': 'a32e0786bc5f074bfc96217ba2e69ef1e7536f31ebe014a32e57afec50b3a266',
});
export const PUBLIC_COMBINED_ONBOARDING_SOURCES = Object.freeze({
  'onboarding/Icon.tsx': '5eeaba1dae9c441527fa778ed46629c7aeed3f0248bb846095101fbe7a30b1c0',
  'onboarding/ProductionAccountIntro.tsx': '727d639dd16b3969df385fb3b41ec99141feb8d8ded460aa5e4366723fc265ff',
  'onboarding/arriveOnce.ts': 'b6d00ed02c7cca6f1dc97703d4a1198f6aa7aa7c1a86cd1692c8705f5f9e7674',
  'onboarding/data.ts': '9037005518a20361fe89cd0215eb999faacd97e4c8ef06047903bc0d4637bf5e',
  'onboarding/extraReads.ts': '7307de75003f07c367e7e9d73c958f65a40b1934e6f34e7d9664344b7caf6c61',
  'onboarding/icons.ts': '51958fd6c47166a9e2849198aefefb7b4e5ad954a09c681ea32dfd6ba342a9d1',
  'onboarding/intent.ts': '0111ac4a418eb8a77ffa856e0de499e6943c311529f6622b9e1a562c1f1045fa',
  'onboarding/onboarding.css': '7d682daa0fb21ebb9ef3a0f0351b7c9daa1a6edd26b02e3bb243f181a50ff46c',
  'onboarding/screens/AddPlace.tsx': '0c0cbb7ee3374fd0130c0e7de9d51957246a7a23b37def011584114b1ab317f8',
  'onboarding/screens/Purpose.tsx': '57f03edc68f55ab25543ed6f7757a3fa1ac87fba5b2f17c8e6f1312d4cbb967b',
  'onboarding/screens/See.tsx': '2ea5bf1f6e1062a9b86435c379919285244e26582384484da588ceb046f1265f',
  'onboarding/screens/Start.tsx': '86d8904823966c1011e71231eda0f77583b593a956a3787cd199177d8252b9d2',
  'onboarding/screens/Watch.tsx': '2c231126c924696f030977e26d09036accbd714d225bf5e8c88dad441b932cd9',
  'onboarding/screens/WeekChart.tsx': '06e543b28c1161005b57af66a786ef3900bbe23df36dad26ccbc577ea8dcf037',
  'onboarding/screens/Windows.tsx': 'c37d19c11caecf722b6516a802aff1e0f3589441246599ba0c00b8edef69bf8b',
  'onboarding/screens/addPlace.css': 'b9c14fc05fd84f21d75e056ad13cad395de6b2df6d8928678aec164e07da877e',
  'onboarding/screens/addPlaceMessages.ts': 'c5f21f196dcdc4eb6764b306466050cb393dd940178a2cba46d9fd4f387c2c04',
  'onboarding/screens/stackWhenClipped.ts': 'b6ece818b52eb20562bdcb38d0f95c0ecf337af7d487a8e886e24e913757267b',
  'onboarding/screens/startCopy.ts': 'ec022d3dff4dfd53092c53666d12c784eee396bfd5e0df82764dfbef2ec32787',
  'onboarding/shared/chart.ts': '77e5a7697e565fb0fb1c3c464c6c66ae8ac9d10b85e962aa5943d02ede26b069',
  'onboarding/shared/grid.ts': '794f9eac9e5069b9c6cb4082d4aebfab13d2d87bf457d0a56c6a6c38088f222e',
  'onboarding/shared/personas.ts': '641c3a2b6e899e047f05bf8d588e1374d298ee2d22539fa56b0dd79d2bd8e476',
  'onboarding/shared/reads.ts': '48caeb3e4b4e3474417fc4a866c73d5f290e576e293bd88ac67a3cd6b73ad63e',
  'onboarding/shared/stormClass.ts': '0c4adf33682a4c074993bb14861e8f4c3c6e124e3dfc1b1ec5bcab3766c80b00',
  'onboarding/shared/units.ts': 'f16081fab4ca464f9ec6da8f5df2b4dad27f7f5d549522ec1773af3ed29491e3',
  'onboarding/shared/verdict.ts': 'd7e018024198b8734f3acb95d5fcb6be4b7a1a5df6048c0fd0f70368d9ffdafc',
  'onboarding/shared/watch.ts': '8f51001660af482319286c14aabb515c350c0d2d3bf1a759626405f8f73143b6',
  'onboarding/sheetSignal.ts': '25726f372bc967f79c902daaf812a2e825ace6d4a876fca31ae87d247784f7b0',
  'onboarding/stepGate.ts': 'a34dfb236b659083b7fbe9b8b81392c6e3c76888e3c322976137184a433488ae',
  'onboarding/useIntroMapCover.ts': '478dd42c13233856edf1a1fb9693e6782be8550358a472f3442e0bff6a16b55c',
  'onboarding/useIntroScrimWindow.ts': 'cb1f1301c02cd0624f1c8fa6e2b96ef762db3bb3908cd816a8687567d015686f',
  'onboarding/useObData.ts': 'bc108586a6933e9ff655d08bf3db3e0c0945173ccb37dba26ebbfe7184b16a66',
});
export const PUBLIC_COMBINED_SIDECAR = 'assets/weatherx-production-account-build-v1.json';
// Reviewed merged source: Merge pull request #1457 from weatherx-hq/claude/storm-bulletin-units-1218; new-source staging acceptance remains pending.
export const PUBLIC_COMBINED_ATMOS_SHA = '3816bff2ff0b848e62784957d2465ed5f722db7c';

export function assertPublicCombinedReady() {
  assert.match(PUBLIC_COMBINED_ATMOS_SHA, /^[a-f0-9]{40}$/);
  assert.ok(!/^0+$/.test(PUBLIC_COMBINED_ATMOS_SHA),
    'combined public beta requires an exact reviewed Atmos master SHA');
  return PUBLIC_COMBINED_ATMOS_SHA;
}

function exact(value, names) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), [...names].sort());
}
const SHA = /^[a-f0-9]{64}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// fusionLearned and pages are the exact receipt entries public-combined-learned-v1 expects; every other caller passes
// nothing, so a combined build that carries one of them is refused.
export function validateCombinedBuild(receipt, files, fusionLearned = null, pages = {}) {
  assert.deepEqual(receipt?.buildProfile, {
    ...LANE_B_CONTRACT.buildReceipt,
    wind100: PUBLIC_COMBINED_WIND100_RECEIPT,
    localeBeta: PUBLIC_COMBINED_LOCALE_RECEIPT,
    ...(fusionLearned === null ? {} : {fusionLearned}),
    ...pages,
  }, 'combined production Lab build receipt differs');
  assert.ok(Array.isArray(files));
  const inventory = new Map(files.map(file => [file.path, file]));
  assert.equal(inventory.size, files.length);
  const sidecarFile = inventory.get(PUBLIC_COMBINED_SIDECAR);
  assert.ok(sidecarFile, 'production account build sidecar is required');
  const sidecarBytes = Buffer.from(sidecarFile.base64, 'base64');
  assert.ok(sidecarBytes.length > 0 && sidecarBytes.length <= 64 * 1024);
  assert.equal(sidecarFile.sha256, digest(sidecarBytes));
  const sidecar = JSON.parse(sidecarBytes);
  exact(sidecar, ['schemaVersion', 'profile', 'reviewedSourcesSha256',
    'accountChunks', 'billingUiEnabled', 'intro']);
  assert.equal(sidecar.schemaVersion, 1);
  assert.equal(sidecar.profile, 'production-account-billing-v1');
  assert.equal(sidecar.billingUiEnabled, false, 'billing UI must remain off');
  exact(sidecar.intro, ['enabled', 'sourceSha256', 'reviewedSourcesSha256', 'chunks']);
  assert.equal(sidecar.intro.enabled, true);
  assert.equal(sidecar.intro.sourceSha256, PUBLIC_COMBINED_INTRO_SOURCE_SHA256);
  assert.deepEqual(sidecar.intro.reviewedSourcesSha256, PUBLIC_COMBINED_ONBOARDING_SOURCES,
    'onboarding sidecar source hashes differ from the reviewed production graph');
  assert.ok(Array.isArray(sidecar.intro.chunks) && sidecar.intro.chunks.length >= 1
    && sidecar.intro.chunks.length <= 64,
  'one to 64 production onboarding chunks are required');
  assert.ok(Array.isArray(sidecar.accountChunks) && sidecar.accountChunks.length > 0
    && sidecar.accountChunks.length <= 8);
  assert.deepEqual(sidecar.reviewedSourcesSha256, PUBLIC_COMBINED_ACCOUNT_SOURCES,
    'account sidecar source hashes differ from the reviewed production sources');
  const seenChunks = new Set();
  for (const chunk of [...sidecar.accountChunks, ...sidecar.intro.chunks]) {
    exact(chunk, ['path', 'bytes', 'sha256']);
    assert.match(chunk.path, /^assets\/[A-Za-z0-9._-]+\.js$/);
    assert.ok(!seenChunks.has(chunk.path), 'duplicate production account or intro chunk');
    seenChunks.add(chunk.path);
    assert.match(chunk.sha256, SHA);
    assert.ok(Number.isSafeInteger(chunk.bytes) && chunk.bytes > 0);
    const file = inventory.get(chunk.path);
    assert.ok(file, `sidecar chunk missing from candidate: ${chunk.path}`);
    assert.equal(file.bytes, chunk.bytes);
    assert.equal(file.sha256, chunk.sha256);
    assert.equal(digest(Buffer.from(file.base64, 'base64')), chunk.sha256);
  }
  return sidecar;
}
