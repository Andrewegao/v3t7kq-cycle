#!/usr/bin/env node
// Writes tests/fixtures/ui-release-environments.json: the canonical build and receipt-verification environments
// (tools/ui-release.mjs publicBuildEnvironment and receiptVerificationEnvironment) of every release profile that
// existed before public-combined-learned-v1, over a fixed set of ambient environments without a learned name.
//   node tests/fixtures/ui-release-environments.generate.mjs [checkout] > tests/fixtures/ui-release-environments.json
// [checkout] defaults to this repository. The committed fixture was generated from a checkout of origin/main
// 287eddd99600ed214a87edc98f233098cff50043 (the commit before the learned profile existed); the same command on the
// commit that added the profile prints the same bytes. tests/ui-public-combined-learned.mjs reads the inputs from
// the fixture, recomputes both environments with this repository's tools and compares them with deepEqual.
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';

const checkout = resolve(process.argv[2] ?? fileURLToPath(new URL('../../', import.meta.url)));
const load = name => import(pathToFileURL(resolve(checkout, 'tools', name)).href);
const {profileFor} = await load('ui-staging-models.mjs');
const {receiptVerificationEnvironment, publicBuildEnvironment} = await load('ui-release.mjs');

const selectionText = 'm4 snapshot selection bytes\n';
const sha = value => createHash('sha256').update(value).digest('hex');
// Every profile that existed before the learned one: [selection, selection bytes as UTF-8 text or null].
const profiles = {
  none: ['none', null],
  'release-roster-core-v1': ['release-roster-core-v1', null],
  'release-roster-core-br11-v1': ['release-roster-core-br11-v1', null],
  'release-roster-core-account-v1': ['release-roster-core-account-v1', null],
  'release-roster-core-tc-v1': ['release-roster-core-tc-v1', null],
  'production-account-billing-v1': ['production-account-billing-v1', null],
  'production-account-ru-kk-beta-v1': ['production-account-ru-kk-beta-v1', null],
  'production-account-ru-kk-wind100-onboarding-v2': ['production-account-ru-kk-wind100-onboarding-v2', null],
  'hash-selection': [sha(selectionText), selectionText],
};
// Ambient environments without a learned name. The second mirrors the ui-staging.yml build job's env block.
const ambients = {
  empty: {},
  'workflow-build-job': {
    UI_BUILDS_ENABLED: 'true', ATMOS_SHA: 'a'.repeat(40), GITHUB_ACTIONS: 'true', RUNNER_TEMP: '/tmp/runner',
    VITE_FUSION_CALIBRATION_ENABLED: '0', VITE_PLATFORM_ACCOUNT: '0', VITE_PRO_PROTO: '0',
    VITE_MODEL_EXPANSION_QUALIFICATION: '0', VITE_MODEL_LOCAL_BASE: '', VITE_STAGING_MODEL_ADMISSION: '0',
    VITE_STAGING_MODEL_SELECTION_SHA256: '', WX_GROUND_QUALIFICATION_SCOPE: 'staging-qualification-only',
    STAGING_WIND100_UI_ENABLED: '', STAGING_WIND100_UI_CATALOG_ID: '', STAGING_WIND100_UI_RUN_ID: '',
    STAGING_WIND100_UI_SELECTION_SHA256: '', STAGING_WIND100_UI_DYNAMIC: '',
  },
  hostile: {
    KEEP: 'yes', VITE_PRO_BILLING: '1', VITE_PRO_PROTO: '1', VITE_ACCOUNT_INTRO: '1', VITE_LOCALE_BETA: '1',
    VITE_PLATFORM_ACCOUNT: '1', VITE_PLATFORM_DATA_AUTH: 'enforce', VITE_TC_MODELS: '1',
    VITE_FUSION_V2_PREVIEW: '1', VITE_FUSION_V2_MAP: '1', ATMOS_ROAD_PUBLIC_RELEASE: '1',
    ATMOS_STAGING_ACCOUNT_PROFILE: 'staging-account-v1', ATMOS_PRODUCTION_ACCOUNT_PROFILE: 'other',
    VITE_PRODUCTION_WIND100: '1', ATMOS_PUBLIC_WIND100_RELEASE: '1', VITE_MODEL_LOCAL_BASE: '/x',
  },
};

const sorted = object => Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]]));
const environments = Object.fromEntries(Object.entries(profiles).map(([name, [selection, text]]) => {
  const profile = profileFor(selection), bytes = text === null ? null : {bytes: Buffer.from(text)};
  const each = make => Object.fromEntries(Object.entries(ambients).map(([ambient, env]) => [ambient, sorted(make(profile, {...env}))]));
  return [name, {receipt: each((p, env) => receiptVerificationEnvironment(p, env)),
    build: each((p, env) => publicBuildEnvironment(p, bytes, env))}];
}));
process.stdout.write(`${JSON.stringify({ambients, profiles, environments}, null, 2)}\n`);
