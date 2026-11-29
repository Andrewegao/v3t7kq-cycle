import assert from 'node:assert/strict';
import test from 'node:test';
import { bootstrap } from '../tools/edition-bootstrap.mjs';
import { ACCOUNT, pagesApi } from '../tools/edition-pages-api.mjs';
import { products, projectState, REPO } from '../tools/edition-targets.mjs';

const id = '11111111-1111-4111-8111-111111111111';
function setup(product = 'sea', exists = false) {
  const { project, host } = products[product],
    path = '/' + project;
  const env = {
    EDITION: product,
    CONFIRM: 'PREPARE:' + project + ':' + host,
    GITHUB_JOB: 'bootstrap',
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: REPO,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_WORKFLOW_REF: REPO + '/.github/workflows/edition-pages-bootstrap.yml@refs/heads/main',
    UI_ISOLATION_APPROVED: 'true',
    UI_RELEASES_ENABLED: 'true',
    UI_DEPLOYMENT_HOLD_UNTIL: '2026-01-01',
  };
  const p = {
    id,
    name: project,
    subdomain: project + '.pages.dev',
    domains: [project + '.pages.dev'],
    production_branch: 'main',
    source: null,
    canonical_deployment: null,
    latest_deployment: null,
    deployment_configs: { production: { env_vars: {}, compatibility_flags: [] } },
  };
  const state = { exists, p, deployments: [], domains: [], writes: [] };
  async function api(url, body) {
    if (body) state.writes.push({ url, body });
    if (url === path && !body) return state.exists ? p : null;
    if (url === '' && body) {
      state.exists = true;
      return p;
    }
    if (url === path + '/deployments?page=1&per_page=1') return state.deployments;
    if (url === path + '/domains' && !body) return state.domains;
    if (url === path + '/domains' && body) {
      state.domains = [{ name: host, status: 'pending' }];
      p.domains.push(host);
      return state.domains[0];
    }
    if (url === path + '/domains/' + host) return state.domains[0];
    throw Error('unexpected API operation');
  }
  return { env, state, api };
}
for (const product of ['sea', 'air']) {
  test(
    product + ' bootstrap projects exactly two allowlisted writes and safely resumes an empty matching project',
    async () => {
      const { env, state, api } = setup(product);
      const { project, host } = products[product];
      const result = await bootstrap(env, api);
      assert.deepEqual(result, { project, projectId: id, domain: host, status: 'pending' });
      assert.deepEqual(state.writes, [
        { url: '', body: { name: project, production_branch: 'main' } },
        { url: '/' + project + '/domains', body: { name: host } },
      ]);
      state.writes = [];
      assert.deepEqual(await bootstrap(env, api), result);
      assert.deepEqual(state.writes, []);
    },
  );
}
test('resumes an empty Direct Upload project whose response omits Git source and deployment fields', async () => {
  const { env, state, api } = setup('sea', true);
  delete state.p.source;
  delete state.p.latest_deployment;
  delete state.p.canonical_deployment;
  state.p.deployment_configs = { production: { env_vars: null }, preview: { env_vars: null } };
  const { project, host } = products.sea;
  const result = await bootstrap(env, api);
  assert.deepEqual(result, { project, projectId: id, domain: host, status: 'pending' });
  assert.deepEqual(state.writes, [{ url: '/' + project + '/domains', body: { name: host } }]);
  state.writes = [];
  assert.deepEqual(await bootstrap(env, api), result);
  assert.deepEqual(state.writes, []);
});
test('nonempty, wrongly attached, Git-integrated and privileged projects are left untouched', async () => {
  for (const change of [
    (s) => (s.p.production_branch = 'other'),
    (s) => (s.p.source = { type: 'github' }),
    (s) => (s.p.source = {}),
    (s) => (s.p.deployment_configs.preview = { env_vars: { PRIVATE: { type: 'secret_text' } } }),
    (s) => (s.p.latest_deployment = {}),
    (s) => (s.deployments = [{}]),
    (s) => (s.domains = [{ name: 'other.example' }]),
    (s) => s.p.domains.push('extra.example'),
    (s) => (s.p.deployment_configs.production.env_vars = { PAYMENT: { type: 'secret_text' } }),
    (s) => (s.p.deployment_configs.production.env_vars = { TRANSPORT_VISITOR_CODE: { type: 'secret_text' } }),
    (s) => (s.p.deployment_configs.production.services = { app: {} }),
    (s) => (s.p.name = 'weatherx-road'),
    (s) => (s.p.id = 'invalid'),
    (s) => (s.p.canonical_deployment = {}),
  ]) {
    const { env, state, api } = setup('sea', true);
    change(state);
    await assert.rejects(() => bootstrap(env, api));
    assert.deepEqual(state.writes, []);
  }
});
test('owner confirmation, repo, workflow, event, branch and release enablement gate every mutation', async () => {
  for (const [key, val] of Object.entries({
    EDITION: 'road',
    CONFIRM: 'PREPARE',
    GITHUB_REPOSITORY: 'elsewhere',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF: 'refs/heads/other',
    GITHUB_WORKFLOW_REF: 'other',
    GITHUB_JOB: 'release',
    UI_RELEASES_ENABLED: 'false',
    UI_ISOLATION_APPROVED: 'false',
    UI_DEPLOYMENT_HOLD_UNTIL: '2999-01-01',
  })) {
    const { env, api, state } = setup();
    env[key] = val;
    await assert.rejects(() => bootstrap(env, api));
    assert.deepEqual(state.writes, []);
  }
});
test('only the authenticated documented not-found response permits creation', async () => {
  const env = { EDITION: 'sea', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, SEA_PRODUCTION_PAGES_TOKEN: 'test-only' };
  const api = (status, payload) =>
    pagesApi(env, 'sea', async (url, init) => {
      assert.equal(
        url,
        'https://api.cloudflare.com/client/v4/accounts/' + ACCOUNT + '/pages/projects/weatherx-sea',
      );
      assert.equal(init.redirect, 'error');
      return Response.json(payload, { status });
    })('/weatherx-sea', undefined, true);
  assert.equal(await api(404, { success: false, errors: [{ code: 8000007 }] }), null);
  for (const status of [403, 404, 429, 500])
    await assert.rejects(() => api(status, { success: false, errors: [{ code: 999 }] }));
  await assert.rejects(() => api(404, { success: false, errors: [{ code: 8000007 }, { code: 999 }] }));
  assert.throws(() => pagesApi({ ...env, CLOUDFLARE_ACCOUNT_ID: 'wrong' }, 'sea'));
});
test('bootstrap cannot substitute another project UUID', () => {
  const { state } = setup();
  assert.throws(() => projectState(state.p, { product: 'sea', projectId: id.replace('1', 'a') }, false));
});
