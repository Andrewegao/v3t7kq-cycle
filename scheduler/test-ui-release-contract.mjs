import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const readWorkflow = (name) => readFile(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const [bake, ui, staging, backfill] = await Promise.all([
  readWorkflow('bake.yml'),
  readWorkflow('ui-release.yml'),
  readWorkflow('ui-staging.yml'),
  readWorkflow('verify-backfill.yml'),
]);
const workflowDirectory = new URL('../.github/workflows/', import.meta.url);
const workflowNames = (await readdir(workflowDirectory)).filter((name) => name.endsWith('.yml'));
const localDataWorkflows = new Set(['collect-core-model.yml', 'collect-regional-model.yml', 'publish-current-model-production.yml', 'staging-wind100-recurring.yml', 'production-wind100-recurring.yml']);
function validateUse(line, workflowName) {
  const local = line.match(/^    uses: \.\/\.github\/workflows\/([a-z0-9-]+\.yml)$/);
  if (local && ((workflowName === 'bake.yml' && localDataWorkflows.has(local[1])) ||
      (workflowName === 'staging-wind100-preflight.yml' && local[1] === 'staging-wind100-recurring.yml') ||
      (workflowName === 'resume-model-publication.yml' && local[1] === 'publish-current-model-production.yml'))) {
    // Relative reusable workflows resolve at the caller's exact commit. Their
    // own external actions are scanned by this same loop, not exempted.
    assert.ok(workflowNames.includes(local[1]), 'local data workflow must exist');
    return;
  }
  assert.match(line, /@[a-f0-9]{40}(?:\s+#.*)?$/,
    `${workflowName} must pin every external action to a full commit SHA: ${line.trim()}`);
  assert.doesNotMatch(line, /uses:\s+\.\//, 'local reusable calls must be exact reviewed data lanes');
}
for (const bad of ['    uses: ./.github/workflows/unknown.yml', '    uses: ./.github/workflows/collect-core-model.yml@main',
  '    uses: ./.github/workflows/collect-core-model.yml@' + 'a'.repeat(40), '    uses: actions/checkout@main']) {
  assert.throws(() => validateUse(bad, 'bake.yml'));
}
validateUse('    uses: ./.github/workflows/staging-wind100-recurring.yml', 'bake.yml');
validateUse('    uses: ./.github/workflows/production-wind100-recurring.yml', 'bake.yml');
validateUse('    uses: ./.github/workflows/staging-wind100-recurring.yml', 'staging-wind100-preflight.yml');
assert.throws(() => validateUse('    uses: ./.github/workflows/production-wind100-recurring.yml', 'ui-release.yml'));
assert.throws(() => validateUse('    uses: ./.github/workflows/collect-core-model.yml', 'staging-wind100-preflight.yml'));
assert.throws(() => validateUse('    uses: ./.github/workflows/staging-wind100-recurring.yml@main', 'staging-wind100-preflight.yml'));
assert.throws(() => validateUse('    uses: ./.github/workflows/staging-wind100-recurring.yml', 'ui-release.yml'));
assert.throws(() => validateUse('    uses: ./.github/workflows/staging-wind100-recurring.yml@main', 'bake.yml'));
assert.throws(() => validateUse('    uses: ./.github/workflows/collect-core-model.yml', 'ui-release.yml'));
assert.throws(() => validateUse('    uses: ./.github/workflows/collect-core-model.yml', 'resume-model-publication.yml'));
assert.throws(() => validateUse('    uses: ./.github/workflows/publish-current-model-production.yml@main', 'resume-model-publication.yml'));
for (const workflowName of workflowNames) {
  const workflow = await readWorkflow(workflowName);
  for (const line of workflow.split('\n').filter((candidate) => /\buses:/.test(candidate))) {
    validateUse(line, workflowName);
  }
  if (/secrets\./.test(workflow)) {
    if (workflowName === 'staging-wind100-preflight.yml') {
      // The caller has no executable steps. Only these named slots may reach
      // the exact check-only callee and its protected staging environment.
      assert.deepEqual(workflow.split('jobs:\n')[1].match(/^  [a-z-]+:/gm), ['  preflight:']);
      assert.doesNotMatch(workflow, /^\s+(?:steps|run):/m);
      assert.equal((workflow.match(/^    uses:/gm)||[]).length, 1);
      assert.match(workflow, /^    uses: \.\/\.github\/workflows\/staging-wind100-recurring.yml$/m);
      assert.match(workflow, /^    with: \{ check_only: true \}$/m);
      assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
      assert.match(workflow, /^    secrets: \{ ATMOS_DEPLOY_KEY: "\$\{\{ secrets\.ATMOS_DEPLOY_KEY \}\}",\n      STAGING_R2_WRITE_ACCESS_KEY_ID: "\$\{\{ secrets\.STAGING_R2_WRITE_ACCESS_KEY_ID \}\}",\n      STAGING_R2_WRITE_SECRET_ACCESS_KEY: "\$\{\{ secrets\.STAGING_R2_WRITE_SECRET_ACCESS_KEY \}\}" \}$/m);
      assert.deepEqual([...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(match => match[1]).sort(),
        ['ATMOS_DEPLOY_KEY', 'STAGING_R2_WRITE_ACCESS_KEY_ID', 'STAGING_R2_WRITE_SECRET_ACCESS_KEY']);
      assert.doesNotMatch(workflow, /secrets:\s*inherit/);
      assert.match(await readWorkflow('staging-wind100-recurring.yml'), /\n    environment:\n      name: data-staging\n/);
      continue;
    }
    if (workflowName === 'fusion-learned.yml') {
      // Every learned job must hold the one store lock, and a new lock holder may not name a
      // reviewer-free environment (tests/lock-environment-invariant.mjs), so this workflow names
      // none and uses repository secrets (the W6 direction). In exchange it is pinned here: exactly
      // the deploy key and its own private-bucket R2 pair, every job gated on its switch and main,
      // no token permission, no artifact, no cache. Residual risk, accepted by the owner: a workflow
      // pushed on any branch by someone with write access can read these repository secrets. The R2
      // pair is an Object Read & Write token scoped to weatherx-fusion-learned-private only, so such
      // a push can read, change or delete the private shadow bucket (bake state, private tables,
      // shadow issues and truth) and nothing else in R2; ATMOS_DEPLOY_KEY is already a repository
      // secret for other workflows, so this file adds no new exposure of it.
      //
      // One exception, the serve job (owner 2026-12-05: the learned correction opens for temperature on
      // staging): it copies the newest tables to the staging data bucket for the staging-only Worker, so it
      // also names the publisher's staging pair R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY. That pair is
      // already a repository secret for other workflows (bake.yml), so this file adds no new exposure of
      // it. It is pinned to that one job, behind its own switch FUSION_LEARNED_STAGING_SERVE, and to the
      // one prefix it may write.
      //
      // A second exception of the same shape, the members job (owner 2026-12-09: the daily extra-models
      // layer, served to staging only behind the owner's publish switch): it names the same staging pair,
      // only in its three rclone-only steps (never in a step that runs atmos code), behind its own switches
      // FUSION_MEMBERS_LAYER and FUSION_MEMBERS_LAYER_STAGING_SERVE, and only under runs/ of the same
      // staging prefix, where it may write or remove nothing but runs/<run>/members/.
      assert.deepEqual([...new Set([...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(match => match[1]))].sort(),
        ['ATMOS_DEPLOY_KEY', 'FUSION_LEARNED_R2_ACCESS_KEY_ID', 'FUSION_LEARNED_R2_SECRET_ACCESS_KEY',
          'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']);
      const serveJob = workflow.split(/^  serve:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
      const membersJob = workflow.split(/^  members:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
      assert.doesNotMatch(workflow.replace(serveJob, '').replace(membersJob, ''), /secrets\.R2_|weatherx-data-staging|RCLONE_CONFIG_WEATHERX/);
      assert.match(membersJob, /^    if: \$\{\{ vars\.FUSION_LEARNED_BAKE == '1' && github\.ref == 'refs\/heads\/main' && vars\.FUSION_MEMBERS_LAYER == '1' && /m);
      assert.match(membersJob, /^          test "\$FUSION_MEMBERS_LAYER" = 1$/m);
      assert.deepEqual([...new Set(membersJob.match(/weatherx:[A-Za-z0-9_.\/-]+/g))],
        ['weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs']);
      // the staging pair lives in step env only, in exactly three steps, none of which runs Python or atmos code
      assert.doesNotMatch(membersJob.split(/^    steps:\n/m)[0], /secrets\.R2_/);
      const membersStagingSteps = membersJob.split(/^    steps:\n/m)[1].split(/^      - /m).filter(step => /secrets\.R2_/.test(step));
      assert.deepEqual(membersStagingSteps.map(step => step.split('\n')[0]), [
        'name: Withdraw every members layer from staging (publish switch off)',
        'name: Does staging already have this run\'s layer (only with the publish switch on)',
        'name: Serve the members layer to staging (owner\'s publish switch only)']);
      for (const step of membersStagingSteps) assert.doesNotMatch(step, /python|data\/|\.py\b|GITHUB_WORKSPACE/);
      assert.match(membersStagingSteps[0], /^        if: \$\{\{ vars\.FUSION_MEMBERS_LAYER_STAGING_SERVE != '1' \}\}$/m);
      assert.match(membersStagingSteps[1], /^          if \[ "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" != 1 \]; then echo "publish=false" >> "\$GITHUB_OUTPUT"; echo "has=false" >> "\$GITHUB_OUTPUT"; exit 0; fi$/m);
      assert.match(membersStagingSteps[2], /^        if: \$\{\{ steps\.served\.outputs\.publish == 'true' && /m);
      assert.match(membersStagingSteps[2], /^          test "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1$/m);
      assert.match(membersStagingSteps[2], /^          test -z "\$\(find "\$RUNNER_TEMP\/members\/out" -type f ! -name members-index\.json ! -name 'layer-\*\.bin' -print -quit\)"$/m);
      // every staging path the job touches ends in runs/<run>/members
      for (const step of membersStagingSteps) for (const use of step.match(/"\$SERVED_RUNS\/[^"]*"/g) || []) {
        assert.match(use, /^"\$SERVED_RUNS\/(?:"$|\$(?:run|old|RUN_ID)\/members(?:\/|"))/, use);
      }
      // review 2026-12-10: the bare root is only ever listed (never purged or copied to), no path can climb out,
      // no variable that forms a staging path is reassigned, no other program runs beside rclone and jq, and the
      // publish switch is the first thing each switched step tests
      for (const step of membersStagingSteps) {
        for (const [line] of step.matchAll(/^.*"\$SERVED_RUNS\/".*$/gm)) assert.match(line, /\$\(rclone --s3-no-check-bucket lsf --dirs-only "\$SERVED_RUNS\/" (?:2>\/dev\/null )?\| tr -d \/ \| grep -E '\^\[0-9\]\{10\}\$'/, line);
        assert.doesNotMatch(step, /\.\.|\$\{SERVED_RUNS|\$SERVED_RUNS(?![\/"])|"\$SERVED_RUNS"(?! = weatherx:)|weatherx:(?!weatherx-data-staging\/fusion-learned-staging\/v1\/runs$)|^\s*(?:run|old|RUN_ID|dir)=(?!"\$RUNNER_TEMP\/members\/out\/\$RUN_ID\/members"$)|secrets\[|toJSON\(secrets|\b(?:bash|sh|node|perl|ruby|source)\b /m);
      }
      assert.doesNotMatch(workflow, /secrets\[|toJSON\(secrets\)/);
      assert.match(membersStagingSteps[1], /^        run: \|\n          if \[ "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" != 1 \]; then /m);
      assert.match(membersStagingSteps[2], /^        run: \|\n          test "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1\n/m);
      assert.match(serveJob, /^    if: \$\{\{ vars\.FUSION_LEARNED_BAKE == '1' && github\.ref == 'refs\/heads\/main' && vars\.FUSION_LEARNED_STAGING_SERVE == '1' && /m);
      assert.match(serveJob, /^          test "\$FUSION_LEARNED_STAGING_SERVE" = 1$/m);
      assert.deepEqual([...new Set(serveJob.match(/weatherx:[A-Za-z0-9_.\/-]+/g))],
        ['weatherx:weatherx-data-staging/fusion-learned-staging/v1']);
      assert.match(serveJob, /^          test -z "\$\(find "\$RUNNER_TEMP\/learned\/served" -type f ! -name index\.json ! -name 'tile-\*\.bin\.gz' -print -quit\)"$/m);
      assert.doesNotMatch(workflow, /secrets:\s*inherit|^\s+environment:/m);
      assert.match(workflow, /^permissions: \{\}$/m);
      assert.doesNotMatch(workflow, /^\s+permissions:/m);
      assert.match(workflow, /^concurrency:\n  group: fusion-learned-private-store\n  cancel-in-progress: false$/m);
      assert.doesNotMatch(workflow, /upload-artifact|actions\/cache|^\s+cache:/m);
      const jobs = workflow.split('\njobs:\n')[1].split(/^  [a-z-]+:\n/m).slice(1);
      assert.equal(jobs.length, 10);
      for (const job of jobs) {
        assert.match(job, /^    if: \$\{\{ vars\.FUSION_LEARNED_BAKE == '1' && github\.ref == 'refs\/heads\/main' && /m);
        assert.match(job, /^    env:\n      FUSION_LEARNED_ACCOUNT_OTHER_BYTES: \$\{\{ vars\.FUSION_LEARNED_ACCOUNT_OTHER_BYTES \}\}\n/m);
      }
      continue;
    }
    if (workflowName === 'resume-model-publication.yml') {
      // A reusable caller cannot declare environment itself. Its ONLY job
      // delegates to the verified production-environment publisher below.
      assert.deepEqual(workflow.split('jobs:\n')[1].match(/^  [a-z-]+:/gm), ['  resume:']);
      assert.doesNotMatch(workflow, /^\s+(?:steps|run):/m);
      assert.equal((workflow.match(/^    uses:/gm)||[]).length, 1);
      assert.match(workflow, /^    uses: \.\/\.github\/workflows\/publish-current-model-production.yml$/m);
      assert.match(await readWorkflow('publish-current-model-production.yml'), /\n    environment: production\n/);
      continue;
    }
    assert.match(workflow, /\n\s{4}environment:\s*(?:production|staging|\n)/,
      `${workflowName} must place secret-bearing jobs behind a protected environment`);
  }
}

assert.match(bake, /group: weatherx-data-maintenance/,
  'the multi-hour data bake must not occupy the UI release lane');
assert.match(bake, /DATA_PUBLISH_MODE: r2-release/,
  'the multi-hour bake must publish an immutable R2 release instead of Pages');
assert.match(bake, /R2_REMOTE: weatherx:weatherx-data-production/);
assert.match(bake, /R2_PRODUCTION_ACCESS_KEY_ID/);
assert.match(bake, /R2_PRODUCTION_SECRET_ACCESS_KEY/);
assert.doesNotMatch(bake, /CLOUDFLARE_API_TOKEN\b|deploy-atmos\.sh|deploy-code-only\.sh|code_only/,
  'the data-maintenance workflow must have no Pages deployment capability');

assert.match(ui, /group: weatherx-ui-production/,
  'UI releases need their own short production serialization boundary');
assert.match(ui, /environment:[\s\S]*?name: ui-production/);
assert.match(staging, /environment:[\s\S]*?name: ui-staging/);
for (const workflow of [ui, staging]) {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^  (push|schedule|repository_dispatch|workflow_call|pull_request):/m);
  assert.match(workflow, /UI_RELEASES_ENABLED: \$\{\{ vars.UI_RELEASES_ENABLED \}\}/);
  assert.match(workflow, /UI_DEPLOYMENT_HOLD_UNTIL:/);
  assert.match(workflow, /UI_ISOLATION_APPROVED:/);
  assert.doesNotMatch(workflow, /secrets\.CLOUDFLARE_API_TOKEN\b/,'legacy repo-wide Pages key must not bypass environment boundaries');
  assert.match(workflow, /persist-credentials: false/);
}
assert.doesNotMatch(staging, /^  workflow_run:/m, 'staging qualification is dispatched, never chained');
// Promotion may follow only a successful staging qualification, behind the armed gate and environment.
assert.match(ui, /^  workflow_run:\n(?:    #[^\n]*\n)?    workflows: \[WeatherX UI staging qualification\]\n    types: \[completed\]\n    branches: \[main\]\n/m);
assert.match(ui, /vars\.UI_AUTO_PROMOTE_ENABLED == 'true'/);
for (const input of ['atmos_sha','staging_run_id','candidate_digest']) assert.ok(ui.includes(`${input}:`));
assert.match(ui, /node cycle\/tools\/ui-release.mjs download/);
assert.match(ui, /node cycle\/tools\/ui-release.mjs deploy production/);
assert.doesNotMatch(ui, /deploy-code-only|deploy-atmos|npm (?:run )?build|ref: \$\{\{ inputs\.atmos_sha/,
  'production must not rebuild or check out the candidate source');
assert.match(staging, /test "\$ATMOS_SHA" = "\$\(git rev-parse origin\/master\)"/);
assert.match(staging, /ref: \$\{\{ inputs\.atmos_sha \}\}/);
assert.match(staging, /npm test --prefix atmos\/app/);
assert.match(staging, /LIVE_DATA: '1'[\s\S]*?bash ops\/weather-lab-ready.sh/);
assert.match(staging, /VITE_PLATFORM_ACCOUNT: '0'/);
assert.match(staging, /VITE_MODEL_EXPANSION_QUALIFICATION: '0'/);
assert.match(staging, /secrets.UI_STAGING_PAGES_TOKEN/);
assert.doesNotMatch(staging, /UI_PRODUCTION_PAGES_TOKEN/);
assert.match(ui, /secrets.UI_PRODUCTION_PAGES_TOKEN/);
assert.doesNotMatch(ui, /UI_STAGING_PAGES_TOKEN/);
assert.match(staging, /ui-sealed\/\*/);
// Upload/checkout paths only; a lockfile used to key a download cache is not retained output.
assert.doesNotMatch(staging, /(?<!cache-dependency-)path:.*(?:app\/dist|app\/functions|control\/|atmos\/)/);
assert.doesNotMatch(staging, /cache-dependency-path:.*(?:dist|functions)/);
assert.doesNotMatch(backfill, /CLOUDFLARE_API_TOKEN|deploy-atmos|deploy-code-only/,'archive backfill must not publish UI');
assert.doesNotMatch(ui, /R2_PRODUCTION_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY)|publish-r2-release|bake-weatherx/,
  'the UI lane must not mutate model, ledger, or R2 release state');
assert.match(staging, /node ops\/platform\/test-independent-ui-release\.mjs/);
assert.match(staging, /name: full application test gate[\s\S]*?npm test --prefix atmos\/app/,
  'without proven Atmos CI evidence the release job must independently rerun the complete application tests');
assert.match(staging, /name: local certification and visual gate[\s\S]*?npm run test:certify --prefix atmos\/app[\s\S]*?npx playwright test/,
  'Atmos CI evidence never replaces the local certification and visual gate');
assert.match(staging, /name: Weather Lab release gate[\s\S]*?LIVE_DATA: '1'[\s\S]*?bash ops\/weather-lab-ready\.sh/,
  'the independent UI gate must exercise the live data edge without mirroring data into Pages');
assert.match(ui, /actions\/upload-artifact@[a-f0-9]{40}[\s\S]*?ui-incidents/,
  'rollback evidence must survive a failed UI release');
assert.doesNotMatch(ui, /uses:\s+[^\n#]+@v[0-9]/,
  'production workflows must pin every action to an immutable commit SHA');

console.log('independent UI release workflow contract: ok');
