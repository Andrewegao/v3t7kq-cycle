import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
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

function fixture(previous = 'initial') {
  const { ctx, receipt } = candidate('sea', previous);
  const prior = {
    id: oldId,
    source: oldSha,
    message: 'previous',
    origin: 'https://aaaaaaaa.weatherx-sea.pages.dev',
  };
  const next = {
    id: newId,
    source: sha,
    message: 'WeatherX sea release 123/1 ' + ctx.controllerSha,
    origin: 'https://bbbbbbbb.weatherx-sea.pages.dev',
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
for (const product of ['sea', 'air'])
  test(product + ' hosted proof checks actual report shape, exact shell and empty gate rejection', async () => {
    const { receipt, index } = candidate(product),
      origin = 'https://' + products[product].host;
    const req = async (url, options) => {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(new URL(url).origin, origin);
      const p = new URL(url).pathname;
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
      if (p === '/data-atmos/buoys/stations.json')
        return Response.json({
          newest_record_at: '2026-11-28',
          stations: [{ id: 'example', lon: 1, lat: 2, obs_time: '2026-11-28' }],
        });
      if (p === '/api/wx')
        return Response.json([
          { icaoId: 'ZBAA', rawOb: 'ZBAA', rawTAF: 'ZBAA', reportTime: '2026-11-28', issueTime: '2026-11-28' },
        ]);
      return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    };
    assert.deepEqual(await hosted(product, origin, sha, receipt, req), receipt);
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
