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
// fusion-learned.yml: what its staging steps rest on outside their own pinned words. The order of the jobs: the members
// job copies the live members index only after serve has settled live-index.json, so it must wait for serve (the one
// concurrency group orders whole runs, not the jobs of a run). And the shell: a `defaults` block or a `shell` key could
// run the pinned words without stopping at a failed check (GitHub's own is bash -e), so there is none anywhere.
function validateLearnedOrderAndShell(workflow) {
  const needs = job => workflow.split(new RegExp(`^  ${job}:\\n`, 'm'))[1].split(/^  [a-z-]+:\n/m)[0].match(/^ {4}["']?needs\b.*(?:\n {6}.*)*/gm);
  assert.deepEqual(needs('serve'), ['    needs: [run]'], 'serve must wait for run');
  assert.deepEqual(needs('members'), ['    needs: [run, serve]'], 'members must wait for run and serve');
  assert.doesNotMatch(workflow.replace(/^\s*#.*$/gm, ''), /(?:^|[\s{,?])["']?(?:defaults|shell)["']?\s*:/m, 'fusion-learned.yml may not change the shell of its steps');
}
{
  const learned = await readWorkflow('fusion-learned.yml');
  validateLearnedOrderAndShell(learned);
  for (const [from, to, why] of [
    ['    needs: [run, serve]\n', '    needs: [run]\n', /members must wait/],
    ['    needs: [run, serve]\n', '    needs: [serve]\n', /members must wait/],
    ['    needs: [run, serve]\n', '', /members must wait/],
    ['    needs: [run]\n', '', /serve must wait/],
    ['    needs: [run]\n', '    needs: [run, members]\n', /serve must wait/],
    ['\njobs:\n', '\ndefaults:\n  run:\n    shell: bash {0}\njobs:\n', /may not change the shell/],
    ['\njobs:\n', '\ndefaults: { run: { "shell": "bash {0}" } }\njobs:\n', /may not change the shell/],
    ['    needs: [run, serve]\n', '    needs: [run, serve]\n    defaults:\n      run:\n        shell: bash +e {0}\n', /may not change the shell/],
    ['    needs: [run]\n', '    needs: [run]\n    defaults: {run: {working-directory: data}}\n', /may not change the shell/],
    ['      - name: Install rclone\n', '      - name: Install rclone\n        shell: sh {0}\n', /may not change the shell/],
  ]) {
    assert.ok(learned.includes(from), from);
    assert.throws(() => validateLearnedOrderAndShell(learned.replace(from, () => to)), why, `${JSON.stringify(to)} must not pass`);
  }
}
// fusion-learned.yml, the shadow's engine: until the comparison's verdict the issue command runs with two files of one fixed
// atmos commit, checked by hash, put in place for that command alone and taken out again; nothing else in the file holds them.
const HELD_ENGINE = [
  "          ref: f02309267b769c3f0e4657dea46b9306be47e698",
  "          path: held-engine",
  "          sparse-checkout: |",
  "            /app/src/fusion/fuse.ts",
  "            /app/src/fusion/prepare.ts",
  "          sparse-checkout-cone-mode: false",
].join('\n');
const HELD_ISSUE = [
  "          engine=app/src/fusion",
  "          printf \"%s  held-engine/$engine/%s\\n\" \\",
  "            7bb65259de9b9151101c96e35375b5a0f821755c44e2ff5a64aa1f9ac43683a2 fuse.ts \\",
  "            83cb27a8dee24744df9401970b2b3568555dd502e009c79eb4d0ba9593d52265 prepare.ts \\",
  "            | sha256sum --check --strict --status || { echo '::error::the held engine files are not the two the comparison uses; nothing issued'; exit 1; }",
  "          trap 'git checkout --quiet HEAD -- \"$engine/fuse.ts\" \"$engine/prepare.ts\"' EXIT",
  "          cp \"held-engine/$engine/fuse.ts\" \"held-engine/$engine/prepare.ts\" \"$engine/\"",
  "          app/node_modules/.bin/tsx ops/fusion/learned-shadow.ts issue ",
].join('\n');
function validateHeldEngine(workflow) {
  const run = workflow.split(/^  run:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
  const steps = run.split(/^ {6}- /m).slice(1);
  const fetch = steps.findIndex(step => step.includes(HELD_ENGINE)), issue = steps.findIndex(step => step.includes(HELD_ISSUE));
  assert.ok(fetch > 0 && issue === fetch + 1, 'the held engine files are fetched just before the issue step that checks and uses them');
  for (const step of [steps[fetch], steps[issue]]) assert.match(step, /^ {8}if: \$\{\{ steps\.ready\.outputs\.ready == 'true' \}\}$/m, 'the held engine files follow the issue condition');
  assert.equal(workflow.split('learned-shadow.ts issue ').length, 2, 'one issue command');
  assert.equal(steps.filter((_, i) => i !== fetch && i !== issue).concat(workflow.replace(run, '')).join('').includes('held-engine'), false, 'no other step reads the held engine files');
}
{
  const learned = await readWorkflow('fusion-learned.yml');
  validateHeldEngine(learned);
  for (const [from, to] of [
    ['          ref: f02309267b769c3f0e4657dea46b9306be47e698\n', '          ref: master\n'],
    ['--strict --status || {', '--strict --status && {'],
    ['            83cb27a8', '            93cb27a8'],
    ["          trap 'git checkout", "          # trap 'git checkout"],
    ['          cp "held-engine/', '          # cp "held-engine/'],
    ['      - name: Store the shadow issue\n', '      - run: cp held-engine/app/src/fusion/fuse.ts app/src/fusion/\n      - name: Store the shadow issue\n'],
  ]) {
    assert.ok(learned.includes(from), from);
    assert.throws(() => validateHeldEngine(learned.replace(from, () => to)), undefined, `${JSON.stringify(to)} must not pass`);
  }
}
// fusion-learned.yml, the members job: a run whose published index says it is incomplete is built again at a later slot,
// and a poorer build never replaces a fuller one. The three steps that decide it are pinned whole (comment lines aside);
// the step that compares runs atmos code, so it holds no key, and the step that publishes asks for its answer.
function validateMembersCompleteness(workflow) {
  const job = workflow.split(/^  members:\n/m)[1].split(/^  [a-z-]+:\n/m)[0].replace(/^\s*#.*\n/gm, '');
  const steps = job.split(/^    steps:\n/m)[1].split(/^      - /m).slice(1), names = steps.map(step => step.split('\n')[0]);
  const pinned = {
    "Does staging already have this run's layer (only with the publish switch on)": [
      "        id: served",
      "        if: ${{ steps.issued.outputs.exists == 'true' }}",
      "        env:",
      "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
      "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
      "          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}",
      "        run: |",
      "          if [ \"$FUSION_MEMBERS_LAYER_STAGING_SERVE\" != 1 ]; then echo \"publish=false\" >> \"$GITHUB_OUTPUT\"; echo \"has=false\" >> \"$GITHUB_OUTPUT\"; exit 0; fi",
      "          test \"$HAVE_STAGING_KEY\" = true || { echo '::error::R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY (staging data bucket) are not set'; exit 1; }",
      "          echo \"publish=true\" >> \"$GITHUB_OUTPUT\"",
      "          published=\"$RUNNER_TEMP/members-published.json\"",
      "          code=0; rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" > \"$published\" || code=$?",
      "          if [ -s \"$published\" ] && [ \"$code\" = 0 ]; then",
      "            if jq -e \".runId == \\\"$RUN_ID\\\"\" \"$published\" >/dev/null 2>&1; then echo \"has=true\" >> \"$GITHUB_OUTPUT\"; else echo \"has=false\" >> \"$GITHUB_OUTPUT\"; fi",
      "          elif [ ! -s \"$published\" ] && [[ \"$code\" =~ ^(0|3|4)$ ]]; then",
      "            echo \"has=false\" >> \"$GITHUB_OUTPUT\"",
      "          else",
      "            echo \"::warning::the published members index of run $RUN_ID could not be read (rclone exit $code); this slot builds and publishes no layer, a later slot asks again.\"",
      "            : > \"$published\"; echo \"has=true\" >> \"$GITHUB_OUTPUT\"",
      "          fi",
      "          if [ \"$FUSION_MEMBERS_DISPLAY_STAGING_SERVE\" != 1 ] || [ ! -s \"$published\" ] || ! jq -e \".runId == \\\"$RUN_ID\\\"\" \"$published\" >/dev/null 2>&1; then exit 0; fi",
      "          jq -e '.schemaVersion == 1 and .target == \"staging\" and (.members | type == \"array\" and length > 0)' ops/fusion/members-display-staging.v1.json >/dev/null 2>&1 || exit 0",
      "          shown=\"$RUNNER_TEMP/members-display-published.json\"",
      "          code=0; timeout -k 10 60 rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/display/display-index.json\" > \"$shown\" 2>/dev/null || code=$?",
      "          if [ -s \"$shown\" ] && [ \"$code\" = 0 ]; then",
      "            echo \"display=present\" >> \"$GITHUB_OUTPUT\"",
      "          elif [ ! -s \"$shown\" ] && [[ \"$code\" =~ ^(0|3|4)$ ]]; then",
      "            echo \"display=missing\" >> \"$GITHUB_OUTPUT\"",
      "          else",
      "            echo \"::warning::the member display index of run $RUN_ID could not be read (rclone exit $code); the layer is not built again for the display at this slot, a later slot asks again.\"",
      "            echo \"display=unknown\" >> \"$GITHUB_OUTPUT\"",
      "          fi",],
    "What is left to do for this run (members prefix, counted)": [
      "        id: todo",
      "        if: ${{ steps.issued.outputs.exists == 'true' }}",
      "        env:",
      "          FUSION_LEARNED_R2_PREFIX: private/fusion-learned/v1-members",
      "          HAS: ${{ steps.served.outputs.has }}",
      "          PUBLISH: ${{ steps.served.outputs.publish }}",
      "          DISPLAY_MISSING: ${{ vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE == '1' && vars.FUSION_MEMBERS_LAYER_STAGING_SERVE == '1' && steps.served.outputs.display == 'missing' }}",
      "          RCLONE_CONFIG_LEARNED_ACCESS_KEY_ID: ${{ secrets.FUSION_LEARNED_R2_ACCESS_KEY_ID }}",
      "          RCLONE_CONFIG_LEARNED_SECRET_ACCESS_KEY: ${{ secrets.FUSION_LEARNED_R2_SECRET_ACCESS_KEY }}",
      "        run: |",
      "          test \"$FUSION_LEARNED_R2_PREFIX\" = \"$MEMBERS_PREFIX\"",
      "          data/.venv/bin/python -I data/fusion_members_daily.py plan > \"$RUNNER_TEMP/members-plan.json\"",
      "          AGAIN=false",
      "          if [ \"$HAS\" = true ] && [ -s \"$RUNNER_TEMP/members-published.json\" ] \\",
      "            && data/.venv/bin/python -I data/fusion_members_daily.py needs-build --help >/dev/null 2>&1; then",
      "            if said=\"$(data/.venv/bin/python -I data/fusion_members_daily.py needs-build --run \"$RUN_DATE\" --published \"$RUNNER_TEMP/members-published.json\")\"; then",
      "              echo \"$said\"; AGAIN=\"$(jq -r .build <<<\"$said\")\"",
      "            else",
      "              echo \"::warning::needs-build failed; the published layer of run $RUN_ID stays as it is at this slot.\"",
      "            fi",
      "            if [ \"$AGAIN\" = true ]; then echo \"::notice::The published members layer of run $RUN_ID is incomplete; it is built again.\"; fi",
      "          fi",
      "          if [ \"$AGAIN\" != true ] && [ \"$DISPLAY_MISSING\" = true ] && [ \"$PUBLISH\" = true ] && [ \"$HAS\" = true ]; then",
      "            AGAIN=true",
      "            echo \"::notice::Run $RUN_ID has its members layer on staging but no member display yet; the layer is built again so the display can be exported (a later slot that finds a display index does not build it again).\"",
      "          fi",
      "          export AGAIN",
      "          python3 -I - <<'PYCODE'",
      "          import json, os, subprocess, sys",
      "          from datetime import datetime, timezone",
      "          sys.path.insert(0, os.path.join(os.environ[\"GITHUB_WORKSPACE\"], \"data\"))",
      "          import fusion_learned_store as store",
      "          plan = json.load(open(os.path.join(os.environ[\"RUNNER_TEMP\"], \"members-plan.json\"), encoding=\"utf-8\"))",
      "          target = store.target_from_env()",
      "          if target is None:",
      "              sys.exit(\"FUSION_LEARNED_BAKE, FUSION_LEARNED_R2_REMOTE or FUSION_LEARNED_R2_BUCKET unset\")",
      "          try:",
      "              ops = store.OpsCounter(target, datetime.now(timezone.utc).date())",
      "              ops.check({\"classA\": len(plan[\"ingest\"]), \"classB\": 0})",
      "          except store.BudgetStop as stop:",
      "              print(json.dumps({\"stopped\": str(stop)}), file=sys.stderr)",
      "              sys.exit(3)",
      "          stored = []",
      "          for member in plan[\"ingest\"]:",
      "              key = f\"{target.url('state')}/points/{member}/run-{os.environ['RUN_ID']}.npz\"",
      "              got = subprocess.run([*store.RCLONE, \"lsf\", key], text=True, capture_output=True)",
      "              ops.spent[\"classA\"] += 1",
      "              if got.returncode == 0 and got.stdout.strip():",
      "                  stored.append(member)",
      "          ops.save()",
      "          ingest = any(m not in stored for m in plan[\"ingest\"])",
      "          if os.environ.get(\"PUBLISH\") == \"true\":",
      "              layer = os.environ.get(\"HAS\") != \"true\" or os.environ.get(\"AGAIN\") == \"true\"",
      "          else:",
      "              layer = any(m not in stored for m in plan[\"region\"])",
      "          print(json.dumps({\"stored\": len(stored), \"scheduled\": len(plan[\"ingest\"]), \"ingest\": ingest, \"layer\": layer}))",
      "          with open(os.environ[\"GITHUB_OUTPUT\"], \"a\", encoding=\"utf-8\") as out:",
      "              out.write(f\"ingest={'true' if ingest else 'false'}\\nlayer={'true' if layer else 'false'}\\n\")",
      "              out.write(f\"work={'true' if ingest or layer else 'false'}\\n\")",
      "          PYCODE",
      "          if grep -qx 'work=false' \"$GITHUB_OUTPUT\"; then echo \"::notice::Run $RUN_ID: every member is stored and the layer needs no build; nothing to do.\"; fi",],
    "May the new layer replace the published one (no key here)": [
      "        id: fuller",
      "        if: ${{ steps.served.outputs.publish == 'true' && steps.daily.outcome == 'success' && steps.todo.outputs.layer == 'true' }}",
      "        run: |",
      "          new=\"$RUNNER_TEMP/members/out/$RUN_ID/members/members-index.json\"",
      "          if [ ! -f \"$new\" ] || ! data/.venv/bin/python -I data/fusion_members_daily.py may-publish --help >/dev/null 2>&1; then",
      "            echo \"publish=true\" >> \"$GITHUB_OUTPUT\"; exit 0   # no layer (the next step says so), or an atmos without the command: as before",
      "          fi",
      "          code=0; data/.venv/bin/python -I data/fusion_members_daily.py may-publish --run \"$RUN_DATE\" --new \"$new\" --published \"$RUNNER_TEMP/members-published.json\" || code=$?",
      "          if [ \"$code\" = 0 ]; then echo \"publish=true\" >> \"$GITHUB_OUTPUT\"",
      "          elif [ \"$code\" = 3 ]; then",
      "            echo \"publish=false\" >> \"$GITHUB_OUTPUT\"",
      "            echo \"::notice::The new members layer of run $RUN_ID lacks something the published one has (the line above); the published one stays.\"",
      "          else echo \"::error::may-publish failed (exit $code); nothing is published.\"; exit 1; fi",],
  };
  for (const [name, lines] of Object.entries(pinned)) {
    assert.equal(steps.filter(step => step.startsWith(`name: ${name}\n`)).map(step => step.replace(/\n+$/, '')).join('\n'), [`name: ${name}`, ...lines].join('\n'), `members step not as pinned: ${name}`);
  }
  const compare = names.indexOf(`name: ${Object.keys(pinned)[2]}`), serve = names.indexOf("name: Serve the members layer to staging (owner's publish switch only)");
  assert.equal(serve, compare + 1, 'the comparison is the step right before the layer is served');
  assert.ok(names.findIndex(name => name.startsWith('name: Ingest each scheduled member')) < compare, 'the comparison comes after the build');
  assert.match(steps[serve], /^        if: \$\{\{ [^\n]* && steps\.fuller\.outputs\.publish == 'true' \}\}$/m, 'the layer is served only after the comparison said so');
  // the published index goes before any layer changes and the new one comes after every layer is right
  const order = ['deletefile "$SERVED_RUNS/$RUN_ID/members/members-index.json"', 'copyto "$f"', 'deletefile "$SERVED_RUNS/$RUN_ID/members/$name"', 'copyto "$dir/members-index.json"'].map(call => steps[serve].indexOf(call));
  assert.ok(order[0] > 0 && order.every((at, k) => k === 0 || at > order[k - 1]), 'the published index goes first, the new one comes last');
  // a build that only adds entries of another element removes no index, and only after staging's own index, list of layers and headers were compared
  const adding = steps[serve].indexOf('if [ "$adds" != true ]; then rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/members-index.json"');
  assert.ok(adding > 0 && steps[serve].slice(0, adding).split('adds=true').length === 2 && steps[serve].slice(0, adding).split('adds=false').length === 4, 'only an adding build keeps the published index, after its comparisons');
  assert.ok(steps[serve].includes('cmp -s "$now" "$was" || { echo "::error::') && steps[serve].includes('[ "$back" = "$sum" ] || { echo "::error::'), 'an adding build compares the index on staging and reads each new layer back');
  // an equal build is left alone, only after its index, its list of layers and each header were compared
  const skip = steps[serve].indexOf('if [ "$same" = true ]; then echo "::notice::Staging already has exactly this members layer');
  assert.ok(skip > 0 && skip < order[0] && steps[serve].slice(0, skip).split('|| same=false\n').length === 4, 'serve leaves an equal layer alone only after three comparisons');
  // a learned state that cannot be restored costs the layer of this slot, not the members' station values
  const pull = steps.find(step => /^        id: pull$/m.test(step)), ingest = steps.find(step => step.startsWith('name: Ingest each scheduled member'));
  assert.match(pull, /^        continue-on-error: true$/m, 'the job goes on without the learned state');
  assert.match(ingest, /^        if: \$\{\{ steps\.pullm\.outcome == 'success' \}\}$/m, 'the members are ingested without the learned state');
  assert.match(ingest, /^          LAYER: \$\{\{ steps\.todo\.outputs\.layer == 'true' && steps\.pull\.outcome == 'success' \}\}$/m, 'no layer without the learned state');
  assert.equal((job.match(/^        id: fuller$/gm) || []).length, 1, 'one step answers as fuller');
}
{
  const learned = await readWorkflow('fusion-learned.yml');
  validateMembersCompleteness(learned);
  const dropIndex = learned.match(/^          code=0; if \[ "\$adds" != true \]; then rclone --s3-no-check-bucket deletefile "\$SERVED_RUNS\/\$RUN_ID\/members\/members-index\.json".*\n/m)[0];
  const compare = learned.match(/^      - name: May the new layer replace the published one[^]*?(?=^      # serve: )/m)[0];
  for (const [from, to, why] of [
    [" && steps.fuller.outputs.publish == 'true' }}", ' }}', /served only after the comparison/],
    ['          elif [ "$code" = 3 ]; then\n            echo "publish=false"', '          elif [ "$code" = 3 ]; then\n            echo "publish=true"', /not as pinned: May the new layer/],
    [' or os.environ.get("AGAIN") == "true"', '', /not as pinned: What is left/],
    ['            : > "$published"; echo "has=true"', '            : > "$published"; echo "has=false"', /not as pinned: Does staging/],
    ['        id: fuller\n', '        id: fuller\n        env:\n          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}\n', /not as pinned: May the new layer/],
    ['        id: daily\n', '        id: fuller\n', /one step answers as fuller/],
    [compare, '', /not as pinned: May the new layer/],
    [dropIndex, '', /the published index goes first/],
    ['if [ "$adds" != true ]; then rclone', 'if false; then rclone', /only an adding build keeps the published index/],
    ['<<<"$have"; then adds=false; break; fi', '<<<"$have"; then break; fi', /only an adding build keeps the published index/],
    ['            [ "$back" = "$sum" ] || {', '            true || {', /reads each new layer back/],
    ['  [ "$(sort <<<"$have")" = "$want" ] || same=false\n', '  true\n', /leaves an equal layer alone only after/],
    ['"$RUNNER_TEMP/members-header" || same=false\n', '"$RUNNER_TEMP/members-header" || true\n', /leaves an equal layer alone only after/],
    ['        id: pull\n        continue-on-error: true\n', '        id: pull\n', /goes on without the learned state/],
    ["          LAYER: ${{ steps.todo.outputs.layer == 'true' && steps.pull.outcome == 'success' }}\n", "          LAYER: ${{ steps.todo.outputs.layer == 'true' }}\n", /no layer without the learned state/],
    [compare, `${compare}      - name: Another step\n        run: touch "$RUNNER_TEMP/members/out/x"\n`, /right before the layer is served/],
  ]) {
    assert.equal(learned.split(from).length - 1, 1, `fault not applicable: ${from}`);
    assert.throws(() => validateMembersCompleteness(learned.replace(from, () => to)), why, `fault not caught: ${from.slice(0, 80)}`);
  }
}
// fusion-learned.yml, the member display (atmos docs/FUSION_MEMBERS_DISPLAY.md): three steps after the layer's serve step,
// behind FUSION_MEMBERS_DISPLAY_STAGING_SERVE and the layer's staging switch, only where this run's daily step built the
// layer. The export runs atmos code and holds no key; the check holds no key and runs no atmos code; the upload holds the
// staging key and runs rclone and jq only. None of them can fail the job or keep the !cancelled() steps after them from
// running. The samples are removed right after the export in every case, and in the daily step as before when the
// export will not run. The capped steps sum to 143 minutes inside the job's 145 (a margin of 2; the last 7 are the
// regional watch's, so the steps before it keep a margin of 9; 10 of them are the live display's three steps).
// fusion-learned.yml, the member display on the live site (the atmos live Worker's contract): the owner's own switch
// FUSION_MEMBERS_DISPLAY_LIVE_SERVE on top of FUSION_MEMBERS_LAYER_LIVE_SERVE. No display file is copied; the live copy is
// runs/<run>/members/display/live-display-index.json, a byte copy of that run's display-index.json, only when every id it
// names is in the atmos record ops/fusion/members-display-live.v1.json. Three steps of the members job after the live
// members steps and before the regional watch: the record checked without a key, the copy (read back), and the withdrawal
// with any switch off, which the serve job also has. None can fail the job; none writes anything but that one name.
const LIVE_DISPLAY_SWITCHES = ['FUSION_MEMBERS_DISPLAY_LIVE_SERVE', 'FUSION_MEMBERS_LAYER_LIVE_SERVE', 'FUSION_MEMBERS_DISPLAY_STAGING_SERVE', 'FUSION_MEMBERS_LAYER_STAGING_SERVE', 'FUSION_MEMBERS_LAYER', 'FUSION_LEARNED_LIVE_SERVE'];
function validateLiveMemberDisplay(membersJob, serveJob) {
  const stepsOf = job => job.replace(/^\s*#.*\n/gm, '').split(/^    steps:\n/m)[1].split(/^      - /m).slice(1);
  const steps = stepsOf(membersJob), names = steps.map(step => step.split('\n')[0]);
  const record = 'name: Check the live display record (live display switch only; no key here)';
  const copy = 'name: Live display index (live display switch only; checks, then a byte copy of the staging display index)';
  const withdraw = 'name: Withdraw every live display index (the live display switch or a switch it needs is off)';
  assert.deepEqual(names.slice(-5, -2), [record, copy, withdraw], 'the live display steps come after the live members steps, before the regional watch');
  assert.equal(names[names.length - 6], 'name: Withdraw every live members index (any of the four switches it needs is off)');
  assert.ok(names.indexOf('name: Upload the member display to staging (display switch only; the approved files, then the index, read back)') < names.indexOf(copy), 'after the staging display upload');
  const [recordStep, copyStep, withdrawStep] = steps.slice(-5, -2);
  const on = "        if: ${{ !cancelled() && vars.FUSION_MEMBERS_DISPLAY_LIVE_SERVE == '1' && vars.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1' }}\n        continue-on-error: true\n";
  assert.ok(recordStep.startsWith(`${record}\n${on}        timeout-minutes: 1\n        run: |\n          test "$FUSION_MEMBERS_DISPLAY_LIVE_SERVE" = 1\n`), 'the live display record step: gated, capped, never fails the job');
  assert.doesNotMatch(recordStep, /secrets\.|RCLONE_|\brclone\b|weatherx:|SERVED_RUNS|LIVE_INDEX|python|data\//, 'the live display record is checked without a key');
  assert.ok(recordStep.includes('\n          record=ops/fusion/members-display-live.v1.json allowed="$RUNNER_TEMP/members-display-live.json"\n'));
  assert.ok(recordStep.includes('\n          git show "HEAD:$record" > "$RUNNER_TEMP/members-display-live.read.json"\n'), 'the record from the checked-out commit');
  assert.ok(recordStep.includes('.target == "live"'));
  assert.equal((recordStep.match(/; exit 1; \}/g) || []).length, 2, 'missing or not a live record: the step fails (continue-on-error)');
  assert.ok(copyStep.startsWith(`${copy}\n${on}        timeout-minutes: 5\n        env:\n`), 'the live display copy: gated on both switches, capped, never fails the job');
  assert.ok(copyStep.includes('\n        run: |\n          set -f\n          test "$FUSION_MEMBERS_DISPLAY_LIVE_SERVE" = 1\n          test "$FUSION_MEMBERS_LAYER_LIVE_SERVE" = 1\n'));
  for (const name of LIVE_DISPLAY_SWITCHES.slice(2)) assert.ok(copyStep.includes(`"${name}=$${name}"`), `the copy also asks ${name}`);
  assert.doesNotMatch(copyStep, /python|data\/|\.py\b|::error::|set -x|--s3-no-check-bucket (?:purge|sync|copy|delete|move|moveto)\s|live-display\//, 'rclone and jq only; one name written or removed; nothing copied but the index');
  // every write and removal is runs/<run>/members/display/live-display-index.json, and the one write copies the checked index
  for (const step of [copyStep, withdrawStep]) for (const [line] of step.matchAll(/^.*\brclone --s3-no-check-bucket (?:copy|copyto|delete|deletefile|moveto|move|purge)\b.*$/gm)) {
    const target = line.match(/(?:copyto "\$index"|deletefile) "([^"]+)"/);
    assert.ok(target, line);
    assert.match(target[1], /^\$SERVED_RUNS\/\$(?:run|RUN_ID)\/members\/display\/live-display-index\.json$/, line);
  }
  assert.doesNotMatch(copyStep, /"\$SERVED_RUNS[^"]*(?:live-index\.json|live-members-index|members-index\.json|layer-)/, 'the copy touches no index but its own');
  // the order: the record, the 48 h stop, the name check before the one write, then its read-back
  const at = text => { const i = copyStep.indexOf(text); assert.ok(i > 0, text); return i; };
  const order = [at("within='$allowed[0].members != [] and (.members | type == \"array\") and ((.absent // []) | type == \"array\") and ([.members[].id, (.absent // [])[].id] - $allowed[0].members == [])'"),
    at('<= 172800'), at('if ! jq -e --slurpfile allowed "$allowed" "$within" "$index" >/dev/null 2>&1; then'),
    // (review 2026-12-18 A1) one listing of the run's display folder: no copy of an index whose files are not all there
    // (review 2026-12-18 N2) the listing goes to a file and jq reads it with --rawfile: no argument limit applies
    at('code=0; timeout -k 10 60 rclone --s3-no-check-bucket lsf --files-only "$SERVED_RUNS/$RUN_ID/members/display/" > "$ld/held.txt" || code=$?'),
    at('lacking="$(jq -r --rawfile held "$ld/held.txt" \'($held | split("\\n")) as $h | [.members[] | .series.key, .map.manifest.key, .map.mask.key]'), at('\n          if [ -n "$lacking" ]; then\n'),
    at('rclone --s3-no-check-bucket copyto "$index" "$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json"'),
    at('if ! timeout -k 10 60 rclone --s3-no-check-bucket cat "$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json" 2>/dev/null | cmp -s - "$index"; then')];
  assert.ok(order.every((i, k) => k === 0 || i > order[k - 1]), `the live display copy is not in its order: ${order}`);
  assert.doesNotMatch(copyStep, /--arg held\b|held="\$\(/, 'the folder listing is never one argument');
  assert.ok(copyStep.includes('\n            if [[ "$code" =~ ^(0|3|4)$ ]] && cmp -s "$ld/copy.json" "$ld/source.json" && jq -e -s --slurpfile allowed "$allowed" "length == 1 and (.[0] | $within)" "$ld/copy.json" >/dev/null 2>&1; then continue; fi\n'), 'a live copy that is not its run\'s display index byte for byte goes');
  // the withdrawal: in both jobs, with any of the six switches off, never a failure, only live-display-index.json
  for (const [job, prefix, base, rest] of [[membersJob, "steps.start.outcome == 'success' && ", '$SERVED_RUNS', '        continue-on-error: true\n        timeout-minutes: 4\n'], [serveJob, '', '$SERVED/runs', '']]) {
    const step = stepsOf(job).find(text => text.startsWith(withdraw));
    assert.ok(step, 'the live display withdrawal is in both jobs');
    assert.ok(step.includes(`\n        if: \${{ !cancelled() && ${prefix}(${LIVE_DISPLAY_SWITCHES.map(name => `vars.${name} != '1'`).join(' || ')}) }}\n${rest}        env:\n`), 'the withdrawal asks all six switches and never fails the job');
    assert.ok(step.includes(`\n          set -f\n          ${LIVE_DISPLAY_SWITCHES.map(name => `test "$${name}" != 1`).join(' || ')}\n`), 'and tests them again first');
    assert.ok(step.includes(`\n            if timeout -k 10 60 rclone --s3-no-check-bucket deletefile "${base}/$run/members/display/live-display-index.json"; then`), 'only the live copies');
    assert.ok(step.includes('-ge 120 ]; then'), 'bounded');
    assert.doesNotMatch(step, /\bexit [1-9]|::error::|--s3-no-check-bucket (?:purge|delete)\s/);
    for (const name of LIVE_DISPLAY_SWITCHES) assert.equal(job.split(`\n      ${name}: \${{ vars.${name} }}\n`).length - 1, 1, `${name} in the job's env`);
  }
}
function validateMemberDisplay(job) {
  const steps = job.replace(/^\s*#.*\n/gm, '').split(/^    steps:\n/m)[1].split(/^      - /m).slice(1), names = steps.map(step => step.split('\n')[0]);
  const at = name => { const i = names.indexOf(`name: ${name}`); assert.ok(i >= 0, `member display step: ${name}`); return i; };
  const serve = at("Serve the members layer to staging (owner's publish switch only)");
  const exported = at('Export the member display (display switch only; atmos code, no key here)'), cleanup = at('Remove the samples from the runner (always, after the member display export)');
  const check = at('Check the member display against the staging record (no key here)'), upload = at('Upload the member display to staging (display switch only; the approved files, then the index, read back)');
  assert.deepEqual([exported, cleanup, check, upload], [serve + 1, serve + 2, serve + 3, serve + 4], 'the display steps follow the layer serve step, in this order');
  assert.deepEqual(names.slice(upload + 1, upload + 3), ['name: Check the live record of the regional models (live members switch only; no key here)',
    'name: Live members index (live members switch only; checks, then a byte copy of the staging members index)'], 'after the upload: the live record, then the live copy');
  const switches = "vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE == '1' && vars.FUSION_MEMBERS_LAYER_STAGING_SERVE == '1'";
  const head = (i, lines) => assert.ok(steps[i].startsWith(`${names[i]}\n${lines.join('\n')}\n`), `member display step not as pinned: ${names[i].slice(6)}`);
  head(exported, ['        id: display_export', `        if: \${{ !cancelled() && ${switches} && steps.daily.outcome == 'success' && steps.todo.outputs.layer == 'true' && steps.pull.outcome == 'success' }}`,
    '        continue-on-error: true', '        timeout-minutes: 8', '        env:', '          SLOT_STARTED: ${{ steps.start.outputs.started }}', '        run: |', '          test "$FUSION_MEMBERS_DISPLAY_STAGING_SERVE" = 1', '          test "$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1']);
  assert.equal(steps[cleanup].replace(/\n+$/, ''), `${names[cleanup]}\n        if: \${{ always() }}\n        run: rm -rf "$RUNNER_TEMP/members/work"`);
  head(check, ['        id: display_check', `        if: \${{ !cancelled() && ${switches} && steps.display_export.outcome == 'success' && steps.display_export.outputs.index == 'true' }}`,
    '        continue-on-error: true', '        timeout-minutes: 3', '        run: |', '          test "$FUSION_MEMBERS_DISPLAY_STAGING_SERVE" = 1', '          test "$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1']);
  head(upload, ['        id: display_upload', `        if: \${{ !cancelled() && ${switches} && steps.display_check.outcome == 'success' }}`,
    '        continue-on-error: true', '        timeout-minutes: 5', '        env:', '          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}',
    '          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}', "          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}",
    '        run: |', '          set -f', '          test "$FUSION_MEMBERS_DISPLAY_STAGING_SERVE" = 1', '          test "$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1']);
  // the export: no key, no remote; the exporter's one command, its output a sibling of members/out
  for (const i of [exported, cleanup, check]) assert.doesNotMatch(steps[i], /secrets\.|RCLONE_|\brclone\b|weatherx:|SERVED_RUNS|LIVE_INDEX|set -x/, `${names[i]} holds no key`);
  assert.ok(steps[exported].includes('\n          code=0; data/.venv/bin/python -I data/fusion_members_display.py export --run "$RUN_ID" --work "$work" --record ops/fusion/members-display-staging.v1.json --out "$out" --layer-index "$layer" --slot-started "$SLOT_STARTED" --budget-min 6 || code=$?\n'));
  assert.ok(steps[exported].includes('\n          work="$RUNNER_TEMP/members/work" out="$RUNNER_TEMP/members/display" layer="$RUNNER_TEMP/members/out/$RUN_ID/members/members-index.json"\n          rm -rf "$out" "$RUNNER_TEMP/members/display-approved"; mkdir "$out"\n'));
  // the slot's start: written once, by the job's first step
  assert.match(steps[0], /\n        id: start\n[^]*\n          echo "started=\$\(date -u \+%Y-%m-%dT%H:%M:%SZ\)" >> "\$GITHUB_OUTPUT"\n/);
  assert.equal(job.split('steps.start.outputs.started').length - 1, 1);
  // the check: no atmos code, nothing run from the display folder; the record from the checked-out commit
  assert.doesNotMatch(steps[check], /python|data\/|\.py\b|\b(?:bash|sh|node|perl|ruby|source|eval|exec|xargs)\b |(?:^\s*|[;&|]\s*|\$\(\s*|\bthen\s+|\bdo\s+)"?\$(?:out|index)\b/m, 'the check runs nothing from the display folder');
  assert.ok(steps[check].includes('\n          git cat-file blob HEAD:ops/fusion/members-display-staging.v1.json > "$ok/record.json" || no '));
  // the upload: steps (a), b0 (the same build: nothing), the empty case, then (b) to (g) in this order; the index is never removed before the new one is written, only after a bad read-back
  const run = steps[upload].split(/^        run: \|\n/m)[1];
  const order = ['rclone --s3-no-check-bucket cat "$SERVED_RUNS/$RUN_ID/members/display/display-index.json" > "$pub/display-index.json"', 'echo "::notice::Staging already has exactly this member display', 'echo "::notice::The record names no member: nothing uploaded;', 'is more than 48 h old; its member display is not uploaded', 'if [ -n "$lost" ]; then',
    'for name in $(cat "$ok/approved.txt"); do\n            [[ "$name" =~ $p1', 'rclone --s3-no-check-bucket copyto "$out/$name"', 'rclone --s3-no-check-bucket copyto "$ok/display-index.json"',
    'got="$(rclone --s3-no-check-bucket cat "$SERVED_RUNS/$RUN_ID/members/display/display-index.json"', 'rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/display/display-index.json"',
    'there="$(rclone --s3-no-check-bucket lsf --files-only "$SERVED_RUNS/$RUN_ID/members/display/")"', 'rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/display/$name"'].map(text => run.indexOf(text));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), `the upload is not in the order a to g: ${order}`);
  assert.equal(run.split('/members/display/display-index.json"').length - 1, 4, 'the index: read, written once, read back, removed after a bad read-back');
  assert.doesNotMatch(run, /\bpurge\b|set -x/);
  // the samples: removed in the daily step as before unless the export will read them, and after the export in every case
  const daily = steps[names.findIndex(name => name.startsWith('name: Ingest each scheduled member'))];
  assert.match(daily, /^          DISPLAY: \$\{\{ vars\.FUSION_MEMBERS_DISPLAY_STAGING_SERVE == '1' && vars\.FUSION_MEMBERS_LAYER_STAGING_SERVE == '1' \}\}$/m);
  assert.match(daily, /^          if \[ "\$DISPLAY" = true \] && \[ "\$LAYER" = true \]; then echo "the samples stay on the runner for the member display export"; else rm -rf "\$RUNNER_TEMP\/members\/work"; fi$/m);
  assert.equal(job.split('rm -rf "$RUNNER_TEMP/members/work"').length - 1, 2, 'the samples are removed in two places only');
  // one display need builds the layer again, and only that one: the layer is on staging but the run has no display
  // index (both switches on; the served step read it). Otherwise no learned-state pull or layer build for the display.
  assert.doesNotMatch(steps[names.findIndex(name => name.startsWith('name: Restore the learned bake state'))], /DISPLAY|display/);
  const todo = steps[names.findIndex(name => name.startsWith('name: What is left to do'))];
  assert.deepEqual(todo.match(/^.*(?:DISPLAY|display).*$/gm), [
    `          DISPLAY_MISSING: \${{ ${switches} && steps.served.outputs.display == 'missing' }}`,
    '          if [ "$AGAIN" != true ] && [ "$DISPLAY_MISSING" = true ] && [ "$PUBLISH" = true ] && [ "$HAS" = true ]; then',
    '            echo "::notice::Run $RUN_ID has its members layer on staging but no member display yet; the layer is built again so the display can be exported (a later slot that finds a display index does not build it again)."'], 'the layer is built again for the display only when the run has no display index');
  const served = steps[names.findIndex(name => name.startsWith("name: Does staging already have this run's layer"))];
  assert.deepEqual(served.match(/^.*display=missing.*$/gm), ['            echo "display=missing" >> "$GITHUB_OUTPUT"'], 'display=missing is written in one place');
  assert.ok(served.indexOf('\n          if [ "$FUSION_MEMBERS_DISPLAY_STAGING_SERVE" != 1 ] || [ ! -s "$published" ] ') > served.indexOf('            : > "$published"; echo "has=true"'), 'the display index is read only after the layer index, and only with the switch on');
  // the caps: 143 minutes of capped steps inside the job's 145
  assert.match(job, /^    timeout-minutes: 145$/m);
  assert.equal([...job.matchAll(/^        timeout-minutes: (\d+)$/gm)].reduce((sum, match) => sum + Number(match[1]), 0), 143);
  for (const i of [exported, check, upload]) assert.match(steps[i], /^        continue-on-error: true$/m);
}
{
  const learned = await readWorkflow('fusion-learned.yml');
  const job = workflow => workflow.split(/^  members:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
  validateMemberDisplay(job(learned));
  for (const [from, to, why] of [
    ["steps.daily.outcome == 'success' && steps.todo.outputs.layer == 'true' && steps.pull.outcome == 'success' }}\n        continue-on-error: true\n        timeout-minutes: 8", "steps.daily.outcome == 'success' }}\n        continue-on-error: true\n        timeout-minutes: 8", /not as pinned: Export/],
    ['        id: display_check\n', '        id: display_check\n        env:\n          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}\n', /not as pinned: Check/],
    ['        id: display_upload\n        if: ${{ !cancelled() && ', '        id: display_upload\n        if: ${{ ', /not as pinned: Upload/],
    ['        id: display_upload\n        if: ${{ !cancelled() && vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE == \'1\' && vars.FUSION_MEMBERS_LAYER_STAGING_SERVE == \'1\' && steps.display_check.outcome == \'success\' }}\n        continue-on-error: true\n', '        id: display_upload\n        if: ${{ !cancelled() && vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE == \'1\' && vars.FUSION_MEMBERS_LAYER_STAGING_SERVE == \'1\' && steps.display_check.outcome == \'success\' }}\n', /not as pinned: Upload/],
    ['        if: ${{ always() }}\n', '        if: ${{ success() }}\n', /Remove the samples|deepStrictEqual|strictEqual/],
    ['; else rm -rf "$RUNNER_TEMP/members/work"; fi\n', '; fi\n', /DISPLAY|rm -rf|two places/],
    ['    timeout-minutes: 145\n', '    timeout-minutes: 140\n', /145/],
    ['        timeout-minutes: 3\n', '        timeout-minutes: 13\n', /not as pinned: Check/],
    ['          git cat-file blob HEAD:ops', '          cat ops/fusion/members-display-staging.v1.json > /dev/null; git cat-file blob HEAD:ops', /git cat-file|ok/],
    ["          DISPLAY_MISSING: ${{ vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE == '1' && vars.FUSION_MEMBERS_LAYER_STAGING_SERVE == '1' && ", '          DISPLAY_MISSING: ${{ ', /built again for the display only/],
    [' && [ "$PUBLISH" = true ] && [ "$HAS" = true ]; then\n            AGAIN=true\n', '; then\n            AGAIN=true\n', /built again for the display only/],
    ['            echo "display=missing" >> "$GITHUB_OUTPUT"\n          else\n', '            echo "display=missing" >> "$GITHUB_OUTPUT"\n          else\n            echo "display=missing" >> "$GITHUB_OUTPUT"\n', /written in one place/],
    ['          if [ "$FUSION_MEMBERS_DISPLAY_STAGING_SERVE" != 1 ] || [ ! -s "$published" ] ', '          if [ ! -s "$published" ] ', /only with the switch on/],
  ]) {
    assert.equal(learned.split(from).length - 1, 1, `fault not applicable: ${from.slice(0, 80)}`);
    assert.throws(() => validateMemberDisplay(job(learned.replace(from, () => to))), why, `fault not caught: ${from.slice(0, 80)}`);
  }
}
{
  const learned = await readWorkflow('fusion-learned.yml');
  const jobOf = (workflow, name) => workflow.split(new RegExp(`^  ${name}:\\n`, 'm'))[1].split(/^  [a-z-]+:\n/m)[0];
  validateLiveMemberDisplay(jobOf(learned, 'members'), jobOf(learned, 'serve'));
  const copyIf = "        if: ${{ !cancelled() && vars.FUSION_MEMBERS_DISPLAY_LIVE_SERVE == '1' && vars.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1' }}\n        continue-on-error: true\n        timeout-minutes: 5\n        env:\n";
  for (const [from, to, why] of [
    [copyIf, copyIf.replace("        continue-on-error: true\n", ''), /live display copy/],
    [copyIf, copyIf.replace(" && vars.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1'", ''), /live display copy/],
    ['copyto "$index" "$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json" || code=$?', 'copyto "$index" "$SERVED_RUNS/$RUN_ID/members/live-members-index.json" || code=$?', /live-members-index|no index but its own|order/],
    ['          if ! jq -e --slurpfile allowed "$allowed" "$within" "$index" >/dev/null 2>&1; then\n', '          if false; then\n', /\$within/],
    ["          now=\"$(date -u +%s)\"\n          jq -n -e --arg r \"$RUN_ID\" --argjson now \"$now\" '$now - (\"\\($r[0:4])-\\($r[4:6])-\\($r[6:8])T00:00:00Z\" | fromdateiso8601) <= 172800' >/dev/null || { echo \"::notice::Run $RUN_ID is more than 48 h old; no live display index is written.\"; exit 0; }\n", '', /172800/],
    ["vars.FUSION_MEMBERS_LAYER != '1' || vars.FUSION_LEARNED_LIVE_SERVE != '1') }}\n        continue-on-error: true\n        timeout-minutes: 4\n        env:\n          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}\n          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}\n          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}\n        run: |\n          set -f\n          test \"$FUSION_MEMBERS_DISPLAY_LIVE_SERVE\"", "vars.FUSION_MEMBERS_LAYER != '1') }}\n        continue-on-error: true\n        timeout-minutes: 4\n        env:\n          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}\n          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}\n          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}\n        run: |\n          set -f\n          test \"$FUSION_MEMBERS_DISPLAY_LIVE_SERVE\"", /six switches/],
    ['            if [[ "$code" =~ ^(0|3|4)$ ]] && cmp -s "$ld/copy.json" "$ld/source.json" && jq', '            if [[ "$code" =~ ^(0|3|4)$ ]] && jq', /byte for byte/],
  ]) {
    assert.equal(learned.split(from).length - 1, 1, `fault not applicable: ${from.slice(0, 80)}`);
    const changed = learned.replace(from, () => to);
    assert.throws(() => validateLiveMemberDisplay(jobOf(changed, 'members'), jobOf(changed, 'serve')), why, `fault not caught: ${from.slice(0, 80)}`);
  }
}
// fusion-learned.yml, the live copy first (atmos docs/FUSION_MEMBERS_DISPLAY.md, "Contract for the live step"): the live
// Worker keeps a display body up to 48 h while a run's live copy lists it, so deleting the file does not withdraw it.
// Every step that deletes display files removes that run's live-display-index.json first, alone, and deletes no file of
// the run when that removal fails: the members layer withdrawals and the display withdrawals of both jobs, the members
// job's retention (in the layer serve step), and the display upload's removal of older files.
function validateLiveDisplayFirst(membersJob, serveJob) {
  const stepsOf = job => job.replace(/^\s*#.*\n/gm, '').split(/^    steps:\n/m)[1].split(/^      - /m).slice(1);
  const removesFiles = /\brclone --s3-no-check-bucket (?:purge "[^"]*\/members"|delete "[^"]*\/members\/display"|deletefile "[^"]*\/members\/display\/\$name")/;
  const liveFirst = /^( *)(code|lc)=0; (?:timeout -k 10 60 )?rclone --s3-no-check-bucket deletefile "\$(?:SERVED\/runs|SERVED_RUNS)\/\$(run|old)\/members\/display\/live-display-index\.json" 2>\/dev\/null \|\| \2=\$\?$/;
  const deleting = [[serveJob, 'Withdraw every members layer from staging (members publish switch off)'], [serveJob, 'Withdraw every member display from staging (display switch off)'],
    [membersJob, 'Withdraw every members layer from staging (publish switch off)'], [membersJob, 'Withdraw every member display from staging (display switch off, or a record that names no member)'],
    [membersJob, "Serve the members layer to staging (owner's publish switch only)"]];
  for (const [job, name] of deleting) {
    const step = stepsOf(job).find(text => text.startsWith(`name: ${name}\n`));
    assert.ok(step, name);
    const lines = step.split('\n'), removals = lines.map((line, i) => removesFiles.test(line) ? i : -1).filter(i => i >= 0);
    assert.ok(removals.length > 0, `${name}: removes display files`);
    for (const i of removals) {
      // inside the same loop, before the removal: the live copy's removal, then a stop of this run when it failed
      const j = lines.slice(0, i).findLastIndex(line => /\blive-display-index\.json\b/.test(line) || /^\s*for \w+ in /.test(line));
      const first = liveFirst.exec(lines[j] ?? '');
      assert.ok(first, `${name}: the live copy is not removed first: ${lines[i].trim()}`);
      const kept = /display"/.test(lines[i]) ? 'member display' : 'members folder', again = first[2] === 'code' ? '; the next serve or members run tries again' : '';
      assert.equal(lines[j + 1], `${first[1]}if ! [[ "$${first[2]}" =~ ^(0|3|4)$ ]]; then echo "::warning::the live display index of run $${first[3]} could not be removed (rclone exit $${first[2]}), so its ${kept} stays this time (the live copy goes first)${again}."; continue; fi`,
        `${name}: a live copy that is not removed keeps the run's files`);
      // a display withdrawal, and a members layer withdrawal before its purge, then removes the run's display-index.json,
      // alone, and keeps the run's files when it cannot (review 2026-12-18 A1 and N1: a left-over index naming deleted
      // files, or frames a partial purge removed, would be copied by the live step)
      if (first[2] === 'code') {
        const base = /"\$SERVED\/runs\//.test(lines[j]) ? '$SERVED/runs' : '$SERVED_RUNS', display = /display"/.test(lines[i]);
        assert.deepEqual(lines.slice(j + 2, j + 4), [
          `${first[1]}code=0; ${display ? 'timeout -k 10 60 ' : ''}rclone --s3-no-check-bucket deletefile "${base}/$run/members/display/display-index.json" 2>/dev/null || code=$?`,
          `${first[1]}if ! [[ "$code" =~ ^(0|3|4)$ ]]; then echo "::warning::the display index of run $run could not be removed (rclone exit $code), so its ${display ? 'member display files stay this time (the index goes before them)' : 'members folder stays this time (the index goes before the folder)'}; the next serve or members run tries again."; continue; fi`],
          `${name}: the index is not removed before the files, or a failed removal does not keep them`);
        assert.equal(i, j + (display ? 5 : 4), `${name}: the files go right after the index`);
      }
    }
  }
  // the upload: a live copy of this run that names a build other than the new or the replaced one goes before step (g);
  // a copy that cannot be read or removed means no file goes
  const upload = stepsOf(membersJob).find(text => text.startsWith('name: Upload the member display to staging (display switch only; the approved files, then the index, read back)\n'));
  const at = text => { const i = upload.indexOf(text); assert.ok(i >= 0, `upload: ${text}`); return i; };
  const order = [at('\n          clear=true; lc=0; lcopy="$(rclone --s3-no-check-bucket cat "$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json" 2>/dev/null)" || lc=$?\n'),
    at('\n          if ! [[ "$lc" =~ ^(0|3|4)$ ]]; then clear=false\n'),
    at(`\n          elif [ -n "$lcopy" ] && ! jq -e -s --arg b "$build" --arg w "$was" 'length == 1 and (.[0].buildId == $b or ($w != "" and .[0].buildId == $w))' <<<"$lcopy" >/dev/null 2>&1; then\n            lc=0; rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json" || lc=$?\n`),
    at('; else clear=false; fi\n'),
    at('\n          if [ "$clear" != true ]; then\n            echo "::warning::'),
    at('\n          elif [ "$code" != 0 ]; then\n            echo "::warning::the display folder of run $RUN_ID could not be listed'),
    at('rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/display/$name"')];
  assert.ok(order.every((i, k) => k === 0 || i > order[k - 1]), `upload: the live copy is not handled before step (g): ${order}`);
  assert.equal(upload.split('clear=').length - 1, 3, 'upload: clear is set in three places only');
}
{
  const learned = await readWorkflow('fusion-learned.yml');
  const jobOf = (workflow, name) => workflow.split(new RegExp(`^  ${name}:\\n`, 'm'))[1].split(/^  [a-z-]+:\n/m)[0];
  validateLiveDisplayFirst(jobOf(learned, 'members'), jobOf(learned, 'serve'));
  const serveFirst = '            code=0; rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/display/live-display-index.json" 2>/dev/null || code=$?\n';
  const serveStop = '            if ! [[ "$code" =~ ^(0|3|4)$ ]]; then echo "::warning::the live display index of run $run could not be removed (rclone exit $code), so its members folder stays this time (the live copy goes first); the next serve or members run tries again."; continue; fi\n';
  const servePurge = '            rclone --s3-no-check-bucket purge "$SERVED/runs/$run/members" 2>/dev/null && echo "withdrawn: members layer of run $run" || true\n';
  const retainFirst = '              lc=0; rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$old/members/display/live-display-index.json" 2>/dev/null || lc=$?\n';
  const displayFirst = '            code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/display/live-display-index.json" 2>/dev/null || code=$?\n';
  const layerStop = '            if ! [[ "$code" =~ ^(0|3|4)$ ]]; then echo "::warning::the display index of run $run could not be removed (rclone exit $code), so its members folder stays this time (the index goes before the folder); the next serve or members run tries again."; continue; fi\n';
  const serveLayerIndex = '            code=0; rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/display/display-index.json" 2>/dev/null || code=$?\n', serveLayerStop = layerStop;
  const membersLayerStop = '            code=0; rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/display/display-index.json" 2>/dev/null || code=$?\n' + layerStop;
  for (const [from, to, why] of [
    [serveFirst + serveStop, '', /live copy is not removed first/],
    [serveFirst + serveStop + serveLayerIndex + serveLayerStop + servePurge, servePurge + serveFirst + serveStop + serveLayerIndex + serveLayerStop, /live copy is not removed first/],
    [serveFirst + serveStop, serveFirst + serveStop.replace('; continue; fi', '; fi'), /keeps the run's files/],
    [retainFirst, '', /live copy is not removed first/],
    ['so its member display files stay this time (the index goes before them); the next serve or members run tries again."; continue; fi\n            code=0\n            timeout -k 10 60 rclone --s3-no-check-bucket delete "$SERVED/runs/', 'so its member display files stay this time (the index goes before them); the next serve or members run tries again."; fi\n            code=0\n            timeout -k 10 60 rclone --s3-no-check-bucket delete "$SERVED/runs/', /index is not removed before the files/],
    [displayFirst, displayFirst.replace('/live-display-index.json', '/live-members-index.json'), /live copy is not removed first/],
    [serveLayerIndex + serveLayerStop, '', /index is not removed before the files/],
    [serveLayerIndex + serveLayerStop + servePurge, servePurge + serveLayerIndex + serveLayerStop, /index is not removed before the files/],
    [membersLayerStop, membersLayerStop.replace('; continue; fi', '; fi'), /index is not removed before the files/],
    ['\n          if [ "$clear" != true ]; then\n', '\n          if false; then\n', /upload/],
    ['; else clear=false; fi\n', '; fi\n', /upload/],
  ]) {
    assert.equal(learned.split(from).length - 1, 1, `fault not applicable: ${from.slice(0, 80)}`);
    const changed = learned.replace(from, () => to);
    assert.throws(() => validateLiveDisplayFirst(jobOf(changed, 'members'), jobOf(changed, 'serve')), why, `fault not caught: ${from.slice(0, 80)}`);
  }
}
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
      // only in its eight rclone-only steps (never in a step that runs atmos code), behind its own switches
      // FUSION_MEMBERS_LAYER and FUSION_MEMBERS_LAYER_STAGING_SERVE, and only under runs/ of the same
      // staging prefix, where it may write or remove nothing but runs/<run>/members/. Its last two steps before the
      // regional watch write and
      // remove runs/<run>/members/live-members-index.json, the one object that lets the live Worker answer a run's
      // extra models, behind a further switch FUSION_MEMBERS_LAYER_LIVE_SERVE. The one staging path outside runs/
      // is live-index.json, which this job only ever reads. The member display (FUSION_MEMBERS_DISPLAY_STAGING_SERVE, atmos
      // docs/FUSION_MEMBERS_DISPLAY.md) adds two of the seven: its upload, below runs/<run>/members/display/ only, and its
      // withdrawal; the export and the check before the upload hold no key.
      assert.deepEqual([...new Set([...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(match => match[1]))].sort(),
        ['ATMOS_DEPLOY_KEY', 'FUSION_LEARNED_R2_ACCESS_KEY_ID', 'FUSION_LEARNED_R2_SECRET_ACCESS_KEY',
          'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']);
      const serveJob = workflow.split(/^  serve:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
      const membersJob = workflow.split(/^  members:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
      assert.doesNotMatch(workflow.replace(serveJob, '').replace(membersJob, ''), /secrets\.R2_|weatherx-data-staging|RCLONE_CONFIG_WEATHERX/);
      assert.match(membersJob, /^    if: \$\{\{ vars\.FUSION_LEARNED_BAKE == '1' && github\.ref == 'refs\/heads\/main' && vars\.FUSION_MEMBERS_LAYER == '1' && /m);
      assert.match(membersJob, /^          test "\$FUSION_MEMBERS_LAYER" = 1$/m);
      assert.deepEqual([...new Set(membersJob.match(/weatherx:[A-Za-z0-9_.\/-]+/g))],
        ['weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs', 'weatherx:weatherx-data-staging/fusion-learned-staging/v1/live-index.json']);
      for (const name of ['FUSION_MEMBERS_LAYER', 'FUSION_MEMBERS_LAYER_STAGING_SERVE', 'FUSION_LEARNED_LIVE_SERVE', 'FUSION_MEMBERS_LAYER_LIVE_SERVE', 'FUSION_MEMBERS_DISPLAY_STAGING_SERVE', 'FUSION_MEMBERS_DISPLAY_LIVE_SERVE']) {
        assert.equal(membersJob.split(`\n      ${name}: \${{ vars.${name} }}\n`).length - 1, 1, name);
        assert.equal((membersJob.match(new RegExp(`^\\s+${name}:`, 'gm')) || []).length, 1, `${name} is set once`);
      }
      assert.match(serveJob, /^      FUSION_MEMBERS_LAYER_LIVE_SERVE: \$\{\{ vars\.FUSION_MEMBERS_LAYER_LIVE_SERVE \}\}$/m);
      assert.match(serveJob, /^      FUSION_MEMBERS_DISPLAY_STAGING_SERVE: \$\{\{ vars\.FUSION_MEMBERS_DISPLAY_STAGING_SERVE \}\}$/m);
      assert.match(serveJob, /^      FUSION_MEMBERS_DISPLAY_LIVE_SERVE: \$\{\{ vars\.FUSION_MEMBERS_DISPLAY_LIVE_SERVE \}\}$/m);
      assert.equal((membersJob.match(/^\s+(?:SERVED_RUNS|LIVE_INDEX):/gm) || []).length, 2, 'each staging place is set once');
      // the staging pair lives in step env only, in exactly eleven steps, none of which runs Python or atmos code
      assert.doesNotMatch(membersJob.split(/^    steps:\n/m)[0], /secrets\.R2_/);
      const membersStagingSteps = membersJob.split(/^    steps:\n/m)[1].split(/^      - /m).filter(step => /secrets\.R2_/.test(step));
      assert.deepEqual(membersStagingSteps.map(step => step.split('\n')[0]), [
        'name: Withdraw every members layer from staging (publish switch off)',
        'name: Withdraw every member display from staging (display switch off, or a record that names no member)',
        'name: Does staging already have this run\'s layer (only with the publish switch on)',
        'name: Serve the members layer to staging (owner\'s publish switch only)',
        'name: Upload the member display to staging (display switch only; the approved files, then the index, read back)',
        'name: Live members index (live members switch only; checks, then a byte copy of the staging members index)',
        'name: Live entries of the other elements (live members switch only; only what their live records allow)',
        'name: Withdraw every live members index (any of the four switches it needs is off)',
        'name: Live display index (live display switch only; checks, then a byte copy of the staging display index)',
        'name: Withdraw every live display index (the live display switch or a switch it needs is off)',
        'name: Read what the regional watch compares (read only; no atmos code here)']);
      // the regional watch (atmos docs/FUSION_MEMBERS_LAYER.md, "The daily watch W1"): the last two steps, neither can fail the
      // job; the reader only reads, and the step that runs atmos code holds no key
      const watchSteps = membersJob.replace(/^\s*#.*\n/gm, '').split(/^      - /m).slice(-2);
      assert.deepEqual(watchSteps.map(step => step.split('\n')[0]), ['name: Read what the regional watch compares (read only; no atmos code here)',
        'name: Regional watch W1 (forecasts only; no key here; never fails the job)']);
      for (const step of watchSteps) assert.match(step, /^        continue-on-error: true$/m);
      assert.deepEqual(watchSteps[0].match(/rclone --s3-no-check-bucket \S+/g), ['rclone --s3-no-check-bucket cat']);
      assert.doesNotMatch(watchSteps[1], /secrets\.|RCLONE_|\brclone\b|SERVED_RUNS|LIVE_INDEX/);
      for (const step of membersStagingSteps) assert.doesNotMatch(step, /python|data\/|\.py\b|GITHUB_WORKSPACE/);
      assert.match(membersStagingSteps[0], /^        if: \$\{\{ vars\.FUSION_MEMBERS_LAYER_STAGING_SERVE != '1' \}\}$/m);
      // the one member display withdrawal of this job: switch off, or (switch on) a valid record that names no member
      assert.ok(membersStagingSteps[1].includes("\n        if: ${{ !cancelled() && steps.start.outcome == 'success' && (vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE != '1' || vars.FUSION_MEMBERS_LAYER_STAGING_SERVE == '1') }}\n"));
      assert.ok(membersStagingSteps[1].includes(`\n        run: |\n          set -f\n          if [ "$FUSION_MEMBERS_DISPLAY_STAGING_SERVE" = 1 ]; then\n            test "$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1\n`));
      assert.ok(membersStagingSteps[1].includes("\n            jq -e '.members == []' ops/fusion/members-display-staging.v1.json >/dev/null || exit 0\n"));
      assert.ok(membersJob.indexOf('\n      - name: Verify a clean atmos checkout that carries the members job\n') < membersJob.indexOf('\n      - name: Withdraw every member display from staging ('), 'it reads the checked-out record');
      assert.equal(membersJob.split('deletefile "$SERVED_RUNS/$run/members/display/display-index.json"').length - 1, 2, 'the display and the layer withdrawals (every run); nothing else removes a whole display');
      assert.ok(membersStagingSteps[1].includes('\n        continue-on-error: true\n'), 'the withdrawal never costs the ingest');
      assert.match(membersStagingSteps[2], /^          if \[ "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" != 1 \]; then echo "publish=false" >> "\$GITHUB_OUTPUT"; echo "has=false" >> "\$GITHUB_OUTPUT"; exit 0; fi$/m);
      assert.match(membersStagingSteps[3], /^        if: \$\{\{ steps\.served\.outputs\.publish == 'true' && /m);
      assert.match(membersStagingSteps[3], /^          test "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1$/m);
      assert.match(membersStagingSteps[3], /^          test -z "\$\(find "\$RUNNER_TEMP\/members\/out" -type f ! -name members-index\.json ! -name 'layer-\*\.bin' -print -quit\)"$/m);
      // the live members switch: tested in the step's `if` and again by its first line; the withdrawal likewise
      assert.match(membersStagingSteps[5], /^        if: \$\{\{ !cancelled\(\) && vars\.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1' \}\}$/m);
      assert.match(membersStagingSteps[5], /^        run: \|\n          test "\$FUSION_MEMBERS_LAYER_LIVE_SERVE" = 1\n/m);
      // (in both jobs: with any of the four switches off; FUSION_MEMBERS_LAYER off is seen only by serve, as the members
      // job does not start without it)
      const liveMembersSwitches = ['FUSION_MEMBERS_LAYER_LIVE_SERVE', 'FUSION_MEMBERS_LAYER_STAGING_SERVE', 'FUSION_MEMBERS_LAYER', 'FUSION_LEARNED_LIVE_SERVE'];
      for (const job of [serveJob, membersJob]) {
        const step = job.split(/^      - /m).find(text => text.startsWith('name: Withdraw every live members index ('));
        assert.ok(step.includes(`\n        if: \${{ !cancelled() && (${liveMembersSwitches.map(name => `vars.${name} != '1'`).join(' || ')}) }}\n`), 'the live members withdrawal asks all four switches');
        assert.ok(step.includes(`\n        run: |\n          ${liveMembersSwitches.map(name => `test "$${name}" != 1`).join(' || ')}\n`), 'and tests them again first');
        for (const name of liveMembersSwitches) assert.equal(job.split(`\n      ${name}: \${{ vars.${name} }}\n`).length - 1, 1, `${name} in the job's env`);
      }
      // every staging path the job touches ends in runs/<run>/members
      for (const step of membersStagingSteps) for (const use of step.match(/"\$SERVED_RUNS\/[^"]*"/g) || []) {
        assert.match(use, /^"\$SERVED_RUNS\/(?:"$|\$(?:run|old|RUN_ID)\/members(?:\/|"))/, use);
      }
      // review 2026-12-10: the bare root is only ever listed (never purged or copied to), no path can climb out,
      // no variable that forms a staging path is reassigned, no other program runs beside rclone and jq, and the
      // publish switch is the first thing each switched step tests
      // the member display withdrawal lists the runs once, bounded, and keeps only run ids (as the loop line below pins)
      const displayListing = `          listed="$(timeout -k 10 60 rclone --s3-no-check-bucket lsf --dirs-only "$SERVED_RUNS/" 2>/dev/null)" || code=$?`;
      assert.equal(membersJob.split(`\n${displayListing}\n`).length - 1, 1);
      assert.equal(membersJob.split(`\n          for run in $(printf '%s\\n' "$listed" | tr -d / | grep -E '^[0-9]{10}$' || true); do\n`).length - 1, 1);
      // and stays bounded (it must never block the ingest): the step whole (comment lines aside), as the serve job's
      // withdrawal is pinned: every rclone call under timeout -k 10 60, the clock started once before the loop, and no
      // new run started after 120 s (a run already started can still take its three calls)
      const displayWithdrawal = [
        "name: Withdraw every member display from staging (display switch off, or a record that names no member)",
        "        if: ${{ !cancelled() && steps.start.outcome == 'success' && (vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE != '1' || vars.FUSION_MEMBERS_LAYER_STAGING_SERVE == '1') }}",
        "        continue-on-error: true",
        "        env:",
        "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
        "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
        "          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}",
        "        run: |",
        "          set -f",
        "          if [ \"$FUSION_MEMBERS_DISPLAY_STAGING_SERVE\" = 1 ]; then",
        "            test \"$FUSION_MEMBERS_LAYER_STAGING_SERVE\" = 1",
        "            jq -e '.schemaVersion == 1 and .target == \"staging\" and (.members | type == \"array\")' ops/fusion/members-display-staging.v1.json >/dev/null 2>&1 || { echo \"::warning::the staging display record could not be read; the member displays on staging are left as they are.\"; exit 0; }",
        "            jq -e '.members == []' ops/fusion/members-display-staging.v1.json >/dev/null || exit 0",
        "            echo \"::notice::The staging display record names no member: the member display of every run is withdrawn.\"",
        "          fi",
        "          if [ \"$HAVE_STAGING_KEY\" != true ]; then echo \"::warning::no staging key: member displays on staging not checked\"; exit 0; fi",
        "          test \"$SERVED_RUNS\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs",
        "          began=$SECONDS; code=0",
        "          listed=\"$(timeout -k 10 60 rclone --s3-no-check-bucket lsf --dirs-only \"$SERVED_RUNS/\" 2>/dev/null)\" || code=$?",
        "          if [ \"$code\" != 0 ]; then echo \"::warning::the runs on staging could not be listed (rclone exit $code); the member displays are left as they are, the next serve or members run tries again.\"; exit 0; fi",
        "          for run in $(printf '%s\\n' \"$listed\" | tr -d / | grep -E '^[0-9]{10}$' || true); do",
        "            if [ $((SECONDS - began)) -ge 120 ]; then echo \"::warning::the member display withdrawal stopped after 120 s, before run $run; the next serve or members run goes on.\"; break; fi",
        "            code=0; held=\"$(timeout -k 10 60 rclone --s3-no-check-bucket lsf --files-only \"$SERVED_RUNS/$run/members/display/\" 2>/dev/null)\" || code=$?",
        "            if [ \"$code\" = 3 ] || { [ \"$code\" = 0 ] && [ -z \"$held\" ]; }; then continue; fi",
        "            code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/display/live-display-index.json\" 2>/dev/null || code=$?",
        "            if ! [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::warning::the live display index of run $run could not be removed (rclone exit $code), so its member display stays this time (the live copy goes first); the next serve or members run tries again.\"; continue; fi",
        "            code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/display/display-index.json\" 2>/dev/null || code=$?",
        "            if ! [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::warning::the display index of run $run could not be removed (rclone exit $code), so its member display files stay this time (the index goes before them); the next serve or members run tries again.\"; continue; fi",
        "            code=0",
        "            timeout -k 10 60 rclone --s3-no-check-bucket delete \"$SERVED_RUNS/$run/members/display\" --include '/series-*.bin' --include '/manifest-*.json' --include '/mask-*.png' --include '/frame-*.png' || code=$?",
        "            if [ \"$code\" = 0 ]; then echo \"withdrawn: member display of run $run\"; else echo \"::warning::the member display of run $run was not withdrawn whole (rclone exit $code); the next serve or members run tries again.\"; fi",
        "          done"];
      assert.equal(membersStagingSteps[1].replace(/^\s*#.*\n/gm, '').replace(/\n+$/, ''), displayWithdrawal.join('\n'), 'members step not as pinned: the member display withdrawal');
      const liveMembersListing = `          found="$(rclone --s3-no-check-bucket lsf -R --files-only --include '/*/members/live-members-index.json' "$SERVED_RUNS/")" || code=$?`;
      const liveDisplayListing = `          found="$(timeout -k 10 60 rclone --s3-no-check-bucket lsf -R --files-only --include '/*/members/display/live-display-index.json' "$SERVED_RUNS/")" || code=$?`;
      for (const step of membersStagingSteps) {
        for (const [line] of step.matchAll(/^.*"\$SERVED_RUNS\/".*$/gm)) if (line !== liveMembersListing && line !== displayListing && line !== liveDisplayListing) assert.match(line, /\$\(rclone --s3-no-check-bucket lsf --dirs-only "\$SERVED_RUNS\/" (?:2>\/dev\/null )?\| tr -d \/ \| grep -E '\^\[0-9\]\{10\}\$'/, line);
        assert.doesNotMatch(step, /\.\.|\$\{SERVED_RUNS|\$SERVED_RUNS(?![\/"])|"\$SERVED_RUNS"(?! = weatherx:)|weatherx:(?!weatherx-data-staging\/fusion-learned-staging\/v1\/(?:runs|live-index\.json)$)|\$\{LIVE_INDEX|\$LIVE_INDEX(?!")|^\s*(?:SERVED_RUNS|LIVE_INDEX)=|^\s*(?:run|old|RUN_ID|dir)=(?!"\$RUNNER_TEMP\/members\/out\/\$RUN_ID\/members"$)|secrets\[|toJSON\(secrets|\b(?:bash|sh|node|perl|ruby|source)\b /m);
      }
      assert.doesNotMatch(workflow, /secrets\[|toJSON\(secrets\)/);
      // every rclone call of these steps is a read (cat, lsf) or one of these exact writes and removals, in this order;
      // live-index.json is only read; live-members-index.json is written once, from the bytes the step checked
      // (every removal of display files is preceded by the removal of that run's live display copy, alone: atmos
      // docs/FUSION_MEMBERS_DISPLAY.md, the live step's contract; validateLiveDisplayFirst pins how)
      const membersWrites = [
        'code=0; rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/display/live-display-index.json" 2>/dev/null || code=$?',
        'code=0; rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/display/display-index.json" 2>/dev/null || code=$?',  // (review 2026-12-18 N1) the index before the purge
        'rclone --s3-no-check-bucket purge "$SERVED_RUNS/$run/members" 2>/dev/null && echo "withdrawn: members layer of run $run" || true',
        'code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/display/live-display-index.json" 2>/dev/null || code=$?',
        'code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/display/display-index.json" 2>/dev/null || code=$?',
        'timeout -k 10 60 rclone --s3-no-check-bucket delete "$SERVED_RUNS/$run/members/display" --include \'/series-*.bin\' --include \'/manifest-*.json\' --include \'/mask-*.png\' --include \'/frame-*.png\' || code=$?',
        'code=0; if [ "$adds" != true ]; then rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/members-index.json" || code=$?; fi',
        'rclone --s3-no-check-bucket copyto "$f" "$SERVED_RUNS/$RUN_ID/members/${f##*/}" || continue',  // a build that only adds: a layer no index names yet
        'rclone --s3-no-check-bucket copyto "$f" "$SERVED_RUNS/$RUN_ID/members/$(basename "$f")" || rclone --s3-no-check-bucket copyto "$f" "$SERVED_RUNS/$RUN_ID/members/$(basename "$f")"',
        'if [ ! -f "$dir/$name" ]; then rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/$name"; echo "removed: $name, which the new index does not list"; fi',
        'rclone --s3-no-check-bucket copyto "$dir/members-index.json" "$SERVED_RUNS/$RUN_ID/members/members-index.json" || rclone --s3-no-check-bucket copyto "$dir/members-index.json" "$SERVED_RUNS/$RUN_ID/members/members-index.json"',
        'lc=0; rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$old/members/display/live-display-index.json" 2>/dev/null || lc=$?',
        'rclone --s3-no-check-bucket purge "$SERVED_RUNS/$old/members" 2>/dev/null || true',
        'rclone --s3-no-check-bucket copyto "$out/$name" "$SERVED_RUNS/$RUN_ID/members/display/$name" || rclone --s3-no-check-bucket copyto "$out/$name" "$SERVED_RUNS/$RUN_ID/members/display/$name" || { echo "::error::$name could not be uploaded; the published display stays as it is."; exit 1; }',
        'rclone --s3-no-check-bucket copyto "$ok/display-index.json" "$SERVED_RUNS/$RUN_ID/members/display/display-index.json" || echo "::warning::the display index write of run $RUN_ID reported an error; it is read back."',
        'rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/display/display-index.json" || echo "::error::the display index of run $RUN_ID could not be removed."',
        'lc=0; rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json" || lc=$?',
        'rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$RUN_ID/members/display/$name" || { echo "::warning::$name could not be removed; a later upload tries again."; continue; }',
        'if rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/live-members-index.json"; then echo "::notice::removed: the live members index of run $run, because $why"; else left="$left $run"; fi',
        "code=0; gone=\"the run had none\"; if grep -qx \"$RUN_ID/members/live-members-index.json\" <<<\"$found\"; then gone=\"the run's earlier one is removed\"; rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/live-members-index.json\" || code=$?; fi",
        "timeout -k 5 30 rclone --s3-no-check-bucket copyto \"$live/members-index.json\" \"$SERVED_RUNS/$RUN_ID/members/live-members-index.json\" || echo \"::warning::writing the live members index of run $RUN_ID reported an error; it is read back.\"",
        "timeout -k 5 30 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/live-members-index.json\"; exit 1 ;;",
        // the other elements on the live site: the same live-members-index.json only: the new copy, the temperature alone where that proves wrong, and the removal of what is wrong twice over
        "timeout -k 5 30 rclone --s3-no-check-bucket copyto \"$1\" \"$SERVED_RUNS/$run/members/live-members-index.json\" || echo \"::warning::writing the live members index of run $run reported an error; it is read back.\"",
        "timeout -k 5 30 rclone --s3-no-check-bucket copyto \"$live/plain.json\" \"$SERVED_RUNS/$run/members/live-members-index.json\" || true",
        "timeout -k 5 30 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/live-members-index.json\"; return 1",
        'if rclone --s3-no-check-bucket deletefile "$SERVED_RUNS/$run/members/live-members-index.json"; then',
        // the member display on the live site: runs/<run>/members/display/live-display-index.json only (a byte copy, read back)
        "if timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/display/live-display-index.json\"; then echo \"::notice::removed: the live display index of run $run, because $why\"; else left=\"$left $run\"; fi",
        "code=0; gone=\"the run had none\"; if grep -qx \"$RUN_ID/members/display/live-display-index.json\" <<<\"$found\"; then gone=\"the run's earlier one is removed\"; timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json\" || code=$?; fi",
        "code=0; gone=\"the run had none\"; if grep -qx \"$RUN_ID/members/display/live-display-index.json\" <<<\"$found\"; then gone=\"the run's earlier one is removed\"; timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json\" || code=$?; fi",  // (3b) files the index names are missing
        "code=0; timeout -k 10 60 rclone --s3-no-check-bucket copyto \"$index\" \"$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json\" || code=$?",
        "timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/display/live-display-index.json\" || echo \"::warning::the live display index of run $RUN_ID could not be removed.\"",
        "if timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/display/live-display-index.json\"; then echo \"::notice::withdrawn: the live display index of run $run\"; else echo \"::warning::the live display index of run $run could not be removed; the next serve or members run tries again.\"; fi"];
      // a step without its comment lines and without the words "(rclone exit $code)" of its messages
      const commands = step => step.replace(/^\s*#.*\n/gm, '').replace(/\(rclone exit \$(?:code|lc)\)/g, '');
      const membersWritesSeen = [];
      for (const step of membersStagingSteps) for (const [line] of commands(step).matchAll(/^.*\brclone\b.*$/gm)) {
        const calls = [...line.matchAll(/\brclone\s+(?:--[\w-]+(?:=\S+)?\s+)*([a-z]+)/g)].map(match => match[1]);
        assert.ok(calls.length >= 1, line);
        if (calls.every(verb => verb === 'cat' || verb === 'lsf')) continue;
        assert.ok(membersWrites.includes(line.trim()), `unpinned members staging write: ${line.trim()}`);
        membersWritesSeen.push(line.trim());
      }
      assert.deepEqual(membersWritesSeen, membersWrites, 'each pinned members staging write once, in this order');
      assert.deepEqual(membersJob.match(/^.*"\$LIVE_INDEX".*$/gm).map(line => line.trim()), [
        'live="$(rclone --s3-no-check-bucket cat "$LIVE_INDEX")" || code=$?',
        'test "$LIVE_INDEX" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/live-index.json',
        'code=0; rclone --s3-no-check-bucket cat "$LIVE_INDEX" > "$live/live-index.json" || code=$?',
        'test "$LIVE_INDEX" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/live-index.json',
        'code=0; timeout -k 10 60 rclone --s3-no-check-bucket cat "$LIVE_INDEX" > "$ld/live-index.json" || code=$?',
        'read_one "$LIVE_INDEX" live-index.json']);
      assert.equal(workflow.split('"$live/members-index.json" "$SERVED').length - 1, 1, 'live-members-index.json is written in one place');
      assert.doesNotMatch(workflow.replace(serveJob, '').replace(membersJob, '').replace(/^\s*#.*$/gm, ''), /live-members-index|FUSION_MEMBERS_LAYER_LIVE_SERVE/);
      // The four steps of the members job that publish, check the live record of the regional models (no key), copy for
      // the live site or withdraw its copies, whole (comment lines aside), as the serve steps below: a change to one of them
      // changes this list in the same commit.
      const pinnedMembersSteps = {
        "Serve the members layer to staging (owner's publish switch only)": [
          "        if: ${{ steps.served.outputs.publish == 'true' && steps.daily.outcome == 'success' && steps.todo.outputs.layer == 'true' && steps.fuller.outputs.publish == 'true' }}",
          "        timeout-minutes: 10",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_STAGING_SERVE\" = 1",
          "          test \"$SERVED_RUNS\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs",
          "          dir=\"$RUNNER_TEMP/members/out/$RUN_ID/members\"",
          "          if [ ! -f \"$dir/members-index.json\" ]; then echo \"::notice::No members layer was built for run $RUN_ID; nothing served.\"; exit 0; fi",
          "          test -z \"$(find \"$RUNNER_TEMP/members/out\" -type f ! -name members-index.json ! -name 'layer-*.bin' -print -quit)\"",
          "          test \"$(jq -r .runId \"$dir/members-index.json\")\" = \"$RUN_ID\"",
          "          same=true",
          "          rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" 2>/dev/null | cmp -s - \"$dir/members-index.json\" || same=false",
          "          if [ \"$same\" = true ]; then",
          "            want=\"$(jq -r '.regions[] | \"\\(.bytes);\\(.key)\"' \"$dir/members-index.json\" | sort)\"",
          "            have=\"$(rclone --s3-no-check-bucket lsf --files-only --format sp --include '/layer-*.bin' \"$SERVED_RUNS/$RUN_ID/members/\")\" || { echo \"::error::the index of run $RUN_ID is unchanged, but the list of its layers on staging could not be read; nothing is removed or uploaded.\"; exit 1; }",
          "            [ \"$(sort <<<\"$have\")\" = \"$want\" ] || same=false",
          "          fi",
          "          if [ \"$same\" = true ]; then",
          "            for f in \"$dir\"/layer-*.bin; do",
          "              rclone --s3-no-check-bucket cat --count 80 \"$SERVED_RUNS/$RUN_ID/members/$(basename \"$f\")\" > \"$RUNNER_TEMP/members-header\" || { echo \"::error::the index of run $RUN_ID is unchanged, but the header of ${f##*/} on staging could not be read; nothing is removed or uploaded.\"; exit 1; }",
          "              head -c 80 \"$f\" | cmp -s - \"$RUNNER_TEMP/members-header\" || same=false",
          "            done",
          "          fi",
          "          if [ \"$same\" = true ]; then echo \"::notice::Staging already has exactly this members layer of run $RUN_ID (same index, its layers in place); nothing is removed or uploaded.\"; exit 0; fi",
          "          was=\"$RUNNER_TEMP/members-published.json\" now=\"$RUNNER_TEMP/members-index-now.json\" adds=false",
          "          if jq -e -s 'length == 2 and (.[0] as $was | .[1] as $new | ($was.regions | type) == \"object\" and $was.regions != {} and $was.runId == $new.runId",
          "            and all($was.regions | to_entries[]; $new.regions[.key] == .value) and all($new.regions | to_entries[]; .value.key == \"layer-\\(.key).bin\")",
          "            and ((($new.regions | keys) - ($was.regions | keys)) | length > 0 and all(.[]; test(\"\\\\A[a-z0-9]{1,8}-(rh|wind)\\\\z\"))))' \"$was\" \"$dir/members-index.json\" >/dev/null 2>&1; then adds=true; fi",
          "          if [ \"$adds\" = true ]; then",
          "            for k in 1 2 3; do",
          "              [ \"$k\" = 1 ] || sleep \"${READ_PAUSE:-3}\"",
          "              code=0; rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" > \"$now\" || code=$?",
          "              if cmp -s \"$now\" \"$was\"; then break; fi",
          "            done",
          "            cmp -s \"$now\" \"$was\" || { echo \"::error::the members index of run $RUN_ID on staging does not read as the one this build was compared with (rclone exit $code); nothing is removed or uploaded.\"; exit 1; }",
          "            have=\"$(rclone --s3-no-check-bucket lsf --files-only --format sp --include '/layer-*.bin' \"$SERVED_RUNS/$RUN_ID/members/\")\" || { echo \"::error::this build only adds to the index of run $RUN_ID, but the list of the layers on staging could not be read; nothing is removed or uploaded.\"; exit 1; }",
          "            for entry in $(jq -r '.regions[] | \"\\(.bytes);\\(.key)\"' \"$was\"); do",
          "              if ! grep -qxF \"$entry\" <<<\"$have\"; then adds=false; break; fi",
          "              rclone --s3-no-check-bucket cat --count 80 \"$SERVED_RUNS/$RUN_ID/members/${entry#*;}\" > \"$RUNNER_TEMP/members-header\" || { echo \"::error::this build only adds to the index of run $RUN_ID, but the header of ${entry#*;} on staging could not be read; nothing is removed or uploaded.\"; exit 1; }",
          "              head -c 80 \"$dir/${entry#*;}\" | cmp -s - \"$RUNNER_TEMP/members-header\" || adds=false",
          "            done",
          "            if [ \"$adds\" = true ]; then echo \"This build only adds to the published index of run $RUN_ID; that index and its layers stay until the new index is written.\"",
          "            else echo \"::warning::a layer that the published index of run $RUN_ID names is not in place on staging; the run is published as a whole.\"; fi",
          "          fi",
          "          code=0; if [ \"$adds\" != true ]; then rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" || code=$?; fi",
          "          [[ \"$code\" =~ ^(0|3|4)$ ]] || { echo \"::error::the published members index of run $RUN_ID could not be removed (rclone exit $code); its layers stay as they are.\"; exit 1; }",
          "          for f in \"$dir\"/layer-*.bin; do",
          "            if [ \"$adds\" = true ]; then",
          "              if jq -e --arg key \"${f##*/}\" 'any(.regions[]; .key == $key)' \"$was\" >/dev/null; then continue; fi      # published: never written",
          "              sum=\"$(sha256sum < \"$f\")\" back=\"\"",
          "              for try in 1 2; do",
          "                rclone --s3-no-check-bucket copyto \"$f\" \"$SERVED_RUNS/$RUN_ID/members/${f##*/}\" || continue",
          "                back=\"$(rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/${f##*/}\" | sha256sum)\"",
          "                if [ \"$back\" = \"$sum\" ]; then break; fi",
          "              done",
          "              [ \"$back\" = \"$sum\" ] || { echo \"::error::${f##*/} of run $RUN_ID could not be uploaded and read back, twice; the published index and its layers stay as they are.\"; exit 1; }",
          "              continue",
          "            fi",
          "            rclone --s3-no-check-bucket copyto \"$f\" \"$SERVED_RUNS/$RUN_ID/members/$(basename \"$f\")\" || rclone --s3-no-check-bucket copyto \"$f\" \"$SERVED_RUNS/$RUN_ID/members/$(basename \"$f\")\"",
          "          done",
          "          there=\"$(rclone --s3-no-check-bucket lsf --files-only --include '/layer-*.bin' \"$SERVED_RUNS/$RUN_ID/members/\")\"",
          "          for name in $(grep -E '^layer-[a-z0-9]{1,8}(-rh|-wind)?\\.bin$' <<<\"$there\" || true); do",
          "            if [ ! -f \"$dir/$name\" ]; then rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/$name\"; echo \"removed: $name, which the new index does not list\"; fi",
          "          done",
          "          rclone --s3-no-check-bucket copyto \"$dir/members-index.json\" \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" || rclone --s3-no-check-bucket copyto \"$dir/members-index.json\" \"$SERVED_RUNS/$RUN_ID/members/members-index.json\"",
          "          test \"$(rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" | jq -r .buildId)\" = \"$(jq -r .buildId \"$dir/members-index.json\")\"",
          "          code=0; named=none",
          "          live=\"$(rclone --s3-no-check-bucket cat \"$LIVE_INDEX\")\" || code=$?",
          "          if [ -n \"$live\" ] || ! [[ \"$code\" =~ ^(0|3|4)$ ]]; then named=\"$(jq -r '.runs.ecmwf_ifs' <<<\"$live\" || true)\"; fi",
          "          if [ \"$named\" = none ] || [[ \"$named\" =~ ^[0-9]{8}00$ ]]; then",
          "            for old in $(rclone --s3-no-check-bucket lsf --dirs-only \"$SERVED_RUNS/\" | tr -d / | grep -E '^[0-9]{10}$' | sort -r | tail -n +3); do",
          "              if [ \"$old\" = \"$named\" ]; then echo \"kept: the members layer of run $old (the live index names it)\"; continue; fi",
          "              lc=0; rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$old/members/display/live-display-index.json\" 2>/dev/null || lc=$?",
          "              if ! [[ \"$lc\" =~ ^(0|3|4)$ ]]; then echo \"::warning::the live display index of run $old could not be removed (rclone exit $lc), so its members folder stays this time (the live copy goes first).\"; continue; fi",
          "              rclone --s3-no-check-bucket purge \"$SERVED_RUNS/$old/members\" 2>/dev/null || true",
          "            done",
          "          else",
          "            echo \"::warning::live-index.json names no readable run (rclone exit $code); no older members folder is removed this time.\"",
          "          fi",
          "          echo \"::notice::Staging now has the members layer of run $RUN_ID ($(jq -c '.regions | keys' \"$dir/members-index.json\")).\"",],
        "Check the live record of the regional models (live members switch only; no key here)": [
          "        if: ${{ !cancelled() && vars.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1' }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_LIVE_SERVE\" = 1",
          "          record=ops/fusion/members-layer-live.v1.json allowed=\"$RUNNER_TEMP/members-layer-live.json\"",
          "          rm -f \"$allowed\"",
          "          git cat-file -e \"HEAD:$record\" 2>/dev/null || { echo \"::error::this atmos commit has no $record, so no live members index is written and those there stay.\"; exit 1; }",
          "          git show \"HEAD:$record\" > \"$RUNNER_TEMP/members-layer-live.read.json\"",
          "          jq -e -s 'length == 1 and (.[0] | .schemaVersion == 1 and .target == \"live\" and (.members | type == \"array\" and all(.[]; type == \"string\" and . != \"\") and length == (unique | length)))' \"$RUNNER_TEMP/members-layer-live.read.json\" >/dev/null 2>&1 || { echo \"::error::$record is not a live record of unique model ids (schemaVersion 1, target live, members a list of strings), so no live members index is written and those there stay.\"; exit 1; }",
          "          mv \"$RUNNER_TEMP/members-layer-live.read.json\" \"$allowed\"",
          "          echo \"Live record of the regional models: $(jq -c .members \"$allowed\")\" >> \"$GITHUB_STEP_SUMMARY\"",],
        "Live members index (live members switch only; checks, then a byte copy of the staging members index)": [
          "        if: ${{ !cancelled() && vars.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1' }}",
          "        timeout-minutes: 5",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_LIVE_SERVE\" = 1",
          "          for switch in \"FUSION_MEMBERS_LAYER=$FUSION_MEMBERS_LAYER\" \"FUSION_MEMBERS_LAYER_STAGING_SERVE=$FUSION_MEMBERS_LAYER_STAGING_SERVE\" \"FUSION_LEARNED_LIVE_SERVE=$FUSION_LEARNED_LIVE_SERVE\"; do",
          "            [ \"${switch#*=}\" = 1 ] || { echo \"::error::FUSION_MEMBERS_LAYER_LIVE_SERVE also needs ${switch%%=*}=1; no live members index is written.\"; exit 1; }",
          "          done",
          "          test \"$HAVE_STAGING_KEY\" = true || { echo '::error::R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY (staging data bucket) are not set'; exit 1; }",
          "          test \"$SERVED_RUNS\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs",
          "          test \"$LIVE_INDEX\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/live-index.json",
          "          [[ \"$RUN_ID\" =~ ^[0-9]{8}00$ ]] || { echo \"::error::'$RUN_ID' is not a 00 UTC run id; no live members index is written.\"; exit 1; }",
          "          live=\"$RUNNER_TEMP/members/live\"; mkdir -p \"$live\"",
          "          allowed=\"$RUNNER_TEMP/members-layer-live.json\"",
          "          test -s \"$allowed\" || { echo \"::error::there is no checked live record of the regional models (see the step before), so no live members index is written and those there stay.\"; exit 1; }",
          "          stands() {",
          "            local run=\"$1\" k n file seen=\"\"; shift; rm -f \"$live/back-before.json\"",
          "            for k in 1 2 3 4; do",
          "              [ \"$k\" = 1 ] || sleep \"${READ_PAUSE:-3}\"",
          "              timeout -k 5 20 rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$run/members/live-members-index.json\" > \"$live/back.json\" || continue",
          "              n=0; for file in \"$@\"; do n=$((n + 1)); if cmp -s \"$live/back.json\" \"$file\"; then seen=\"$n\"; [ \"$n\" != 1 ] || { echo 1; return; }; continue 2; fi; done",
          "              if cmp -s \"$live/back.json\" \"$live/back-before.json\"; then echo wrong; return; fi",
          "              cp \"$live/back.json\" \"$live/back-before.json\"",
          "            done",
          "            echo \"${seen:-unknown}\"",
          "          }",
          "          within='$allowed[0].members != [] and (.regions | type == \"object\") and all(.regions[]; .members | type == \"array\") and [.regions[].members[]] - $allowed[0].members == []'",
          "          code=0",
          "          found=\"$(rclone --s3-no-check-bucket lsf -R --files-only --include '/*/members/live-members-index.json' \"$SERVED_RUNS/\")\" || code=$?",
          "          [[ \"$code\" =~ ^(0|3)$ ]] || { echo \"::error::runs/ could not be listed (rclone exit $code), so the live copies are not checked against the live record and no live members index is written.\"; exit 1; }",
          "          left=\"\" none=\"\"; : > \"$live/before.json\"",
          "          if jq -e '.members == []' \"$allowed\" >/dev/null; then none=1; fi",
          "          shape='length == 1 and (.[0].regions | type == \"object\") and all(.[0].regions[]; .members | type == \"array\")'",
          "          look() {",
          "            local run=\"$1\" k; rm -f \"$live/copy-before.json\"",
          "            for k in 1 2 3 4; do",
          "              [ \"$k\" = 1 ] || sleep \"${READ_PAUSE:-3}\"",
          "              timeout -k 5 20 rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$run/members/live-members-index.json\" > \"$live/copy.json\" || continue",
          "              if jq -e -s \"$shape\" \"$live/copy.json\" >/dev/null 2>&1 || cmp -s \"$live/copy.json\" \"$live/copy-before.json\"; then return 0; fi",
          "              cp \"$live/copy.json\" \"$live/copy-before.json\"",
          "            done",
          "            return 1",
          "          }",
          "          for run in $(cut -d/ -f1 <<<\"$found\" | grep -E '^[0-9]{10}$' | sort -r || true); do",
          "            if [ -z \"$none\" ] && ! look \"$run\"; then left=\"$left $run\"",
          "            elif [ -n \"$none\" ] || ! jq -e -s --slurpfile allowed \"$allowed\" \"length == 1 and (.[0] | $within)\" \"$live/copy.json\" >/dev/null 2>&1; then",
          "              why=\"it names a model the live record does not allow\"",
          "              if [ -n \"$none\" ]; then why=\"the live record allows no regional model\"",
          "              elif ! jq -e -s \"$shape\" \"$live/copy.json\" >/dev/null 2>&1; then why=\"it is not one members index with a list of models for each region\"; fi",
          "              if rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/live-members-index.json\"; then echo \"::notice::removed: the live members index of run $run, because $why\"; else left=\"$left $run\"; fi",
          "            elif [ \"$run\" = \"$RUN_ID\" ]; then cp \"$live/copy.json\" \"$live/before.json\"          # the allowed copy that stands now",
          "            fi",
          "          done",
          "          test -z \"$left\" || { echo \"::error::the live members index of run$left could not be checked against the live record or removed, so no live members index is written.\"; exit 1; }",
          "          if jq -e '.members == []' \"$allowed\" >/dev/null; then echo \"::notice::The live record allows no regional model, so no live members index is written and none stays.\"; exit 0; fi",
          "          code=0; rclone --s3-no-check-bucket cat \"$LIVE_INDEX\" > \"$live/live-index.json\" || code=$?",
          "          if [ ! -s \"$live/live-index.json\" ] && [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::notice::There is no live index; run $RUN_ID gets no live members index.\"; exit 0; fi",
          "          test \"$code\" = 0 || { echo \"::error::the live index could not be read (rclone exit $code); no live members index is written.\"; exit 1; }",
          "          named=\"$(jq -r '.runs.ecmwf_ifs' \"$live/live-index.json\")\" || { echo \"::error::the live index is not JSON; no live members index is written.\"; exit 1; }",
          "          if [ \"$named\" != \"$RUN_ID\" ]; then echo \"::notice::The live index names run $named, not $RUN_ID; no live members index is written (a later slot tries again).\"; exit 0; fi",
          "          code=0; rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" > \"$live/members-index.json\" || code=$?",
          "          if [ ! -s \"$live/members-index.json\" ] && [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::notice::Staging has no members layer of run $RUN_ID; it gets no live members index.\"; exit 0; fi",
          "          test \"$code\" = 0 || { echo \"::error::the staging members index could not be read (rclone exit $code); no live members index is written.\"; exit 1; }",
          "          test \"$(wc -c < \"$live/members-index.json\")\" -le 8192 || { echo \"::error::the staging members index is over the 8192 bytes the live Worker serves; no live members index is written.\"; exit 1; }",
          "          jq -e -s 'length == 1' \"$live/members-index.json\" >/dev/null 2>&1 || { echo \"::error::the staging members index is not exactly one JSON document; no live members index is written.\"; exit 1; }",
          "          dropped=\"\" what=\"a byte copy of the staging members index\"",
          "          if jq -e '.kind == \"weatherx-fusion-members-index\" and (.schemaVersion == 1 or .schemaVersion == 2) and (.regions | type == \"object\") and any(.regions[]; type == \"object\" and has(\"element\") and .element != \"temperature_2m\")' \"$live/members-index.json\" >/dev/null; then",
          "            jq --indent 1 --ascii-output . \"$live/members-index.json\" | cmp -s - \"$live/members-index.json\" || { echo \"::error::the staging members index has entries of another element, and jq does not write it back byte for byte, so its temperature entries alone cannot be written in the form atmos writes; no live members index is written.\"; exit 1; }",
          "            dropped=\"$(jq -r '.regions | to_entries[] | select(.value | type == \"object\" and has(\"element\") and .element != \"temperature_2m\") | .key' \"$live/members-index.json\")\"",
          "            echo \"::notice::The staging members index of run $RUN_ID also lists $(jq -c '[.regions | to_entries[] | select(.value | type == \"object\" and has(\"element\") and .element != \"temperature_2m\") | .key]' \"$live/members-index.json\") (another element); the live copy holds its temperature entries alone, as schema version 1.\"",
          "            jq --indent 1 --ascii-output '.schemaVersion = 1 | .regions |= with_entries(select(.value | type != \"object\" or (has(\"element\") | not) or .element == \"temperature_2m\"))' \"$live/members-index.json\" > \"$live/temperature.json\"",
          "            bid=\"$(jq -r '.regions | keys[] as $r | \"\\($r):\\(.[$r] | objects | .buildId)\"' \"$live/temperature.json\" | sha256sum | cut -c1-32)\"",
          "            jq --indent 1 --ascii-output --arg bid \"$bid\" '.buildId = $bid' \"$live/temperature.json\" > \"$live/members-index.json\"",
          "            what=\"the temperature entries alone of the staging members index, as schema version 1\"",
          "          fi",
          "          jq -e '.schemaVersion == 1 and .kind == \"weatherx-fusion-members-index\"' \"$live/members-index.json\" >/dev/null || { echo \"::error::the staging members index is not a members index of schema version 1; no live members index is written.\"; exit 1; }",
          "          test \"$(jq -r .runId \"$live/members-index.json\")\" = \"$RUN_ID\" || { echo \"::error::the staging members index does not name run $RUN_ID; no live members index is written.\"; exit 1; }",
          "          jq -e '(.regions | length) > 0 and (.regions | to_entries | all((.key | test(\"\\\\A[a-z0-9]{1,8}\\\\z\")) and .value.key == \"layer-\\(.key).bin\" and (.value.buildId | tostring | test(\"\\\\A[0-9a-f]{32}\\\\z\"))))' \"$live/members-index.json\" >/dev/null || { echo \"::error::the staging members index lists no region, or a layer without its own name or build id; no live members index is written.\"; exit 1; }",
          "          if ! jq -e --slurpfile allowed \"$allowed\" \"$within\" \"$live/members-index.json\" >/dev/null 2>&1; then",
          "            outside=\"$(jq -r --slurpfile allowed \"$allowed\" '[.regions[].members[]?] - $allowed[0].members | map(tostring) | unique | join(\" \")' \"$live/members-index.json\" || true)\"",
          "            code=0; gone=\"the run had none\"; if grep -qx \"$RUN_ID/members/live-members-index.json\" <<<\"$found\"; then gone=\"the run's earlier one is removed\"; rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/live-members-index.json\" || code=$?; fi",
          "            [[ \"$code\" =~ ^(0|3|4)$ ]] || { echo \"::error::the staging members index of run $RUN_ID names a model the live record does not allow, and the run's live members index could not be removed (rclone exit $code).\"; exit 1; }",
          "            echo \"::error::the staging members index of run $RUN_ID names a model the live record does not allow (${outside:-a region without a list of models}), so no live members index is written for it and $gone.\"; exit 1",
          "          fi",
          "          want=\"$(jq -r '.regions[] | \"\\(.bytes);\\(.key)\"' \"$live/members-index.json\" | sort)\"",
          "          have=\"$(rclone --s3-no-check-bucket lsf --files-only --format sp --include '/layer-*.bin' \"$SERVED_RUNS/$RUN_ID/members/\" | sort)\"",
          "          if [ -n \"$dropped\" ]; then have=\"$(GONE=\"$dropped\" awk -F';' 'BEGIN { n = split(ENVIRON[\"GONE\"], gone, \"\\n\"); for (i = 1; i <= n; i++) skip[\"layer-\" gone[i] \".bin\"] } !($2 in skip)' <<<\"$have\")\"; fi",
          "          have=\"$(grep -Ev ';layer-[a-z0-9]{1,8}-(rh|wind)\\.bin$' <<<\"$have\" || true)\"",
          "          test \"$have\" = \"$want\" || { echo \"::error::the layers of run $RUN_ID (bytes;name: $(tr '\\n' ' ' <<<\"$have\")) are not the index's ($(tr '\\n' ' ' <<<\"$want\")); no live members index is written.\"; exit 1; }",
          "          for region in $(jq -r '.regions | keys[]' \"$live/members-index.json\"); do",
          "            rclone --s3-no-check-bucket cat --count 80 \"$SERVED_RUNS/$RUN_ID/members/layer-$region.bin\" > \"$live/header.bin\"",
          "            test \"$(head -c 26 \"$live/header.bin\" | tr -d '\\0')\" = $'WXMB\\x01P'\"$region$RUN_ID\" || { echo \"::error::the header of layer-$region.bin is not one of region $region and run $RUN_ID; no live members index is written.\"; exit 1; }",
          "            test \"$(od -An -v -tx1 -j60 -N16 \"$live/header.bin\" | tr -d ' \\n')\" = \"$(jq -r \".regions.\\\"$region\\\".buildId\" \"$live/members-index.json\")\" || { echo \"::error::layer-$region.bin of run $RUN_ID is not the build the index names; no live members index is written.\"; exit 1; }",
          "          done",
          "          cp \"$live/before.json\" \"$live/there.json\"",
          "          if jq -e '.schemaVersion == 2' \"$live/there.json\" >/dev/null 2>&1; then",
          "            jq --indent 1 --ascii-output '.schemaVersion = 1 | .regions |= with_entries(select(.value | type != \"object\" or (has(\"element\") | not) or .element == \"temperature_2m\"))' \"$live/there.json\" > \"$live/there-temperature.json\"",
          "            bid=\"$(jq -r '.regions | keys[] as $r | \"\\($r):\\(.[$r] | objects | .buildId)\"' \"$live/there-temperature.json\" | sha256sum | cut -c1-32)\"",
          "            jq --indent 1 --ascii-output --arg bid \"$bid\" '.buildId = $bid' \"$live/there-temperature.json\" > \"$live/there.json\"",
          "          fi",
          "          if cmp -s \"$live/there.json\" \"$live/members-index.json\"; then",
          "            echo \"::notice::Run $RUN_ID already has this live members index; nothing written.\"; exit 0",
          "          fi",
          "          for region in $(jq -r '.regions | keys[]' \"$live/members-index.json\"); do",
          "            body=\"$(rclone --s3-no-check-bucket cat --offset 80 \"$SERVED_RUNS/$RUN_ID/members/layer-$region.bin\" | sha256sum | cut -c1-32)\"",
          "            test \"$body\" = \"$(jq -r \".regions.\\\"$region\\\".buildId\" \"$live/members-index.json\")\" || { echo \"::error::the body of layer-$region.bin of run $RUN_ID, as read, is not the build the index names; no live members index is written.\"; exit 1; }",
          "          done",
          "          for try in 1 2; do",
          "            timeout -k 5 30 rclone --s3-no-check-bucket copyto \"$live/members-index.json\" \"$SERVED_RUNS/$RUN_ID/members/live-members-index.json\" || echo \"::warning::writing the live members index of run $RUN_ID reported an error; it is read back.\"",
          "            now=\"$(stands \"$RUN_ID\" \"$live/members-index.json\" \"$live/before.json\")\"",
          "            [ \"$now\" = wrong ] || break",
          "            echo \"::warning::the live members index of run $RUN_ID is not what was written (try $try of 2).\"",
          "          done",
          "          case \"$now\" in",
          "            1) ;;",
          "            2) echo \"::error::the new live members index of run $RUN_ID was not written; what stood there before stays.\"; exit 1 ;;",
          "            unknown) echo \"::error::the live members index of run $RUN_ID could not be read back in four tries, so nothing is removed: it is the one from before or the new one. The next members run looks again.\"; exit 1 ;;",
          "            *) echo \"::error::the live members index of run $RUN_ID does not read back as written, twice over; it is removed, so the live site has no regional models of that run until the next members run.\"",
          "              timeout -k 5 30 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$RUN_ID/members/live-members-index.json\"; exit 1 ;;",
          "          esac",
          "          echo \"::notice::The live site can now read the extra models of run $RUN_ID ($what, sha256 $(sha256sum \"$live/members-index.json\" | cut -c1-64)).\"",],
        "Check the live records of the other elements (live members switch only; no key here)": [
          "        if: ${{ !cancelled() && vars.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1' }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_LIVE_SERVE\" = 1",
          "          elements=\"$RUNNER_TEMP/members-layer-live-elements.json\" temperature=\"$RUNNER_TEMP/members-layer-live.json\" bad=\"\"",
          "          echo '{}' > \"$elements\"",
          "          test -s \"$temperature\" || { echo \"::error::there is no checked live record of the temperature (see the steps before), so no other element is allowed.\"; exit 1; }",
          "          while read -r name suffix scale code record; do",
          "            git cat-file -e \"HEAD:$record\" 2>/dev/null || { echo \"No live record of $name ($record): none of its entries goes live.\"; continue; }",
          "            git show \"HEAD:$record\" > \"$RUNNER_TEMP/element.json\"",
          "            if ! jq -e -s --arg name \"$name\" --slurpfile t \"$temperature\" 'length == 1 and (.[0] | .schemaVersion == 1 and .target == \"live\" and .element == $name and (.members | type == \"array\" and all(.[]; type == \"string\" and . != \"\") and length == (unique | length)) and (.members - $t[0].members == []))' \"$RUNNER_TEMP/element.json\" >/dev/null 2>&1; then",
          "              echo \"::error::$record is not a live record of $name (schemaVersion 1, target live, that element, unique model ids the temperature's record allows too), so none of its entries goes live.\"; bad=1; continue",
          "            fi",
          "            jq --arg name \"$name\" --arg suffix \"$suffix\" --arg scale \"$scale\" --argjson code \"$code\" --slurpfile r \"$RUNNER_TEMP/element.json\" 'if $r[0].members == [] then . else .[$name] = {suffix: $suffix, scale: $scale, code: $code, members: $r[0].members} end' \"$elements\" > \"$elements.part\"",
          "            mv \"$elements.part\" \"$elements\"",
          "            echo \"Live record of $name: $(jq -c .members \"$RUNNER_TEMP/element.json\")\" >> \"$GITHUB_STEP_SUMMARY\"",
          "          done <<'RECORDS'",
          "          relative_humidity_2m -rh aScalePct 1 ops/fusion/members-layer-live-rh.v1.json",
          "          wind_speed_10m -wind aScaleMs 2 ops/fusion/members-layer-live-wind.v1.json",
          "          RECORDS",
          "          test -z \"$bad\"",],
        "Live entries of the other elements (live members switch only; only what their live records allow)": [
          "        if: ${{ !cancelled() && vars.FUSION_MEMBERS_LAYER_LIVE_SERVE == '1' }}",
          "        timeout-minutes: 5",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_LIVE_SERVE\" = 1",
          "          test \"$HAVE_STAGING_KEY\" = true || { echo '::error::R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY (staging data bucket) are not set'; exit 1; }",
          "          test \"$SERVED_RUNS\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs",
          "          [[ \"$RUN_ID\" =~ ^[0-9]{8}00$ ]] || { echo \"::error::'$RUN_ID' is not a 00 UTC run id.\"; exit 1; }",
          "          live=\"$RUNNER_TEMP/members/live-elements\"; mkdir -p \"$live\"",
          "          elements=\"$RUNNER_TEMP/members-layer-live-elements.json\"",
          "          test -s \"$elements\" || echo '{}' > \"$elements\"          # no checked records: no other element is allowed",
          "          defs='def other: type == \"object\" and has(\"element\") and .element != \"temperature_2m\";",
          "            def allowed($id): . as $v | (.element | type) == \"string\" and ($e[0][$v.element] as $r | $r != null and ($id | length) <= 8 and ($id | endswith($r.suffix))",
          "              and ($id[0:(($id | length) - ($r.suffix | length))] | test(\"\\\\A[a-z0-9]+\\\\z\")) and $v.key == \"layer-\\($id).bin\" and ($v.buildId | tostring | test(\"\\\\A[0-9a-f]{32}\\\\z\"))",
          "              and $v[$r.scale] == 0.01 and ($v.members | type) == \"array\" and $v.members != [] and all($v.members[]; type == \"string\") and ($v.members - $r.members) == []);'",
          "          kept() {",
          "            jq --indent 1 --ascii-output --slurpfile e \"${4:-$elements}\" --argjson out \"$2\" \"$defs\"' .regions |= with_entries(.key as $id | select(.value | (other | not) or (allowed($id) and ($out | index($id)) == null))) | .schemaVersion = (if any(.regions[]; other) then 2 else 1 end)' \"$1\" > \"$live/kept.json\" || return 1",
          "            local bid; bid=\"$(jq -r '.regions | keys[] as $r | \"\\($r):\\(.[$r] | objects | .buildId)\"' \"$live/kept.json\" | sha256sum | cut -c1-32)\" || return 1",
          "            jq --indent 1 --ascii-output --arg bid \"$bid\" '.buildId = $bid' \"$live/kept.json\" > \"$3\"",
          "          }",
          "          stands() {",
          "            local run=\"$1\" k n file seen=\"\"; shift; rm -f \"$live/back-before.json\"",
          "            for k in 1 2 3 4; do",
          "              [ \"$k\" = 1 ] || sleep \"${READ_PAUSE:-3}\"",
          "              timeout -k 5 20 rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$run/members/live-members-index.json\" > \"$live/back.json\" || continue",
          "              n=0; for file in \"$@\"; do n=$((n + 1)); if cmp -s \"$live/back.json\" \"$file\"; then seen=\"$n\"; [ \"$n\" != 1 ] || { echo 1; return; }; continue 2; fi; done",
          "              if cmp -s \"$live/back.json\" \"$live/back-before.json\"; then echo wrong; return; fi",
          "              cp \"$live/back.json\" \"$live/back-before.json\"",
          "            done",
          "            echo \"${seen:-unknown}\"",
          "          }",
          "          put() {",
          "            local run=\"$2\" now",
          "            timeout -k 5 30 rclone --s3-no-check-bucket copyto \"$1\" \"$SERVED_RUNS/$run/members/live-members-index.json\" || echo \"::warning::writing the live members index of run $run reported an error; it is read back.\"",
          "            now=\"$(stands \"$run\" \"$1\" \"$3\")\"",
          "            case \"$now\" in",
          "              1) return 0 ;;",
          "              2) echo \"::error::the live members index of run $run is still the one from before: the new one was not written. It stays.\"; return 1 ;;",
          "              unknown) echo \"::error::the live members index of run $run could not be read back in four tries, so nothing is removed: it is the one from before or the new one. The next members run looks again.\"; return 1 ;;",
          "            esac",
          "            echo \"::error::the live members index of run $run is not what was written; the temperature alone is written back.\"",
          "            echo '{}' > \"$live/none.json\"; kept \"$3\" '[]' \"$live/plain.json\" \"$live/none.json\" || return 1",
          "            timeout -k 5 30 rclone --s3-no-check-bucket copyto \"$live/plain.json\" \"$SERVED_RUNS/$run/members/live-members-index.json\" || true",
          "            if [ \"$(stands \"$run\" \"$live/plain.json\")\" != wrong ]; then return 1; fi",
          "            echo \"::error::the live members index of run $run is wrong twice over; it is removed, so the live site has no regional models of that run until the next members run.\"",
          "            timeout -k 5 30 rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/live-members-index.json\"; return 1",
          "          }",
          "          shape='length == 1 and (.[0].regions | type == \"object\") and all(.[0].regions[]; .members | type == \"array\")'",
          "          look() {",
          "            local run=\"$1\" k; rm -f \"$live/copy-before.json\"",
          "            for k in 1 2 3 4; do",
          "              [ \"$k\" = 1 ] || sleep \"${READ_PAUSE:-3}\"",
          "              timeout -k 5 20 rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$run/members/live-members-index.json\" > \"$live/copy.json\" || continue",
          "              if jq -e -s \"$shape\" \"$live/copy.json\" >/dev/null 2>&1 || cmp -s \"$live/copy.json\" \"$live/copy-before.json\"; then return 0; fi",
          "              cp \"$live/copy.json\" \"$live/copy-before.json\"",
          "            done",
          "            return 1",
          "          }",
          "          code=0 left=\"\" wrong=\"\"",
          "          found=\"$(rclone --s3-no-check-bucket lsf -R --files-only --include '/*/members/live-members-index.json' \"$SERVED_RUNS/\")\" || code=$?",
          "          [[ \"$code\" =~ ^(0|3)$ ]] || { echo \"::error::runs/ could not be listed (rclone exit $code); the live copies are not checked against the records of the other elements.\"; exit 1; }",
          "          for run in $(cut -d/ -f1 <<<\"$found\" | grep -E '^[0-9]{10}$' | sort -r || true); do",
          "            if ! look \"$run\" || ! jq -e -s \"$shape\" \"$live/copy.json\" >/dev/null 2>&1; then left=\"$left $run\"; continue; fi",
          "            if jq -e --slurpfile e \"$elements\" \"$defs\"' .schemaVersion == 1 and (any(.regions[]; other) | not)' \"$live/copy.json\" >/dev/null; then continue; fi   # temperature alone",
          "            kept \"$live/copy.json\" '[]' \"$live/allowed.json\" || { left=\"$left $run\"; continue; }",
          "            cmp -s \"$live/copy.json\" \"$live/allowed.json\" && continue",
          "            if put \"$live/allowed.json\" \"$run\" \"$live/copy.json\"; then echo \"::notice::the live members index of run $run now holds $(jq -c '.regions | keys' \"$live/allowed.json\") alone (schema version $(jq .schemaVersion \"$live/allowed.json\")): the live records allow no more\"; else left=\"$left $run\"; fi",
          "          done",
          "          test -z \"$left\" || { echo \"::error::the live members index of run$left could not be read whole and checked against the records of the other elements, or not written; entries that are no longer allowed may still be live there.\"; exit 1; }",
          "          if jq -e '. == {}' \"$elements\" >/dev/null; then echo \"::notice::No live record allows another element than the temperature; the live copies hold the temperature alone.\"; exit 0; fi",
          "          grep -qx \"$RUN_ID/members/live-members-index.json\" <<<\"$found\" || { echo \"::notice::Run $RUN_ID has no live members index, so no other element goes live with it.\"; exit 0; }",
          "          if ! look \"$RUN_ID\" || ! jq -e -s \"$shape\" \"$live/copy.json\" >/dev/null 2>&1; then echo \"::error::the live members index of run $RUN_ID could not be read whole; no other element goes live.\"; exit 1; fi",
          "          rclone --s3-no-check-bucket cat \"$SERVED_RUNS/$RUN_ID/members/members-index.json\" > \"$live/staging.json\"",
          "          jq --indent 1 --ascii-output . \"$live/staging.json\" | cmp -s - \"$live/staging.json\" || { echo \"::error::jq does not write the staging members index back byte for byte; no other element goes live.\"; exit 1; }",
          "          same='[.runId, (.regions | with_entries(select(.value | other | not)))]'",
          "          [ \"$(jq -c --slurpfile e \"$elements\" \"$defs $same\" \"$live/copy.json\")\" = \"$(jq -c --slurpfile e \"$elements\" \"$defs $same\" \"$live/staging.json\")\" ] || { echo \"::notice::The live copy of run $RUN_ID is not of the staging index's temperature; no other element goes live at this slot.\"; exit 0; }",
          "          out='[]'",
          "          kept \"$live/staging.json\" \"$out\" \"$live/next.json\"",
          "          sizes=\"$(rclone --s3-no-check-bucket lsf --files-only --format sp --include '/layer-*.bin' \"$SERVED_RUNS/$RUN_ID/members/\")\"",
          "          for id in $(jq -r --slurpfile e \"$elements\" \"$defs\"' .regions | to_entries[] | select(.value | other) | .key' \"$live/next.json\"); do",
          "            build=\"$(jq -r --arg id \"$id\" '.regions[$id].buildId' \"$live/next.json\")\" why=\"\"",
          "            byte=\"$(jq -r --slurpfile e \"$elements\" --arg id \"$id\" '$e[0][.regions[$id].element].code' \"$live/next.json\")\"",
          "            if ! grep -qx \"$(jq -r --arg id \"$id\" '.regions[$id] | \"\\(.bytes);\\(.key)\"' \"$live/next.json\")\" <<<\"$sizes\"; then why=\"its layer is not on staging with the listed size\"",
          "            elif ! rclone --s3-no-check-bucket cat --count 80 \"$SERVED_RUNS/$RUN_ID/members/layer-$id.bin\" > \"$live/header.bin\"; then why=\"its header could not be read\"",
          "            elif [ \"$(head -c 26 \"$live/header.bin\" | tr -d '\\0')\" != $'WXMB\\x02P'\"$id$RUN_ID\" ]; then why=\"its header is not one of this entry and run\"",
          "            elif [ \"$(od -An -v -tx1 -j76 -N4 \"$live/header.bin\" | tr -d ' \\n')\" != \"$(printf '%02x000000' \"$byte\")\" ]; then why=\"its header names another element\"",
          "            elif [ \"$(od -An -v -tx1 -j60 -N16 \"$live/header.bin\" | tr -d ' \\n')\" != \"$build\" ]; then why=\"its header is not of the build the index names\"",
          "            elif [ \"$(jq -r --arg id \"$id\" '.regions[$id].buildId // \"\"' \"$live/copy.json\")\" != \"$build\" ] && [ \"$(rclone --s3-no-check-bucket cat --offset 80 \"$SERVED_RUNS/$RUN_ID/members/layer-$id.bin\" | sha256sum | cut -c1-32)\" != \"$build\" ]; then why=\"its body, as read, is not the build the index names\"; fi",
          "            if [ -n \"$why\" ]; then echo \"::error::$id of run $RUN_ID does not go live: $why.\"; wrong=\"$wrong $id\"; out=\"$(jq -c --arg id \"$id\" '. + [$id]' <<<\"$out\")\"; fi",
          "          done",
          "          if [ -n \"$wrong\" ]; then kept \"$live/staging.json\" \"$out\" \"$live/next.json\"; fi",
          "          if cmp -s \"$live/copy.json\" \"$live/next.json\"; then echo \"::notice::The live members index of run $RUN_ID already holds $(jq -c '.regions | keys' \"$live/next.json\").\"",
          "          else",
          "            put \"$live/next.json\" \"$RUN_ID\" \"$live/copy.json\" || exit 1",
          "            echo \"::notice::The live members index of run $RUN_ID now holds $(jq -c '.regions | keys' \"$live/next.json\") (schema version $(jq .schemaVersion \"$live/next.json\")).\"",
          "          fi",
          "          test -z \"$wrong\"",],
        "Withdraw every live members index (any of the four switches it needs is off)": [
          "        if: ${{ !cancelled() && (vars.FUSION_MEMBERS_LAYER_LIVE_SERVE != '1' || vars.FUSION_MEMBERS_LAYER_STAGING_SERVE != '1' || vars.FUSION_MEMBERS_LAYER != '1' || vars.FUSION_LEARNED_LIVE_SERVE != '1') }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_LIVE_SERVE\" != 1 || test \"$FUSION_MEMBERS_LAYER_STAGING_SERVE\" != 1 || test \"$FUSION_MEMBERS_LAYER\" != 1 || test \"$FUSION_LEARNED_LIVE_SERVE\" != 1",
          "          if [ \"$HAVE_STAGING_KEY\" != true ]; then echo \"::warning::no staging key: live members indexes not checked\"; exit 0; fi",
          "          test \"$SERVED_RUNS\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs",
          "          code=0",
          "          found=\"$(rclone --s3-no-check-bucket lsf -R --files-only --include '/*/members/live-members-index.json' \"$SERVED_RUNS/\")\" || code=$?",
          "          [[ \"$code\" =~ ^(0|3)$ ]] || { echo \"::error::runs/ could not be listed (rclone exit $code); the live members indexes are not withdrawn this time.\"; exit 1; }",
          "          left=\"\"",
          "          for run in $(cut -d/ -f1 <<<\"$found\" | grep -E '^[0-9]{10}$' | sort -r || true); do",
          "            if rclone --s3-no-check-bucket deletefile \"$SERVED_RUNS/$run/members/live-members-index.json\"; then",
          "              echo \"::notice::withdrawn: the live members index of run $run\"",
          "            else",
          "              left=\"$left $run\"",
          "            fi",
          "          done",
          "          test -z \"$left\" || { echo \"::error::not withdrawn: the live members index of run$left could not be deleted; the live site can still read the extra models of each run named here.\"; exit 1; }",],
      };
      const membersSteps = membersJob.replace(/^\s*#.*\n/gm, '').split(/^    steps:\n/m)[1].split(/^      - /m).slice(1);
      for (const [name, lines] of Object.entries(pinnedMembersSteps)) {
        assert.equal(membersSteps.find(step => step.split('\n')[0] === `name: ${name}`)?.replace(/\n+$/, ''), [`name: ${name}`, ...lines].join('\n'), `members step not as pinned: ${name}`);
      }
      // in this order: the copy after the layer (the member display's steps between them), the record just before the
      // copy, the withdrawal after the copy, and after these three only the regional watch, which changes nothing
      assert.deepEqual(membersSteps.slice(-10, -5).map(step => step.split('\n')[0]), Object.keys(pinnedMembersSteps).slice(1).map(name => `name: ${name}`));
      validateLiveMemberDisplay(membersJob, serveJob);
      validateMemberDisplay(membersJob);
      assert.match(membersStagingSteps[2], /^        run: \|\n          if \[ "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" != 1 \]; then /m);
      assert.match(membersStagingSteps[3], /^        run: \|\n          test "\$FUSION_MEMBERS_LAYER_STAGING_SERVE" = 1\n/m);
      assert.match(serveJob, /^    if: \$\{\{ vars\.FUSION_LEARNED_BAKE == '1' && github\.ref == 'refs\/heads\/main' && vars\.FUSION_LEARNED_STAGING_SERVE == '1' && /m);
      assert.match(serveJob, /^          test "\$FUSION_LEARNED_STAGING_SERVE" = 1$/m);
      assert.deepEqual([...new Set(serveJob.match(/weatherx:[A-Za-z0-9_.\/-]+/g))],
        ['weatherx:weatherx-data-staging/fusion-learned-staging/v1']);
      assert.match(serveJob, /^          test -z "\$\(find "\$RUNNER_TEMP\/learned\/served" -type f ! -name index\.json ! -name 'tile-\*\.bin\.gz' -print -quit\)"$/m);
      // Run folders and the live index (task M3, live-home challenge 2.2 H1-lite; atmos docs/FUSION_LEARNED_CORRECTION.md
      // "The live mode"). The serve job writes nothing to staging but: the run's tiles under runs/<run>/, the flat
      // tiles, index.json and, behind its own switch FUSION_LEARNED_LIVE_SERVE, live-index.json; it removes nothing
      // but the members folders (switch off), live-index.json (live switch off), every run's live members index (any of the
      // four switches it needs off; never written here) and the tiles of run folders past the
      // newest 3 that no index names. Every staging line is pinned below; a new one fails this test.
      assert.match(serveJob, /^      FUSION_LEARNED_LIVE_SERVE: \$\{\{ vars\.FUSION_LEARNED_LIVE_SERVE \}\}$/m);
      assert.match(serveJob, /^      SERVED: weatherx:weatherx-data-staging\/fusion-learned-staging\/v1$/m);
      assert.equal((serveJob.match(/^      SERVED:/gm) || []).length, 1);
      // one remote only: no rclone remote but the staging one is configured, named inline or as a connection string
      assert.deepEqual([...new Set(serveJob.match(/RCLONE_CONFIG_[A-Z0-9_]+/g))].sort(), ['RCLONE_CONFIG_LEARNED_ACCESS_KEY_ID',
        'RCLONE_CONFIG_LEARNED_SECRET_ACCESS_KEY', 'RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID', 'RCLONE_CONFIG_WEATHERX_ENDPOINT',
        'RCLONE_CONFIG_WEATHERX_PROVIDER', 'RCLONE_CONFIG_WEATHERX_REGION', 'RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY',
        'RCLONE_CONFIG_WEATHERX_TYPE']);
      const remotes = [...serveJob.matchAll(/(?<![\w$.\/-])(:?[A-Za-z][\w-]*(?:,[^:\s"]*)?):(?!\/\/)(?=[A-Za-z0-9_.\/"$])/g)].map(match => match[1]);
      assert.deepEqual([...new Set(remotes)], ['weatherx'], `serve names another rclone remote: ${remotes}`);
      assert.doesNotMatch(serveJob, /(?<![\w])\.\.(?!\.)|weatherx-data-production|\$\{SERVED|\$SERVED(?![\/"])/);
      // steps without their comment lines (a comment is not code, and the next job's header comment sits in the last chunk)
      const serveSteps = serveJob.replace(/^\s*#.*\n/gm, '').split(/^    steps:\n/m)[1].split(/^      - /m).slice(1);
      const stepNamed = name => serveSteps.findIndex(step => step.split('\n')[0] === `name: ${name}`);
      const stagingSteps = serveSteps.filter(step => /RCLONE_CONFIG_WEATHERX_|secrets\.R2_/.test(step) && !step.startsWith('name: Require the switches'));
      // the staging pair: named only as presence in the first step, else as step env of the staging steps below
      assert.deepEqual(serveSteps[0].match(/^.*secrets\.R2_.*$/gm), ["          HAVE_STAGING_KEY: ${{ secrets.R2_ACCESS_KEY_ID != '' && secrets.R2_SECRET_ACCESS_KEY != '' }}"]);
      for (const step of stagingSteps) assert.deepEqual(step.match(/^.*secrets\.R2_.*$/gm), [
        '          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}',
        '          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}']);
      assert.deepEqual(stagingSteps.map(step => step.split('\n')[0]), [
        'name: Compare with the copy staging has now',
        'name: Put the copy where the staging Worker reads it',
        'name: Withdraw every members layer from staging (members publish switch off)',
        'name: Withdraw every member display from staging (display switch off)',
        'name: Write the live index (live switch only; checks 1 to 4, then the one write, last)',
        'name: Withdraw the live index (live switch off)',
        'name: Keep the newest 3 run folders (never one either index names; tiles only)',
        'name: Withdraw every live members index (any of the four switches it needs is off)',
        'name: Withdraw every live display index (the live display switch or a switch it needs is off)']);
      const [compareStep, putStep, , , liveStep, withdrawLiveStep, retainStep] = stagingSteps;
      for (const step of stagingSteps) {
        assert.doesNotMatch(step, /python|data\/|\.py\b|GITHUB_WORKSPACE|\b(?:bash|sh|node|perl|ruby|source|eval)\b |\bxargs\b|\bcurl\b|\baws\b/);
        assert.doesNotMatch(step.split(/^        run: \|\n/m)[0], /^\s+SERVED:/m);
        assert.doesNotMatch(step, /^\s*(?:SERVED|RUN|old)=/m, 'a staging path variable is reassigned');
      }
      // every rclone call on staging is a read (cat, lsf) or one of these exact writes and removals
      const stagingWrites = [
        'rclone --s3-no-check-bucket sync "$RUNNER_TEMP/learned/served" "$SERVED/runs/$RUN" --include \'/tile-*.bin.gz\' --checksum --transfers 8',
        'rclone --s3-no-check-bucket sync "$RUNNER_TEMP/learned/served" "$SERVED" --exclude index.json --exclude /live-index.json --exclude \'/runs/**\' --checksum --transfers 8',
        'rclone --s3-no-check-bucket copyto "$RUNNER_TEMP/learned/served/index.json" "$SERVED/index.json"',
        'code=0; rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/display/live-display-index.json" 2>/dev/null || code=$?',
        'code=0; rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/display/display-index.json" 2>/dev/null || code=$?',  // (review 2026-12-18 N1) the index before the purge
        'rclone --s3-no-check-bucket purge "$SERVED/runs/$run/members" 2>/dev/null && echo "withdrawn: members layer of run $run" || true',
        'code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/display/live-display-index.json" 2>/dev/null || code=$?',
        'code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/display/display-index.json" 2>/dev/null || code=$?',
        'timeout -k 10 60 rclone --s3-no-check-bucket delete "$SERVED/runs/$run/members/display" --include \'/series-*.bin\' --include \'/manifest-*.json\' --include \'/mask-*.png\' --include \'/frame-*.png\' || code=$?',
        'rclone --s3-no-check-bucket copyto "$made" "$SERVED/live-index.json"',
        'rclone --s3-no-check-bucket deletefile "$SERVED/live-index.json"',
        'rclone --s3-no-check-bucket delete "$SERVED/runs/$old" --include \'/tile-*.bin.gz\'',
        'if rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/live-members-index.json"; then',
        'if timeout -k 10 60 rclone --s3-no-check-bucket deletefile "$SERVED/runs/$run/members/display/live-display-index.json"; then echo "::notice::withdrawn: the live display index of run $run"; else echo "::warning::the live display index of run $run could not be removed; the next serve or members run tries again."; fi'];
      const writesSeen = [];
      for (const step of stagingSteps) for (const [line] of commands(step).matchAll(/^.*\brclone\b.*$/gm)) {
        const calls = [...line.matchAll(/\brclone\s+(?:--[\w-]+(?:=\S+)?\s+)*([a-z]+)/g)].map(match => match[1]);
        assert.ok(calls.length >= 1, line);
        if (calls.every(verb => verb === 'cat' || verb === 'lsf')) {
          for (const [path] of line.matchAll(/"\$SERVED[^"]*"/g)) {
            assert.match(path, /^"\$SERVED\/(?:|index\.json|live-index\.json|\$name|runs\/|runs\/\$RUN\/|runs\/\$run\/members\/display\/)"$/, path);
          }
          continue;
        }
        assert.ok(stagingWrites.includes(line.trim()), `unpinned staging write: ${line.trim()}`);
        writesSeen.push(line.trim());
      }
      assert.deepEqual(writesSeen, stagingWrites, 'each pinned staging write once, in this order');
      assert.equal(workflow.split(stagingWrites[9]).length - 1, 1, 'live-index.json is written once, in the live step');
      assert.doesNotMatch(serveJob.split(/^    steps:\n/m)[0], /secrets\./);
      assert.doesNotMatch(serveSteps.slice(1).filter(step => !stagingSteps.includes(step)).join(''), /\$SERVED|weatherx:|secrets\.R2_|RCLONE_CONFIG_WEATHERX_/);
      // the bare root is only ever listed; every removal ends in a 10-digit run folder; the only object names
      // outside run folders are index.json and live-index.json
      for (const step of stagingSteps) for (const [line] of step.matchAll(/^.*"\$SERVED\/?".*$/gm)) {
        assert.ok(line.trim() === 'test "$SERVED" = weatherx:weatherx-data-staging/fusion-learned-staging/v1' || line.trim() === stagingWrites[1] || /\brclone --s3-no-check-bucket lsf --files-only --include \/(?:live-)?index\.json (?:--include \/live-index\.json )?"\$SERVED\/"\)"$/.test(line), line);
      }
      for (const [, target] of serveJob.matchAll(/\b(?:purge|delete|deletefile|rmdirs?)\s+(?:--[\w-]+\s+)*("[^"]*")/g)) {
        assert.match(target, /^"\$SERVED\/(?:runs\/\$(?:run|old)(?:\/members)?|runs\/\$run\/members\/display(?:\/(?:live-)?display-index\.json)?|runs\/\$run\/members\/live-members-index\.json|live-index\.json)"$/, target);
      }
      assert.deepEqual([...new Set([...serveJob.matchAll(/"\$SERVED\/(?!runs\/)([^"$]+)"/g)].map(match => match[1]))].sort(),
        ['index.json', 'live-index.json']);
      // the members loop, the live check and the retention take run folders only from a 10-digit listing
      assert.match(serveJob, /^          for run in \$\(rclone --s3-no-check-bucket lsf --dirs-only "\$SERVED\/runs\/" 2>\/dev\/null \| tr -d \/ \| grep -E '\^\[0-9\]\{10\}\$' \|\| true\); do$/m); // the members layer's
      assert.match(serveJob, /^          for run in \$\(printf '%s\\n' "\$listed" \| tr -d \/ \| grep -E '\^\[0-9\]\{10\}\$' \|\| true\); do$/m); // the member display's
      assert.match(retainStep, /^          if ! listing="\$\(rclone --s3-no-check-bucket lsf -R --files-only --include '\/\*\/tile-\*\.bin\.gz' "\$SERVED\/runs\/"\)"; then$/m);
      assert.match(retainStep, /^          folders="\$\(cut -d\/ -f1 <<<"\$listing" \| grep -E '\^\[0-9\]\{8\}00\$' \| sort -u -r \|\| true\)"$/m);
      assert.match(putStep, /^          \[\[ "\$RUN" =~ \^\[0-9\]\{8\}00\$ \]\] \|\| exit 1$/m);
      assert.match(liveStep, /^          \[\[ "\$RUN" =~ \^\[0-9\]\{8\}00\$ \]\] \|\| \{ /m);
      assert.match(compareStep, /^          \[\[ "\$RUN" =~ \^\[0-9\]\{8\}00\$ \]\] \|\| \{ /m);
      // tiles before any index: the run folder, then the flat tiles, then index.json, all in the one put step,
      // which comes before the live step
      assert.ok(putStep.indexOf(stagingWrites[0]) < putStep.indexOf(stagingWrites[1]) && putStep.indexOf(stagingWrites[1]) < putStep.indexOf(stagingWrites[2]));
      // retention: newest 3 kept, a run either index names is skipped before the removal, both indexes are read
      assert.match(retainStep, /^          for name in index\.json live-index\.json; do$/m);
      assert.match(retainStep, /^              run="\$\(rclone --s3-no-check-bucket cat "\$SERVED\/\$name" \| jq -r '\.runs\.ecmwf_ifs'\)"$/m);
      assert.match(retainStep, /^              \[\[ "\$run" =~ \^\[0-9\]\{8\}00\$ \]\] \|\| \{ echo "::error::\$name names no readable run; nothing removed"; exit 1; \}$/m);
      assert.match(retainStep, /^          for old in \$\(tail -n \+4 <<<"\$folders"\); do\n            if grep -qx "\$old" <<<"\$\(tr ' ' '\\n' <<<"\$named"\)"; then echo "kept: run \$old \(an index names it\)"; continue; fi\n            rclone --s3-no-check-bucket delete "\$SERVED\/runs\/\$old" --include '\/tile-\*\.bin\.gz'\n/m);
      // the live switch: tested first in each switched step; live-index.json is written only in the live step,
      // after checks 1 to 4, as the index the step before it made from the live record, and only after the put step and check 2
      const issuedStep = serveSteps[stepNamed('Live check 2, the run\'s shadow issue is stored (live switch only; counted by the store module)')];
      assert.ok(issuedStep, 'live check 2 step');
      assert.doesNotMatch(issuedStep, /secrets\.R2_|RCLONE_CONFIG_WEATHERX|\$SERVED|weatherx:/);
      const makeStep = serveSteps[stepNamed('Make the live index (live switch only; the fields of the live record, no key here)')];
      assert.ok(makeStep, 'the step that makes the live index');
      // it holds no key of either store, refuses an atmos without the live record, and shows no field that record does not name
      assert.doesNotMatch(makeStep, /secrets\.|RCLONE_|rclone|curl|\$SERVED|weatherx:|\|\| true|index\.json" ?>/);
      assert.ok(serveSteps.indexOf(issuedStep) < serveSteps.indexOf(makeStep) && serveSteps.indexOf(makeStep) < serveSteps.indexOf(liveStep));
      // the command is its registration, not a mention; the live record names no field the staging record does not
      // name, before the command runs; the made index's id is the sha256 of its canonical body and its size within the
      // atmos limit, before anything reads it
      const makeAt = line => { const i = makeStep.indexOf(`\n          ${line}\n`); assert.ok(i >= 0, line); return i; };
      const command = makeAt('data/.venv/bin/python -I data/build_fusion_learned.py live-index --index "$RUNNER_TEMP/learned/built-index.json" --out "$made"');
      assert.ok(makeAt('if ! test -f "$record" || ! grep -q \'add_parser("live-index"\' data/build_fusion_learned.py; then echo "::error::this atmos commit has no live record ($record) or no live-index command; the live index is not written."; exit 1; fi') < command);
      assert.ok(makeAt('jq -e --slurpfile staging ops/fusion/learned-owner-open.v1.json \'.elements - $staging[0].elements == []\' "$record" >/dev/null || { echo "::error::$record names a field the staging record does not; the live index is not written."; exit 1; }') < command);
      const sealedAt = makeAt('data/.venv/bin/python -I -c \'import hashlib, json, os, sys; sys.path.insert(0, os.path.join(os.getcwd(), "data")); from fusion_learned_tables import MAX_INDEX_BYTES, canonical_json; i = json.load(open(sys.argv[1], encoding="utf-8")); b = {k: v for k, v in i.items() if k != "id"}; sys.exit(0 if i.get("id") == hashlib.sha256(canonical_json(b).encode("utf-8")).hexdigest() and open(sys.argv[1], "rb").read() == canonical_json(i).encode("utf-8") and len(canonical_json(i).encode("utf-8")) <= MAX_INDEX_BYTES else 1)\' "$made" || { echo "::error::the live index id is not the hash of its body, the file is not in canonical form, or it is over the atmos size limit (MAX_INDEX_BYTES); it is not written."; exit 1; }');
      assert.ok(command < sealedAt && sealedAt < makeAt('test "$(jq -r \'.runs.ecmwf_ifs\' "$made")" = "$RUN"'));
      for (const step of [issuedStep, makeStep, liveStep]) {
        assert.match(step, /^        if: \$\{\{ vars\.FUSION_LEARNED_LIVE_SERVE == '1' && steps\.newest\.outputs\.run != 'none' \}\}$/m);
        assert.match(step, /^        run: \|\n          test "\$FUSION_LEARNED_LIVE_SERVE" = 1\n/m);
      }
      assert.match(issuedStep, /target\.url\('shadow'\)\}\/issues\/\{run\}\.jsonl\.gz/);
      assert.match(issuedStep, /^          import fusion_learned_store as store$/m);
      assert.match(withdrawLiveStep, /^        if: \$\{\{ !cancelled\(\) && vars\.FUSION_LEARNED_LIVE_SERVE != '1' \}\}$/m);
      assert.match(withdrawLiveStep, /^        run: \|\n          test "\$FUSION_LEARNED_LIVE_SERVE" != 1\n/m);
      assert.ok(stepNamed('Put the copy where the staging Worker reads it') < stepNamed('Live check 2, the run\'s shadow issue is stored (live switch only; counted by the store module)'));
      assert.ok(serveSteps.indexOf(issuedStep) < serveSteps.indexOf(liveStep) && serveSteps.indexOf(liveStep) < serveSteps.indexOf(withdrawLiveStep)
        && serveSteps.indexOf(withdrawLiveStep) < serveSteps.indexOf(retainStep));
      assert.match(liveStep, /^          ISSUED: \$\{\{ steps\.issued\.outputs\.exists \}\}$/m);
      const liveRun = liveStep.split(/^        run: \|\n/m)[1];
      const at = text => { const i = liveRun.indexOf(text); assert.ok(i >= 0, text); return i; };
      const liveWrite = at(stagingWrites[9]);
      for (const check of [
        'test "$ISSUED" = true || { ',                                                              // check 2
        'rclone --s3-no-check-bucket cat "$SERVED/index.json" > "$live/index.json"',                // the staging index, once
        'test "$(jq -r \'.runs.ecmwf_ifs\' "$live/index.json")" = "$RUN" || { ',                     // check 3: it names the run
        'test "$(jq -r \'.buildId\' "$live/index.json")" = "$BUILD" || { ',                          // and the newest build
        'test "$tiles" = "$(jq -r \'.tiles.count\' "$live/index.json")" || { ',                     // and its run folder is complete
        'def rest: del(.elements, .id, .blend); rest == ($staging[0] | rest) and (.elements | keys) == ($staging[0].elements | keys) and shown - ($staging[0] | shown) == [] and ((has("blend") | not) or (($staging[0].blend.members // []) as $s | all(.blend.members[]; . as $m | any($s[]; .id == $m.id and .join == $m.join and ($m.fields - .fields == [])))))\' "$made" >/dev/null || { ']) { // check 4
        assert.ok(at(check) < liveWrite, check);
      }
      assert.match(liveRun, /^          tiles="\$\(rclone --s3-no-check-bucket lsf --files-only --include '\/tile-\*\.bin\.gz' "\$SERVED\/runs\/\$RUN\/" \| grep -c \. \|\| true\)"$/m);
      assert.ok(at('rclone --s3-no-check-bucket cat "$SERVED/live-index.json" | cmp - "$made"') > liveWrite);
      assert.ok(at('rclone --s3-no-check-bucket cat "$SERVED/index.json" | cmp - "$live/index.json"') > liveWrite);
      // one download of the staging index, to check against; the made index is never edited, and never the staging bytes
      assert.equal((liveRun.match(/>\|?\s*"\$live\/index\.json"/g) || []).length, 1);
      assert.doesNotMatch(liveRun, />\|?\s*"\$(?:made|RUNNER_TEMP)/);
      assert.deepEqual(liveRun.match(/\bmade=.*$/gm), ['made="$RUNNER_TEMP/learned/live-index.json"']);
      assert.equal((workflow.match(/copyto "\$live\/index\.json"/g) || []).length, 0);
      // the index it is made from is the one the newest build was read from
      assert.equal((serveJob.match(/built-index\.json/g) || []).length, 2);
      assert.match(serveSteps[stepNamed('Find the newest stored tables (counted by the store module)')], /"built-index\.json"\), "w", encoding="utf-8"\) as kept:\n                  kept\.write\(got\.stdout\)$/m);
      for (const line of ['uses: actions/setup-python@', 'name: venv + python deps']) {                 // the interpreter it runs is there too
        const step = serveSteps.find(entry => entry.includes(line));
        assert.match(step, /if: \$\{\{ steps\.current\.outputs\.serve == 'true' \|\| \(vars\.FUSION_LEARNED_LIVE_SERVE == '1' && steps\.newest\.outputs\.run != 'none'\) \}\}$/m);
      }
      // Word for word (review 2026-12-10): every step of the serve job that holds the staging pair, and live check 2,
      // is pinned whole (comment lines aside), so a check that no longer stops, a variable reassigned after its check,
      // a reset or re-sorted retention list, or a withdrawal that never deletes fails here. Retention and the
      // withdrawal run with the live switch unset, so these pins hold from the first day. A change to any of these
      // steps must change this list in the same commit, where review sees it.
      const pinnedServeSteps = {
        "Compare with the copy staging has now": [
          "        id: current",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "          RUN: ${{ steps.newest.outputs.run }}",
          "          BUILD: ${{ steps.newest.outputs.build }}",
          "        run: |",
          "          if [ \"$RUN\" = none ]; then",
          "            echo \"::notice::No tables in the private store yet; nothing to serve.\"",
          "            echo \"serve=false\" >> \"$GITHUB_OUTPUT\"; exit 0",
          "          fi",
          "          [[ \"$RUN\" =~ ^[0-9]{8}00$ ]] || { echo \"::error::newest run '$RUN' is not a 00 UTC run id\"; exit 1; }",
          "          staged=\"$(rclone --s3-no-check-bucket cat \"$SERVED/index.json\" 2>/dev/null || true)\"",
          "          served=\"$(jq -r '.buildId // \"none\"' 2>/dev/null <<<\"$staged\" || true)\"",
          "          folder=none",
          "          if [ \"${served:-none}\" = \"$BUILD\" ]; then",
          "            if ! listing=\"$(rclone --s3-no-check-bucket lsf --files-only --include '/tile-*.bin.gz' \"$SERVED/runs/$RUN/\" 2>/dev/null)\"; then",
          "              echo \"::notice::runs/$RUN/ could not be listed (missing or unreadable); it is served again.\"; listing=\"\"",
          "            fi",
          "            folder=\"$(grep -c . <<<\"$listing\" || true)\"",
          "          fi",
          "          if [ \"${served:-none}\" = \"$BUILD\" ] && [ \"$folder\" = \"$(jq -r '.tiles.count' <<<\"$staged\")\" ]; then",
          "            echo \"::notice::Staging already has the tables of run $RUN; nothing to do.\"",
          "            echo \"serve=false\" >> \"$GITHUB_OUTPUT\"",
          "          else",
          "            echo \"serve=true\" >> \"$GITHUB_OUTPUT\"",
          "          fi",],
        "Put the copy where the staging Worker reads it": [
          "        if: ${{ steps.current.outputs.serve == 'true' }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "          RUN: ${{ steps.newest.outputs.run }}",
          "          BUILD: ${{ steps.newest.outputs.build }}",
          "        run: |",
          "          test \"$SERVED\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1",
          "          [[ \"$RUN\" =~ ^[0-9]{8}00$ ]] || exit 1",
          "          test \"$(jq -r .run \"$RUNNER_TEMP/learned/served.json\")\" = \"$RUN\"",
          "          root=\"$(rclone --s3-no-check-bucket lsf --files-only --include /index.json --include /live-index.json \"$SERVED/\")\"",
          "          held=\"$(rclone --s3-no-check-bucket lsf --files-only --include '/tile-*.bin.gz' \"$SERVED/runs/$RUN/\" 2>/dev/null | grep -c . || true)\"",
          "          for name in index.json live-index.json; do",
          "            if grep -qx \"$name\" <<<\"$root\"; then",
          "              other=\"$(rclone --s3-no-check-bucket cat \"$SERVED/$name\")\"",
          "              if [ \"$(jq -r '.runs.ecmwf_ifs' <<<\"$other\")\" = \"$RUN\" ] && [ \"$(jq -r '.buildId' <<<\"$other\")\" != \"$BUILD\" ] && [ \"$held\" = \"$(jq -r '.tiles.count' <<<\"$other\")\" ]; then",
          "                echo \"::warning::runs/$RUN/ holds the full tile set of build $(jq -r '.buildId' <<<\"$other\"), which $name names; write-once: build $BUILD of the same run is not served (nothing written).\"",
          "                exit 0",
          "              fi",
          "            fi",
          "          done",
          "          rclone --s3-no-check-bucket sync \"$RUNNER_TEMP/learned/served\" \"$SERVED/runs/$RUN\" --include '/tile-*.bin.gz' --checksum --transfers 8",
          "          rclone --s3-no-check-bucket sync \"$RUNNER_TEMP/learned/served\" \"$SERVED\" --exclude index.json --exclude /live-index.json --exclude '/runs/**' --checksum --transfers 8",
          "          rclone --s3-no-check-bucket copyto \"$RUNNER_TEMP/learned/served/index.json\" \"$SERVED/index.json\"",
          "          test \"$(rclone --s3-no-check-bucket cat \"$SERVED/index.json\" | jq -r .id)\" = \"$(jq -r .indexId \"$RUNNER_TEMP/learned/served.json\")\"",
          "          echo \"::notice::Staging now has the tables of run $(jq -r .run \"$RUNNER_TEMP/learned/served.json\") ($(jq -r .tiles \"$RUNNER_TEMP/learned/served.json\") tiles; opened: $(jq -c .opened \"$RUNNER_TEMP/learned/served.json\")).\"",],
        "Withdraw every members layer from staging (members publish switch off)": [
          "        if: ${{ vars.FUSION_MEMBERS_LAYER_STAGING_SERVE != '1' }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_STAGING_SERVE\" != 1",
          "          test \"$SERVED\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1",
          "          for run in $(rclone --s3-no-check-bucket lsf --dirs-only \"$SERVED/runs/\" 2>/dev/null | tr -d / | grep -E '^[0-9]{10}$' || true); do",
          "            code=0; rclone --s3-no-check-bucket deletefile \"$SERVED/runs/$run/members/display/live-display-index.json\" 2>/dev/null || code=$?",
          "            if ! [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::warning::the live display index of run $run could not be removed (rclone exit $code), so its members folder stays this time (the live copy goes first); the next serve or members run tries again.\"; continue; fi",
          "            code=0; rclone --s3-no-check-bucket deletefile \"$SERVED/runs/$run/members/display/display-index.json\" 2>/dev/null || code=$?",
          "            if ! [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::warning::the display index of run $run could not be removed (rclone exit $code), so its members folder stays this time (the index goes before the folder); the next serve or members run tries again.\"; continue; fi",
          "            rclone --s3-no-check-bucket purge \"$SERVED/runs/$run/members\" 2>/dev/null && echo \"withdrawn: members layer of run $run\" || true",
          "          done",],
        "Withdraw every member display from staging (display switch off)": [
          "        if: ${{ vars.FUSION_MEMBERS_DISPLAY_STAGING_SERVE != '1' }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "        run: |",
          "          set -f",
          "          test \"$FUSION_MEMBERS_DISPLAY_STAGING_SERVE\" != 1",
          "          test \"$SERVED\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1",
          "          began=$SECONDS; code=0",
          "          listed=\"$(timeout -k 10 60 rclone --s3-no-check-bucket lsf --dirs-only \"$SERVED/runs/\" 2>/dev/null)\" || code=$?",
          "          if [ \"$code\" != 0 ]; then echo \"::warning::the runs on staging could not be listed (rclone exit $code); the member displays are left as they are, the next serve or members run tries again.\"; exit 0; fi",
          "          for run in $(printf '%s\\n' \"$listed\" | tr -d / | grep -E '^[0-9]{10}$' || true); do",
          "            if [ $((SECONDS - began)) -ge 120 ]; then echo \"::warning::the member display withdrawal stopped after 120 s, before run $run; the next serve or members run goes on.\"; break; fi",
          "            code=0; held=\"$(timeout -k 10 60 rclone --s3-no-check-bucket lsf --files-only \"$SERVED/runs/$run/members/display/\" 2>/dev/null)\" || code=$?",
          "            if [ \"$code\" = 3 ] || { [ \"$code\" = 0 ] && [ -z \"$held\" ]; }; then continue; fi",
          "            code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED/runs/$run/members/display/live-display-index.json\" 2>/dev/null || code=$?",
          "            if ! [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::warning::the live display index of run $run could not be removed (rclone exit $code), so its member display stays this time (the live copy goes first); the next serve or members run tries again.\"; continue; fi",
          "            code=0; timeout -k 10 60 rclone --s3-no-check-bucket deletefile \"$SERVED/runs/$run/members/display/display-index.json\" 2>/dev/null || code=$?",
          "            if ! [[ \"$code\" =~ ^(0|3|4)$ ]]; then echo \"::warning::the display index of run $run could not be removed (rclone exit $code), so its member display files stay this time (the index goes before them); the next serve or members run tries again.\"; continue; fi",
          "            code=0",
          "            timeout -k 10 60 rclone --s3-no-check-bucket delete \"$SERVED/runs/$run/members/display\" --include '/series-*.bin' --include '/manifest-*.json' --include '/mask-*.png' --include '/frame-*.png' || code=$?",
          "            if [ \"$code\" = 0 ]; then echo \"withdrawn: member display of run $run\"; else echo \"::warning::the member display of run $run was not withdrawn whole (rclone exit $code); the next serve or members run tries again.\"; fi",
          "          done",],
        "Live check 2, the run's shadow issue is stored (live switch only; counted by the store module)": [
          "        id: issued",
          "        if: ${{ vars.FUSION_LEARNED_LIVE_SERVE == '1' && steps.newest.outputs.run != 'none' }}",
          "        env:",
          "          RCLONE_CONFIG_LEARNED_ACCESS_KEY_ID: ${{ secrets.FUSION_LEARNED_R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_LEARNED_SECRET_ACCESS_KEY: ${{ secrets.FUSION_LEARNED_R2_SECRET_ACCESS_KEY }}",
          "          RUN: ${{ steps.newest.outputs.run }}",
          "        run: |",
          "          test \"$FUSION_LEARNED_LIVE_SERVE\" = 1",
          "          python3 -I - <<'PYCODE'",
          "          import json, os, re, subprocess, sys",
          "          from datetime import datetime, timezone",
          "          sys.path.insert(0, os.path.join(os.environ[\"GITHUB_WORKSPACE\"], \"data\"))",
          "          import fusion_learned_store as store",
          "          run = os.environ[\"RUN\"]",
          "          if not re.fullmatch(r\"\\d{8}00\", run):",
          "              sys.exit(f\"{run!r} is not a 00 UTC run id; nothing done\")",
          "          target = store.target_from_env()",
          "          if target is None:",
          "              sys.exit(\"FUSION_LEARNED_BAKE, FUSION_LEARNED_R2_REMOTE or FUSION_LEARNED_R2_BUCKET unset\")",
          "          try:",
          "              ops = store.OpsCounter(target, datetime.now(timezone.utc).date())",
          "              ops.check({\"classA\": 1, \"classB\": 0})",
          "          except store.BudgetStop as stop:",
          "              print(json.dumps({\"stopped\": str(stop)}), file=sys.stderr)",
          "              sys.exit(3)",
          "          listing = subprocess.run([*store.RCLONE, \"lsf\", f\"{target.url('shadow')}/issues/{run}.jsonl.gz\"], text=True, capture_output=True)",
          "          ops.spent[\"classA\"] += 1",
          "          month = ops.save()",
          "          if listing.returncode == 0:",
          "              exists = bool(listing.stdout.strip())",
          "          elif listing.returncode in store.MISSING:",
          "              exists = False",
          "          else:",
          "              sys.exit(f\"the shadow issue list could not be read (rclone exit {listing.returncode}); nothing done\")",
          "          print(json.dumps({\"run\": run, \"issued\": exists, \"opsThisMonth\": month}))",
          "          with open(os.environ[\"GITHUB_OUTPUT\"], \"a\", encoding=\"utf-8\") as out:",
          "              out.write(f\"exists={'true' if exists else 'false'}\\n\")",
          "          PYCODE",],
        "Make the live index (live switch only; the fields of the live record, no key here)": [
          "        id: make_live",
          "        if: ${{ vars.FUSION_LEARNED_LIVE_SERVE == '1' && steps.newest.outputs.run != 'none' }}",
          "        env:",
          "          RUN: ${{ steps.newest.outputs.run }}",
          "        run: |",
          "          test \"$FUSION_LEARNED_LIVE_SERVE\" = 1",
          "          record=ops/fusion/learned-live-open.v1.json made=\"$RUNNER_TEMP/learned/live-index.json\"",
          "          if ! test -f \"$record\" || ! grep -q 'add_parser(\"live-index\"' data/build_fusion_learned.py; then echo \"::error::this atmos commit has no live record ($record) or no live-index command; the live index is not written.\"; exit 1; fi",
          "          jq -e '.schemaVersion == 1 and .target == \"live\" and (.elements | type == \"array\")' \"$record\" >/dev/null || { echo \"::error::$record is not a live record; the live index is not written.\"; exit 1; }",
          "          jq -e --slurpfile staging ops/fusion/learned-owner-open.v1.json '.elements - $staging[0].elements == []' \"$record\" >/dev/null || { echo \"::error::$record names a field the staging record does not; the live index is not written.\"; exit 1; }",
          "          data/.venv/bin/python -I data/build_fusion_learned.py live-index --index \"$RUNNER_TEMP/learned/built-index.json\" --out \"$made\"",
          "          data/.venv/bin/python -I -c 'import hashlib, json, os, sys; sys.path.insert(0, os.path.join(os.getcwd(), \"data\")); from fusion_learned_tables import MAX_INDEX_BYTES, canonical_json; i = json.load(open(sys.argv[1], encoding=\"utf-8\")); b = {k: v for k, v in i.items() if k != \"id\"}; sys.exit(0 if i.get(\"id\") == hashlib.sha256(canonical_json(b).encode(\"utf-8\")).hexdigest() and open(sys.argv[1], \"rb\").read() == canonical_json(i).encode(\"utf-8\") and len(canonical_json(i).encode(\"utf-8\")) <= MAX_INDEX_BYTES else 1)' \"$made\" || { echo \"::error::the live index id is not the hash of its body, the file is not in canonical form, or it is over the atmos size limit (MAX_INDEX_BYTES); it is not written.\"; exit 1; }",
          "          test \"$(jq -r '.runs.ecmwf_ifs' \"$made\")\" = \"$RUN\"",
          "          jq -e --slurpfile record \"$record\" '[.elements | to_entries[] | select(.value.verdict == \"pass\") | .key] - $record[0].elements == []' \"$made\" >/dev/null || { echo \"::error::the live index opens a field the live record does not name; it is not written.\"; exit 1; }",
          "          echo \"Live index of run $RUN: fields shown $(jq -c '[.elements | to_entries[] | select(.value.verdict == \"pass\") | .key]' \"$made\"); live record: $(jq -c .elements \"$record\")\" >> \"$GITHUB_STEP_SUMMARY\"",],
        "Write the live index (live switch only; checks 1 to 4, then the one write, last)": [
          "        id: live",
          "        if: ${{ vars.FUSION_LEARNED_LIVE_SERVE == '1' && steps.newest.outputs.run != 'none' }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "          RUN: ${{ steps.newest.outputs.run }}",
          "          BUILD: ${{ steps.newest.outputs.build }}",
          "          ISSUED: ${{ steps.issued.outputs.exists }}",
          "        run: |",
          "          test \"$FUSION_LEARNED_LIVE_SERVE\" = 1",
          "          test \"$SERVED\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1",
          "          [[ \"$RUN\" =~ ^[0-9]{8}00$ ]] || { echo \"::error::newest run '$RUN' is not a 00 UTC run id; no live index\"; exit 1; }",
          "          test \"$ISSUED\" = true || { echo \"::error::Run $RUN has no stored shadow issue (live check 2); the live index is not written.\"; exit 1; }",
          "          live=\"$RUNNER_TEMP/learned/live\"; mkdir -p \"$live\"",
          "          rclone --s3-no-check-bucket cat \"$SERVED/index.json\" > \"$live/index.json\"",
          "          test \"$(jq -r '.runs.ecmwf_ifs' \"$live/index.json\")\" = \"$RUN\" || { echo \"::error::the staging index does not name run $RUN (live check 3); the live index is not written.\"; exit 1; }",
          "          test \"$(jq -r '.buildId' \"$live/index.json\")\" = \"$BUILD\" || { echo \"::error::the staging index is not the newest build of run $RUN (live check 3); the live index is not written.\"; exit 1; }",
          "          tiles=\"$(rclone --s3-no-check-bucket lsf --files-only --include '/tile-*.bin.gz' \"$SERVED/runs/$RUN/\" | grep -c . || true)\"",
          "          test \"$tiles\" = \"$(jq -r '.tiles.count' \"$live/index.json\")\" || { echo \"::error::runs/$RUN/ holds $tiles tiles, not the index's count (live check 3); the live index is not written.\"; exit 1; }",
          "          made=\"$RUNNER_TEMP/learned/live-index.json\"",
          "          jq -e --slurpfile staging \"$live/index.json\" 'def shown: [.elements | to_entries[] | select(.value.verdict == \"pass\") | .key]; def rest: del(.elements, .id, .blend); rest == ($staging[0] | rest) and (.elements | keys) == ($staging[0].elements | keys) and shown - ($staging[0] | shown) == [] and ((has(\"blend\") | not) or (($staging[0].blend.members // []) as $s | all(.blend.members[]; . as $m | any($s[]; .id == $m.id and .join == $m.join and ($m.fields - .fields == [])))))' \"$made\" >/dev/null || { echo \"::error::the live index is not the staging index with the same fields or fewer and no blend member of its own (live check 4); the live index is not written. A field just opened on staging is served there with the next build.\"; exit 1; }",
          "          if rclone --s3-no-check-bucket cat \"$SERVED/live-index.json\" 2>/dev/null | cmp -s - \"$made\"; then",
          "            echo \"::notice::The live index already names run $RUN with these bytes; nothing written.\"; exit 0",
          "          fi",
          "          rclone --s3-no-check-bucket copyto \"$made\" \"$SERVED/live-index.json\"",
          "          rclone --s3-no-check-bucket cat \"$SERVED/live-index.json\" | cmp - \"$made\"",
          "          rclone --s3-no-check-bucket cat \"$SERVED/index.json\" | cmp - \"$live/index.json\"",
          "          echo \"::notice::The live index now names run $RUN (fields shown: $(jq -c '[.elements | to_entries[] | select(.value.verdict == \"pass\") | .key]' \"$made\"); sha256 $(sha256sum \"$made\" | cut -c1-64)).\"",],
        "Withdraw the live index (live switch off)": [
          "        if: ${{ !cancelled() && vars.FUSION_LEARNED_LIVE_SERVE != '1' }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "        run: |",
          "          test \"$FUSION_LEARNED_LIVE_SERVE\" != 1",
          "          test \"$SERVED\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1",
          "          root=\"$(rclone --s3-no-check-bucket lsf --files-only --include /live-index.json \"$SERVED/\")\"",
          "          if grep -qx live-index.json <<<\"$root\"; then",
          "            rclone --s3-no-check-bucket deletefile \"$SERVED/live-index.json\"",
          "            echo \"::notice::withdrawn: the live index (FUSION_LEARNED_LIVE_SERVE is off)\"",
          "          fi",],
        "Keep the newest 3 run folders (never one either index names; tiles only)": [
          "        if: ${{ !cancelled() && steps.newest.outputs.run != 'none' && (success() || steps.issued.outcome == 'failure' || steps.make_live.outcome == 'failure' || steps.live.outcome == 'failure') }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "        run: |",
          "          test \"$SERVED\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1",
          "          root=\"$(rclone --s3-no-check-bucket lsf --files-only --include /index.json --include /live-index.json \"$SERVED/\")\"",
          "          named=\"\"",
          "          for name in index.json live-index.json; do",
          "            if grep -qx \"$name\" <<<\"$root\"; then",
          "              run=\"$(rclone --s3-no-check-bucket cat \"$SERVED/$name\" | jq -r '.runs.ecmwf_ifs')\"",
          "              [[ \"$run\" =~ ^[0-9]{8}00$ ]] || { echo \"::error::$name names no readable run; nothing removed\"; exit 1; }",
          "              named=\"$named $run\"",
          "            fi",
          "          done",
          "          if ! listing=\"$(rclone --s3-no-check-bucket lsf -R --files-only --include '/*/tile-*.bin.gz' \"$SERVED/runs/\")\"; then",
          "            echo \"::notice::runs/ could not be listed; nothing removed this time.\"; listing=\"\"",
          "          fi",
          "          folders=\"$(cut -d/ -f1 <<<\"$listing\" | grep -E '^[0-9]{8}00$' | sort -u -r || true)\"",
          "          echo \"run folders with tiles: $(tr '\\n' ' ' <<<\"$folders\"); named by an index: ${named:- none}\"",
          "          for old in $(tail -n +4 <<<\"$folders\"); do",
          "            if grep -qx \"$old\" <<<\"$(tr ' ' '\\n' <<<\"$named\")\"; then echo \"kept: run $old (an index names it)\"; continue; fi",
          "            rclone --s3-no-check-bucket delete \"$SERVED/runs/$old\" --include '/tile-*.bin.gz'",
          "            echo \"removed: the tiles of run $old\"",
          "          done",],
        "Withdraw every live members index (any of the four switches it needs is off)": [
          "        if: ${{ !cancelled() && (vars.FUSION_MEMBERS_LAYER_LIVE_SERVE != '1' || vars.FUSION_MEMBERS_LAYER_STAGING_SERVE != '1' || vars.FUSION_MEMBERS_LAYER != '1' || vars.FUSION_LEARNED_LIVE_SERVE != '1') }}",
          "        env:",
          "          RCLONE_CONFIG_WEATHERX_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}",
          "          RCLONE_CONFIG_WEATHERX_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}",
          "        run: |",
          "          test \"$FUSION_MEMBERS_LAYER_LIVE_SERVE\" != 1 || test \"$FUSION_MEMBERS_LAYER_STAGING_SERVE\" != 1 || test \"$FUSION_MEMBERS_LAYER\" != 1 || test \"$FUSION_LEARNED_LIVE_SERVE\" != 1",
          "          test \"$SERVED\" = weatherx:weatherx-data-staging/fusion-learned-staging/v1",
          "          code=0",
          "          found=\"$(rclone --s3-no-check-bucket lsf -R --files-only --include '/*/members/live-members-index.json' \"$SERVED/runs/\")\" || code=$?",
          "          [[ \"$code\" =~ ^(0|3)$ ]] || { echo \"::error::runs/ could not be listed (rclone exit $code); the live members indexes are not withdrawn this time.\"; exit 1; }",
          "          left=\"\"",
          "          for run in $(cut -d/ -f1 <<<\"$found\" | grep -E '^[0-9]{10}$' | sort -r || true); do",
          "            if rclone --s3-no-check-bucket deletefile \"$SERVED/runs/$run/members/live-members-index.json\"; then",
          "              echo \"::notice::withdrawn: the live members index of run $run\"",
          "            else",
          "              left=\"$left $run\"",
          "            fi",
          "          done",
          "          test -z \"$left\" || { echo \"::error::not withdrawn: the live members index of run$left could not be deleted; the live site can still read the extra models of each run named here.\"; exit 1; }",],
      };
      const pinnedNames = Object.keys(pinnedServeSteps);
      for (const name of pinnedNames) {
        const step = serveSteps[stepNamed(name)];
        assert.ok(step, name);
        assert.equal(step.replace(/\n+$/, ''), [`name: ${name}`, ...pinnedServeSteps[name]].join('\n'), `serve step not as pinned: ${name}`);
      }
      // in this order, the last eight before the live member display withdrawal, which closes the job; nothing in serve
      // may continue after its own failure
      const pinnedAt = pinnedNames.map(stepNamed);
      assert.deepEqual(pinnedAt, [...pinnedAt].sort((a, b) => a - b));
      assert.deepEqual(pinnedAt.slice(2), [9, 8, 7, 6, 5, 4, 3, 2].map(back => serveSteps.length - back));
      assert.ok(serveSteps.at(-1).startsWith('name: Withdraw every live display index (the live display switch or a switch it needs is off)\n'));
      assert.doesNotMatch(serveJob.replace(/^\s*#.*\n/gm, ''), /continue-on-error/);
      // the stored-issue answer: in the run job's skip of an issued run and live check 2 (then the members jobs' own), only these
      assert.deepEqual([...workflow.matchAll(/^\s*exists = .*$/gm)].map(match => match[0].trim()),
        ['exists = bool(listing.stdout.strip())', 'exists = False', 'exists = bool(listing.stdout.strip())', 'exists = False',
          'exists = listing.returncode == 0 and bool(listing.stdout.strip())', 'exists = listing.returncode == 0 and bool(listing.stdout.strip())']);
      assert.equal((workflow.match(/^          elif listing\.returncode in store\.MISSING:\n              exists = False$/gm) || []).length, 2);
      // write-once (proposal 3.2): before the run-folder write, a full run folder of another build an index names stops the
      // whole put step with nothing written
      assert.ok(putStep.indexOf('                exit 0\n') < putStep.indexOf(stagingWrites[0]));
      assert.match(retainStep, /^        if: \$\{\{ !cancelled\(\) && steps\.newest\.outputs\.run != 'none' && \(success\(\) \|\| steps\.issued\.outcome == 'failure' \|\| steps\.make_live\.outcome == 'failure' \|\| steps\.live\.outcome == 'failure'\) \}\}$/m);
      assert.doesNotMatch(liveRun, /\bsed\b|\btee\b|>>|\bmv\b|\bcp\b|\bprintf\b[^\n]*\$live|\bjq\b(?![^\n]*(?:"\$live\/index\.json"\)"|"\$made"))/);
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
// The learned correction release input (task M4; atmos docs/FUSION_LEARNED_CORRECTION.md, "The release input").
// Both UI workflows offer the profile public-combined-learned-v1, behind its own protected approval. Neither carries
// a learned switch or the live learned tables origin: the live host comes only from the constant pinned in
// tools/ui-public-combined-learned.mjs, never from a variable, a secret or a dispatch input. The one exception is the
// staging-only, never-promotable profile staging-member-display-v1: its build step in ui-staging.yml reads the STAGING
// tables origin from one environment secret, in exactly this one line, counted here. ui-release.yml has none.
// tests/ui-release-learned-wiring.mjs pins the same literal and checks this file holds it once, so the two cannot drift.
const STAGING_ORIGIN_LINE = "          UI_STAGING_FUSION_LEARNED_ORIGIN: ${{ needs.profile.outputs.model_selection_sha256 == 'staging-member-display-v1' && secrets.UI_STAGING_FUSION_LEARNED_ORIGIN || '' }}\n";
const STAGING_ORIGIN_LINES = { 'ui-staging.yml': 1, 'ui-release.yml': 0 };
const assertNoLearned = (name, workflow) => {
  assert.equal(workflow.split(STAGING_ORIGIN_LINE).length - 1, STAGING_ORIGIN_LINES[name],
    `${name} holds the staging origin line exactly ${STAGING_ORIGIN_LINES[name]} time(s)`);
  assert.doesNotMatch(workflow.split(STAGING_ORIGIN_LINE).join(''),
    /FUSION_LEARNED|VITE_FUSION_AIFS_MEMBER|weatherx-fusion-learned|fusion-learned\.weatherx|fusionLearnedLiveHost/i,
    `${name} must not carry a learned switch, origin or host`);
};
for (const [name, workflow] of [['ui-release.yml', ui], ['ui-staging.yml', staging]]) {
  assertNoLearned(name, workflow);
  assert.match(workflow, /^ +UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED: \$\{\{ vars\.UI_PUBLIC_COMBINED_LEARNED_PROFILE_APPROVED \}\}$/m,
    `${name} must ask the learned profile's own approval in its publishing job`);
}
for (const [name, mutant] of [
  ['ui-staging.yml', staging + STAGING_ORIGIN_LINE],
  ['ui-staging.yml', staging.replace(STAGING_ORIGIN_LINE, '          UI_STAGING_FUSION_LEARNED_ORIGIN: ${{ secrets.UI_STAGING_FUSION_LEARNED_ORIGIN }}\n')],
  ['ui-staging.yml', staging + '          X: ${{ vars.UI_STAGING_FUSION_LEARNED_ORIGIN }}\n'],
  ['ui-staging.yml', staging.replace(STAGING_ORIGIN_LINE, STAGING_ORIGIN_LINE.replace('secrets.', 'vars.'))],
  ['ui-staging.yml', staging + '          Y: https://weatherx-fusion-learned-staging.example.workers.dev\n'],
  ['ui-staging.yml', staging + "          VITE_FUSION_AIFS_MEMBER: '1'\n"],
  ['ui-release.yml', ui + STAGING_ORIGIN_LINE],
]) assert.throws(() => assertNoLearned(name, mutant), assert.AssertionError, `must fail: ${name}`);
assert.deepEqual(ui.split('        options:\n')[1].split('\n  workflow_run:')[0].split('\n'),
  ['none', 'production-account-billing-v1', 'production-account-ru-kk-beta-v1',
    'production-account-ru-kk-wind100-onboarding-v2', 'public-combined-learned-v1'].map((profile) => `          - ${profile}`),
  'manual promotion offers exactly the four existing profiles and the learned one');
{
  const learned = await readFile(new URL('../tools/ui-public-combined-learned.mjs', import.meta.url), 'utf8');
  assert.deepEqual(learned.match(/^export const FUSION_LEARNED_LIVE_HOST = .*$/gm),
    ["export const FUSION_LEARNED_LIVE_HOST = 'fusion-learned.weatherx.org';"],
    'the live learned tables host is one pinned line; the profile stays off by its own approval');
  assert.doesNotMatch(learned, /\bprocess\b|globalThis|fetch\(/, 'the live host is a pinned constant, never read from outside');
  const models = await readFile(new URL('../tools/ui-staging-models.mjs', import.meta.url), 'utf8');
  const armable = models.split('export const RELEASE_PROFILES=Object.freeze([')[1].split(']);')[0];
  assert.doesNotMatch(armable, /learned/i, 'automatic promotion can never be armed with the learned profile');
}

console.log('independent UI release workflow contract: ok');
