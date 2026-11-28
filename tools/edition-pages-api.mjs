import assert from 'node:assert/strict';
import { products } from './edition-targets.mjs';
export const ACCOUNT = 'a89f9a1af485021fbc60a68b163c7c6e';
const slots = { sea: 'SEA_PRODUCTION_PAGES_TOKEN', air: 'AIR_PRODUCTION_PAGES_TOKEN' };

export function editionPagesToken(env, stepEdition) {
  assert.ok(
    Object.hasOwn(slots, stepEdition) && stepEdition === env.EDITION,
    'edition credential step mismatch',
  );
  const expected = slots[stepEdition];
  for (const key of [
    ...Object.values(slots),
    'CLOUDFLARE_API_TOKEN',
    'UI_PRODUCTION_PAGES_TOKEN',
    'UI_STAGING_PAGES_TOKEN',
  ]) {
    if (key !== expected) assert.ok(!Object.hasOwn(env, key), 'unexpected credential slot in edition step');
  }
  assert.ok(typeof env[expected] === 'string' && env[expected].trim(), 'edition Pages credential required');
  return env[expected];
}

export function pagesApi(env, stepEdition, request = fetch) {
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  const token = editionPagesToken(env, stepEdition);
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + ACCOUNT + '/pages/projects';
  const project = products[stepEdition].project;
  const projectPath = new URL(base + '/' + project).pathname;
  return async (path, body, allowMissingProject = false) => {
    const target = new URL(base + path);
    if (path === '') {
      assert.deepEqual(body, { name: project, production_branch: 'main' });
    } else {
      assert.ok(
        target.pathname === projectPath || target.pathname.startsWith(projectPath + '/'),
        'wrong edition Pages project',
      );
    }
    const response = await request(target.href, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      assert.ok(length <= 1024 * 1024, 'oversize Pages response');
      chunks.push(chunk);
    }
    const payload = JSON.parse(Buffer.concat(chunks));
    if (
      allowMissingProject &&
      response.status === 404 &&
      payload.success === false &&
      Array.isArray(payload.errors) &&
      payload.errors.length > 0 &&
      payload.errors.every((error) => error.code === 8000007)
    )
      return null;
    if (!response.ok || payload.success !== true)
      throw Error('Pages request refused (HTTP ' + response.status + ')');
    return payload.result;
  };
}
