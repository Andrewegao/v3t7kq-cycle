// Production counterpart of Atmos edition-preview-evidence.mjs. Operates on public bytes only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { validateReceipt } from './edition-release.mjs';
import { products } from './edition-targets.mjs';

const RETRY_DELAYS = [2000, 5000];
const GATEWAY_ERRORS = new Set([502, 503, 504]);
const TRANSIENT_CODES = new Set([
  'EAI_AGAIN',
  'ECONNRESET',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

class UnexpectedStatus extends Error {}
function expectStatus(response, expected) {
  if (response.status === expected) return;
  void response.body?.cancel().catch(() => {});
  throw new UnexpectedStatus('unexpected HTTP status');
}

export class HostedProbeFailure extends Error {
  constructor(endpoint, reason, status, attempt) {
    super(endpoint + ': ' + reason + (status === null ? '' : ' HTTP ' + status));
    this.probe = { endpoint, reason, status, attempt };
  }
}

export async function capture(url, type, limit, status = 200, request = fetch) {
  const r = await request(url, {
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: { accept: type },
    signal: AbortSignal.timeout(15000),
  });
  expectStatus(r, status);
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

export async function hosted(product, origin, sourceSha, expectedReceipt, request = fetch, options = {}) {
  const target = products[product];
  const hostname = new URL(origin).hostname;
  assert.ok(
    origin === 'https://' + target.host ||
      (/^[a-f0-9]{8}$/.test(hostname.split('.')[0]) &&
        hostname === hostname.split('.')[0] + '.' + target.project + '.pages.dev' &&
        origin === 'https://' + hostname),
  );
  // One budget for the new immutable deployment. Repeating a late TAF read never repeats the
  // preceding receipt, negative probes or anonymous access POST.
  const retry = options.newlyPublished === true && hostname !== target.host;
  const wait = options.wait ?? sleep;
  let retries = 0;
  async function probe(endpoint, check) {
    for (let attempt = 1; ; attempt++) {
      let status = null;
      const tracked = async (url, init) => {
        const response = await request(url, init);
        status = response.status;
        return response;
      };
      try {
        return await check(tracked);
      } catch (error) {
        const transientTransport =
          error?.name === 'TimeoutError' || TRANSIENT_CODES.has(error?.cause?.code) || TRANSIENT_CODES.has(error?.code);
        const wrongStatus = error instanceof UnexpectedStatus;
        if (
          retry &&
          endpoint !== 'access' &&
          retries < RETRY_DELAYS.length &&
          (transientTransport || (wrongStatus && GATEWAY_ERRORS.has(status)))
        ) {
          await wait(RETRY_DELAYS[retries++]);
          continue;
        }
        // Assertions and parser/transport messages can contain complete response text. Export
        // only an endpoint chosen below, a category, a numeric status and this endpoint's attempt.
        let reason = status === null ? 'request-failed' : 'invalid-response';
        if (wrongStatus) reason = 'http-status';
        if (transientTransport) reason = 'transport';
        throw new HostedProbeFailure(endpoint, reason, status, attempt);
      }
    }
  }
  const json = async (path, limit, status, read) =>
    JSON.parse(await capture(origin + path, 'application/json', limit, status, read));
  const receipt = await probe('receipt', async (read) => {
    const value = validateReceipt(product, sourceSha, await json('/health/release.json', 16384, 200, read));
    if (expectedReceipt) assert.deepEqual(value, expectedReceipt, 'served release differs from sealed release');
    return value;
  });
  await probe('index', async (read) => {
    const index = await capture(origin + '/', 'text/html', 1024 * 1024, 200, read);
    assert.equal(createHash('sha256').update(index).digest('hex'), receipt.indexSha256);
    const titles = [...index.toString('utf8').matchAll(/<title>([^<]*)<\/title>/gi)].map((m) => m[1]);
    assert.deepEqual(titles, [product === 'sea' ? 'WeatherX Sea' : 'WeatherX Air']);
  });
  for (const [endpoint, path] of [
    ['missing-data', '/data/__weatherx_release_probe_missing__.json'],
    ['pricing', '/pricing'],
    ['billing-route', '/api/billing/checkout'],
  ]) {
    await probe(endpoint, async (read) => assert.equal((await json(path, 16384, 404, read))?.error?.code, 'not_found'));
  }
  // This empty same-origin POST must be rejected locally. Do not repeat it.
  await probe('access', async (read) => {
    const door = await read(origin + '/api/road-access', {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers: { Origin: origin },
      signal: AbortSignal.timeout(15000),
    });
    expectStatus(door, 401);
    assert.match(door.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(JSON.parse(await boundedBody(door, 16384)), { error: 'bad-access-code' });
  });
  if (product === 'sea') {
    await probe('buoys', async (read) => {
      const obs = await json('/data-atmos/buoys/stations.json', 2 * 1024 * 1024, 200, read);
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
    });
  } else {
    for (const [kind, raw, time] of [
      ['metar', 'rawOb', 'reportTime'],
      ['taf', 'rawTAF', 'issueTime'],
    ]) {
      await probe(kind, async (read) => {
        const rows = await json('/api/wx?kind=' + kind + '&ids=ZBAA', 65536, 200, read);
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
      });
    }
  }
  return receipt;
}
