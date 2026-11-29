import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/ui-rebind-current.yml', import.meta.url), 'utf8');
const ordinary = readFileSync(new URL('../.github/workflows/ui-release.yml', import.meta.url), 'utf8');
const [header, ...steps] = workflow.split(/^      - /m);
const inputNames = [...header.matchAll(/^      (\w+):\n        description:/gm)].map(match => match[1]);

test('only a manual main-branch run in the protected controller can request this one production target', () => {
  assert.match(header, /\non:\n  workflow_dispatch:\n    inputs:/);
  assert.doesNotMatch(header, /^  (?:schedule|workflow_(?:call|run)|push|pull_request(?:_target)?|repository_dispatch):/m);
  assert.deepEqual(inputNames, ['staging_run_id', 'atmos_sha', 'candidate_digest', 'previous', 'confirm']);
  assert.equal((header.match(/required: true\n        type: string/g) ?? []).length, inputNames.length);
  assert.match(header, /jobs:\n  rebind:\n    if: \$\{\{ github.event_name == 'workflow_dispatch' && github.repository == 'Andrewegao\/v3t7kq-cycle' && github.ref == 'refs\/heads\/main' \}\}/);
  const productionLock = '    concurrency:\n      group: weatherx-ui-production\n      cancel-in-progress: false\n    environment:\n      name: ui-production\n      url: https://weatherx.org';
  for (const path of [header, ordinary]) assert.ok(path.includes(productionLock));
  assert.match(header, /\npermissions: \{\}\n/);
  assert.deepEqual([...header.matchAll(/^      (\w+): (read|write)\b/gm)].map(x => [x[1], x[2]]),
    [['contents', 'read'], ['actions', 'read'], ['deployments', 'read'], ['issues', 'write']]);
});

test('workflow inputs reach only the dedicated controller through environment variables', () => {
  const bindings = [...workflow.matchAll(/^(\s*)(\w+): \$\{\{ inputs\.(\w+) \}\}$/gm)].map(x => [x[2], x[3]]);
  assert.deepEqual(bindings, [
    ['STAGING_RUN_ID', 'staging_run_id'], ['ATMOS_SHA', 'atmos_sha'], ['CANDIDATE_DIGEST', 'candidate_digest'],
    ['REBIND_PREVIOUS', 'previous'], ['REBIND_CONFIRM', 'confirm'],
  ]);
  assert.equal((workflow.match(/inputs\./g) ?? []).length, bindings.length);
  for (const name of ['UI_RELEASES_ENABLED', 'UI_ISOLATION_APPROVED', 'UI_DEPLOYMENT_HOLD_UNTIL']) {
    assert.ok(header.includes(name + ': ${{ vars.' + name + ' }}'));
  }
  assert.match(header, /STAGING_RUN_ATTEMPT: '1'/);
  assert.match(header, /MODEL_SELECTION_SHA256: production-account-ru-kk-wind100-onboarding-v2\n/);
  const refs = [...workflow.matchAll(/^          ref: (.+)$/gm)].map(x => x[1]);
  assert.deepEqual(refs, ['${{ github.sha }}', '43a451dfa423600c1bbe376ce3c0f26ce491a769']);
  assert.equal((workflow.match(/persist-credentials: false/g) ?? []).length, refs.length);
  for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) {
    assert.match(action, /^actions\/[a-z-]+@[a-f\d]{40}$/);
    assert.ok(ordinary.includes('uses: ' + action), action + ' must use an existing reviewed production action pin');
  }
});

test('the archive key and Pages write token are confined to different steps with only one publish command', () => {
  const commands = [...workflow.matchAll(/^        run: (.+)$/gm)].map(x => x[1]);
  const runner = 'node cycle/tools/ui-rebind-current.mjs ';
  assert.deepEqual(commands, [runner + 'gate', '|', runner + 'prepare', runner + 'publish']);
  const install = steps.find(s => s.includes('        run: |'));
  assert.deepEqual(install.split('        run: |\n')[1].trim().split('\n').map(s => s.trim()), [
    'npm ci --prefix control/platform/edge', 'npm ci --prefix control/app',
    '(cd control/app && npx --no-install playwright install --with-deps chromium)',
  ]);
  function secretOwners(pattern) {
    return steps.filter(s => s.includes(pattern)).map(s => s.split('\n')[0]);
  }
  assert.doesNotMatch(header, /secrets\./);
  assert.deepEqual(secretOwners('secrets.ATMOS_DEPLOY_KEY'), ['name: Checkout the reviewed production guard and probes']);
  assert.deepEqual(secretOwners('secrets.UI_CANDIDATE_KEY'), ['name: Authenticate the original production transaction and restore its bytes']);
  assert.deepEqual(secretOwners('secrets.UI_PRODUCTION_PAGES_TOKEN'), ['name: Refresh the current deployment through the production guard']);
  assert.equal((workflow.match(/\bsecrets\./g) ?? []).length, 3);
  const publisher = steps.find(s => s.includes(runner + 'publish'));
  assert.ok(publisher.includes('UI_PAGES_CONFIG_SHA256: ${{ vars.UI_PAGES_CONFIG_SHA256 }}'));
  assert.ok(publisher.includes('GITHUB_TOKEN: ${{ github.token }}'));
  assert.doesNotMatch(workflow, /wrangler|cloudflare\/wrangler-action|secrets inherit|stripe/i);
});

test('retained artifacts contain only named evidence and guard incidents on every outcome', () => {
  const retained = steps.find(s => s.includes('uses: actions/upload-artifact@'));
  assert.match(retained, /if: \$\{\{ always\(\) \}\}/);
  const files = [...retained.matchAll(/^            \$\{\{ runner.temp \}\}\/(.+)$/gm)].map(x => x[1]);
  assert.deepEqual(files, [
    'ui-incidents/*.json', 'ui-deploy-transactions/production.json',
    'ui-deploy-transactions/production-guard-success.json', 'ui-public-release-journeys/production.json',
    'ui-rebind/identity.json', 'ui-rebind/success.json',
  ]);
  assert.doesNotMatch(retained, /ui-candidate\.json|ui-promote-dist|candidate\.wxui/);
});
