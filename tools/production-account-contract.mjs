// Final Lane B artifact contract consumed by the Cycle release-safety lane.
//
// This file is deliberately the only place where the controller assumes the reviewed
// Atmos account/billing contract. Finalizing this artifact contract does not activate
// the separate production mutation controller; its trust policy remains fail-closed.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

export const PRODUCTION_ACCOUNT_REQUEST = 'production-account-billing-v1';
export const PRODUCTION_ACCOUNT_APPROVAL = 'production-account-billing-v1';
export const ATMOS_INTEGRATION_CANDIDATE_SHA = '6fcec22638f6696be71daa2f2e974ebc4b24318e';
export const PRODUCTION_ANALYTICS_D1_ID = 'e7247173-c23d-4989-b29e-f95939c820fe';
export const STAGING_PLATFORM_D1_ID = '9501827a-7e4c-4249-806b-d45d5857d9e5';

// Area links: the database and the sign-in service each site may be connected to. An empty databaseId means that the
// database is not made yet: that site then accepts today's settings only. The setup in Atmos (ops/areas/setup.mjs) reads
// these lines on main, so each site keeps its one line in exactly this form. This list is not part of LANE_B_CONTRACT:
// a release profile's identity does not depend on it.
export const AREA_LINKS = Object.freeze({
  staging: Object.freeze({databaseId: '8a14ef30-28bc-406f-add0-ca3318c73aa8', worker: 'weatherx-platform-edge-staging'}),
  production: Object.freeze({databaseId: '', worker: 'weatherx-platform-edge-production'}),
});
// The one secret, the one database and the one service the setup adds, all in the project's main context.
export const AREA_LINKS_NAMES = Object.freeze({secret: 'WX_ADMIN_EMAILS', database: 'WX_AREAS', service: 'WX_ACCOUNT'});

const ROUTES = Object.freeze([
  'weatherx.org/api/platform/health',
  'weatherx.org/api/platform/aircraft-world',
  'weatherx.org/api/platform/auth/*',
  'weatherx.org/api/platform/billing/*',
  'weatherx.org/api/platform/saved-*',
  'weatherx.org/api/v1/*',
  'weatherx.org/cdn/*',
  'weatherx.org/api/tc/*',
  'weatherx.org/api/gdacs/*',
  'weatherx.org/api/eonet/*',
]);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  assert.ok(value === null || ['string', 'number', 'boolean'].includes(typeof value), 'contract contains a noncanonical value');
  if (typeof value === 'number') assert.ok(Number.isFinite(value), 'contract contains a non-finite number');
  return JSON.stringify(value);
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

export const LANE_B_CONTRACT = deepFreeze({
  schemaVersion: 1,
  contractVersion: 'lane-b-account-contract-v1',
  status: 'final',
  blockingReason: null,
  requiredAtmosSourceSha: ATMOS_INTEGRATION_CANDIDATE_SHA,
  requiredAtmosControllerSha: ATMOS_INTEGRATION_CANDIDATE_SHA,
  target: {
    cloudflareAccountId: 'a89f9a1af485021fbc60a68b163c7c6e',
    workerName: 'weatherx-platform-edge-production',
    pagesProject: 'atmos-platform',
    origin: 'https://weatherx.org',
    databaseName: 'weatherx-platform-production',
    routes: ROUTES,
  },
  modes: {
    authMode: 'observe',
    billingMode: 'enabled',
    billingPurchaseMode: 'closed',
    dataAuthMode: 'public',
    stripeEnvironment: 'live',
  },
  approvedStripePriceIds: {
    subscription: 'price_1UA0Cn39WPddPFCrdPeA2MTN',
    pass: 'price_1UA0Cn39WPddPFCrgulrbJlW',
  },
  pagesRuntime: {
    always_use_latest_compatibility_date: false,
    build_image_major_version: 3,
    usage_model: 'standard',
  },
  pagesBindings: {
    production: {
      env_vars: {
        AI_ACCESS_CODE: {type: 'secret_text'},
        AI_ACCESS_CODE_CENTRAL: {type: 'secret_text'},
        AI_API_KEY: {type: 'secret_text'},
        FORECAST_FALLBACK_ACCESS: {type: 'secret_text'},
      },
      d1_databases: {WX_ANALYTICS: {id: PRODUCTION_ANALYTICS_D1_ID}},
    },
    preview: {
      env_vars: {},
      d1_databases: {WX_ANALYTICS: {id: PRODUCTION_ANALYTICS_D1_ID}},
    },
  },
  // These are the currently reviewed staging/test Price identifiers. Their
  // appearance anywhere in a production plan or Pages payload is an immediate refusal.
  forbiddenStripePriceIds: [
    'price_1U6XNWPKEj1zQ5ScUsQsdCgp',
    'price_1U6et6PKEj1zQ5Sco1gMbGLe',
  ],
  buildReceipt: {
    product: 'lab',
    platformAccount: '1',
    platformDataAuth: 'public',
    accountRelease: 'production-account-billing-v1',
  },
});

export const LANE_B_CONTRACT_DIGEST = createHash('sha256')
  .update(canonical(LANE_B_CONTRACT))
  .digest('hex');

export function assertLaneBContractReady({allowProvisional = false} = {}) {
  assert.match(LANE_B_CONTRACT_DIGEST, /^[a-f0-9]{64}$/);
  if (LANE_B_CONTRACT.status !== 'final') {
    assert.equal(allowProvisional, true,
      `Lane B contract remains provisional (${LANE_B_CONTRACT_DIGEST}); live release use is blocked`);
    assert.equal(LANE_B_CONTRACT.status, 'provisional');
    assert.equal(LANE_B_CONTRACT.requiredAtmosSourceSha, ATMOS_INTEGRATION_CANDIDATE_SHA);
    assert.equal(LANE_B_CONTRACT.requiredAtmosControllerSha, ATMOS_INTEGRATION_CANDIDATE_SHA);
  }
  return LANE_B_CONTRACT;
}

function strings(value, path = '$', rows = []) {
  if (typeof value === 'string') rows.push({path, value});
  else if (Array.isArray(value)) value.forEach((item, index) => strings(item, `${path}[${index}]`, rows));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) strings(item, `${path}.${key}`, rows);
  }
  return rows;
}

export function assertProductionIdentifiers(value) {
  for (const {path, value: text} of strings(value)) {
    const lower = text.toLowerCase();
    assert.doesNotMatch(lower, /(?:^|[._:/-])staging(?:$|[._:/-])/, `staging identifier is forbidden in production at ${path}`);
    assert.doesNotMatch(lower, /(?:^|[._:/-])(?:stripe[-_])?test(?:$|[._:/-])|(?:sk|pk)_test_/, `test Stripe identifier is forbidden in production at ${path}`);
    assert.ok(!LANE_B_CONTRACT.forbiddenStripePriceIds.includes(text), `known staging Stripe Price is forbidden in production at ${path}`);
  }
  return value;
}

// The database of this site's area links, or null while the list has none. An entry that names another site's or an
// already used database is refused, so neither site can ever take the other's.
export function areaLinksDatabase(site) {
  assert.ok(Object.hasOwn(AREA_LINKS, site), 'unknown area links site');
  const id = AREA_LINKS[site].databaseId;
  if (id === '') return null;
  assert.match(id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, `the area links database of ${site} is not a database identity`);
  const others = Object.keys(AREA_LINKS).filter(name => name !== site).map(name => AREA_LINKS[name].databaseId);
  assert.ok(![...others, PRODUCTION_ANALYTICS_D1_ID, STAGING_PLATFORM_D1_ID].includes(id),
    `the area links database of ${site} is already another database's identity`);
  return id;
}

const plainRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const areaLinksPlaces = config => [['env_vars', AREA_LINKS_NAMES.secret], ['d1_databases', AREA_LINKS_NAMES.database],
  ['services', AREA_LINKS_NAMES.service]].filter(([field, name]) => plainRecord(config?.[field]) && Object.hasOwn(config[field], name));
export const areaLinksConnected = config => areaLinksPlaces(config).length > 0;

// A site's main context with its area links taken out, for the caller to check against today's rules. None of the three
// names: the same object back. Otherwise all three, each exactly as the setup writes it, or refused. Never prints a value.
export function withoutAreaLinks(site, config) {
  const places = areaLinksPlaces(config);
  if (places.length === 0) return config;
  const id = areaLinksDatabase(site);
  assert.ok(id !== null, `area links are not known for ${site}: its AREA_LINKS entry is empty`);
  assert.equal(places.length, 3, `Pages ${site} requires the complete area links settings or none of them`);
  const secret = config.env_vars[AREA_LINKS_NAMES.secret];
  assert.ok(plainRecord(secret) && secret.type === 'secret_text' && Object.keys(secret).every(key => key === 'type' || key === 'value')
    && (!Object.hasOwn(secret, 'value') || typeof secret.value === 'string'),
  `Pages ${site} env_vars.${AREA_LINKS_NAMES.secret} is not a protected secret`);
  const database = config.d1_databases[AREA_LINKS_NAMES.database];
  assert.ok(plainRecord(database) && Object.keys(database).join(',') === 'id' && database.id === id,
    `Pages ${site} d1_databases.${AREA_LINKS_NAMES.database} is not the approved area links database`);
  // The same reading as the setup's: no environment named is the main one, and no entrypoint is the Worker itself.
  const service = config.services[AREA_LINKS_NAMES.service];
  assert.ok(plainRecord(service) && Object.keys(service).every(key => ['service','environment','entrypoint'].includes(key))
    && service.service === AREA_LINKS[site].worker
    && [undefined, null, '', 'production'].includes(service.environment)
    && [undefined, null, ''].includes(service.entrypoint),
  `Pages ${site} services.${AREA_LINKS_NAMES.service} is not the approved area links service`);
  const rest = {...config};
  for (const [field, name] of places) {
    rest[field] = Object.fromEntries(Object.entries(config[field]).filter(([key]) => key !== name));
  }
  if (Object.keys(rest.services).length === 0) delete rest.services;
  return rest;
}

// Accepts today's exact settings, or exactly those plus the complete area links of production.
export function validateProductionPagesConfiguration(payload) {
  assert.ok(payload && typeof payload === 'object' && !Array.isArray(payload), 'Pages configuration payload is required');
  assert.deepEqual(Object.keys(payload).sort(), ['deployment_configs'], 'Pages payload fields differ from the exact schema');
  assertProductionIdentifiers(payload);
  assert.ok(payload.deployment_configs && typeof payload.deployment_configs === 'object'
    && !Array.isArray(payload.deployment_configs), 'Pages deployment configurations are required');
  assert.deepEqual(Object.keys(payload.deployment_configs).sort(), ['preview','production'],
    'production and preview Pages contexts are both required');
  const secret = payload.deployment_configs.production?.env_vars?.[AREA_LINKS_NAMES.secret];
  assert.ok(!plainRecord(secret) || !Object.hasOwn(secret, 'value'),
    `Pages production.env_vars.${AREA_LINKS_NAMES.secret} may contain only its protected type reference`);
  const today = {deployment_configs: {production: withoutAreaLinks('production', payload.deployment_configs.production),
    preview: payload.deployment_configs.preview}};
  const projection = {deployment_configs: {}};
  for (const context of ['production','preview']) {
    const config = today.deployment_configs[context];
    assert.ok(config && typeof config === 'object' && !Array.isArray(config), `Pages ${context} configuration is required`);
    assert.deepEqual(Object.keys(config).sort(),
      ['always_use_latest_compatibility_date','build_image_major_version','compatibility_date',
        'compatibility_flags','d1_databases','env_vars','fail_open','usage_model'].sort(),
      `Pages ${context} fields differ from the exact runtime schema`);
    assert.equal(config.compatibility_date, '2026-06-23', `Pages ${context} compatibility date changed`);
    assert.deepEqual(config.compatibility_flags, [], `Pages ${context} compatibility flags changed`);
    assert.equal(typeof config.fail_open, 'boolean', `Pages ${context} fail_open is invalid`);
    for (const [name, value] of Object.entries(LANE_B_CONTRACT.pagesRuntime)) {
      assert.deepEqual(config[name], value, `Pages ${context} ${name} changed`);
    }
    const expected = LANE_B_CONTRACT.pagesBindings[context];
    const envVars = config.env_vars ?? {};
    assert.ok(envVars && typeof envVars === 'object' && !Array.isArray(envVars), `Pages ${context} env_vars are invalid`);
    assert.deepEqual(Object.keys(envVars).sort(), Object.keys(expected.env_vars).sort(),
      `Pages ${context} env_var names differ from the exact production allowlist`);
    for (const [name, approved] of Object.entries(expected.env_vars)) {
      const entry = envVars[name];
      assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), `Pages ${context}.env_vars.${name} is invalid`);
      assert.deepEqual(Object.keys(entry).sort(), ['type'], `Pages ${context}.env_vars.${name} may contain only its protected type reference`);
      assert.equal(entry.type, approved.type, `Pages ${context}.env_vars.${name} type changed`);
    }
    const databases = config.d1_databases ?? {};
    assert.ok(databases && typeof databases === 'object' && !Array.isArray(databases), `Pages ${context} D1 bindings are invalid`);
    assert.deepEqual(Object.keys(databases).sort(), Object.keys(expected.d1_databases).sort(),
      `Pages ${context} D1 binding names differ from the exact production allowlist`);
    for (const [name, approved] of Object.entries(expected.d1_databases)) {
      const entry = databases[name];
      assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), `Pages ${context}.d1_databases.${name} is invalid`);
      assert.deepEqual(Object.keys(entry).sort(), ['id'], `Pages ${context}.d1_databases.${name} shape changed`);
      assert.equal(entry.id, approved.id, `Pages ${context}.d1_databases.${name} identity changed`);
    }
    projection.deployment_configs[context] = {
      always_use_latest_compatibility_date: config.always_use_latest_compatibility_date,
      build_image_major_version: config.build_image_major_version,
      compatibility_date: config.compatibility_date,
      compatibility_flags: structuredClone(config.compatibility_flags),
      fail_open: config.fail_open,
      usage_model: config.usage_model,
      env_vars: structuredClone(config.env_vars),
      d1_databases: structuredClone(config.d1_databases),
    };
  }
  assert.ok(!productionContractCanonical(payload).includes(STAGING_PLATFORM_D1_ID),
    'staging D1 identity is forbidden in production Pages configuration');
  assert.equal(productionContractCanonical(today), productionContractCanonical(projection),
    'Pages payload differs from its exact canonical projection');
  return payload;
}

export function productionPagesConfigurationProjection(payload) {
  validateProductionPagesConfiguration(payload);
  return structuredClone(payload);
}

export function productionContractCanonical(value) {
  return canonical(value);
}
