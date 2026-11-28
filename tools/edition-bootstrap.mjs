import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { REPO, products, UUID, projectState } from './edition-targets.mjs';
import { pagesApi } from './edition-pages-api.mjs';
import { gate } from './ui-candidate.mjs';

export async function bootstrap(env, api) {
  gate(env);
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.GITHUB_JOB, 'bootstrap');
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    REPO + '/.github/workflows/edition-pages-bootstrap.yml@refs/heads/main',
  );
  const product = env.EDITION;
  assert.ok(Object.hasOwn(products, product));
  const { host, project } = products[product];
  assert.equal(env.CONFIRM, 'PREPARE:' + project + ':' + host);
  const path = '/' + project;
  const get = () => api(path);
  let observed = await api(path, undefined, true);
  if (!observed) {
    const created = await api('', { name: project, production_branch: 'main' });
    assert.match(created?.id ?? '', UUID);
    assert.equal(created.name, project);
    observed = await get();
    assert.equal(observed.id, created.id);
  }
  const ctx = { product, projectId: observed?.id };
  assert.match(ctx.projectId ?? '', UUID);
  async function emptyProject(p) {
    assert.equal(projectState(p, ctx, false), null, 'bootstrap requires an empty project');
    assert.ok(p.latest_deployment == null, 'unexpected existing deployment');
    assert.deepEqual(await api(path + '/deployments?page=1&per_page=1'), [], 'unexpected deployment history');
  }
  await emptyProject(observed);
  const domains = await api(path + '/domains');
  assert.ok(
    Array.isArray(domains) && domains.every((d) => d.name === host) && domains.length <= 1,
    'unrelated custom domain',
  );
  if (!domains.length) {
    await emptyProject(await get());
    const created = await api(path + '/domains', { name: host });
    assert.equal(created?.name, host);
  }
  await emptyProject(await get());
  const domain = await api(path + '/domains/' + host);
  assert.equal(domain.name, host);
  assert.ok(['initializing', 'pending', 'active'].includes(domain.status), 'custom domain association failed');
  return { project, projectId: ctx.projectId, domain: host, status: domain.status };
}
if (resolve(process.argv[1] ?? '') === import.meta.filename) {
  try {
    const api = pagesApi(process.env, process.argv[2]);
    const receipt = await bootstrap(process.env, api);
    console.log(JSON.stringify(receipt));
  } catch {
    console.error('Pages bootstrap refused or result unconfirmed. Inspect the exact project before retrying.');
    process.exitCode = 1;
  }
}
