import { parseWorkflow } from '../tools/workflow-inventory.mjs';
import { ACCOUNT, pagesApi } from '../tools/edition-pages-api.mjs';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  context,
  envelope,
  main,
  sourceIdentity,
  transport,
  validateReceipt,
} from '../tools/edition-release.mjs';
import { hosted } from '../tools/edition-hosted.mjs';
import { publish } from '../tools/edition-publish.mjs';
import { products, projectState, REPO } from '../tools/edition-targets.mjs';
import { safePath } from '../tools/ui-candidate.mjs';

const sha = 'a'.repeat(40),
  oldSha = 'b'.repeat(40);
const oldId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  newId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  projectId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const hash = (data) => createHash('sha256').update(data).digest('hex');
const row = (path, body) => ({
  path,
  bytes: Buffer.byteLength(body),
  base64: Buffer.from(body).toString('base64'),
  sha256: hash(body),
});
function candidate(product = 'sea', previous = 'initial') {
  const ctx = {
    product,
    project: products[product].project,
    projectId,
    sourceSha: sha,
    controllerSha: 'c'.repeat(40),
    runId: '123',
    attempt: '1',
    previous,
  };
  const title = product === 'sea' ? 'WeatherX Sea' : 'WeatherX Air',
    index = '<title>' + title + '</title>';
  const routes = JSON.stringify({
    version: 1,
    include: ['/api', '/cdn', '/data', '/data-atmos', '/pricing', '/admin-door', '/__road_access'].flatMap(
      (p) => [p, p + '/*'],
    ),
    exclude: [],
  });
  const worker = 'export default {};';
  const files = [
    row('index.html', index),
    row('_routes.json', routes),
    row('_worker.js', worker),
    row('.well-known/security.txt', 'Contact: fixture'),
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
  const sum = createHash('sha256');
  for (const r of files)
    sum
      .update(r.path + '\0' + r.bytes + '\0')
      .update(Buffer.from(r.base64, 'base64'))
      .update('\0');
  const shellSha256 = sum.digest('hex');
  const receipt = {
    schemaVersion: 3,
    gitSha: sha,
    purpose: product + '-production-shell-v1',
    host: products[product].host,
    releaseId: product + '-production-' + sha + '-' + shellSha256,
    indexSha256: hash(index),
    workerSha256: hash(worker),
    routesSha256: hash(routes),
    shellSha256,
    shellBytes: files.reduce((x, r) => x + r.bytes, 0),
    shellFileCount: files.length,
    buildProfile: {
      product,
      platformAccount: '0',
      platformDataAuth: 'public',
      proBilling: '0',
      proProto: '0',
      accountIntro: '0',
    },
  };
  files.push(row('health/release.json', JSON.stringify(receipt)));
  return { ctx, files, receipt, index };
}
const keys = generateKeyPairSync('rsa', {
  modulusLength: 3072,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
for (const product of ['sea', 'air']) {
  test(product + ' sealed build is bound to every input, full content and production-only flags', () => {
    const c = candidate(product),
      codec = transport(c.ctx),
      e = envelope(c.files, c.ctx),
      key = randomBytes(32).toString('hex');
    const build = codec.packBuild(e, keys.publicKey);
    const restored = codec.unseal(codec.seal(codec.unpackBuild(build, keys.privateKey), key), key);
    assert.deepEqual(restored, e);
    for (const change of [
      { sourceSha: oldSha },
      { controllerSha: oldSha },
      { previous: oldId },
      { projectId: oldId },
      { attempt: '2' },
      { runId: '124' },
      { product: product === 'sea' ? 'air' : 'sea' },
    ])
      assert.throws(() => transport({ ...c.ctx, ...change }).unpackBuild(build, keys.privateKey));
    for (const change of [
      { schemaVersion: 2 },
      { purpose: product + '-staging-shell-v1' },
      { host: 'weatherx.org' },
      { buildProfile: { ...c.receipt.buildProfile, proBilling: '1' } },
      { buildProfile: { ...c.receipt.buildProfile, platformAccount: '1' } },
      { releaseId: 'preview' },
    ])
      assert.throws(() => validateReceipt(product, sha, { ...c.receipt, ...change }));
    const tampered = c.files.map((f) => (f.path === '_worker.js' ? row('_worker.js', 'changed') : f));
    assert.throws(() => envelope(tampered, c.ctx));
    assert.throws(() => envelope([...c.files, row('assets/unreviewed.js', '1')], c.ctx));
    for (const path of ['.well-known/other', '.well-known/security.txt.bak', '.git/config', '.env'])
      assert.throws(() => safePath(path, true));
    assert.throws(() => safePath('.well-known/security.txt'));
  });
}
test('workflow/run and confirmation cannot be borrowed from another target', () => {
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: REPO,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: REPO + '/.github/workflows/edition-production-release.yml@refs/heads/main',
    GITHUB_JOB: 'build',
    EDITION: 'sea',
    ATMOS_SHA: sha,
    GITHUB_SHA: oldSha,
    PROJECT_ID: projectId,
    PREVIOUS: 'initial',
    CONFIRM: 'RELEASE-SEA:' + sha,
    GITHUB_RUN_ID: '1',
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_TEMP: '/tmp',
  };
  assert.equal(context(env, 'build').product, 'sea');
  for (const [key, value] of Object.entries({
    EDITION: 'road',
    GITHUB_REF: 'other',
    GITHUB_JOB: 'release',
    CONFIRM: 'RELEASE-AIR:' + sha,
    ATMOS_SHA: 'master',
    PROJECT_ID: 'unknown',
    PREVIOUS: '',
    GITHUB_WORKFLOW_REF: 'elsewhere',
  }))
    assert.throws(() => context({ ...env, [key]: value }, 'build'));
});

function fixture(previous = 'initial', product = 'sea') {
  const { ctx, receipt } = candidate(product, previous);
  const prior = {
    id: oldId,
    source: oldSha,
    message: 'previous',
    origin: 'https://aaaaaaaa.' + ctx.project + '.pages.dev',
  };
  const next = {
    id: newId,
    source: sha,
    message: 'WeatherX ' + product + ' release 123/1 ' + ctx.controllerSha,
    origin: 'https://bbbbbbbb.' + ctx.project + '.pages.dev',
  };
  const s = {
    current: previous === 'initial' ? null : prior,
    uploads: 0,
    fuses: 0,
    rollbacks: 0,
    success: null,
    incident: null,
  };
  const io = {
    clear: async () => {},
    snapshot: async () => s.current,
    productionList: async () => [],
    ancestor: () => {},
    previousReceipt: async () => ({ old: true }),
    hosted: async () => {},
    verifyCustom: async () => {},
    upload: async () => {
      s.uploads++;
      s.current = next;
    },
    waitNew: async () => s.current,
    rollback: async (from, to) => {
      assert.equal(from, oldId);
      assert.equal(to, newId);
      s.rollbacks++;
      s.current = prior;
    },
    incident: async (value) => {
      s.fuses++;
      s.incident = value;
    },
    success: async (value) => {
      s.success = value;
    },
  };
  return { ctx, receipt, s, prior, next, io };
}
for (const previous of ['initial', oldId]) {
  test('verified hosted receipt and canonical ID for ' + previous, async () => {
    const { ctx, receipt, s, io } = fixture(previous);
    const result = await publish(ctx, receipt, io);
    assert.equal(result.status, 'passed');
    assert.equal(result.previousDeploymentId, previous === 'initial' ? null : oldId);
    assert.equal(result.candidateDeploymentId, newId);
    assert.equal(s.fuses, 0);
    assert.equal(s.uploads, 1);
  });
  test('failed custom host cannot yield success for ' + previous, async () => {
    const { ctx, receipt, s, io } = fixture(previous);
    io.verifyCustom = async () => {
      throw Error();
    };
    await assert.rejects(() => publish(ctx, receipt, io));
    assert.equal(s.success, null);
    assert.equal(s.fuses, 1);
    assert.equal(s.rollbacks, previous === 'initial' ? 0 : 1);
    assert.equal(
      s.incident.recovery,
      previous === 'initial' ? 'no-previous-deployment' : 'restored-and-verified',
    );
  });
}
test('empty canonical without empty production history is insufficient; mismatches refuse before upload', async () => {
  for (const change of [
    (x) => {
      x.io.productionList = async () => [{}];
    },
    (x) => {
      x.io.snapshot = async () => x.prior;
    },
    (x) => {
      x.io.clear = async () => {
        throw Error();
      };
    },
    (x) => {
      let i = 0;
      x.io.snapshot = async () => (i++ ? x.prior : null);
    },
    (x) => {
      x.io.productionList = async () => {
        throw Error('provider unavailable');
      };
    },
  ]) {
    const x = fixture();
    change(x);
    await assert.rejects(() => publish(x.ctx, x.receipt, x.io));
    assert.equal(x.s.uploads, 0);
  }
  const x = fixture(oldId);
  x.io.ancestor = () => {
    throw Error();
  };
  await assert.rejects(() => publish(x.ctx, x.receipt, x.io));
  assert.equal(x.s.uploads, 0);
});
test('ambiguous upload, a displaced candidate, receipt write failure and failed rollback never publish success', async () => {
  for (const change of [
    (x) => {
      x.io.upload = async () => {
        x.s.current = x.next;
        throw Error();
      };
    },
    (x) => {
      x.next.message = 'another release';
    },
    (x) => {
      x.io.verifyCustom = async () => {
        x.s.current = x.prior;
      };
    },
    (x) => {
      x.io.success = async () => {
        throw Error();
      };
    },
    (x) => {
      x.io.verifyCustom = async () => {
        throw Error();
      };
      x.io.rollback = async () => {
        throw Error();
      };
    },
    (x) => {
      x.io.waitNew = async () => {
        throw Error();
      };
    },
  ]) {
    const x = fixture(oldId);
    change(x);
    await assert.rejects(() => publish(x.ctx, x.receipt, x.io));
    assert.equal(x.s.success, null);
    assert.equal(x.s.fuses, 1);
  }
});
for (const product of ['sea', 'air']) {
  test(product + ' release admits only the optional encrypted production visitor binding', () => {
    const { ctx } = candidate(product);
    const project = products[product].project;
    const host = products[product].host;
    const metadata = {
      id: ctx.projectId, name: project, subdomain: project + '.pages.dev',
      domains: [project + '.pages.dev', host], production_branch: 'main',
    };
    const sealed = { TRANSPORT_VISITOR_CODE: { type: 'secret_text' } };
    const state = (production, preview = {}, options = { allowVisitorCode: true }) =>
      projectState({ ...metadata, deployment_configs: { production, preview } }, ctx, true, options);
    for (const env_vars of [null, {}, sealed, { TRANSPORT_VISITOR_CODE: { type: 'secret_text', value: '' } }]) {
      assert.equal(state({ env_vars }), null);
    }
    const marker = 'private-fixture-must-stay-out-of-errors';
    for (const env_vars of [
      { TRANSPORT_VISITOR_CODE: { type: 'plain_text', value: marker } },
      { TRANSPORT_VISITOR_CODE: { type: 'secret_text', value: { nested: marker } } },
      { TRANSPORT_VISITOR_CODE: { type: 'secret_text', extra: marker } },
      { TRANSPORT_VISITOR_CODE: { type: 'secret_text', value: null } },
      { TRANSPORT_VISITOR_CODE: null }, [], marker,
      { ...sealed, AI_ACCESS_CODE_CENTRAL: { type: 'secret_text', value: marker } },
    ]) {
      assert.throws(() => state({ env_vars }), (error) => !String(error).includes(marker));
    }
    assert.throws(() => state({ env_vars: sealed }, { env_vars: sealed }));
    assert.throws(() => state({ env_vars: sealed, services: { PRIVATE: {} } }));
    assert.throws(() => state({ env_vars: sealed }, {}, {})); // Bootstrap still requires an empty project.
  });
}

test('provider binding policy pins canonical identity and rejects unrelated or privileged targets', () => {
  const { ctx } = candidate();
  const deploy = {
    id: newId,
    project_id: projectId,
    project_name: ctx.project,
    environment: 'production',
    latest_stage: { name: 'deploy', status: 'success' },
    url: 'https://bbbbbbbb.weatherx-sea.pages.dev',
    deployment_trigger: { metadata: { branch: 'main', commit_hash: sha, commit_message: 'message' } },
  };
  const p = {
    id: projectId,
    name: ctx.project,
    subdomain: 'weatherx-sea.pages.dev',
    domains: ['weatherx-sea.pages.dev', 'sea.weatherx.org'],
    source: null,
    production_branch: 'main',
    canonical_deployment: deploy,
    deployment_configs: { production: { env_vars: {}, kv_namespaces: {} } },
  };
  assert.equal(projectState(p, ctx, true).id, newId);
  for (const field of [
    'r2_buckets',
    'env_vars',
    'd1_databases',
    'services',
    'durable_object_namespaces',
    'unknown_binding',
  ]) {
    assert.throws(() =>
      projectState(
        { ...p, deployment_configs: { production: { [field]: { PRIVATE: { type: 'secret_text' } } } } },
        ctx,
        true,
      ),
    );
  }
  for (const change of [
    { environment: 'preview' },
    { url: 'https://other.example' },
    { project_id: oldId },
    { deployment_trigger: { metadata: { branch: 'other', commit_hash: sha } } },
  ])
    assert.throws(() => projectState({ ...p, canonical_deployment: { ...deploy, ...change } }, ctx, true));
});
const hostedReports = {
  sea: {
    '/data-atmos/buoys/stations.json': {
      newest_record_at: '2026-11-28',
      stations: [{ id: 'example', lon: 1, lat: 2, obs_time: '2026-11-28' }],
    },
  },
  air: {
    '/api/wx?ids=ZBAA&kind=metar': [{ icaoId: 'ZBAA', rawOb: 'ZBAA', reportTime: '2026-11-28' }],
    '/api/wx?ids=ZBAA&kind=taf': [{ icaoId: 'ZBAA', rawTAF: 'ZBAA', issueTime: '2026-11-28' }],
  },
};
test('every edition has an explicit hosted weather proof fixture', () => {
  assert.deepEqual(Object.keys(hostedReports).sort(), Object.keys(products).sort());
});
test('hosted proof rejects an unregistered edition before making a request', async (t) => {
  const request = t.mock.fn();
  await assert.rejects(hosted('unregistered-fixture', 'https://' + products.air.host, sha, null, request));
  assert.equal(request.mock.callCount(), 0);
});
for (const [product, reports] of Object.entries(hostedReports))
  test(product + ' hosted proof checks actual report shape, exact shell and empty gate rejection', async () => {
    const { receipt, index } = candidate(product),
      origin = 'https://' + products[product].host;
    const observations = [];
    const req = async (url, options) => {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      const endpoint = new URL(url);
      assert.equal(endpoint.origin, origin);
      const p = endpoint.pathname;
      if (p === '/health/release.json') return Response.json(receipt);
      if (p === '/') return new Response(index, { headers: { 'content-type': 'text/html' } });
      if (p === '/api/road-access') {
        assert.equal(options.method, 'POST');
        assert.equal(options.headers.Origin, origin);
        return Response.json(
          { error: 'bad-access-code' },
          { status: 401, headers: { 'cache-control': 'no-store' } },
        );
      }
      endpoint.searchParams.sort();
      const report = p + endpoint.search;
      if (Object.hasOwn(reports, report)) {
        observations.push(report);
        return Response.json(reports[report]);
      }
      return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    };
    assert.deepEqual(await hosted(product, origin, sha, receipt, req), receipt);
    assert.deepEqual(observations.sort(), Object.keys(reports).sort());
    await assert.rejects(() =>
      hosted(product, origin, sha, receipt, async (u, o) =>
        new URL(u).pathname === '/'
          ? new Response('stale', { headers: { 'content-type': 'text/html' } })
          : req(u, o),
      ),
    );
    let contacted = false;
    await assert.rejects(() =>
      hosted(product, 'https://deadbeef.fake.' + products[product].project + '.pages.dev', sha, receipt, () => {
        contacted = true;
      }),
    );
    assert.equal(contacted, false);
    await assert.rejects(() => hosted(product, 'https://weatherx.org', sha, receipt, req));
  });
const immutableOrigin = 'https://bbbbbbbb.weatherx-air.pages.dev';
function immutableProof(inject) {
  const { receipt, index } = candidate('air');
  const counts = new Map();
  const waits = [];
  const request = async (url, options) => {
    const u = new URL(url);
    const path = u.pathname + u.search;
    assert.equal(u.origin, immutableOrigin);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    counts.set(path, (counts.get(path) ?? 0) + 1);
    const replacement = inject(path, counts.get(path), options);
    if (replacement) return replacement;
    if (path === '/health/release.json') return Response.json(receipt);
    if (path === '/') return new Response(index, { headers: { 'content-type': 'text/html' } });
    if (path === '/api/road-access') {
      assert.equal(options.method, 'POST');
      assert.equal(options.body, undefined);
      return Response.json({ error: 'bad-access-code' }, { status: 401, headers: { 'cache-control': 'no-store' } });
    }
    u.searchParams.sort();
    const rows = hostedReports.air[u.pathname + u.search];
    return rows ? Response.json(rows) : Response.json({ error: { code: 'not_found' } }, { status: 404 });
  };
  const run = (newlyPublished = true) =>
    hosted('air', immutableOrigin, sha, receipt, request, {
      newlyPublished,
      wait: async (ms) => {
        waits.push(ms);
      },
    });
  return { run, counts, waits };
}

test('two transient immutable reads retry only their own GET and never repeat admission or upload', async () => {
  const first = '/health/release.json',
    later = '/api/wx?kind=taf&ids=ZBAA';
  const probe = immutableProof((path, attempt) => {
    if (attempt === 1 && path === first)
      throw new TypeError('private-provider-detail', { cause: { code: 'EAI_AGAIN' } });
    if (attempt === 1 && path === later) return new Response('private-provider-message', { status: 503 });
  });
  const transaction = fixture('initial', 'air');
  transaction.io.hosted = async (origin, source, receipt, options) => {
    assert.equal(origin, immutableOrigin);
    assert.equal(source, sha);
    assert.equal(receipt.host, 'air.weatherx.org');
    assert.equal(options.newlyPublished, true);
    await probe.run();
  };
  await publish(transaction.ctx, transaction.receipt, transaction.io);
  assert.equal(transaction.s.uploads, 1);
  assert.equal(transaction.s.fuses, 0);
  assert.deepEqual(probe.waits, [2000, 5000]);
  assert.equal(probe.counts.get(first), 2);
  assert.equal(probe.counts.get(later), 2);
  assert.equal(probe.counts.get('/api/road-access'), 1);
});

test('release-wide retry bound and incident receipt preserve only safe diagnostic fields', async () => {
  const probe = immutableProof((path, attempt) => {
    if (path === '/health/release.json' && attempt === 1) return new Response(null, { status: 504 });
    if (path === '/api/wx?kind=taf&ids=ZBAA') return new Response('sensitive-provider-detail', { status: 502 });
  });
  const transaction = fixture('initial', 'air');
  transaction.io.hosted = () => probe.run();
  await assert.rejects(publish(transaction.ctx, transaction.receipt, transaction.io), (err) => {
    assert.match(err.message, /verify-immutable/);
    assert.doesNotMatch(err.message, /sensitive-provider-detail/);
    return true;
  });
  assert.equal(transaction.s.uploads, 1);
  assert.equal(transaction.s.fuses, 1);
  assert.equal(transaction.s.success, null);
  assert.equal(transaction.s.incident.recovery, 'no-previous-deployment');
  assert.deepEqual(transaction.s.incident.probe, { endpoint: 'taf', reason: 'http-status', status: 502, attempt: 2 });
  assert.deepEqual(probe.waits, [2000, 5000]);
  assert.equal(probe.counts.get('/api/road-access'), 1);
});

test('incorrect content, missing artifacts, access failures and unknown transport errors fail once', async () => {
  for (const [path, fail, endpoint, reason, status] of [
    ['/health/release.json', () => Response.json({}, { status: 404 }), 'receipt', 'http-status', 404],
    [
      '/health/release.json',
      () => Response.json({ untrusted: 'sensitive-provider-detail' }),
      'receipt',
      'invalid-response',
      200,
    ],
    [
      '/',
      () => new Response('sensitive-provider-detail', { headers: { 'content-type': 'text/html' } }),
      'index',
      'invalid-response',
      200,
    ],
    ['/pricing', () => new Response('sensitive-provider-detail', { status: 403 }), 'pricing', 'http-status', 403],
    [
      '/api/road-access',
      () => new Response('sensitive-provider-detail', { status: 503 }),
      'access',
      'http-status',
      503,
    ],
    ['/api/wx?kind=metar&ids=ZBAA', () => Response.json([]), 'metar', 'invalid-response', 200],
    [
      '/api/wx?kind=taf&ids=ZBAA',
      () => new Response('sensitive-provider-detail', { headers: { 'content-type': 'application/json' } }),
      'taf',
      'invalid-response',
      200,
    ],
    [
      '/health/release.json',
      () => {
        throw Error('sensitive-provider-detail');
      },
      'receipt',
      'request-failed',
      null,
    ],
  ]) {
    const probe = immutableProof((p) => (p === path ? fail() : null));
    await assert.rejects(probe.run(), (err) => {
      assert.deepEqual(err.probe, { endpoint, reason, status, attempt: 1 });
      assert.doesNotMatch(err.stack, /sensitive-provider-detail/);
      return true;
    });
    assert.deepEqual(probe.waits, []);
    assert.equal(probe.counts.get(path), 1);
  }
});
test('healthy immutable checks use one request per endpoint and ordinary reads have no retry budget', async () => {
  const healthy = immutableProof(() => null);
  await healthy.run();
  assert.equal(healthy.counts.size, 8);
  assert.ok([...healthy.counts.values()].every((attempts) => attempts === 1));
  assert.deepEqual(healthy.waits, []);
  const ordinary = immutableProof(() => new Response(null, { status: 503 }));
  await assert.rejects(ordinary.run(false), (err) => {
    assert.deepEqual(err.probe, { endpoint: 'receipt', reason: 'http-status', status: 503, attempt: 1 });
    return true;
  });
  assert.deepEqual(ordinary.waits, []);
});

test('body transport interruption retries the same bounded read, while a refused certificate never retries', async () => {
  const failedBody = new ReadableStream({
    start(controller) {
      controller.error(new TypeError('private-detail', { cause: { code: 'UND_ERR_SOCKET' } }));
    },
  });
  const transient = immutableProof((path, n) =>
    path === '/' && n === 1 ? new Response(failedBody, { headers: { 'content-type': 'text/html' } }) : null,
  );
  await transient.run();
  assert.deepEqual(transient.waits, [2000]);
  assert.equal(transient.counts.get('/'), 2);
  assert.equal(transient.counts.get('/health/release.json'), 1);
  const refused = immutableProof(() => {
    throw new TypeError('private-detail', { cause: { code: 'CERT_HAS_EXPIRED' } });
  });
  await assert.rejects(refused.run(), (err) => {
    assert.deepEqual(err.probe, { endpoint: 'receipt', reason: 'request-failed', status: null, attempt: 1 });
    return true;
  });
  assert.deepEqual(refused.waits, []);
});

test('protected workflows separate credentials, pin actions, use empty upload cwd and permit only manually reviewed dispatches', () => {
  for (const file of ['edition-pages-bootstrap', 'edition-production-release']) {
    const s = readFileSync(new URL('../.github/workflows/' + file + '.yml', import.meta.url), 'utf8');
    assert.match(s, /on:\n  workflow_dispatch:/);
    assert.doesNotMatch(s, /^\s*(push|pull_request|workflow_call|schedule|repository_dispatch):/m);
    for (const action of s.matchAll(/uses: (\S+)/g)) assert.match(action[1], /@[a-f0-9]{40}$/);
    assert.match(s, /group: weatherx-\$\{\{ inputs.edition \}\}-production/);
    assert.match(s, /cancel-in-progress: false/);
    if (file.includes('bootstrap')) {
      assert.match(s, /^    environment:\n      name: ui-production$/m);
      assert.doesNotMatch(s, /ATMOS_.*KEY|UI_CANDIDATE_KEY|artifact|wrangler|issues: write/);
      continue;
    }
    const [build, transfer, release] = s.split(/\n  (?:transfer|release):\n/);
    assert.doesNotMatch(build, /UI_CANDIDATE_KEY|UI_BUILD_PRIVATE_KEY|UI_PRODUCTION_PAGES_TOKEN/);
    assert.doesNotMatch(transfer, /UI_PRODUCTION_PAGES_TOKEN|ATMOS_READONLY_KEY|ATMOS_DEPLOY_KEY/);
    assert.match(release, /name: ui-production/);
    assert.match(release, /sparse-checkout:/);
    assert.doesNotMatch(release, /npm ci --prefix atmos\/app|package-edition-production.mjs/);
  }
});

test('build, transfer and restore cross the protected job boundaries with an exact clean master', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'edition-job-')),
    atmos = join(root, 'atmos');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(atmos, 'ops/release'), { recursive: true });
  const { files, receipt } = candidate();
  writeFileSync(join(atmos, 'fixture.json'), JSON.stringify({ files, receipt }));
  writeFileSync(
    join(atmos, 'ops/release/package-edition-production.mjs'),
    `
    import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
    import { resolve, dirname } from 'node:path';
    const [product,sha,dist]=process.argv.slice(-3);
    const { files,receipt }=JSON.parse(readFileSync('fixture.json'));
    if(process.argv.includes('--verify')) {
      if(JSON.parse(readFileSync(resolve(dist,'health/release.json'))).gitSha!==sha)process.exit(1);
    } else for(const row of files) {
      const path=resolve(dist,row.path);mkdirSync(dirname(path),{recursive:true});
      receipt.gitSha=sha;receipt.releaseId=[product,'production',sha,receipt.shellSha256].join('-');
      writeFileSync(path,row.path==='health/release.json'?JSON.stringify(receipt):Buffer.from(row.base64,'base64'));
    }
  `,
  );
  const git = (...args) =>
    execFileSync('git', args, { cwd: atmos, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'master');
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'fixture',
  );
  const head = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/master', head);
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: REPO,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: REPO + '/.github/workflows/edition-production-release.yml@refs/heads/main',
    GITHUB_JOB: 'build',
    GITHUB_SHA: oldSha,
    EDITION: 'sea',
    ATMOS_SHA: head,
    PROJECT_ID: projectId,
    PREVIOUS: 'initial',
    CONFIRM: 'RELEASE-SEA:' + head,
    GITHUB_RUN_ID: '1',
    GITHUB_RUN_ATTEMPT: '1',
    UI_BUILDS_ENABLED: 'true',
    ATMOS_ROOT: atmos,
    RUNNER_TEMP: root,
    HOME: root,
    PATH: process.env.PATH,
  };
  for (const command of ['build', 'transfer', 'restore']) {
    for (const slot of ['SEA_PRODUCTION_PAGES_TOKEN', 'AIR_PRODUCTION_PAGES_TOKEN']) {
      const job = command === 'restore' ? 'release' : command;
      assert.throws(
        () => main(command, { ...env, GITHUB_JOB: job, [slot]: 'synthetic' }),
        /unexpected publishing credential/,
      );
    }
  }
  main('build', { ...env, UI_BUILD_PUBLIC_KEY: keys.publicKey });
  renameSync(join(root, 'edition-build'), join(root, 'edition-build-download'));
  const key = randomBytes(32).toString('hex');
  main('transfer', {
    ...env,
    GITHUB_JOB: 'transfer',
    UI_BUILD_PRIVATE_KEY: keys.privateKey,
    UI_CANDIDATE_KEY: key,
  });
  renameSync(join(root, 'edition-candidate'), join(root, 'edition-candidate-download'));
  const release = {
    ...env,
    GITHUB_JOB: 'release',
    UI_CANDIDATE_KEY: key,
    UI_RELEASES_ENABLED: 'true',
    UI_ISOLATION_APPROVED: 'true',
    UI_DEPLOYMENT_HOLD_UNTIL: '2026-09-01',
  };
  assert.throws(() => main('restore', { ...release, PREVIOUS: oldId }));
  main('restore', release);
  assert.equal(JSON.parse(readFileSync(join(root, 'edition-dist/health/release.json'))).gitSha, head);
  assert.equal(JSON.parse(readFileSync(join(root, 'edition-expected.json'))).projectId, projectId);
  writeFileSync(join(atmos, 'unexpected'), 'dirty');
  assert.throws(() => sourceIdentity(atmos, head));
  rmSync(join(atmos, 'unexpected'));
  git('update-ref', '-d', 'refs/remotes/origin/master');
  assert.throws(() => sourceIdentity(atmos, head));
});

test('the edition uploader has a dedicated integrity lock and no provider routing override', () => {
  const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  const pkg = JSON.parse(read('tools/edition-pages/package.json')),
    lock = JSON.parse(read('tools/edition-pages/package-lock.json'));
  assert.equal(pkg.dependencies.wrangler, '4.100.0');
  assert.equal(lock.packages['node_modules/wrangler'].version, pkg.dependencies.wrangler);
  assert.equal(
    lock.packages['node_modules/wrangler'].integrity,
    'sha512-dSQO7DO+mD6XDzkVWIWBoGLO3yw+lacWSc/KhFvd7pgfpth+kX98qb5SGRHZN8ACCDhhfwzDLXwB6qHsIHhfBg==',
  );
  const publisher = read('tools/edition-publish.mjs');
  assert.match(publisher, /edition-pages\/node_modules\/\.bin\/wrangler/);
  assert.doesNotMatch(publisher, /--force|CLOUDFLARE_API_BASE_URL|platform\/edge\/node_modules/);
});

const editionWrappers = {
  'edition-pages-bootstrap.yml': ['bootstrap', 'edition-bootstrap'],
  'edition-production-release.yml': ['release', 'edition-publish'],
};
const workflows = new URL('../.github/workflows/', import.meta.url);
const protectedSlots = ['SEA_PRODUCTION_PAGES_TOKEN', 'AIR_PRODUCTION_PAGES_TOKEN'];

function assertEditionSteps(name, source) {
  const [jobId, tool] = editionWrappers[name];
  const wf = parseWorkflow(source, name).data;
  assert.deepEqual(Object.keys(wf.on), ['workflow_dispatch']);
  assert.deepEqual(wf.on.workflow_dispatch.inputs.edition.options, ['sea', 'air']);
  assert.equal(wf.jobs[jobId].environment.name, 'ui-production');
  if (jobId === 'release') {
    assert.equal(wf.jobs.build.environment, 'atmos-source-read-ui');
    assert.equal(wf.jobs.transfer.environment, 'ui-staging');
    const keyInput = (job) =>
      wf.jobs[job].steps.find((step) => step.with?.repository === 'weatherx-hq/atmos').with['ssh-key'];
    assert.equal(keyInput('build'), '${{ secrets.ATMOS_READONLY_KEY }}');
    assert.equal(keyInput('release'), '${{ secrets.ATMOS_DEPLOY_KEY }}');
    const transport = (job) =>
      wf.jobs[job].steps.find(
        (step) =>
          step.run === 'node cycle/tools/edition-release.mjs ' + (job === 'release' ? 'restore' : 'transfer'),
      );
    assert.deepEqual(transport('transfer').env, {
      UI_BUILD_PRIVATE_KEY: '${{ secrets.UI_BUILD_PRIVATE_KEY }}',
      UI_CANDIDATE_KEY: '${{ secrets.UI_CANDIDATE_KEY }}',
    });
    assert.deepEqual(transport('release').env, { UI_CANDIDATE_KEY: '${{ secrets.UI_CANDIDATE_KEY }}' });
  }
  assert.doesNotMatch(
    source,
    /secrets\s*\[|secrets:\s*inherit|toJSON\s*\(\s*secrets|secrets\.UI_(?:STAGING|PRODUCTION)_PAGES_TOKEN/i,
  );
  for (const product of ['sea', 'air']) {
    const slot = product.toUpperCase() + '_PRODUCTION_PAGES_TOKEN';
    const steps = wf.jobs[jobId].steps.filter(
      (step) => step.run === 'node cycle/tools/' + tool + '.mjs ' + product,
    );
    assert.equal(steps.length, 1);
    const [step] = steps;
    assert.equal(step.if, "${{ inputs.edition == '" + product + "' }}");
    assert.equal(step.env[slot], '${{ secrets.' + slot + ' }}');
    assert.deepEqual(
      Object.keys(step.env)
        .filter((key) => /TOKEN/i.test(key))
        .sort(),
      jobId === 'release' ? [slot, 'GITHUB_TOKEN'].sort() : [slot],
    );
    assert.equal(step.env.EDITION ?? wf.env?.EDITION, '${{ inputs.edition }}');
    if (jobId === 'release')
      assert.equal(
        step.env.APPROVED_PROJECT_ID,
        '${{ vars.' + product.toUpperCase() + '_PRODUCTION_PAGES_PROJECT_ID }}',
      );
    // Every reference belongs to this one env assignment. Also catches another job, step,
    // action input, job output, artifact, or a second expression that renames the slot.
    assert.equal((source.match(new RegExp('\\b' + slot + '\\b', 'gi')) ?? []).length, 2);
  }
  const secretRefs = source
    .match(/secrets\.[A-Z0-9_]+/g)
    .map((ref) => ref.slice(8))
    .sort();
  const expected =
    jobId === 'bootstrap'
      ? protectedSlots
      : [
          ...protectedSlots,
          'ATMOS_READONLY_KEY',
          'UI_BUILD_PRIVATE_KEY',
          'UI_CANDIDATE_KEY',
          'ATMOS_DEPLOY_KEY',
          'UI_CANDIDATE_KEY',
        ];
  assert.deepEqual(secretRefs, [...expected].sort());
}

test('only the exact protected provider steps may reference either edition Pages credential', () => {
  for (const name of readdirSync(workflows).filter((n) => /\.ya?ml$/.test(n))) {
    const source = readFileSync(new URL(name, workflows), 'utf8');
    if (!Object.hasOwn(editionWrappers, name)) {
      assert.doesNotMatch(source, /\b(?:SEA|AIR)_PRODUCTION_PAGES_TOKEN\b/i, name);
      continue;
    }
    assertEditionSteps(name, source);
    for (const [product, other] of [
      ['sea', 'air'],
      ['air', 'sea'],
    ]) {
      const slot = product.toUpperCase() + '_PRODUCTION_PAGES_TOKEN',
        otherSlot = other.toUpperCase() + '_PRODUCTION_PAGES_TOKEN';
      const ref = '${{ secrets.' + slot + ' }}',
        assignment = slot + ': ' + ref;
      const condition = "inputs.edition == '" + product + "'";
      for (const bad of [
        source.replace(assignment, slot + ': ${{ secrets.' + otherSlot + ' }}'),
        source.replace(ref, '${{ secrets.' + slot + ' || secrets.' + otherSlot + ' }}'),
        source.replace(ref, '${{ secrets[inputs.edition] }}'),
        source.replace(condition, "inputs.edition == '" + other + "'"),
        source.replace('name: ui-production', 'name: ui-staging'),
        source.replace('    steps:\n', '    env:\n      ' + assignment + '\n    steps:\n'),
        source.replace(
          '      - uses: actions/setup-node',
          '      - name: unrelated\n        env:\n          ' +
            assignment +
            '\n        run: echo done\n      - uses: actions/setup-node',
        ),
      ])
        assert.throws(() => assertEditionSteps(name, bad));
    }
  }
});

test('each provider entry requires its own edition slot before any HTTP request', async () => {
  for (const [edition, other] of [
    ['sea', 'air'],
    ['air', 'sea'],
  ]) {
    const slot = edition.toUpperCase() + '_PRODUCTION_PAGES_TOKEN',
      otherSlot = other.toUpperCase() + '_PRODUCTION_PAGES_TOKEN';
    const base = { EDITION: edition, CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
    let calls = 0;
    const fake = async (url, init) => {
      calls++;
      assert.match(url, new RegExp('/pages/projects/weatherx-' + edition + '$'));
      assert.equal(init.headers.Authorization, 'Bearer synthetic-' + edition);
      return Response.json({ success: true, result: {} });
    };
    for (const extra of [
      {},
      { [slot]: '' },
      { [otherSlot]: 'synthetic' },
      { [slot]: 'synthetic', [otherSlot]: 'synthetic' },
      { CLOUDFLARE_API_TOKEN: 'synthetic' },
      { UI_PRODUCTION_PAGES_TOKEN: 'synthetic' },
      { [slot]: 'synthetic', UI_PRODUCTION_PAGES_TOKEN: 'synthetic' },
    ]) {
      assert.throws(() => pagesApi({ ...base, ...extra }, edition, fake));
    }
    const correct = { ...base, [slot]: 'synthetic-' + edition };
    for (const step of [other, undefined, edition.toUpperCase(), 'road'])
      assert.throws(() => pagesApi(correct, step, fake));
    assert.equal(calls, 0);
    const api = pagesApi(correct, edition, fake);
    await assert.rejects(() => api('/weatherx-' + other));
    await assert.rejects(() => api('/weatherx-' + edition + '/../weatherx-' + other + '/domains'));
    await assert.rejects(() => api('', { name: 'weatherx-' + other, production_branch: 'main' }));
    assert.equal(calls, 0);
    await api('/weatherx-' + edition);
    assert.equal(calls, 1);
  }
});
