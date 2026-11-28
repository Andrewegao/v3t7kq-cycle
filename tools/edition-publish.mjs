import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { context, envelope, sourceIdentity, validateReceipt } from './edition-release.mjs';
import { products, projectState } from './edition-targets.mjs';
import { capture, hosted } from './edition-hosted.mjs';
import { gate, PROFILE, readTree } from './ui-candidate.mjs';

import { ACCOUNT, pagesApi } from './edition-pages-api.mjs';
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const marker = (ctx) =>
  'WeatherX ' + ctx.product + ' release ' + ctx.runId + '/' + ctx.attempt + ' ' + ctx.controllerSha;
export async function verifyPrevious(ctx, io) {
  const before = await io.snapshot(ctx.previous !== 'initial');
  if (ctx.previous === 'initial') {
    assert.equal(before, null, 'initial release requires empty canonical deployment');
    assert.deepEqual(
      await io.productionList(),
      [],
      'initial release requires empty production deployment history',
    );
    return null;
  }
  assert.equal(before?.id, ctx.previous, 'reviewed canonical deployment changed');
  io.ancestor(before.source, ctx.sourceSha);
  const receipt = await io.previousReceipt(before.origin, before.source);
  await io.hosted('https://' + products[ctx.product].host, before.source, receipt);
  return { ...before, receipt };
}

// Once upload begins, even a CLI failure may have changed the provider. Only our uniquely
// identified canonical write can be rolled back. A first deployment has no rollback target.
export async function publish(ctx, receipt, io) {
  await io.clear();
  const old = await verifyPrevious(ctx, io);
  assert.equal((await io.snapshot(!!old))?.id ?? null, old?.id ?? null);
  await io.clear();
  let next,
    phase = 'upload';
  try {
    let uploadFailed = false;
    try {
      await io.upload();
    } catch {
      uploadFailed = true;
    }
    phase = 'resolve-candidate';
    next = await io.waitNew(old?.id ?? null);
    assert.equal(next.source, ctx.sourceSha);
    assert.equal(next.message, marker(ctx));
    assert.ok(!uploadFailed, 'Pages upload failed');
    phase = 'verify-immutable';
    await io.hosted(next.origin, ctx.sourceSha, receipt);
    phase = 'verify-custom-domain';
    await io.verifyCustom(ctx.sourceSha, receipt);
    assert.equal((await io.snapshot(true))?.id, next.id, 'candidate displaced after hosted verification');
    const result = {
      schemaVersion: 1,
      status: 'passed',
      ...ctx,
      releaseId: receipt.releaseId,
      indexSha256: receipt.indexSha256,
      shellSha256: receipt.shellSha256,
      previousDeploymentId: old?.id ?? null,
      candidateDeploymentId: next.id,
    };
    await io.success(result);
    return result;
  } catch {
    let recovery = 'production-state-ambiguous';
    try {
      const current = await io.snapshot(false);
      if (next && current?.id === next.id && next.source === ctx.sourceSha && next.message === marker(ctx)) {
        if (old) {
          await io.rollback(old.id, current.id);
          await io.hosted('https://' + products[ctx.product].host, old.source, old.receipt);
          assert.equal((await io.snapshot(true))?.id, old.id);
          recovery = 'restored-and-verified';
        } else recovery = 'no-previous-deployment';
      }
    } catch {
      recovery = 'recovery-unverified';
    }
    await io.incident({
      schemaVersion: 1,
      project: ctx.project,
      phase,
      recovery,
      previousDeploymentId: old?.id ?? null,
      candidateDeploymentId: next?.id ?? null,
      sourceSha: ctx.sourceSha,
    });
    throw new Error('Edition release failed at ' + phase + '; ' + recovery);
  }
}

export async function main(env = process.env) {
  const ctx = context(env, 'release');
  gate(env);
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.ok(env.CLOUDFLARE_API_TOKEN && env.GITHUB_TOKEN);
  const approvedId = ctx.product === 'sea' ? env.APPROVED_SEA_PROJECT_ID : env.APPROVED_AIR_PROJECT_ID;
  assert.equal(ctx.projectId, approvedId, 'this edition project UUID has not been approved');
  assert.equal(env.RELEASE_GUARD_FUSE_MODE, 'github');
  assert.ok(!env.UI_CANDIDATE_KEY && !env.UI_BUILD_PRIVATE_KEY);
  const atmos = resolve(env.ATMOS_ROOT);
  sourceIdentity(atmos, ctx.sourceSha);
  const expected = json(resolve(env.RUNNER_TEMP, 'edition-expected.json')),
    dist = resolve(env.RUNNER_TEMP, 'edition-dist');
  const inventory = envelope(readTree(dist, PROFILE, true), ctx);
  assert.deepEqual(expected, { ...ctx, artifactDigest: inventory.artifactDigest });
  const receipt = json(resolve(dist, 'health/release.json'));
  const out = resolve(env.RUNNER_TEMP, 'edition-release-receipts');
  mkdirSync(out, { mode: 0o700 });
  const write = (name, data) =>
    writeFileSync(resolve(out, name), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const loadSource = (path) => import(pathToFileURL(resolve(atmos, 'ops/release', path)).href);
  const { assertFuseClear, openFuse } = await loadSource('release-fuse.mjs');
  const { createPagesClient } = await loadSource('pages-client.mjs');
  const client = createPagesClient({
    accountId: ACCOUNT,
    token: env.CLOUDFLARE_API_TOKEN,
    apiBase: 'https://api.cloudflare.com/client/v4',
  });
  const api = pagesApi(env);
  const snapshot = async (requireHost) => {
    const state = projectState(await api('/' + ctx.project), ctx, requireHost);
    if (requireHost) {
      const host = products[ctx.product].host,
        domain = await api('/' + ctx.project + '/domains/' + host);
      assert.equal(domain.name, host);
      assert.equal(domain.status, 'active');
    }
    return state;
  };
  const checkHost = (origin, sha, rec) => hosted(ctx.product, origin, sha, rec);
  const io = {
    snapshot,
    clear: () => assertFuseClear(ctx.project),
    productionList: () => api('/' + ctx.project + '/deployments?env=production&page=1&per_page=1'),
    ancestor: (old, sha) => execFileSync('git', ['merge-base', '--is-ancestor', old, sha], { cwd: atmos }),
    previousReceipt: async (origin, sha) =>
      validateReceipt(
        ctx.product,
        sha,
        JSON.parse(await capture(origin + '/health/release.json', 'application/json', 16384)),
      ),
    hosted: checkHost,
    upload: () => {
      const cwd = mkdtempSync(resolve(env.RUNNER_TEMP, 'edition-upload-'));
      const bin = resolve(import.meta.dirname, 'edition-pages/node_modules/.bin/wrangler');
      execFileSync(
        bin,
        [
          'pages',
          'deploy',
          dist,
          '--project-name',
          ctx.project,
          '--branch',
          'main',
          '--commit-hash',
          ctx.sourceSha,
          '--commit-message',
          marker(ctx),
          '--no-bundle',
          '--upload-source-maps=false',
        ],
        {
          cwd,
          stdio: ['ignore', 'ignore', 'ignore'],
          timeout: 360000,
          env: {
            HOME: env.HOME,
            PATH: env.PATH,
            CI: 'true',
            CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
            CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
            WRANGLER_SEND_METRICS: 'false',
          },
        },
      );
    },
    waitNew: async (old) => {
      for (let n = 0; n < 45; n++) {
        try {
          const state = await snapshot(false);
          if (state && state.id !== old) return state;
        } catch {
          /* Pending or unavailable metadata cannot identify a successful candidate. */
        }
        if (n < 44) await sleep(2000);
      }
      throw Error('canonical deployment unresolved');
    },
    verifyCustom: async (sha, rec) => {
      for (let n = 0; n < 12; n++) {
        try {
          await snapshot(true);
          await checkHost('https://' + products[ctx.product].host, sha, rec);
          return;
        } catch {
          if (n === 11) throw Error('custom host did not verify');
          await sleep(10000);
        }
      }
    },
    rollback: (previous, current) => client.rollback(ctx.project, previous, current),
    incident: async (value) => {
      try {
        write('incident.json', value);
      } finally {
        await openFuse(ctx.project, value);
      }
    },
    success: (value) => write('release.json', { ...value, artifactDigest: inventory.artifactDigest }),
  };
  return publish(ctx, receipt, io);
}
if (resolve(process.argv[1] ?? '') === import.meta.filename)
  main()
    .then(() => console.log('Edition release verified.'))
    .catch((err) => {
      console.error(
        err.message.startsWith('Edition release failed at ')
          ? err.message
          : 'Edition release refused; inspect protected job and receipts.',
      );
      process.exitCode = 1;
    });
