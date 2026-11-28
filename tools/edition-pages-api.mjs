import assert from 'node:assert/strict';
export const ACCOUNT = 'a89f9a1af485021fbc60a68b163c7c6e';
export function pagesApi(env, request = fetch) {
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.ok(env.CLOUDFLARE_API_TOKEN, 'protected Pages credential required');
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + ACCOUNT + '/pages/projects';
  return async (path, body, allowMissingProject = false) => {
    const response = await request(base + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + env.CLOUDFLARE_API_TOKEN,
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
