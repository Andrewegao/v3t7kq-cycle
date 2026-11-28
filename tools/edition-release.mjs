import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { editionTransport } from './edition-transport.mjs';
import { gate, MAX_BYTES, PROFILE, readTree, validateFiles } from './ui-candidate.mjs';

import { REPO, SHA, UUID, products } from './edition-targets.mjs';

export function context(env, job) {
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.GITHUB_REPOSITORY, REPO);
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    REPO + '/.github/workflows/edition-production-release.yml@refs/heads/main',
  );
  assert.equal(env.GITHUB_JOB, job);
  assert.ok(Object.hasOwn(products, env.EDITION), 'unknown edition');
  assert.match(env.ATMOS_SHA ?? '', SHA);
  assert.match(env.GITHUB_SHA ?? '', SHA);
  assert.equal(env.CONFIRM, 'RELEASE-' + env.EDITION.toUpperCase() + ':' + env.ATMOS_SHA);
  assert.match(env.PROJECT_ID ?? '', UUID, 'approved Pages project UUID required');
  assert.ok(env.PREVIOUS === 'initial' || UUID.test(env.PREVIOUS), 'explicit Pages predecessor required');
  for (const key of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) assert.match(env[key] ?? '', /^[1-9][0-9]{0,19}$/);
  assert.match(env.RUNNER_TEMP ?? '', /^\//);
  return {
    product: env.EDITION,
    project: products[env.EDITION].project,
    sourceSha: env.ATMOS_SHA,
    projectId: env.PROJECT_ID,
    previous: env.PREVIOUS,
    controllerSha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
  };
}

export function validateReceipt(product, sha, receipt) {
  assert.ok(Object.hasOwn(products, product));
  assert.match(sha ?? '', SHA);
  assert.deepEqual(
    Object.keys(receipt).sort(),
    [
      'buildProfile',
      'gitSha',
      'host',
      'indexSha256',
      'purpose',
      'releaseId',
      'routesSha256',
      'schemaVersion',
      'shellBytes',
      'shellFileCount',
      'shellSha256',
      'workerSha256',
    ].sort(),
  );
  assert.equal(receipt.schemaVersion, 3);
  assert.equal(receipt.gitSha, sha);
  assert.equal(receipt.host, products[product].host);
  assert.equal(receipt.purpose, product + '-production-shell-v1');
  assert.deepEqual(receipt.buildProfile, {
    product,
    platformAccount: '0',
    platformDataAuth: 'public',
    proBilling: '0',
    proProto: '0',
    accountIntro: '0',
  });
  for (const key of ['indexSha256', 'workerSha256', 'routesSha256', 'shellSha256'])
    assert.match(receipt[key], /^[0-9a-f]{64}$/);
  for (const key of ['shellBytes', 'shellFileCount'])
    assert.ok(Number.isSafeInteger(receipt[key]) && receipt[key] > 0);
  assert.equal(receipt.releaseId, [product, 'production', sha, receipt.shellSha256].join('-'));
  return receipt;
}

export function envelope(files, ctx) {
  const { digest: artifactDigest } = validateFiles(files, PROFILE, true);
  const items = new Map(files.map((row) => [row.path, row]));
  const bytes = (path) => Buffer.from(items.get(path).base64, 'base64');
  const receipt = validateReceipt(ctx.product, ctx.sourceSha, JSON.parse(bytes('health/release.json')));
  assert.equal(items.get('index.html').sha256, receipt.indexSha256);
  assert.equal(items.get('_worker.js').sha256, receipt.workerSha256);
  assert.equal(items.get('_routes.json').sha256, receipt.routesSha256);
  const reserved = ['/api', '/cdn', '/data', '/data-atmos', '/pricing', '/admin-door', '/__road_access'];
  assert.deepEqual(JSON.parse(bytes('_routes.json')), {
    version: 1,
    include: reserved.flatMap((path) => [path, path + '/*']),
    exclude: [],
  });
  const shell = createHash('sha256');
  let size = 0;
  for (const path of [...items.keys()].sort()) {
    if (path === 'health/release.json') continue;
    assert.ok(!/^(?:pricing(?:[./]|$)|data(?:-atmos)?\/)/i.test(path), 'disallowed production shell file');
    const row = items.get(path);
    shell
      .update(path + '\0' + row.bytes + '\0')
      .update(bytes(path))
      .update('\0');
    size += row.bytes;
  }
  assert.equal(receipt.shellSha256, shell.digest('hex'));
  assert.equal(receipt.shellFileCount, files.length - 1);
  assert.equal(receipt.shellBytes, size);
  return { kind: 'weatherx-edition-production-v1', ...ctx, artifactDigest, files };
}

export function transport(ctx) {
  const target = products[ctx.product];
  return editionTransport(
    ctx.product,
    Buffer.from(target.build),
    Buffer.from(target.candidate),
    (candidate) => {
      const computed = envelope(candidate.files, ctx);
      assert.deepEqual(Object.keys(candidate).sort(), Object.keys(computed).sort());
      for (const [key, value] of Object.entries(computed))
        if (key !== 'files') assert.equal(candidate[key], value, 'candidate ' + key + ' mismatch');
      return computed;
    },
  );
}

export function sourceIdentity(atmos, sha) {
  const git = (...args) => execFileSync('git', args, { cwd: atmos, encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), sha);
  assert.equal(git('rev-parse', 'refs/remotes/origin/master'), sha, 'release must pin exact observed master');
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '', 'Atmos source must be clean');
}

function readOnlyFile(directory, name) {
  assert.deepEqual(readdirSync(directory), [name]);
  const path = resolve(directory, name),
    stat = lstatSync(path);
  assert.ok(stat.isFile() && stat.size > 0 && stat.size <= MAX_BYTES * 2 + 1024);
  return readFileSync(path);
}

export function main(command, env = process.env) {
  assert.ok(['build', 'transfer', 'restore'].includes(command));
  const ctx = context(env, command === 'restore' ? 'release' : command);
  const codec = transport(ctx);
  for (const key of [
    'CLOUDFLARE_API_TOKEN',
    'UI_PRODUCTION_PAGES_TOKEN',
    'UI_STAGING_PAGES_TOKEN',
    'SEA_PRODUCTION_PAGES_TOKEN',
    'AIR_PRODUCTION_PAGES_TOKEN',
  ])
    assert.ok(!Object.hasOwn(env, key), 'unexpected publishing credential');
  const dir = (name) => resolve(env.RUNNER_TEMP, 'edition-' + name);
  if (command === 'build') {
    assert.equal(env.UI_BUILDS_ENABLED, 'true');
    assert.ok(!env.UI_BUILD_PRIVATE_KEY && !env.UI_CANDIDATE_KEY);
    const atmos = resolve(env.ATMOS_ROOT);
    sourceIdentity(atmos, ctx.sourceSha);
    const dist = dir('build-dist');
    const pack = resolve(atmos, 'ops/release/package-edition-production.mjs');
    const clean = { PATH: env.PATH, HOME: env.HOME, CI: 'true' };
    for (const args of [[], ['--verify']])
      execFileSync(process.execPath, [pack, ...args, ctx.product, ctx.sourceSha, dist], {
        cwd: atmos,
        env: clean,
        stdio: 'inherit',
      });
    const candidate = envelope(readTree(dist, PROFILE, true), ctx);
    mkdirSync(dir('build'), { mode: 0o700 });
    writeFileSync(resolve(dir('build'), 'build.bin'), codec.packBuild(candidate, env.UI_BUILD_PUBLIC_KEY), {
      flag: 'wx',
      mode: 0o600,
    });
  } else if (command === 'transfer') {
    const candidate = codec.unpackBuild(
      readOnlyFile(dir('build-download'), 'build.bin'),
      env.UI_BUILD_PRIVATE_KEY,
    );
    mkdirSync(dir('candidate'), { mode: 0o700 });
    writeFileSync(resolve(dir('candidate'), 'candidate.bin'), codec.seal(candidate, env.UI_CANDIDATE_KEY), {
      flag: 'wx',
      mode: 0o600,
    });
  } else {
    gate(env);
    assert.ok(!env.UI_BUILD_PRIVATE_KEY);
    sourceIdentity(resolve(env.ATMOS_ROOT), ctx.sourceSha);
    const candidate = codec.unseal(
      readOnlyFile(dir('candidate-download'), 'candidate.bin'),
      env.UI_CANDIDATE_KEY,
    );
    const dist = dir('dist');
    mkdirSync(dist, { mode: 0o700 });
    for (const row of candidate.files) {
      const full = resolve(dist, row.path);
      mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
      writeFileSync(full, Buffer.from(row.base64, 'base64'), { flag: 'wx', mode: 0o600 });
    }
    assert.equal(envelope(readTree(dist, PROFILE, true), ctx).artifactDigest, candidate.artifactDigest);
    writeFileSync(dir('expected.json'), JSON.stringify({ ...ctx, artifactDigest: candidate.artifactDigest }), {
      flag: 'wx',
      mode: 0o600,
    });
  }
}
if (resolve(process.argv[1] ?? '') === import.meta.filename) {
  try {
    main(process.argv[2]);
  } catch {
    console.error('Edition release refused at ' + process.argv[2]);
    process.exitCode = 1;
  }
}
