// The member display (atmos docs/FUSION_MEMBERS_DISPLAY.md): the steps of .github/workflows/fusion-learned.yml that
// export, check, upload and withdraw runs/<run>/members/display/, run as GitHub runs them (bash -e) against a fake store
// (a folder) and a stand-in for the atmos exporter. The words of the steps are pinned in
// scheduler/test-ui-release-contract.mjs (validateMemberDisplay and the members and serve staging lists).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {parseWorkflow} from '../tools/workflow-inventory.mjs';

const {jobs} = parseWorkflow(readFileSync(new URL('../.github/workflows/fusion-learned.yml', import.meta.url), 'utf8'), 'fusion-learned.yml').data;
const PREFIX = 'weatherx-data-staging/fusion-learned-staging/v1';
const RUN = '2026121400', YESTERDAY = '2026121300', OLDEST = '2026121000';
const DAILY = 'Ingest each scheduled member and build the layer when needed (on the runner)';
const EXPORT = 'Export the member display (display switch only; atmos code, no key here)';
const CLEANUP = 'Remove the samples from the runner (always, after the member display export)';
const CHECK = 'Check the member display against the staging record (no key here)';
const UPLOAD = 'Upload the member display to staging (display switch only; the approved files, then the index, read back)';
// one withdrawal per job; the members job's also withdraws for a record that names no member
const PURGE_OF = {serve: 'Withdraw every member display from staging (display switch off)',
  members: 'Withdraw every member display from staging (display switch off, or a record that names no member)'};
const purge = (runner, job, {steps = {start: {outcome: 'success'}}, ...rest} = {}) => runner.step(job, PURGE_OF[job], {steps, ...rest});
const LIVE = 'Live members index (live members switch only; checks, then a byte copy of the staging members index)';
const WITHDRAW = 'Withdraw every live members index (any of the four switches it needs is off)';
const ON = {FUSION_LEARNED_BAKE: '1', FUSION_LEARNED_STAGING_SERVE: '1', FUSION_LEARNED_LIVE_SERVE: '1', FUSION_MEMBERS_LAYER: '1',
  FUSION_MEMBERS_LAYER_STAGING_SERVE: '1', FUSION_MEMBERS_LAYER_LIVE_SERVE: '1', FUSION_MEMBERS_DISPLAY_STAGING_SERVE: '1'};
const OFF_VALUES = [undefined, '', '0', 'true', '1 ', '11'];
// what the steps before the export say when this run's daily step built the layer
const STARTED = '2026-12-14T10:17:04Z';
const BUILT = {start: {outputs: {started: STARTED}}, todo: {outputs: {layer: 'true', work: 'true'}}, pull: {outcome: 'success'}, pullm: {outcome: 'success'}, daily: {outcome: 'success'}};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// The fake rclone: the staging bucket is a folder. A missing object reads as exit FAKE_MISSING (S3 reads it as empty
// with exit 0, other stores exit 3 or 4). After every write it notes which build the display index of RUN names, so a
// test can see the index at every moment. FAKE_FAIL fails every call it matches; FAKE_SPOIL writes another build id
// into an index copied to a name ending so (a read-back that differs); FAKE_READBACK fails the read-back; FAKE_PARTIAL
// makes a purge it matches stop partway: it removes the frames below the folder only, then exits 1.
const FAKE = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const argv = process.argv.slice(2), opts = {include: [], exclude: []}, rest = [];
fs.appendFileSync(process.env.FAKE_LOG, argv.join(' ') + '\\n');
for (let i = 0; i < argv.length; i++) {
  const name = argv[i].replace(/^--?/, '');
  if (!argv[i].startsWith('-')) rest.push(argv[i]);
  else if (['include', 'exclude'].includes(name)) opts[name].push(argv[++i]);
  else if (['format', 'count', 'offset', 'transfers'].includes(name)) opts[name] = argv[++i];
  else if (['s3-no-check-bucket', 'files-only', 'dirs-only', 'checksum', 'R'].includes(name)) opts[name] = true;
  else { console.error('fake rclone: unknown flag ' + argv[i]); process.exit(2); }
}
const [verb, ...names] = rest;
const at = name => name.startsWith('weatherx:') ? path.join(process.env.FAKE_STORE, name.slice(9)) : name;
const missing = () => { console.error('not found'); process.exit(Number(process.env.FAKE_MISSING)); };
const state = () => { if (['cat', 'lsf'].includes(verb)) return; const index = path.join(process.env.FAKE_STORE, process.env.FAKE_INDEX);
  let build = 'none'; try { build = JSON.parse(fs.readFileSync(index, 'utf8')).buildId; } catch { if (fs.existsSync(index)) build = 'unreadable'; }
  fs.appendFileSync(process.env.FAKE_LOG, 'state ' + build + '\\n'); };
process.on('exit', state);
if (process.env.FAKE_FAIL && new RegExp(process.env.FAKE_FAIL).test(argv.join(' '))) { console.error('fake failure'); process.exit(1); }
// FAKE_READBACK: a read of the display index fails once the new index was written (only the read-back fails)
if (process.env.FAKE_READBACK && verb === 'cat' && names[0].endsWith('/display-index.json') && fs.readFileSync(process.env.FAKE_LOG, 'utf8').includes('display-approved/display-index.json')) { console.error('fake failure'); process.exit(1); }
const glob = pattern => new RegExp((pattern.startsWith('/') ? '^' : '(?:^|/)') + pattern.replace(/^\\//, '').replace(/[.+?^\${}()|[\\]\\\\]/g, '\\\\$&')
  .replace(/\\*\\*/g, '\\0').replace(/\\*/g, '[^/]*').replace(/\\0/g, '.*') + '$');
const admitted = file => !opts.exclude.some(p => glob(p).test(file)) && (!opts.include.length || opts.include.some(p => glob(p).test(file)));
const walk = (root, under = '') => !fs.existsSync(root) ? [] : fs.readdirSync(path.join(root, under), {withFileTypes: true})
  .flatMap(e => e.isDirectory() ? walk(root, path.join(under, e.name)) : [path.join(under, e.name)]);
const isFile = file => fs.existsSync(file) && fs.statSync(file).isFile();
const put = (from, to) => { fs.mkdirSync(path.dirname(to), {recursive: true}); fs.copyFileSync(from, to); };
const target = at(names[0]);
if (verb === 'cat') {
  if (!isFile(target)) missing();
  fs.writeSync(1, fs.readFileSync(target));
} else if (verb === 'lsf') {
  if (!fs.existsSync(target)) missing();
  const files = walk(target), dirs = [...new Set(files.filter(f => f.includes('/')).map(f => f.split('/')[0] + '/'))];
  const found = opts['dirs-only'] ? dirs : files.filter(f => (opts.R || !f.includes('/')) && admitted(f));
  for (const file of found) console.log(file);
} else if (verb === 'copyto') {
  put(target, at(names[1]));
  if (process.env.FAKE_SPOIL && names[1].endsWith(process.env.FAKE_SPOIL)) fs.writeFileSync(at(names[1]), JSON.stringify({buildId: 'f'.repeat(32)}));
} else if (verb === 'deletefile') {
  if (!isFile(target)) process.exit(4);
  fs.rmSync(target);
} else if (verb === 'purge') {
  if (!fs.existsSync(target)) process.exit(3);
  if (process.env.FAKE_PARTIAL && new RegExp(process.env.FAKE_PARTIAL).test(argv.join(' '))) {
    for (const file of walk(target).filter(f => /(?:^|[/])frame-[^/]*$/.test(f))) fs.rmSync(path.join(target, file));
    console.error('fake partial purge'); process.exit(1);
  }
  fs.rmSync(target, {recursive: true});
} else if (verb === 'delete') {
  for (const file of walk(target).filter(admitted)) fs.rmSync(path.join(target, file));
} else { console.error('fake rclone: unknown verb ' + verb); process.exit(2); }
`;

// The stand-in for atmos's interpreter: the members daily command does nothing; the display exporter wants an empty --out
// and the layer index, then copies the folder FAKE_EXPORT_FROM to its --out, or exits FAKE_EXPORT_CODE leaving --out
// empty. Each call is noted in the log.
const PYTHON = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const [, script, command, ...args] = process.argv.slice(2), opt = name => args[args.indexOf(name) + 1];
fs.appendFileSync(process.env.FAKE_LOG, 'atmos ' + script + ' ' + command + ' ' + args.join(' ') + '\\n');
if (script === 'data/fusion_members_daily.py' && command === 'daily') process.exit(0);
if (script === 'data/fusion_members_daily.py' && command === 'plan') { console.log(JSON.stringify({ingest: ['dwd_icon_d2'], region: ['dwd_icon_d2']})); process.exit(0); }
if (script !== 'data/fusion_members_display.py' || command !== 'export') process.exit(9);
if (!fs.existsSync(opt('--out')) || fs.readdirSync(opt('--out')).length || !fs.existsSync(opt('--layer-index')) || !/Z$/.test(opt('--slot-started'))) process.exit(2);
if (process.env.FAKE_EXPORT_CODE) process.exit(Number(process.env.FAKE_EXPORT_CODE));
fs.cpSync(process.env.FAKE_EXPORT_FROM, opt('--out'), {recursive: true});
`;

// The stand-in for atmos's store module, for the members job's "What is left to do" step, whose own Python runs as
// written: no member is stored yet (the fake rclone lists nothing there), and the counter never stops.
const STORE = `RCLONE = ["rclone"]
class BudgetStop(Exception):
    pass
class _Target:
    def url(self, area):
        return "weatherx:members-prefix/" + area
def target_from_env():
    return _Target()
class OpsCounter:
    def __init__(self, target, day):
        self.spent = {"classA": 0, "classB": 0}
    def check(self, want):
        pass
    def save(self):
        pass
`;

const GIT_ENV = {GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid'};
const git = (cwd, ...args) => { const done = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {cwd, encoding: 'utf8', env: {...process.env, ...GIT_ENV}}); assert.equal(done.status, 0, done.stderr); };

// One display build: members [{id, region, frames}] and absent [{id, region, why}]; `salt` gives another build of the
// same members. Returns the files by name, the index and the build id.
function build({run = RUN, members = [{id: 'dwd_icon_d2', region: 'eu', frames: 2}], absent = [], salt = ''} = {}) {
  const b = sha(JSON.stringify({run, members, absent, salt})).slice(0, 32), files = {}, entries = [];
  for (const {id, region, frames} of [...members].sort((x, y) => (x.region + x.id).localeCompare(y.region + y.id))) {
    const series = Buffer.from(`series ${region} ${id} ${b}`), mask = Buffer.from(`mask ${region} ${id} ${b}`);
    const pngs = Array.from({length: frames}, (_, i) => Buffer.from(`frame ${i} ${region} ${id} ${b}`));
    const manifest = Buffer.from(JSON.stringify({schemaVersion: 1, model: `member-${region}-${id}`, attribution: id, init_time: `${run.slice(0, 4)}-${run.slice(4, 6)}-${run.slice(6, 8)}T00:00:00Z`,
      variables: {temp: {file: `frame-${region}-${id}-${b}-{i}.png`, channels: ['t2m'], units: 'degC'}, mask: {file: `mask-${region}-${id}-${b}.png`}},
      frames: pngs.map((_, i) => ({i, valid_time: 'x'})), memberDisplay: {buildId: b, id, region, frames: pngs.map(png => ({bytes: png.length, sha256: sha(png)}))}}));
    const name = kind => `${kind}-${region}-${id}-${b}`;
    files[`${name('series')}.bin`] = series; files[`${name('manifest')}.json`] = manifest; files[`${name('mask')}.png`] = mask;
    pngs.forEach((png, i) => { files[`${name('frame')}-${String(i).padStart(3, '0')}.png`] = png; });
    entries.push({id, region, labelKey: id, creditKey: id, box: {row0: 1, col0: 2, nrows: 3, ncols: 4}, leads: pngs.map((_, i) => 6 * (i + 1)),
      series: {key: `${name('series')}.bin`, bytes: series.length, sha256: sha(series), bodySha256: sha(series), headerBytes: 80, bytesPerNode: 4, scaleDegC: 0.01, missing: -32768},
      map: {manifest: {key: `${name('manifest')}.json`, bytes: manifest.length, sha256: sha(manifest)}, mask: {key: `${name('mask')}.png`, bytes: mask.length, sha256: sha(mask)}}});
  }
  const index = {schemaVersion: 1, kind: 'weatherx-member-display-index', runId: run, buildId: b, createdAt: 'x', element: 'temperature_2m', units: 'degC', members: entries, absent};
  files['display-index.json'] = Buffer.from(JSON.stringify(index));
  return {build: b, files, index};
}
const TWO = [{id: 'dwd_icon_d2', region: 'eu', frames: 2}, {id: 'ncep_rrfs_conus', region: 'na', frames: 3}];

class Runner {
  constructor(t, {record = ['dwd_icon_d2', 'ncep_rrfs_conus'], missing = 0} = {}) {
    this.root = mkdtempSync(join(tmpdir(), 'members-display-'));
    t.after(() => rmSync(this.root, {recursive: true, force: true}));
    this.temp = join(this.root, 'temp'); this.bucket = join(this.root, 'bucket'); this.bin = join(this.root, 'bin'); this.missing = missing;
    for (const dir of [this.temp, this.bucket, this.bin]) mkdirSync(dir);
    writeFileSync(join(this.bin, 'rclone'), FAKE, {mode: 0o755});
    // the clock the upload's age stop reads: FAKE_NOW seconds for `date -u +%s`, the real date otherwise
    writeFileSync(join(this.bin, 'timeout'), '#!/bin/bash\nif [ "$1" = -k ]; then shift 2; fi\nshift\nif [ -n "${FAKE_TIMEOUT_FAIL:-}" ] && [[ "$*" =~ $FAKE_TIMEOUT_FAIL ]]; then exit 124; fi\nexec "$@"\n', {mode: 0o755});
    writeFileSync(join(this.bin, 'date'), '#!/bin/bash\nif [ -n "${FAKE_NOW:-}" ] && [ "$*" = "-u +%s" ]; then echo "$FAKE_NOW"; else exec /bin/date "$@"; fi\n', {mode: 0o755});
    mkdirSync(join(this.temp, 'data/.venv/bin'), {recursive: true});
    writeFileSync(join(this.temp, 'data/.venv/bin/python'), PYTHON, {mode: 0o755});
    writeFileSync(join(this.temp, 'data/fusion_members_display.py'), '# stand-in: the interpreter above answers\n');
    writeFileSync(join(this.temp, 'data/fusion_learned_store.py'), STORE);
    git(this.temp, 'init', '-q');
    this.record(record);
  }
  // the record, committed (the check reads it from the commit; the upload from the working tree)
  record(members, {commit = true} = {}) {
    const file = join(this.temp, 'ops/fusion/members-display-staging.v1.json');
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, JSON.stringify({schemaVersion: 1, target: 'staging', decided: 'x', source: 'x', members}, null, 1) + '\n');
    if (commit) { git(this.temp, 'add', 'ops'); git(this.temp, 'commit', '-q', '-m', 'record'); }
  }
  // the live display record (atmos ops/fusion/members-display-live.v1.json), committed: the live steps read it from the commit
  liveRecord(members, {target = 'live'} = {}) {
    const file = join(this.temp, 'ops/fusion/members-display-live.v1.json');
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, JSON.stringify({schemaVersion: 1, target, decided: 'x', source: 'x', members}, null, 1) + '\n');
    git(this.temp, 'add', 'ops'); git(this.temp, 'commit', '-q', '-m', 'live record');
  }
  path(name) { return join(this.bucket, PREFIX, name); }
  put(name, value) { mkdirSync(dirname(this.path(name)), {recursive: true}); writeFileSync(this.path(name), value); }
  names(dir = '', all = []) {
    for (const entry of existsSync(this.path(dir)) ? readdirSync(this.path(dir), {withFileTypes: true}) : []) {
      if (entry.isDirectory()) this.names(join(dir, entry.name), all); else all.push(join(dir, entry.name));
    }
    return all.sort();
  }
  snapshot() { return Object.fromEntries(this.names().map(name => [name, sha(readFileSync(this.path(name)))])); }
  // a display build published on staging under runs/<run>/members/display/
  publish(display, run = RUN) { for (const [name, bytes] of Object.entries(display.files)) this.put(`runs/${run}/members/display/${name}`, bytes); }
  // the layer's own objects beside it, which nothing of the display may touch
  layer(run = RUN) {
    for (const name of ['layer-eu.bin', 'layer-na.bin', 'members-index.json', 'live-members-index.json']) this.put(`runs/${run}/members/${name}`, `${name} ${run}`);
    this.put(`runs/${run}/tile-1-1.bin.gz`, 'tile'); this.put('index.json', 'tables index'); this.put('live-index.json', 'live index');
  }
  exported(display) { const dir = join(this.root, 'export'); rmSync(dir, {recursive: true, force: true}); mkdirSync(dir);
    for (const [name, bytes] of Object.entries(display.files)) writeFileSync(join(dir, name), bytes); return dir; }
  local(display) { const dir = join(this.temp, 'members/display'); rmSync(dir, {recursive: true, force: true}); mkdirSync(dir, {recursive: true});
    for (const [name, bytes] of Object.entries(display.files)) writeFileSync(join(dir, name), bytes); return dir; }
  step(job, name, {vars = ON, env = {}, steps = {}, success = true, force = false, fail = '', hang = '', spoil = '', readback = '', now = String(Date.UTC(2026, 11, 14, 10, 20) / 1000), exportFrom = '', exportCode = ''} = {}) {
    const step = jobs[job].steps.find(entry => entry.name === name);
    assert.ok(step, `${job}: ${name}`);
    const fill = value => String(value).replace(/\$\{\{ (.*?) \}\}/g, (_, expression) => evaluate(expression, {vars, steps, success}) ?? '');
    const when = step.if === undefined ? 'success()' : step.if.replace(/^\$\{\{ (.*) \}\}$/, '$1');
    const runs = evaluate(/\b(?:success|cancelled|always)\(\)/.test(when) ? when : `success() && (${when})`, {vars, steps, success});
    if (!runs && !force) return {ran: false, code: 0, calls: [], writes: [], states: [], log: '', outputs: {}};
    const log = join(this.root, 'calls'), output = join(this.root, 'output');
    writeFileSync(log, ''); writeFileSync(output, '');
    const filled = Object.fromEntries(Object.entries({...jobs[job].env, ...step.env}).map(([key, value]) => [key, fill(value)]));
    const done = spawnSync('/bin/bash', ['-e', '-c', step.run], {encoding: 'utf8', cwd: this.temp, env: {...GIT_ENV, ...filled, RUN_ID: RUN, RUN_DATE: '2026-12-14',
      GITHUB_WORKSPACE: this.temp, RUNNER_TEMP: this.temp, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(this.root, 'summary'), HOME: this.root,
      PATH: `${this.bin}:${process.env.PATH}`, FAKE_STORE: this.bucket, FAKE_LOG: log, FAKE_MISSING: String(this.missing), FAKE_FAIL: fail, FAKE_SPOIL: spoil, FAKE_READBACK: readback, FAKE_NOW: now, FAKE_TIMEOUT_FAIL: hang,
      FAKE_INDEX: `${PREFIX}/runs/${RUN}/members/display/display-index.json`, FAKE_EXPORT_FROM: exportFrom, FAKE_EXPORT_CODE: exportCode, ...env}});
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => line.replace('--s3-no-check-bucket ', '').replaceAll(`weatherx:${PREFIX}/`, ''));
    const calls = lines.filter(line => !line.startsWith('state '));
    return {ran: true, code: done.status ?? 137, calls, lines, writes: calls.filter(line => !/^(?:cat|lsf|atmos) /.test(line)), log: done.stdout + done.stderr,
      outputs: Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2)))};
  }
}
// The expressions these steps use: vars, secrets (present), step outputs and outcomes, success(), cancelled(), always().
function evaluate(expression, {vars, steps, success}) {
  const source = expression.replace(/\b(vars|secrets)\.([A-Z0-9_]+)/g, (_, scope, name) => JSON.stringify(scope === 'vars' ? vars[name] ?? '' : 'present'))
    .replace(/\bsteps\.(\w+)\.outputs\.(\w+)/g, (_, id, name) => JSON.stringify(steps[id]?.outputs?.[name] ?? ''))
    .replace(/\bsteps\.(\w+)\.outcome/g, (_, id) => JSON.stringify(steps[id]?.outcome ?? 'skipped'))
    .replace(/\bsuccess\(\)/g, String(success)).replace(/\bcancelled\(\)/g, 'false').replace(/\balways\(\)/g, 'true');
  assert.match(source.replace(/"[^"]*"|'[^']*'/g, ''), /^(?:true|false|[!=&|() ])*$/, `unknown expression: ${expression}`);
  return Function(`return (${source});`)();
}
const outcome = done => ({outputs: done.outputs, outcome: !done.ran ? 'skipped' : done.code ? 'failure' : 'success'});
// export, cleanup, check and upload in a row, as one members job runs them after the layer serve step
function display(runner, made, {vars = ON, steps = BUILT, success = true, ...fake} = {}) {
  const all = {...steps}, results = {};
  for (const [key, name, extra] of [['display_export', EXPORT, {exportFrom: made ? runner.exported(made) : '', exportCode: fake.exportCode ?? ''}],
    ['cleanup', CLEANUP, {}], ['display_check', CHECK, {}], ['display_upload', UPLOAD, {fail: fake.fail ?? '', spoil: fake.spoil ?? ''}]]) {
    results[key] = runner.step('members', name, {vars, steps: all, success, ...extra});
    all[key] = outcome(results[key]);
  }
  return results;
}
const displayOf = (runner, run = RUN) => runner.names(`runs/${run}/members/display`).map(name => name.slice(`runs/${run}/members/display/`.length)).sort();
// the samples and the layer index this run's daily step wrote
const work = runner => { const dir = join(runner.temp, 'members/work'); mkdirSync(dir, {recursive: true}); writeFileSync(join(dir, 'samples-eu-dwd_icon_d2.npy'), 'samples');
  const layer = join(runner.temp, 'members/out', RUN, 'members'); mkdirSync(layer, {recursive: true}); writeFileSync(join(layer, 'members-index.json'), '{}'); return dir; };

test('switch unset: the three steps never run, the daily step removes the samples as before, and both purges run', t => {
  for (const value of OFF_VALUES) {
    const vars = {...ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: value}, runner = new Runner(t);
    const dir = work(runner);
    const daily = runner.step('members', DAILY, {vars, steps: BUILT});
    assert.equal(daily.code, 0, daily.log); assert.equal(existsSync(dir), false, `the samples are removed in the daily step (switch ${value})`);
    const done = display(runner, build(), {vars});
    for (const key of ['display_export', 'display_check', 'display_upload']) assert.equal(done[key].ran, false, `${key} ran with ${JSON.stringify(value)}`);
    assert.equal(done.cleanup.ran, true);
    for (const job of ['members', 'serve']) assert.equal(purge(runner, job, {vars}).ran, true, `${job} purge with ${JSON.stringify(value)}`);
    // forced, each display step stops at its first line
    for (const name of [EXPORT, CHECK, UPLOAD]) { const forced = runner.step('members', name, {vars, steps: BUILT, force: true}); assert.equal(forced.code, 1); assert.deepEqual(forced.calls, []); }
  }
  const runner = new Runner(t);
  // switch on: no purge in serve; the members job's runs, and with a record that names members changes nothing
  runner.layer(); runner.publish(build({members: TWO})); const kept = runner.snapshot();
  assert.equal(purge(runner, 'serve').ran, false, 'switch on: no purge in serve');
  const on = purge(runner, 'members'); assert.equal(on.code, 0, on.log); assert.deepEqual(on.calls, []); assert.deepEqual(runner.snapshot(), kept);
  // the members job's withdrawal needs the first step's checks (main, the keys)
  assert.equal(purge(runner, 'members', {vars: {...ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: ''}, steps: {start: {outcome: 'failure'}}}).ran, false);
  // the layer's own switch off: the display steps do not run either (the existing purge takes the whole members folders)
  const layerOff = {...ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''};
  const done = display(runner, build(), {vars: layerOff});
  for (const key of ['display_export', 'display_check', 'display_upload']) assert.equal(done[key].ran, false);
  const forced = runner.step('members', EXPORT, {vars: layerOff, steps: BUILT, force: true});
  assert.equal(forced.code, 1); assert.deepEqual(forced.calls, []);
});

test('the samples stay for the export only when it will run, and leave right after it in every case', t => {
  const runner = new Runner(t);
  let dir = work(runner);
  assert.equal(runner.step('members', DAILY, {steps: BUILT}).code, 0);
  assert.equal(existsSync(dir), true, 'kept for the export');
  const done = display(runner, null, {exportCode: '1'});
  assert.equal(done.display_export.code, 0); assert.match(done.display_export.log, /::notice::the member display exporter ended with exit 1/);
  assert.equal(done.display_check.ran, false); assert.equal(existsSync(dir), false, 'removed after a failed export');
  // a failed daily step (the line that removes them is not reached): the cleanup still removes them
  dir = work(runner);
  assert.equal(runner.step('members', CLEANUP, {success: false}).ran, true); assert.equal(existsSync(dir), false);
});

test('a layer not built in this run gives no export: no layer wanted, the learned state not restored, or the daily step failed', t => {
  for (const steps of [{...BUILT, todo: {outputs: {layer: 'false', work: 'true'}}, pull: {outcome: 'skipped'}}, {...BUILT, pull: {outcome: 'failure'}},
    {...BUILT, daily: {outcome: 'failure'}}, {...BUILT, daily: {outcome: 'skipped'}}]) {
    const runner = new Runner(t), dir = work(runner);
    if (steps.daily.outcome === 'success') {
      const daily = runner.step('members', DAILY, {steps});
      assert.match(daily.calls.join('\n'), /--no-layer/); assert.equal(existsSync(dir), false, 'no layer: the samples go in the daily step');
    }
    const done = display(runner, build(), {steps});
    assert.equal(done.display_export.ran, false); assert.equal(done.display_check.ran, false); assert.equal(done.display_upload.ran, false);
    assert.doesNotMatch(done.display_export.calls.join('\n'), /fusion_members_display/);
  }
});

test('an empty record in the commit: no export (a notice, no index output); the samples still leave right after', t => {
  const runner = new Runner(t, {record: []}), dir = work(runner);
  const done = display(runner, build({members: []}));
  assert.equal(done.display_export.code, 0, done.display_export.log); assert.match(done.display_export.log, /::notice::The staging display record names no member; no member display is exported/);
  assert.deepEqual(done.display_export.calls, []); assert.equal(done.display_export.outputs.index, undefined);
  assert.equal(done.cleanup.ran, true); assert.equal(existsSync(dir), false); assert.equal(done.display_check.ran, false); assert.equal(done.display_upload.ran, false);
  // the working tree does not count: a record emptied only there still exports
  const tree = new Runner(t); work(tree); tree.record([], {commit: false});
  const exported = display(tree, build({members: TWO}));
  assert.equal(exported.display_export.calls.length, 1); assert.equal(exported.display_export.outputs.index, 'true');
});

test('with the layer built and both switches on, the exporter gets the run, the samples, the record and a sibling folder', t => {
  const runner = new Runner(t); work(runner);
  const made = build({members: TWO}), done = display(runner, made);
  assert.equal(done.display_export.code, 0, done.display_export.log);
  assert.deepEqual(done.display_export.calls, [`atmos data/fusion_members_display.py export --run ${RUN} --work ${runner.temp}/members/work --record ops/fusion/members-display-staging.v1.json --out ${runner.temp}/members/display --layer-index ${runner.temp}/members/out/${RUN}/members/members-index.json --slot-started ${STARTED} --budget-min 6`]);
  assert.equal(done.display_export.outputs.index, 'true');
  assert.equal(done.display_check.code, 0, done.display_check.log); assert.equal(done.display_upload.code, 0, done.display_upload.log);
  assert.deepEqual(displayOf(runner), Object.keys(made.files).sort());
  for (const [name, bytes] of Object.entries(made.files)) assert.equal(sha(readFileSync(runner.path(`runs/${RUN}/members/display/${name}`))), sha(bytes));
  assert.deepEqual(readdirSync(join(runner.temp, 'members/out', RUN, 'members')), ['members-index.json'], 'nothing is written under members/out');
  // an exporter that refuses (exit 2), crashes (exit 1), writes no index, or has no layer index or start to go by: a
  // notice, nothing checked, nothing uploaded, the step does not fail
  const cases = {
    "refused (exit 2)": {exportCode: "2"}, "crashed (exit 1)": {exportCode: "1"}, "no index written": {empty: true},
    "no layer index": {prepare: other => rmSync(join(other.temp, "members/out"), {recursive: true})}, "no recorded start": {steps: {...BUILT, start: {outputs: {started: ""}}}}};
  for (const [name, {exportCode = "", empty = false, prepare, steps = BUILT}] of Object.entries(cases)) {
    const other = new Runner(t); work(other); other.publish(build({members: TWO, salt: "published"}));
    const before = other.snapshot(), from = other.exported(empty ? {files: {}} : build({members: TWO})); prepare?.(other);
    const failed = other.step("members", EXPORT, {steps, exportFrom: from, exportCode});
    assert.equal(failed.code, 0, name); assert.match(failed.log, /::notice::.*no member display for this run/, name); assert.equal(failed.outputs.index, undefined, name);
    assert.deepEqual(other.snapshot(), before, name);
  }
});

// The check: each refusal stops before an approved list exists, so the upload does not run.
test('the check refuses each of: a foreign member id in the index, in a file name, wrong bytes, wrong hash, an unnamed file, another run, a name outside the patterns', t => {
  const cases = {
    'foreign id in the index': [made => { Object.assign(made, build({members: [...TWO, {id: 'knmi_harmonie_arome_europe', region: 'eu', frames: 1}]})); }, /the index names member\(s\) the record does not: knmi_harmonie_arome_europe/],
    'an absent region outside the pattern': [made => { made.index.absent = [{id: 'dwd_icon_d2', region: 'EU;x', why: 'time'}]; }, /an entry of the index does not have the format/],
    'an absent reason outside the set': [made => { made.index.absent = [{id: 'dwd_icon_d2', region: 'eu', why: 'gone'}]; }, /an entry of the index does not have the format/],
    'foreign id in absent': [made => { made.index.absent = [{id: 'knmi_harmonie_arome_europe', region: 'eu', why: 'time'}]; }, /the index names member\(s\) the record does not: knmi_harmonie_arome_europe/],
    'foreign id in a file name': [made => { made.files[`mask-eu-knmi_harmonie_arome_europe-${made.build}.png`] = Buffer.from('x'); }, /a file of member knmi_harmonie_arome_europe, which the record does not name/],
    'wrong bytes': [made => { const key = made.index.members[0].series.key; made.files[key] = Buffer.concat([made.files[key], Buffer.from('x')]); }, /series-.* does not have the bytes the index or its manifest states/],
    'wrong hash': [made => { const key = made.index.members[0].map.mask.key; const bytes = Buffer.from(made.files[key]); bytes[0] ^= 1; made.files[key] = bytes; }, /mask-.* does not have the SHA-256 the index or its manifest states/],
    'wrong frame hash': [made => { const key = Object.keys(made.files).find(name => name.startsWith('frame-')); const bytes = Buffer.from(made.files[key]); bytes[0] ^= 1; made.files[key] = bytes; }, /frame-.* does not have the SHA-256/],
    'unnamed extra file': [made => { made.files[`frame-eu-dwd_icon_d2-${made.build}-007.png`] = Buffer.from('x'); }, /holds a file that neither the index nor a manifest names/],
    'a missing file': [made => { delete made.files[Object.keys(made.files).find(name => name.startsWith('frame-'))]; }, /frame-.*, which the index or a manifest names, is not there/],
    'runId mismatch': [made => { made.index.runId = YESTERDAY; }, /the index does not name run 2026121400/],
    'name outside the patterns': [made => { made.files['notes.txt'] = Buffer.from('x'); }, /a file name outside the format's three kinds/],
    'upper-case hex': [made => { made.files[`series-eu-dwd_icon_d2-${"A".repeat(32)}.bin`] = Buffer.from('x'); }, /a file name outside the format's three kinds/],
    'index key of another build': [made => { made.index.members[0].series.key = made.index.members[0].series.key.replace(made.build, 'a'.repeat(32)); }, /does not have the format's names/],
    'a folder in the display folder': [made => { made.files['sub/series-eu-dwd_icon_d2-' + made.build + '.bin'] = Buffer.from('x'); }, /holds something that is not a plain file/],
  };
  for (const [name, [spoil, why]] of Object.entries(cases)) {
    const runner = new Runner(t), made = build({members: TWO});
    spoil(made); made.files['display-index.json'] = Buffer.from(JSON.stringify(made.index));
    const dir = runner.local({files: {}});
    for (const [file, bytes] of Object.entries(made.files)) { mkdirSync(dirname(join(dir, file)), {recursive: true}); writeFileSync(join(dir, file), bytes); }
    const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
    assert.equal(check.code, 1, `${name}: ${check.log}`); assert.match(check.log, why, name);
    assert.equal(existsSync(join(runner.temp, 'members/display-approved/approved.txt')), false, `${name}: no approved list`);
    assert.equal(runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}}).ran, false, `${name}: no upload`);
  }
  // and the record itself: from the commit, not from the working tree
  const runner = new Runner(t, {record: ['dwd_icon_d2']}), made = build({members: TWO}); runner.local(made);
  runner.record(['dwd_icon_d2', 'ncep_rrfs_conus'], {commit: false});
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  assert.equal(check.code, 1); assert.match(check.log, /the record does not: ncep_rrfs_conus/);
});

test('upload order a to g on a fake store: the published index is never absent, old files go only after a good read-back', t => {
  const runner = new Runner(t); runner.layer();
  const older = build({members: TWO, salt: 'older'}), published = build({members: TWO, salt: 'published'}), made = build({members: TWO});
  runner.publish(older); runner.publish(published);                 // the build before: its files are still there
  runner.local(made);
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  assert.equal(check.code, 0, check.log);
  const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
  assert.equal(done.code, 0, done.log);
  const where = pattern => { const i = done.lines.findIndex(line => pattern.test(line)); assert.ok(i >= 0, String(pattern)); return i; };
  const lastWhere = pattern => done.lines.findLastIndex(line => pattern.test(line));
  const a = where(/^cat runs\/\d+\/members\/display\/display-index\.json$/), aManifests = lastWhere(/^cat runs\/\d+\/members\/display\/manifest-/);
  const d = where(/^copyto .*\/members\/display\/(?!display-index)/), dLast = lastWhere(/^copyto .*\/members\/display\/(?!display-index)/);
  const e = where(/^copyto .*display-approved\/display-index\.json /), f = lastWhere(/^cat runs\/\d+\/members\/display\/display-index\.json$/);
  const g = where(/^deletefile /);
  assert.ok(a < aManifests && aManifests < d && d <= dLast && dLast < e && e < f && f < g, `order a to g: ${[a, aManifests, d, dLast, e, f, g]}`);
  // the published index at every moment: the previous build until the one write, then the new one; never none
  const states = done.lines.filter(line => line.startsWith('state ')).map(line => line.slice(6));
  const switchAt = states.indexOf(made.build);
  assert.ok(switchAt > 0); assert.deepEqual(states, [...states.slice(0, switchAt).fill(published.build), ...states.slice(switchAt).fill(made.build)]);
  // (d) uploads only approved names; (g) removes exactly the files of the build before, never one of the replaced build
  assert.deepEqual(done.writes.filter(line => line.startsWith('copyto')).map(line => line.split('/').pop()).sort(), Object.keys(made.files).sort());
  assert.deepEqual(done.writes.filter(line => line.startsWith('deletefile')).map(line => line.split('/').pop()).sort(), Object.keys(older.files).filter(name => name !== 'display-index.json').sort());
  assert.deepEqual(displayOf(runner), [...new Set([...Object.keys(made.files), ...Object.keys(published.files)])].sort());
  for (const name of ['layer-eu.bin', 'layer-na.bin', 'members-index.json', 'live-members-index.json']) assert.ok(existsSync(runner.path(`runs/${RUN}/members/${name}`)));
  assert.match(done.log, new RegExp(`::notice::Staging now has the member display of run 2026121400 \\(2 shown, \\d+ files; ${Object.keys(older.files).length - 1} older files removed\\)`));
});

test('a read-back that differs or fails removes the index (fail closed) and keeps every older file', t => {
  for (const fake of [{spoil: '/members/display/display-index.json'}, {readback: '1'}]) {
    const runner = new Runner(t), published = build({members: TWO, salt: 'published'}), made = build({members: TWO});
    runner.publish(published); runner.local(made);
    const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
    const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}, ...fake});
    assert.equal(done.code, 1, done.log); assert.match(done.log, /does not read back as build [0-9a-f]{32}; it is removed/);
    assert.equal(existsSync(runner.path(`runs/${RUN}/members/display/display-index.json`)), false, 'no index');
    for (const name of Object.keys(published.files).filter(name => name !== 'display-index.json')) assert.ok(existsSync(runner.path(`runs/${RUN}/members/display/${name}`)), `kept: ${name}`);
    assert.deepEqual(done.writes.filter(line => line.startsWith('deletefile')).map(line => line.split('/').pop()), ['display-index.json'], 'only the index is removed');
  }
});

test('b0: a published index of the same build id: nothing uploaded, nothing removed', t => {
  const runner = new Runner(t), made = build({members: TWO}); runner.layer();
  runner.publish(build({members: TWO, salt: 'older'})); runner.publish(made);          // an older build's files too: still nothing removed
  runner.local(made);
  const before = runner.snapshot();
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
  assert.equal(done.code, 0, done.log); assert.match(done.log, /Staging already has exactly this member display of run 2026121400/);
  assert.deepEqual(done.writes, [], 'zero writes and zero deletes'); assert.deepEqual(runner.snapshot(), before);
  assert.deepEqual(done.calls, [`cat runs/${RUN}/members/display/display-index.json`], 'one read only');
});

test('age: a run more than 48 h past its 00 UTC is not uploaded and nothing changes; 48 h exactly still is', t => {
  for (const [hours, uploads] of [[48, true], [48 + 1 / 3600, false], [70, false]]) {
    const runner = new Runner(t), made = build({members: TWO}); runner.publish(build({members: TWO, salt: 'published'})); runner.local(made);
    const before = runner.snapshot();
    const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
    const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}, now: String(Date.UTC(2026, 11, 14) / 1000 + Math.round(hours * 3600))});
    assert.equal(done.code, 0, done.log);
    if (uploads) { assert.notDeepEqual(runner.snapshot(), before, String(hours)); continue; }
    assert.match(done.log, /Run 2026121400 is more than 48 h old/); assert.deepEqual(done.writes, [], String(hours)); assert.deepEqual(runner.snapshot(), before);
  }
});

test('may-publish: a new build that lacks a (member, region) the published one shows changes nothing', t => {
  const runner = new Runner(t), published = build({members: TWO, salt: 'published'}), made = build({members: [TWO[0]], absent: [{id: 'ncep_rrfs_conus', region: 'na', why: 'time'}]});
  runner.layer(); runner.publish(published); runner.local(made);
  const before = runner.snapshot();
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  assert.equal(check.code, 0, check.log);
  const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
  assert.equal(done.code, 0, done.log); assert.deepEqual(done.writes, []); assert.deepEqual(runner.snapshot(), before);
  assert.match(done.log, /does not show na\/ncep_rrfs_conus, which the published one shows; the published one stays \(nothing changed\)/);
  // the same pairs or more may replace it, and a run with no published display may always publish
  const fuller = new Runner(t); fuller.publish(build({members: [TWO[0]], salt: 'published'})); fuller.local(build({members: TWO}));
  const fullerCheck = fuller.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  assert.equal(fuller.step('members', UPLOAD, {steps: {display_check: outcome(fullerCheck)}}).code, 0);
  // a published index whose read fails is not taken for none: nothing changes
  const unread = new Runner(t); unread.publish(published); unread.local(made);
  const unreadBefore = unread.snapshot(), unreadCheck = unread.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  const failed = unread.step('members', UPLOAD, {steps: {display_check: outcome(unreadCheck)}, fail: '^--s3-no-check-bucket cat \\S+display-index\\.json$'});
  assert.equal(failed.code, 1); assert.deepEqual(failed.writes, []); assert.deepEqual(unread.snapshot(), unreadBefore);
});

test('needs-build is a notice only: a run with a display index never asks for the learned state or a layer build', t => {
  const runner = new Runner(t), made = build({members: [TWO[0]], absent: [{id: 'ncep_rrfs_conus', region: 'na', why: 'no-samples'}]});
  runner.local(made);
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
  assert.equal(done.code, 0, done.log); assert.match(done.log, /::notice::needs-build \(member display of run 2026121400\): na\/ncep_rrfs_conus \(no-samples\) could come at a later slot/);
  assert.deepEqual(done.outputs, {}, 'no output another step could read');
  for (const step of jobs.members.steps.filter(entry => ['pull', 'pullm'].includes(entry.id))) assert.doesNotMatch(JSON.stringify(step), /DISPLAY|display/, step.id);
  const daily = jobs.members.steps.find(entry => entry.id === 'daily');
  assert.equal(daily.env.LAYER, "${{ steps.todo.outputs.layer == 'true' && steps.pull.outcome == 'success' }}", 'the layer is built as before');
  assert.match(daily.run, /if \[ "\$LAYER" != true \]; then args\+=\(--no-layer\)/);
});

// The day's layer is already on staging when the display switch is set: the next members run builds the layer again
// once, so the display follows the same day. "served" reads the display index with the staging key; "todo" decides.
const SERVED = "Does staging already have this run's layer (only with the publish switch on)";
const TODO = 'What is left to do for this run (members prefix, counted)';
const ISSUED = {issued: {outcome: 'success', outputs: {exists: 'true'}}};
const published = runner => runner.put(`runs/${RUN}/members/members-index.json`, JSON.stringify({kind: 'weatherx-fusion-members-index', runId: RUN, buildId: 'a'.repeat(32)}));
const decide = (runner, {vars = ON, ...fake} = {}) => {
  const served = runner.step('members', SERVED, {vars, steps: ISSUED, ...fake});
  const todo = runner.step('members', TODO, {vars, steps: {...ISSUED, served: outcome(served)}});
  assert.equal(served.code, 0, served.log); assert.equal(todo.code, 0, todo.log);
  return {served, todo};
};

test('switch on, layer on staging, no display index: the layer is built again and the display is exported and uploaded', t => {
  for (const missing of [0, 3]) {
    const runner = new Runner(t, {missing}); published(runner);
    const {served, todo} = decide(runner);
    assert.deepEqual(served.outputs, {publish: 'true', has: 'true', display: 'missing'});
    assert.deepEqual(served.calls, [`cat runs/${RUN}/members/members-index.json`, `cat runs/${RUN}/members/display/display-index.json`]);
    assert.deepEqual(served.writes, []);
    assert.equal(todo.outputs.layer, 'true', todo.log);
    assert.match(todo.log, /::notice::Run 2026121400 has its members layer on staging but no member display yet; the layer is built again/);
    // the rest of the job as it runs with that layer: the export runs, and the display goes up
    work(runner); const made = build({members: TWO});
    const done = display(runner, made, {steps: {...BUILT, todo: outcome(todo)}});
    assert.equal(done.display_export.outputs.index, 'true', done.display_export.log);
    assert.equal(done.display_upload.code, 0, done.display_upload.log);
    assert.deepEqual(displayOf(runner), Object.keys(made.files).sort());
    // the next slot finds the display index: nothing is built again
    const next = decide(runner);
    assert.equal(next.served.outputs.display, 'present'); assert.equal(next.todo.outputs.layer, 'false', next.todo.log);
  }
});

test('a display index on staging: the layer is not built again (once per run, not every slot)', t => {
  const runner = new Runner(t); published(runner); runner.publish(build({members: TWO}));
  const {served, todo} = decide(runner);
  assert.equal(served.outputs.display, 'present');
  assert.equal(todo.outputs.layer, 'false', todo.log); assert.doesNotMatch(todo.log, /built again/);
  // an index that shows no member counts as one too
  const none = new Runner(t); published(none); none.publish(build({members: []}));
  assert.equal(decide(none).todo.outputs.layer, 'false');
});

test('the display switch unset: the two steps read and decide exactly as before', t => {
  for (const value of OFF_VALUES) {
    const vars = {...ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: value}, runner = new Runner(t); published(runner);
    const {served, todo} = decide(runner, {vars});
    assert.deepEqual(served.outputs, {publish: 'true', has: 'true'}, `switch ${JSON.stringify(value)}`);
    assert.deepEqual(served.calls, [`cat runs/${RUN}/members/members-index.json`]);
    assert.equal(todo.outputs.layer, 'false'); assert.doesNotMatch(todo.log, /display/);
    // even an output that said missing builds nothing without the switch
    const forced = runner.step('members', TODO, {vars, steps: {...ISSUED, served: {outcome: 'success', outputs: {publish: 'true', has: 'true', display: 'missing'}}}});
    assert.equal(forced.outputs.layer, 'false', forced.log);
  }
  // the layer's own switch off: no display read, no rebuild (and the layer is not published at all)
  const runner = new Runner(t); published(runner);
  const {served, todo} = decide(runner, {vars: {...ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}});
  assert.deepEqual(served.outputs, {publish: 'false', has: 'false'}); assert.deepEqual(served.calls, []);
  assert.doesNotMatch(todo.log, /display/);
});

test('no rebuild for the display when the display index cannot be read, the layer index cannot be read, or the record names no member', t => {
  // a read that fails, or a call killed at its 60 s: a warning, and a later slot asks again
  for (const fake of [{fail: 'members/display/display-index\\.json$'}, {hang: 'members/display/display-index\\.json$'}]) {
    const runner = new Runner(t); published(runner);
    const {served, todo} = decide(runner, fake);
    assert.equal(served.outputs.display, 'unknown');
    assert.match(served.log, /::warning::the member display index of run 2026121400 could not be read \(rclone exit (?:1|124)\); the layer is not built again for the display at this slot/);
    assert.equal(todo.outputs.layer, 'false', todo.log);
  }
  // the layer index unreadable: nothing is built at this slot, the display index is not read
  const unread = new Runner(t); published(unread);
  const {served} = decide(unread, {fail: 'members/members-index\\.json$'});
  assert.equal(served.outputs.has, 'true'); assert.equal(served.outputs.display, undefined);
  assert.deepEqual(served.calls, [`cat runs/${RUN}/members/members-index.json`]);
  // a record that names no member (or is not a staging record): no read, no rebuild
  for (const record of [[], null]) {
    const runner = new Runner(t, {record: record ?? []}); published(runner);
    if (record === null) writeFileSync(join(runner.temp, 'ops/fusion/members-display-staging.v1.json'), '{"schemaVersion": 1, "target": "live", "members": ["dwd_icon_d2"]}');
    const decided = decide(runner);
    assert.equal(decided.served.outputs.display, undefined); assert.equal(decided.todo.outputs.layer, 'false');
  }
});

test('an empty record withdraws the member display of every run (one purge, the switch-off one); the upload writes nothing', t => {
  for (const missing of [0, 3]) {
    const runner = new Runner(t, {record: [], missing}); runner.layer(); runner.layer(YESTERDAY);
    runner.publish(build({members: TWO, salt: 'published'})); runner.publish(build({run: YESTERDAY, members: TWO}), YESTERDAY);
    const decoys = ['layer-eu.bin', 'members-index.json', 'live-members-index.json', 'tile-1-1.bin.gz', 'index.json', 'series-eu-x.bin.part', 'sub/series-eu-dwd_icon_d2-' + 'a'.repeat(32) + '.bin'];
    for (const run of [RUN, YESTERDAY]) for (const name of decoys) runner.put(`runs/${run}/members/display/${name}`, 'decoy');
    const before = runner.snapshot();
    const done = purge(runner, 'members');
    assert.equal(done.code, 0, done.log); assert.match(done.log, /::notice::The staging display record names no member: the member display of every run is withdrawn/);
    const gone = Object.keys(before).filter(name => !existsSync(runner.path(name)));
    for (const name of gone) assert.match(name, /^runs\/\d{10}\/members\/display\/(?:display-index\.json|series-[^/]*\.bin|manifest-[^/]*\.json|mask-[^/]*\.png|frame-[^/]*\.png)$/, name);
    for (const run of [RUN, YESTERDAY]) {
      assert.deepEqual(displayOf(runner, run), [...decoys].sort(), `every display file of ${run} went, the decoys stay`);
      assert.match(done.log, new RegExp(`withdrawn: member display of run ${run}`));
      for (const name of ['layer-eu.bin', 'layer-na.bin', 'members-index.json', 'live-members-index.json']) assert.ok(existsSync(runner.path(`runs/${run}/members/${name}`)));
      assert.ok(existsSync(runner.path(`runs/${run}/tile-1-1.bin.gz`)));
    }
    assert.ok(existsSync(runner.path('index.json'))); assert.ok(existsSync(runner.path('live-index.json')));
    // the upload, later in the same job, writes nothing for an empty record
    runner.local(build({members: []}));
    const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
    assert.equal(check.code, 0, check.log);
    const after = runner.snapshot(), upload = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
    assert.equal(upload.code, 0, upload.log); assert.match(upload.log, /The record names no member: nothing uploaded/);
    assert.deepEqual(upload.writes, []); assert.deepEqual(runner.snapshot(), after);
  }
  // a record that cannot be read: a warning, nothing removed
  const unread = new Runner(t); unread.publish(build({members: TWO})); writeFileSync(join(unread.temp, 'ops/fusion/members-display-staging.v1.json'), '{');
  const kept = unread.snapshot(), warned = purge(unread, 'members');
  assert.equal(warned.code, 0); assert.match(warned.log, /::warning::the staging display record could not be read/); assert.deepEqual(warned.calls, []); assert.deepEqual(unread.snapshot(), kept);
});

test('a build that shows no member goes through the same stops: over a published display with members it changes nothing', t => {
  const runner = new Runner(t, {record: ['dwd_icon_d2', 'ncep_rrfs_conus']}); runner.layer(); runner.layer(YESTERDAY);
  runner.publish(build({members: TWO, salt: 'published'})); runner.publish(build({run: YESTERDAY, members: TWO}), YESTERDAY);
  runner.local(build({members: [], absent: [{id: 'dwd_icon_d2', region: 'eu', why: 'time'}, {id: 'ncep_rrfs_conus', region: 'na', why: 'no-samples'}]}));
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  assert.equal(check.code, 0, check.log); assert.equal(readFileSync(join(runner.temp, 'members/display-approved/approved.txt'), 'utf8'), '');
  const before = runner.snapshot(), done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
  assert.equal(done.code, 0, done.log); assert.match(done.log, /does not show eu\/dwd_icon_d2 na\/ncep_rrfs_conus, which the published one shows/);
  assert.deepEqual(done.writes, [], 'zero writes, zero deletes'); assert.deepEqual(runner.snapshot(), before);
  // the withdrawal leaves it alone too: the record names members
  const quiet = purge(runner, 'members'); assert.deepEqual(quiet.calls, []); assert.deepEqual(runner.snapshot(), before);
  // nothing published: such an index may be written (atmos docs: a run with no published index may always publish); no file
  const empty = new Runner(t); const made = build({members: [], absent: [{id: 'dwd_icon_d2', region: 'eu', why: 'time'}]}); empty.local(made);
  const emptyCheck = empty.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  const written = empty.step('members', UPLOAD, {steps: {display_check: outcome(emptyCheck)}});
  assert.equal(written.code, 0, written.log); assert.deepEqual(displayOf(empty), ['display-index.json']);
  assert.deepEqual(written.writes.filter(line => !line.startsWith('copyto')), []);
});

test('the upload checks each approved name again against the patterns, the build and the record', t => {
  const spoils = {
    'a foreign member': (made, list) => { const name = `mask-eu-knmi_harmonie_arome_europe-${made.build}.png`; writeFileSync(join(list, '../display/', name), 'x'); return name; },
    'another build': () => `mask-eu-dwd_icon_d2-${'a'.repeat(32)}.png`,
    'outside the patterns': () => 'notes.txt',
    'a path': made => `../mask-eu-dwd_icon_d2-${made.build}.png`,
  };
  for (const [name, spoil] of Object.entries(spoils)) {
    const runner = new Runner(t), made = build({members: TWO}); runner.local(made);
    const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
    const list = join(runner.temp, 'members/display-approved/approved.txt');
    writeFileSync(list, readFileSync(list, 'utf8') + spoil(made, dirname(list)) + '\n');
    const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
    assert.equal(done.code, 1, name); assert.deepEqual(done.writes, [], `${name}: nothing written`);
  }
  // the record changed between the check and the upload
  const runner = new Runner(t), made = build({members: TWO}); runner.local(made);
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  runner.record(['dwd_icon_d2'], {commit: false});
  const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}});
  assert.equal(done.code, 1); assert.match(done.log, /is not the one the check read; nothing uploaded/); assert.deepEqual(done.writes, []);
});

test('a failed upload of a file changes nothing published', t => {
  const runner = new Runner(t), published = build({members: TWO, salt: 'published'}), made = build({members: TWO});
  runner.publish(published); runner.local(made);
  const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
  const done = runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}, fail: '^--s3-no-check-bucket copyto \\S+/frame-'});
  assert.equal(done.code, 1); assert.match(done.log, /could not be uploaded; the published display stays as it is/);
  assert.equal(JSON.parse(readFileSync(runner.path(`runs/${RUN}/members/display/display-index.json`), 'utf8')).buildId, published.build);
  assert.equal(done.writes.filter(line => /^(?:deletefile|delete) /.test(line)).length, 0);
});

test('the purge filters cannot match the layer, its indexes, tiles or the tables index; only display files go, in both jobs', t => {
  for (const job of ['members', 'serve']) for (const missing of [0, 3]) {
    const runner = new Runner(t, {missing}); runner.layer(); runner.layer(YESTERDAY);
    runner.publish(build({members: TWO})); runner.publish(build({run: YESTERDAY, members: TWO}), YESTERDAY);
    // a fake listing with every other kind of object, also inside display/ and below it
    const keep = ['layer-eu.bin', 'members-index.json', 'live-members-index.json', 'tile-1-1.bin.gz', 'index.json', 'live-index.json', 'series-eu-x.bin.part', 'sub/series-eu-dwd_icon_d2-' + 'a'.repeat(32) + '.bin'];
    for (const name of keep) runner.put(`runs/${RUN}/members/display/${name}`, 'decoy');
    runner.put(`runs/${OLDEST}/tile-1-1.bin.gz`, 'tile of a run without members');
    const before = runner.snapshot(), vars = {...ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: ''};
    const done = purge(runner, job, {vars});
    assert.equal(done.code, 0, done.log);
    const gone = Object.keys(before).filter(name => !existsSync(runner.path(name)));
    assert.ok(gone.length > 0);
    for (const name of gone) assert.match(name, /^runs\/\d{10}\/members\/display\/(?:display-index\.json|series-[^/]*\.bin|manifest-[^/]*\.json|mask-[^/]*\.png|frame-[^/]*\.png)$/, name);
    assert.deepEqual(displayOf(runner).sort(), keep.sort());
    assert.deepEqual(displayOf(runner, YESTERDAY), []);
    for (const name of ['layer-eu.bin', 'layer-na.bin', 'members-index.json', 'live-members-index.json']) assert.ok(existsSync(runner.path(`runs/${RUN}/members/${name}`)));
    assert.ok(existsSync(runner.path('index.json'))); assert.ok(existsSync(runner.path(`runs/${RUN}/tile-1-1.bin.gz`)));
    // the index of each run goes before its files
    const removals = done.writes.filter(line => line.startsWith('delete ') || /^deletefile .*\/display\/display-index\.json$/.test(line));
    assert.deepEqual(removals.map(line => line.startsWith('deletefile ')), [true, false, true, false]);
    assert.match(done.log, /withdrawn: member display of run 2026121400/);
    // the next run changes nothing more
    const after = runner.snapshot(); assert.equal(purge(runner, job, {vars}).code, 0); assert.deepEqual(runner.snapshot(), after);
    // a removal that fails is a warning, never a failure of the job
    const failing = new Runner(t); failing.publish(build({members: TWO}));
    const warned = purge(failing, job, {vars, fail: '^--s3-no-check-bucket delete '});
    assert.equal(warned.code, 0); assert.match(warned.log, /::warning::the member display of run 2026121400 was not withdrawn whole/);
  }
});

// the job's status after a step, as GitHub keeps it: a failed step marks the job failed unless it continues on error
const jobSuccess = (job, name, result) => !result.ran || result.code === 0 || jobs[job].steps.find(entry => entry.name === name)['continue-on-error'] === true;
test('a failing members-job withdrawal never costs the ingest: a warning when the store fails, and the steps after it run', t => {
  const vars = {...ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: ''}, ISSUED = "Go on only when this run's shadow issue is stored (counted by the store module)";
  for (const job of ['members', 'serve']) {
    // the run listing fails (an error, or the 60 s bound): a warning, nothing removed
    for (const fake of [{fail: '^--s3-no-check-bucket lsf --dirs-only '}, {hang: 'lsf --dirs-only'}]) {
      const runner = new Runner(t); runner.publish(build({members: TWO})); const before = runner.snapshot();
      const done = purge(runner, job, {vars, ...fake});
      assert.equal(done.code, 0, done.log); assert.match(done.log, /::warning::the runs on staging could not be listed \(rclone exit (?:1|124)\)/);
      assert.deepEqual(runner.snapshot(), before);
    }
    // a removal that ends at its bound: a warning
    const slow = new Runner(t); slow.publish(build({members: TWO}));
    const late = purge(slow, job, {vars, hang: ' delete '}); assert.equal(late.code, 0); assert.match(late.log, /was not withdrawn whole \(rclone exit 124\)/);
  }
  // a hard failure of the step (here: a staging place it refuses): the job stays successful, the shadow issue step still runs
  const runner = new Runner(t);
  const failed = purge(runner, 'members', {vars, env: {SERVED_RUNS: 'weatherx:elsewhere/runs'}});
  assert.notEqual(failed.code, 0);
  const success = jobSuccess('members', PURGE_OF.members, failed);
  assert.equal(success, true, 'continue-on-error');
  assert.equal(runner.step('members', ISSUED, {steps: {code: {outputs: {present: 'true'}}}, success, force: false}).ran, true);
});

test('the display steps never fail the job or stop the !cancelled() steps after them', t => {
  for (const step of jobs.members.steps.filter(entry => ['display_export', 'display_check', 'display_upload'].includes(entry.id))) {
    assert.equal(step['continue-on-error'], true, step.id);
  }
  const runner = new Runner(t);
  // every way a display step can fail: the job's status stays success, so the live step and the withdrawal still run
  for (const fake of [{exportCode: '1'}, {exportCode: '2'}, {fail: 'copyto'}, {spoil: 'display-index.json'}]) {
    work(runner); const made = build({members: TWO}), done = display(runner, made, fake);
    assert.ok(Object.values(done).some(result => result.code !== 0) || !done.display_upload.ran, JSON.stringify(fake));
    // continue-on-error: success() stays true for the steps after them
    const steps = {...BUILT, display_export: outcome(done.display_export), display_check: outcome(done.display_check), display_upload: outcome(done.display_upload)};
    const vars = {...ON, FUSION_LEARNED_LIVE_SERVE: ''};
    assert.equal(runner.step('members', LIVE, {steps, success: true}).ran, true);
    assert.equal(runner.step('members', WITHDRAW, {vars, steps, success: true}).ran, true);
  }
  // the caps: 138 minutes of capped steps inside the job's 140 (2 minutes of margin; the last 7 are the regional watch's,
  // 10 the live display's three steps: record 1, copy 5, withdrawal 4)
  assert.equal(jobs.members['timeout-minutes'], 140);
  assert.equal(jobs.members.steps.reduce((sum, step) => sum + (step['timeout-minutes'] ?? 0), 0), 138);
  assert.deepEqual(jobs.members.steps.filter(step => String(step.name).includes('live display')).map(step => step['timeout-minutes']), [1, 5, 4]);
});

// The member display on the live site (the atmos live Worker's contract): FUSION_MEMBERS_DISPLAY_LIVE_SERVE on top of the
// live members switches. No display file is copied; the live copy is runs/<run>/members/display/live-display-index.json, a
// byte copy of that run's display-index.json, only when every id it names is in the live record. The record step (no key),
// the copy (read back) and the withdrawal in both jobs; none fails the job, none writes any other name.
const LIVE_RECORD = 'Check the live display record (live display switch only; no key here)';
const LIVE_COPY = 'Live display index (live display switch only; checks, then a byte copy of the staging display index)';
const LIVE_WITHDRAW = 'Withdraw every live display index (the live display switch or a switch it needs is off)';
const LIVE_ON = {...ON, FUSION_MEMBERS_DISPLAY_LIVE_SERVE: '1'};
const liveCopyOf = (run = RUN) => `runs/${run}/members/display/live-display-index.json`;
function liveCopy(runner, {vars = LIVE_ON, ...rest} = {}) {
  const record = runner.step('members', LIVE_RECORD, {vars});
  assert.equal(record.code, 0, record.log);
  return runner.step('members', LIVE_COPY, {vars, ...rest});
}
const withoutLive = snapshot => Object.fromEntries(Object.entries(snapshot).filter(([name]) => !name.endsWith('/live-display-index.json')));
function liveSetup(t, {record = ['dwd_icon_d2', 'ncep_rrfs_conus'], live = RUN, made = build({members: TWO, absent: [{id: 'ncep_rrfs_conus', region: 'eu', why: 'empty'}]})} = {}) {
  const runner = new Runner(t);
  runner.layer(); runner.put('live-index.json', JSON.stringify({runs: {ecmwf_ifs: live}})); runner.publish(made); runner.liveRecord(record);
  return {runner, made};
}

test('live display: a byte copy of the run\'s display index when the record names every id; no display file is copied', t => {
  const {runner, made} = liveSetup(t), before = runner.snapshot();
  const done = liveCopy(runner);
  assert.equal(done.code, 0, done.log);
  assert.match(done.log, /The live site can now read the member display of run 2026121400 \(\["eu\/dwd_icon_d2","na\/ncep_rrfs_conus"\]/);
  assert.deepEqual(readFileSync(runner.path(liveCopyOf())), made.files['display-index.json'], 'byte for byte');
  assert.deepEqual(done.writes, [`copyto ${join(runner.temp, 'members/display-live/display-index.json')} ${liveCopyOf()}`], 'one write: the live copy');
  assert.deepEqual(withoutLive(runner.snapshot()), before, 'nothing else changes');
  const again = liveCopy(runner); assert.equal(again.code, 0); assert.match(again.log, /already has this live display index/); assert.deepEqual(again.writes, []);
});

test('live display: an id outside the record (members or absent) writes nothing and removes the run\'s live copy', t => {
  const {runner, made} = liveSetup(t);
  assert.equal(liveCopy(runner).code, 0);
  runner.liveRecord(['dwd_icon_d2']);  // ncep_rrfs_conus is shown and absent: outside
  const done = liveCopy(runner);
  assert.equal(done.code, 0, done.log);
  assert.equal(existsSync(runner.path(liveCopyOf())), false);
  assert.deepEqual(displayOf(runner).sort(), Object.keys(made.files).sort(), 'the staging display stays');
  // absent alone outside the record is enough to refuse
  const only = liveSetup(t, {record: ['dwd_icon_d2'], made: build({members: [TWO[0]], absent: [{id: 'ncep_rrfs_conus', region: 'na', why: 'empty'}]})});
  const refused = liveCopy(only.runner); assert.equal(refused.code, 0); assert.match(refused.log, /names a model the live display record does not \(ncep_rrfs_conus\)/);
  assert.equal(existsSync(only.runner.path(liveCopyOf())), false);
});

test('live display: not ready or not right: nothing written; the record missing or wrong fails the step and changes nothing', t => {
  { const {runner} = liveSetup(t, {live: YESTERDAY}); const done = liveCopy(runner); assert.equal(done.code, 0); assert.match(done.log, /names run 2026121300, not 2026121400/); assert.deepEqual(done.writes, []); }
  { const {runner} = liveSetup(t); const done = liveCopy(runner, {now: String(Date.UTC(2026, 11, 16, 1) / 1000)}); assert.equal(done.code, 0); assert.match(done.log, /more than 48 h old/); assert.deepEqual(done.writes, []); }
  { const {runner} = liveSetup(t); const done = liveCopy(runner, {spoil: 'live-display-index.json'}); assert.equal(done.code, 1);
    assert.match(done.log, /::warning::the live display index of run 2026121400 does not read back as written; it is removed again/); assert.equal(existsSync(runner.path(liveCopyOf())), false); }
  { const {runner} = liveSetup(t); const done = liveCopy(runner, {vars: {...LIVE_ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: '0'}}); assert.equal(done.code, 0);
    assert.match(done.log, /also needs FUSION_MEMBERS_DISPLAY_STAGING_SERVE=1/); assert.deepEqual(done.writes, []); }
  // a record of another target, or none at all: the record step fails (continue-on-error), the copy writes and removes nothing
  for (const spoil of [runner => runner.liveRecord(['dwd_icon_d2'], {target: 'staging'}), runner => { rmSync(join(runner.temp, 'ops/fusion/members-display-live.v1.json')); git(runner.temp, 'commit', '-q', '-am', 'no live record'); }]) {
    const {runner} = liveSetup(t); assert.equal(liveCopy(runner).code, 0); const before = runner.snapshot();
    spoil(runner);
    const record = runner.step('members', LIVE_RECORD, {vars: LIVE_ON}); assert.equal(record.code, 1); assert.match(record.log, /::warning::/);
    const done = runner.step('members', LIVE_COPY, {vars: LIVE_ON}); assert.equal(done.code, 1); assert.match(done.log, /no checked live display record/);
    assert.deepEqual(done.calls, []); assert.deepEqual(runner.snapshot(), before, 'the live copy stays');
  }
  for (const step of jobs.members.steps.filter(entry => [LIVE_RECORD, LIVE_COPY, LIVE_WITHDRAW].includes(entry.name))) assert.equal(step['continue-on-error'], true, step.name);
});

test('live display: a live copy that is no longer its run\'s display index goes; an empty record leaves none', t => {
  const {runner, made} = liveSetup(t);
  assert.equal(liveCopy(runner).code, 0);
  // yesterday: a live copy whose display index is another build now, and one run whose display is gone
  const older = build({run: YESTERDAY, members: TWO});
  runner.publish(older, YESTERDAY); runner.put(liveCopyOf(YESTERDAY), build({run: YESTERDAY, members: TWO, salt: 'x'}).files['display-index.json']);
  runner.put(liveCopyOf(OLDEST), made.files['display-index.json']);
  const done = liveCopy(runner);
  assert.equal(done.code, 0, done.log);
  assert.equal(existsSync(runner.path(liveCopyOf(YESTERDAY))), false); assert.equal(existsSync(runner.path(liveCopyOf(OLDEST))), false);
  assert.match(done.log, /no longer the run's display index byte for byte/);
  assert.equal(existsSync(runner.path(liveCopyOf())), true, 'this run\'s copy stays');
  runner.liveRecord([]);
  const none = liveCopy(runner); assert.equal(none.code, 0); assert.match(none.log, /names no model/);
  assert.equal(existsSync(runner.path(liveCopyOf())), false);
  assert.deepEqual(displayOf(runner).sort(), Object.keys(made.files).sort(), 'the staging display stays');
});

test('live display: any switch it needs off: the copy never runs and both jobs remove every live copy, nothing else', t => {
  const offs = [...OFF_VALUES.map(v => ['FUSION_MEMBERS_DISPLAY_LIVE_SERVE', v]), ['FUSION_MEMBERS_LAYER_LIVE_SERVE', '0'], ['FUSION_LEARNED_LIVE_SERVE', ''],
    ['FUSION_MEMBERS_LAYER_STAGING_SERVE', '0'], ['FUSION_MEMBERS_DISPLAY_STAGING_SERVE', '0']];
  for (const [name, value] of offs) {
    const vars = {...LIVE_ON, [name]: value};
    for (const job of ['members', 'serve']) {
      const runner = new Runner(t), made = build({members: TWO});
      runner.layer(); runner.publish(made); runner.publish(made, YESTERDAY);
      for (const run of [RUN, YESTERDAY]) runner.put(liveCopyOf(run), made.files['display-index.json']);
      const before = withoutLive(runner.snapshot());
      if (['FUSION_MEMBERS_DISPLAY_LIVE_SERVE', 'FUSION_MEMBERS_LAYER_LIVE_SERVE'].includes(name)) assert.equal(runner.step('members', LIVE_COPY, {vars}).ran, false);
      const done = runner.step(job, LIVE_WITHDRAW, {vars, steps: {start: {outcome: 'success'}}});
      assert.equal(done.ran, true, `${job} ${name}=${JSON.stringify(value)}`); assert.equal(done.code, 0, done.log);
      for (const run of [RUN, YESTERDAY]) assert.equal(existsSync(runner.path(liveCopyOf(run))), false);
      assert.deepEqual(runner.snapshot(), before, 'only the live copies go');
    }
  }
  const runner = new Runner(t);
  for (const job of ['members', 'serve']) assert.equal(runner.step(job, LIVE_WITHDRAW, {vars: LIVE_ON, steps: {start: {outcome: 'success'}}}).ran, false, `all six on: no withdrawal in ${job}`);
  const failing = runner.step('members', LIVE_WITHDRAW, {vars: {...LIVE_ON, FUSION_MEMBERS_DISPLAY_LIVE_SERVE: ''}, steps: {start: {outcome: 'success'}}, fail: 'lsf -R'});
  assert.equal(failing.code, 0); assert.match(failing.log, /::warning::runs\/ could not be listed/);
});

// The live copy first (atmos docs/FUSION_MEMBERS_DISPLAY.md, "Contract for the live step"): the live Worker keeps a display
// body up to 48 h while a run's live copy lists it, so deleting the file does not withdraw it. Every step that deletes
// display files removes that run's live copy first, alone, and deletes no file of the run when it cannot.
const LAYER_PURGE_OF = {serve: 'Withdraw every members layer from staging (members publish switch off)', members: 'Withdraw every members layer from staging (publish switch off)'};
const firstFor = (writes, run) => writes.findIndex(line => line.includes(`runs/${run}/`));
test('the live copy first: each withdrawal removes a run\'s live display copy before any of its display files', t => {
  const cases = [];
  for (const job of ['serve', 'members']) {
    cases.push([job, LAYER_PURGE_OF[job], {...LIVE_ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}, 'members folder']);
    cases.push([job, PURGE_OF[job], {...LIVE_ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: ''}, 'member display']);
  }
  cases.push(['members', PURGE_OF.members, LIVE_ON, 'member display', []]);   // switches on, a staging record that names no member
  for (const [job, name, vars, kept, record] of cases) {
    const runner = new Runner(t, record ? {record} : {}), made = build({members: TWO}), older = build({run: YESTERDAY, members: TWO});
    runner.layer(); runner.layer(YESTERDAY); runner.publish(made); runner.publish(older, YESTERDAY);
    runner.put(liveCopyOf(), made.files['display-index.json']); runner.put(liveCopyOf(YESTERDAY), older.files['display-index.json']);
    const done = runner.step(job, name, {vars, steps: {start: {outcome: 'success'}}});
    assert.equal(done.ran, true, `${job}: ${name}`); assert.equal(done.code, 0, done.log);
    for (const run of [RUN, YESTERDAY]) {
      const first = firstFor(done.writes, run);
      assert.equal(done.writes[first], `deletefile ${liveCopyOf(run)}`, `${job}: ${name}: the live copy of ${run} goes first, alone`);
      assert.equal(existsSync(runner.path(liveCopyOf(run))), false);
      assert.deepEqual(displayOf(runner, run).filter(file => file in made.files || file in older.files), [], `${job}: ${name}: then the display files of ${run}`);
    }
    // a live copy that cannot be removed: that run keeps every display file (and its folder), the others go; never a failure
    const stuck = new Runner(t, record ? {record} : {});
    stuck.layer(); stuck.layer(YESTERDAY); stuck.publish(made); stuck.publish(older, YESTERDAY);
    stuck.put(liveCopyOf(), made.files['display-index.json']); stuck.put(liveCopyOf(YESTERDAY), older.files['display-index.json']);
    const before = stuck.snapshot(), held = stuck.step(job, name, {vars, steps: {start: {outcome: 'success'}}, fail: `deletefile .*/${RUN}/members/display/live-display-index\\.json`});
    assert.equal(held.code, 0, held.log);
    assert.match(held.log, new RegExp(`::warning::the live display index of run ${RUN} could not be removed \\(rclone exit 1\\), so its ${kept} stays this time \\(the live copy goes first\\)`));
    for (const file of Object.keys(before).filter(file => file.startsWith(`runs/${RUN}/`))) assert.ok(existsSync(stuck.path(file)), `${job}: ${name}: ${file} stays`);
    assert.equal(held.writes.filter(line => line.includes(`runs/${RUN}/`)).length, 1, 'only the failed removal of the live copy');
    assert.equal(existsSync(stuck.path(liveCopyOf(YESTERDAY))), false); assert.deepEqual(displayOf(stuck, YESTERDAY).filter(file => file in older.files), []);
  }
});

test('the live copy first: the upload removes a live copy of a build whose files it would remove, before them; none it cannot read or remove', t => {
  const ready = () => {
    const runner = new Runner(t), first = build({members: TWO, salt: 'first'}), second = build({members: TWO, salt: 'second'}), third = build({members: TWO, salt: 'third'});
    runner.layer(); runner.publish(first); runner.publish(second);      // the published index is the second build's; the first build's files are left over
    return {runner, first, second, third};
  };
  const upload = (runner, made, options = {}) => {
    runner.local(made);
    const check = runner.step('members', CHECK, {steps: {display_export: {outcome: 'success', outputs: {index: 'true'}}}});
    assert.equal(check.code, 0, check.log);
    return runner.step('members', UPLOAD, {steps: {display_check: outcome(check)}, ...options});
  };
  const oldFiles = made => Object.keys(made.files).filter(name => name !== 'display-index.json');
  // a live copy of the first build (neither the new nor the replaced one): it goes before the first build's files
  { const {runner, first, third} = ready(); runner.put(liveCopyOf(), first.files['display-index.json']);
    const done = upload(runner, third);
    assert.equal(done.code, 0, done.log);
    const copyGone = done.writes.indexOf(`deletefile ${liveCopyOf()}`), fileGone = done.writes.findIndex(line => oldFiles(first).some(name => line.endsWith(`/${name}`)));
    assert.ok(copyGone >= 0 && fileGone > copyGone, `the live copy goes before the first build's files: ${done.writes.join(' | ')}`);
    assert.equal(existsSync(runner.path(liveCopyOf())), false); assert.match(done.log, /::notice::removed: the live display index of run 2026121400, which named a build whose files may go now/);
    for (const name of oldFiles(first)) assert.equal(existsSync(runner.path(`runs/${RUN}/members/display/${name}`)), false, name); }
  // a live copy of the replaced build: it stays, and so do that build's files (the live step rewrites it later)
  { const {runner, second, third} = ready(); runner.put(liveCopyOf(), second.files['display-index.json']);
    const done = upload(runner, third);
    assert.equal(done.code, 0, done.log); assert.ok(!done.writes.includes(`deletefile ${liveCopyOf()}`));
    assert.deepEqual(readFileSync(runner.path(liveCopyOf())), second.files['display-index.json']);
    for (const name of oldFiles(second)) assert.ok(existsSync(runner.path(`runs/${RUN}/members/display/${name}`)), name); }
  // no live copy: as before
  { const {runner, first, third} = ready(); const done = upload(runner, third);
    assert.equal(done.code, 0, done.log); for (const name of oldFiles(first)) assert.equal(existsSync(runner.path(`runs/${RUN}/members/display/${name}`)), false, name); }
  // a live copy that cannot be read, or that cannot be removed: no older file goes this time
  for (const fail of [`cat .*/${RUN}/members/display/live-display-index\\.json`, `deletefile .*/${RUN}/members/display/live-display-index\\.json`]) {
    const {runner, first, third} = ready(); runner.put(liveCopyOf(), first.files['display-index.json']);
    const done = upload(runner, third, {fail});
    assert.equal(done.code, 0, done.log);
    assert.match(done.log, /::warning::the live display index of run 2026121400 could not be read or removed \(rclone exit 1\); no older display file is removed this time/);
    for (const name of oldFiles(first)) assert.ok(existsSync(runner.path(`runs/${RUN}/members/display/${name}`)), name);
    assert.ok(existsSync(runner.path(liveCopyOf())));
  }
});

// Review 2026-12-18 A1: a display withdrawal whose removal of the run's display-index.json fails keeps every file of that
// run (the next run tries again), so the live step of the same members run cannot copy an index whose files are gone; and
// the live step itself writes no copy (and removes the run's copy) unless every file the index names is on staging.
test('A1: a display index that cannot be removed keeps the run\'s files, in both withdrawals; the live step then copies nothing gone', t => {
  const cases = [['members', LIVE_ON, []], ['serve', {...LIVE_ON, FUSION_MEMBERS_DISPLAY_STAGING_SERVE: ''}, undefined]];
  for (const [job, vars, record] of cases) {
    const runner = new Runner(t, record ? {record} : {}), made = build({members: TWO}), older = build({run: YESTERDAY, members: TWO});
    runner.layer(); runner.layer(YESTERDAY); runner.publish(made); runner.publish(older, YESTERDAY);
    runner.put('live-index.json', JSON.stringify({runs: {ecmwf_ifs: RUN}})); runner.liveRecord(['dwd_icon_d2', 'ncep_rrfs_conus']);
    runner.put(liveCopyOf(), made.files['display-index.json']);
    const w = runner.step(job, PURGE_OF[job], {vars, steps: {start: {outcome: 'success'}}, fail: `deletefile .*/${RUN}/members/display/display-index\\.json`});
    assert.equal(w.code, 0, w.log);
    assert.match(w.log, new RegExp(`::warning::the display index of run ${RUN} could not be removed \\(rclone exit 1\\), so its member display files stay this time`));
    const writes = w.writes.filter(line => line.includes(`runs/${RUN}/`));
    assert.deepEqual(writes, [`deletefile ${liveCopyOf()}`, `deletefile runs/${RUN}/members/display/display-index.json`], `${job}: the live copy, then the index; no file`);
    assert.deepEqual(displayOf(runner), Object.keys(made.files).sort(), `${job}: every display file of the run stays`);
    assert.deepEqual(displayOf(runner, YESTERDAY), [], `${job}: another run is withdrawn whole`);
    if (job !== 'members') continue;
    // the reviewer's scenario: switches on, staging record empty; in the same members run the live step may copy the
    // index again, but only because its files are all still there (the next withdrawal removes the copy first)
    const c = liveCopy(runner);
    assert.equal(c.code, 0, c.log);
    for (const name of made.index.members.flatMap(m => [m.series.key, m.map.manifest.key, m.map.mask.key])) assert.ok(existsSync(runner.path(`runs/${RUN}/members/display/${name}`)), name);
    const again = runner.step(job, PURGE_OF[job], {vars, steps: {start: {outcome: 'success'}}});
    assert.equal(again.code, 0, again.log);
    assert.deepEqual(again.writes.filter(line => line.includes(`runs/${RUN}/`)).slice(0, 2), [`deletefile ${liveCopyOf()}`, `deletefile runs/${RUN}/members/display/display-index.json`]);
    assert.deepEqual(displayOf(runner), [], 'the next withdrawal takes it all');
  }
});

test('A1 (b): an index that names a file not on staging gets no live copy, and the run\'s copy goes', t => {
  for (const gone of ['series', 'manifest', 'mask']) {
    const {runner, made} = liveSetup(t);
    assert.equal(liveCopy(runner).code, 0);
    assert.ok(existsSync(runner.path(liveCopyOf())));
    const entry = made.index.members[0], key = {series: entry.series.key, manifest: entry.map.manifest.key, mask: entry.map.mask.key}[gone];
    rmSync(runner.path(`runs/${RUN}/members/display/${key}`));
    const done = liveCopy(runner);
    assert.equal(done.code, 0, done.log);
    assert.match(done.log, new RegExp(`::warning::the display index of run ${RUN} names files that are not on staging \\(${key.replace(/[.]/g, '\\.')}\\), so no live display index is written for it and the run's earlier one is removed`));
    assert.equal(existsSync(runner.path(liveCopyOf())), false, `${gone}: the copy goes`);
    assert.deepEqual(done.writes, [`deletefile ${liveCopyOf()}`], 'only the live copy is removed');
    assert.ok(existsSync(runner.path(`runs/${RUN}/members/display/display-index.json`)), 'the staging index stays');
  }
  // the reviewer's probe: only the index is left (its files deleted): no copy is written
  { const {runner} = liveSetup(t);
    for (const name of displayOf(runner)) if (name !== 'display-index.json') rmSync(runner.path(`runs/${RUN}/members/display/${name}`));
    const done = liveCopy(runner);
    assert.equal(done.code, 0, done.log); assert.deepEqual(done.writes, []); assert.match(done.log, /names files that are not on staging .*and the run had none/);
    assert.deepEqual(displayOf(runner), ['display-index.json']); }
  // the folder cannot be listed: nothing written, the step fails (continue-on-error)
  { const {runner} = liveSetup(t);
    const done = liveCopy(runner, {fail: `lsf --files-only .*/${RUN}/members/display/$`});
    assert.equal(done.code, 1, done.log); assert.match(done.log, /::warning::the display folder of run 2026121400 could not be listed \(rclone exit 1\)/);
    assert.deepEqual(done.writes, []); }
});

// Review 2026-12-18 N1: both members layer withdrawals remove the run's display-index.json (after its live copy) before the
// purge, so a purge that stops partway (here: the frames gone, series, manifests and masks left) leaves no index, and the
// live step, run again with every switch on, cannot write a live copy that names a missing frame.
const framesOf = (runner, manifestKey) => { const manifest = JSON.parse(readFileSync(runner.path(`runs/${RUN}/members/display/${manifestKey}`), 'utf8'));
  return manifest.frames.map(({i}) => manifest.variables.temp.file.replace('{i}', String(i).padStart(3, '0'))); };
test('N1: a members layer purge that stops partway leaves no index, so no live copy can name a missing frame (both jobs)', t => {
  const named = runner => {
    if (!existsSync(runner.path(liveCopyOf()))) return [];
    const copy = JSON.parse(readFileSync(runner.path(liveCopyOf()), 'utf8'));
    return copy.members.flatMap(m => [m.series.key, m.map.manifest.key, m.map.mask.key,
      ...(existsSync(runner.path(`runs/${RUN}/members/display/${m.map.manifest.key}`)) ? framesOf(runner, m.map.manifest.key) : [])]);
  };
  for (const job of ['serve', 'members']) {
    for (const fail of ['', `deletefile .*/${RUN}/members/display/display-index\\.json`]) {
      const {runner, made} = liveSetup(t);
      assert.equal(liveCopy(runner).code, 0);
      assert.ok(existsSync(runner.path(liveCopyOf())), 'a live copy to start with');
      const w = runner.step(job, LAYER_PURGE_OF[job], {vars: {...LIVE_ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}, steps: {start: {outcome: 'success'}}, fail,
        env: {FAKE_PARTIAL: `purge .*/${RUN}/members$`}});
      assert.equal(w.code, 0, w.log);
      const writes = w.writes.filter(line => line.includes(`runs/${RUN}/`));
      if (fail) {
        // the index cannot be removed: the run's folder stays whole this time, no purge
        assert.match(w.log, new RegExp(`::warning::the display index of run ${RUN} could not be removed \\(rclone exit 1\\), so its members folder stays this time \\(the index goes before the folder\\)`));
        assert.deepEqual(writes, [`deletefile ${liveCopyOf()}`, `deletefile runs/${RUN}/members/display/display-index.json`], `${job}: the live copy, then the index; no purge`);
        assert.deepEqual(displayOf(runner), Object.keys(made.files).sort(), `${job}: every display file stays`);
      } else {
        assert.deepEqual(writes, [`deletefile ${liveCopyOf()}`, `deletefile runs/${RUN}/members/display/display-index.json`, `purge runs/${RUN}/members`], `${job}: the live copy, the index, then the purge`);
        assert.doesNotMatch(w.log, /withdrawn: members layer of run 2026121400/, 'the purge stopped partway');
        const left = displayOf(runner);
        assert.ok(left.length > 0 && !left.includes('display-index.json') && !left.some(name => name.startsWith('frame-')), `${job}: frames gone, the index gone first: ${left}`);
      }
      // the switches come back with the same build: the live step runs again
      const again = liveCopy(runner);
      assert.ok([0, 1].includes(again.code), again.log);
      for (const name of named(runner)) assert.ok(existsSync(runner.path(`runs/${RUN}/members/display/${name}`)), `${job}${fail ? ' (index kept)' : ''}: the live copy names ${name}, which is gone`);
      if (!fail) { assert.equal(existsSync(runner.path(liveCopyOf())), false, `${job}: no live copy`); assert.match(again.log, /Staging has no member display of run 2026121400/); }
    }
  }
});

// Review 2026-12-18 N2: check 3b reads the folder listing from a file (--rawfile), so a listing far over one argument's
// limit (Linux 128 KiB per argument, macOS 1 MiB in all) still gives the copy when every named file is there.
test('N2: check 3b with a listing over 1 MiB (4,500 extra names) still writes the live copy', t => {
  const {runner, made} = liveSetup(t);
  const names = Array.from({length: 4500}, (_, n) => `filler-${String(n).padStart(4, '0')}-${'x'.repeat(225)}.bin`);
  for (const name of names) writeFileSync(join(runner.path(`runs/${RUN}/members/display`), name), '');
  assert.ok(names.reduce((sum, name) => sum + name.length + 1, 0) > 1048576, 'the listing is over 1 MiB');
  const done = liveCopy(runner);
  assert.equal(done.code, 0, done.log);
  assert.match(done.log, /The live site can now read the member display of run 2026121400/);
  assert.deepEqual(readFileSync(runner.path(liveCopyOf())), made.files['display-index.json'], 'byte for byte');
  // and one named file gone among them: no copy, the run's copy goes
  rmSync(runner.path(`runs/${RUN}/members/display/${made.index.members[1].map.mask.key}`));
  const gone = liveCopy(runner);
  assert.equal(gone.code, 0, gone.log); assert.match(gone.log, /names files that are not on staging/);
  assert.equal(existsSync(runner.path(liveCopyOf())), false);
});
