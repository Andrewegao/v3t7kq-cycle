import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/staging-release-upload-rehearsal.yml', import.meta.url), 'utf8');
const script = workflow.split('      - name: Publish, then have every second write refused\n')[1].split('        run: |\n')[1].replace(/^ {10}/gm, '');

test('the upload rehearsal is manual, main only, names the staging data bucket alone and deletes no object', () => {
  assert.match(workflow, /\non:\n  workflow_dispatch:\n\npermissions: \{\}\n/);
  assert.match(workflow, /if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /\n    environment: staging\n/);
  assert.deepEqual([...new Set(workflow.match(/weatherx:[a-z-]+/g))], ['weatherx:weatherx-data-staging']);
  assert.deepEqual([...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(row => row[1]), ['ATMOS_DEPLOY_KEY', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']);
  assert.doesNotMatch(workflow, /production|schedule:|deletefile|rclone (?:delete|purge|sync|move)|current\.json|catalogs\//i);
  assert.match(script, /CATALOG_ENDPOINT="http:\/\/127\.0\.0\.1:/);
});

test('another bucket or an odd release ID stops the rehearsal before any command runs', () => {
  const before = script.indexOf('mktemp');
  assert.ok(script.indexOf('weatherx-data-staging ]]') < before && script.indexOf('upload-rehearsal-[0-9]+') < before);
  for (const [remote, run, message] of [
    ['weatherx:weatherx-data-other', '1', 'fail: not the staging data bucket'],
    ['weatherx:weatherx-data-staging', '1/../x', 'fail: unexpected release ID'],
  ]) {
    const result = spawnSync('/bin/bash', ['-ec', script], { encoding: 'utf8',
      env: { PATH: '/nonexistent', R2_REMOTE: remote, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: '1' } });
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim(), message);
    assert.equal(result.stderr, '');
  }
});
