// Production counterpart of Atmos edition-preview-evidence.mjs. Operates on public bytes only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateReceipt } from './edition-release.mjs';
import { products } from './edition-targets.mjs';

export async function capture(url, type, limit, status = 200, request = fetch) {
  const r = await request(url, {
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: { accept: type },
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(r.status, status, 'unexpected HTTP status');
  assert.equal(r.headers.get('content-type')?.split(';')[0].trim().toLowerCase(), type);
  return boundedBody(r, limit);
}

async function boundedBody(r, limit) {
  const chunks = [];
  let n = 0;
  for await (const chunk of r.body) {
    n += chunk.length;
    assert.ok(n <= limit, 'response exceeds limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function hosted(product, origin, sourceSha, expectedReceipt, request = fetch) {
  const target = products[product];
  const hostname = new URL(origin).hostname;
  assert.ok(
    origin === 'https://' + target.host ||
      (/^[a-f0-9]{8}$/.test(hostname.split('.')[0]) &&
        hostname === hostname.split('.')[0] + '.' + target.project + '.pages.dev' &&
        origin === 'https://' + hostname),
  );
  const read = (path, type, limit, status) => capture(origin + path, type, limit, status, request);
  const json = async (path, limit, status) => JSON.parse(await read(path, 'application/json', limit, status));
  const receipt = validateReceipt(product, sourceSha, await json('/health/release.json', 16384));
  if (expectedReceipt) assert.deepEqual(receipt, expectedReceipt, 'served release differs from sealed release');
  const index = await read('/', 'text/html', 1024 * 1024);
  assert.equal(createHash('sha256').update(index).digest('hex'), receipt.indexSha256);
  const titles = [...index.toString('utf8').matchAll(/<title>([^<]*)<\/title>/gi)].map((m) => m[1]);
  assert.deepEqual(titles, [product === 'sea' ? 'WeatherX Sea' : 'WeatherX Air']);
  for (const path of ['/data/__weatherx_release_probe_missing__.json', '/pricing', '/api/billing/checkout']) {
    assert.equal((await json(path, 16384, 404))?.error?.code, 'not_found');
  }
  // The production overlay alone implements this relay. An empty same-origin POST is
  // rejected locally before the shared verifier; no access code or credential is used.
  const door = await request(origin + '/api/road-access', {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    headers: { Origin: origin },
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(door.status, 401, 'access relay must refuse an anonymous empty submission');
  assert.match(door.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(JSON.parse(await boundedBody(door, 16384)), { error: 'bad-access-code' });
  if (product === 'sea') {
    const obs = await json('/data-atmos/buoys/stations.json', 2 * 1024 * 1024);
    assert.ok(
      Number.isFinite(Date.parse(obs.newest_record_at)) &&
        Array.isArray(obs.stations) &&
        obs.stations.some(
          (s) =>
            typeof s.id === 'string' &&
            Number.isFinite(s.lat) &&
            Number.isFinite(s.lon) &&
            Number.isFinite(Date.parse(s.obs_time)),
        ),
    );
  } else {
    for (const [kind, raw, time] of [
      ['metar', 'rawOb', 'reportTime'],
      ['taf', 'rawTAF', 'issueTime'],
    ]) {
      const rows = await json('/api/wx?kind=' + kind + '&ids=ZBAA', 65536);
      assert.ok(
        Array.isArray(rows) &&
          rows.some(
            (s) =>
              s.icaoId === 'ZBAA' &&
              typeof s[raw] === 'string' &&
              s[raw].includes('ZBAA') &&
              Number.isFinite(Date.parse(s[time])),
          ),
      );
    }
  }
  return receipt;
}
