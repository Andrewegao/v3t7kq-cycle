// The two steps of .github/workflows/fusion-learned.yml that put the members' station history in the private store, run as
// GitHub runs them (bash -e) with a stand-in for atmos's store module that records what it was handed. A source such as
// ICON-EU keeps about one day, so a day whose station files are not stored is lost: whatever else lies in the members
// state, the station files are stored, and a file that does not belong there is never stored and fails the step.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {parseWorkflow} from '../tools/workflow-inventory.mjs';

const {jobs} = parseWorkflow(readFileSync(new URL('../.github/workflows/fusion-learned.yml', import.meta.url), 'utf8'), 'fusion-learned.yml').data;
const PREFIX = 'private/fusion-learned/v1-members';
const STEPS = {
  daily: jobs.members.steps.find(step => step.name === 'Store the members state in its own prefix (also after a failure or timeout above)'),
  backfill: jobs['members-backfill'].steps.find(step => step.name === 'Store what was ingested in the members prefix (also after a timeout or failure above)'),
};
const TEMP = ['points/dwd_icon_eu/run-2026122000.npz', 'points/cmc_gem_hrdps/run-2026121900.npz'];
const RH = ['points-rh/cmc_gem_hrdps/run-2026122000.npz', 'points-wind/cmc_gem_hrdps/run-2026122000.npz'];
// Records every path under --local, as the store module lists them (Path.rglob, files only), and exits as told.
const PYTHON = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2);
if (args.slice(0, 5).join(' ') !== '-I data/fusion_learned_store.py push --area state') { console.error('unexpected call: ' + args.join(' ')); process.exit(2); }
const root = args[args.indexOf('--local') + 1];
const walk = under => fs.readdirSync(path.join(root, under), {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(under, e.name)) : [path.join(under, e.name)]);
fs.writeFileSync(process.env.PUSHED, JSON.stringify(walk('').sort()));
process.exit(Number(process.env.PUSH_EXIT));
`;

function store(step, files, {pushExit = 0, prefix = PREFIX, links = []} = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'members-store-'));
  try {
    const put = (file, text = 'x') => { mkdirSync(dirname(join(temp, file)), {recursive: true}); writeFileSync(join(temp, file), text); };
    mkdirSync(join(temp, 'members/state'), {recursive: true});
    for (const file of files) put(`members/state/${file}`);
    for (const link of links) { put('elsewhere'); symlinkSync(join(temp, 'elsewhere'), join(temp, 'members/state', link)); }
    put('data/.venv/bin/python', PYTHON);
    chmodSync(join(temp, 'data/.venv/bin/python'), 0o755);
    const pushed = join(temp, 'pushed.json');
    const done = spawnSync('/bin/bash', ['-e', '-c', step.run], {encoding: 'utf8', cwd: temp, env: {PATH: process.env.PATH, RUNNER_TEMP: temp,
      MEMBERS_PREFIX: PREFIX, FUSION_LEARNED_R2_PREFIX: prefix, PUSHED: pushed, PUSH_EXIT: String(pushExit)}});
    return {code: done.status, said: done.stdout + done.stderr, pushed: existsSync(pushed) ? JSON.parse(readFileSync(pushed, 'utf8')) : null};
  } finally { rmSync(temp, {recursive: true, force: true}); }
}

for (const [name, step] of Object.entries(STEPS)) {
  test(`${name}: temperature, relative humidity and wind station files are stored, parts of a stopped read are not`, () => {
    const got = store(step, [...TEMP, ...RH, 'points/dwd_icon_eu/run-2026122000.1-2.part.npz', 'points-rh/cmc_gem_hrdps/run-2026122000.part.npz']);
    assert.deepEqual([got.code, got.pushed], [0, [...TEMP, ...RH].sort()], got.said);
    assert.doesNotMatch(got.said, /::error::/);
  });

  test(`${name}: an unexpected file is not stored, every station file is, and the step fails`, () => {
    for (const odd of ['layer-na.bin', 'points/dwd_icon_eu/params.npz', 'points-other/dwd_icon_eu/run-2026122000.npz', 'work/samples-na-cmc_gem_hrdps.npy',
      'points/dwd_icon_eu/run-2026122000.npz.json', 'deep/points/dwd_icon_eu/run-2026122000.npz']) {
      const got = store(step, [...TEMP, ...RH, odd]);
      assert.deepEqual([got.code, got.pushed], [1, [...TEMP, ...RH].sort()], `${odd}: ${got.said}`);
      assert.match(got.said, /::error::1 unexpected file\(s\) in the members state \(set aside, not stored\); every station file was stored/);
    }
  });

  test(`${name}: two unexpected files of one name, and a link, are all set aside`, () => {
    const got = store(step, [...TEMP, 'a/stray.bin', 'b/stray.bin'], {links: ['points/dwd_icon_eu/run-2026122100.npz']});
    assert.deepEqual([got.code, got.pushed], [1, [...TEMP].sort()], got.said);
    assert.match(got.said, /::error::3 unexpected/);
  });

  test(`${name}: a store that refuses fails the step and never says the files were stored; another prefix stores nothing`, () => {
    for (const files of [TEMP, [...TEMP, 'layer-na.bin']]) {
      const got = store(step, files, {pushExit: 3});
      assert.equal(got.code, 3);
      assert.doesNotMatch(got.said, /was stored/);
    }
    const other = store(step, TEMP, {prefix: 'private/fusion-learned/v1'});
    assert.deepEqual([other.code, other.pushed], [1, null]);
  });
}

test('both steps run the same lines (the comments aside)', () => {
  const lines = step => step.run.split('\n').filter(line => !line.trim().startsWith('#')).join('\n');
  assert.equal(lines(STEPS.daily), lines(STEPS.backfill));
});
