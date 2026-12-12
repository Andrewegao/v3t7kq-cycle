// Extra models on the live site: the steps of .github/workflows/fusion-learned.yml that write and remove
// runs/<run>/members/live-members-index.json, run as GitHub runs them (bash -e) against a fake store. The fake rclone
// below keeps the staging bucket in a folder and answers a missing object the way the caller chooses, because an S3
// store reads it as empty with exit 0 and other stores exit 3 or 4. The words of the steps are pinned in
// scheduler/test-ui-release-contract.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {parseWorkflow} from '../tools/workflow-inventory.mjs';

const {jobs} = parseWorkflow(readFileSync(new URL('../.github/workflows/fusion-learned.yml', import.meta.url), 'utf8'), 'fusion-learned.yml').data;
const PREFIX = 'weatherx-data-staging/fusion-learned-staging/v1';
const RUN = '2026121200', YESTERDAY = '2026121100', OLD = '2026121000', OLDER = '2026120900';
const LIVE = 'Live members index (live members switch only; checks, then a byte copy of the staging members index)';
const WITHDRAW = 'Withdraw every live members index (any of the four switches it needs is off)';
const SERVE_LAYER = "Serve the members layer to staging (owner's publish switch only)";
const ON = {FUSION_LEARNED_BAKE: '1', FUSION_LEARNED_STAGING_SERVE: '1', FUSION_LEARNED_LIVE_SERVE: '1', FUSION_MEMBERS_LAYER: '1',
  FUSION_MEMBERS_LAYER_STAGING_SERVE: '1', FUSION_MEMBERS_LAYER_LIVE_SERVE: '1'};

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
if (process.env.FAKE_FAIL && new RegExp(process.env.FAKE_FAIL).test(argv.join(' '))) { console.error('fake failure'); process.exit(1); }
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
  const bytes = fs.readFileSync(target).subarray(Number(opts.offset || 0));
  if (process.env.FAKE_SHORT && new RegExp(process.env.FAKE_SHORT).test(argv.join(' '))) { fs.writeSync(1, bytes.subarray(0, bytes.length - 1)); process.exit(1); }
  fs.writeSync(1, opts.count ? bytes.subarray(0, Number(opts.count)) : bytes);
} else if (verb === 'lsf') {
  if (!fs.existsSync(target)) missing();
  const files = walk(target), dirs = [...new Set(files.filter(f => f.includes('/')).map(f => f.split('/')[0] + '/'))];
  const found = opts['dirs-only'] ? dirs : files.filter(f => (opts.R || !f.includes('/')) && admitted(f));
  for (const file of found) console.log(opts.format === 'sp' ? fs.statSync(path.join(target, file)).size + ';' + file : file);
} else if (verb === 'copyto') {
  put(target, at(names[1]));
  if (process.env.FAKE_SPOIL && names[1].endsWith(process.env.FAKE_SPOIL)) fs.appendFileSync(at(names[1]), ' ');
} else if (verb === 'deletefile') {
  if (!isFile(target)) process.exit(4);
  fs.rmSync(target);
} else if (verb === 'purge') {
  if (!fs.existsSync(target)) process.exit(3);
  fs.rmSync(target, {recursive: true});
} else if (verb === 'delete') {
  for (const file of walk(target).filter(admitted)) fs.rmSync(path.join(target, file));
} else if (verb === 'sync') {
  const to = at(names[1]), source = walk(target).filter(admitted);
  for (const file of source) put(path.join(target, file), path.join(to, file));
  for (const file of walk(to).filter(admitted)) if (!source.includes(file)) fs.rmSync(path.join(to, file));
} else { console.error('fake rclone: unknown verb ' + verb); process.exit(2); }
`;

const md = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 32);
// One layer file: 80 header bytes (magic, version, header size, region, run and, at byte 60, the build id), then a body.
function layer(body, region = 'na', run = RUN) {
  const header = Buffer.alloc(80), build = md(body);
  header.write('WXMB'); header.writeUInt16LE(1, 4); header.writeUInt16LE(80, 6); header.write(region, 8); header.write(run, 16);
  Buffer.from(build, 'hex').copy(header, 60);
  return {build, bytes: Buffer.concat([header, Buffer.from(body)])};
}
function membersIndex(run, layers) {
  const regions = Object.fromEntries(Object.entries(layers).map(([id, {build, bytes}]) =>
    [id, {key: `layer-${id}.bin`, bytes: bytes.length, buildId: build, members: ['cmc_gem_hrdps']}]));
  return {schemaVersion: 1, kind: 'weatherx-fusion-members-index', runId: run, buildId: md(run), regions};
}
const text = value => `${JSON.stringify(value, null, 1)}\n`;

class Store {
  constructor(t, {missing = 0} = {}) {
    this.root = mkdtempSync(join(tmpdir(), 'members-live-'));
    t.after(() => rmSync(this.root, {recursive: true, force: true}));
    this.temp = join(this.root, 'temp'); this.bucket = join(this.root, 'bucket'); this.bin = join(this.root, 'bin'); this.missing = missing;
    for (const dir of [this.temp, this.bucket, this.bin]) mkdirSync(dir);
    writeFileSync(join(this.bin, 'rclone'), FAKE, {mode: 0o755});
  }
  path(name) { return join(this.bucket, PREFIX, name); }
  put(name, value) { mkdirSync(dirname(this.path(name)), {recursive: true}); writeFileSync(this.path(name), typeof value === 'object' && !Buffer.isBuffer(value) ? text(value) : value); }
  get(name) { return existsSync(this.path(name)) ? readFileSync(this.path(name), 'utf8') : null; }
  names(dir = '', all = []) {
    for (const entry of existsSync(this.path(dir)) ? readdirSync(this.path(dir), {withFileTypes: true}) : []) {
      if (entry.isDirectory()) this.names(join(dir, entry.name), all); else all.push(join(dir, entry.name));
    }
    return all.sort();
  }
  snapshot() { return Object.fromEntries(this.names().map(name => [name, createHash('sha256').update(readFileSync(this.path(name))).digest('hex')])); }
  liveIndex(run) { this.put('live-index.json', {buildId: md(`tables ${run}`), runs: {ecmwf_ifs: run}, tiles: {count: 1}}); }
  layers(run, regions = {na: `body ${run}`}) {
    const built = Object.fromEntries(Object.entries(regions).map(([id, body]) => [id, layer(body, id, run)]));
    for (const [id, {bytes}] of Object.entries(built)) this.put(`runs/${run}/members/layer-${id}.bin`, bytes);
    const index = membersIndex(run, built);
    this.put(`runs/${run}/members/members-index.json`, index);
    return index;
  }
  // One step: its `if` first, then its body under bash -e with the job's and the step's own env.
  step(job, name, {vars = ON, env = {}, steps = {}, success = true, force = false, ...fake} = {}) {
    const step = jobs[job].steps.find(entry => entry.name === name);
    assert.ok(step, `${job}: ${name}`);
    const fill = value => String(value).replace(/\$\{\{ (.*?) \}\}/g, (_, expression) => evaluate(expression, {vars, steps, success}) ?? '');
    // GitHub adds success() to an `if` that names no status function
    const when = step.if === undefined ? 'success()' : step.if.replace(/^\$\{\{ (.*) \}\}$/, '$1');
    const runs = evaluate(/\b(?:success|cancelled)\(\)/.test(when) ? when : `success() && (${when})`, {vars, steps, success});
    if (!runs && !force) return {ran: false, code: 0, calls: [], writes: [], log: '', outputs: {}};
    const log = join(this.root, 'calls'), output = join(this.root, 'output');
    writeFileSync(log, ''); writeFileSync(output, '');
    const filled = Object.fromEntries(Object.entries({...jobs[job].env, ...step.env}).map(([key, value]) => [key, fill(value)]));
    const done = spawnSync('/bin/bash', ['-e', '-c', step.run], {encoding: 'utf8', cwd: this.temp, env: {...filled, RUN_ID: RUN, RUNNER_TEMP: this.temp,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(this.root, 'summary'), PATH: `${this.bin}:${process.env.PATH}`, FAKE_STORE: this.bucket, FAKE_LOG: log,
      FAKE_MISSING: String(this.missing), FAKE_FAIL: fake.fail ?? '', FAKE_SPOIL: fake.spoil ?? '', FAKE_SHORT: fake.short ?? '', ...env}});
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => line.replace('--s3-no-check-bucket ', ''));
    return {ran: true, code: done.status, calls, writes: calls.filter(line => !/^(?:cat|lsf) /.test(line)), log: done.stdout + done.stderr,
      outputs: Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2)))};
  }
}
// The few expressions these steps use: vars, secrets (present), step outputs and outcomes, success() and cancelled().
function evaluate(expression, {vars, steps, success}) {
  const source = expression.replace(/\b(vars|secrets)\.([A-Z0-9_]+)/g, (_, scope, name) => JSON.stringify(scope === 'vars' ? vars[name] ?? '' : 'present'))
    .replace(/\bsteps\.(\w+)\.outputs\.(\w+)/g, (_, id, name) => JSON.stringify(steps[id]?.outputs?.[name] ?? ''))
    .replace(/\bsteps\.(\w+)\.outcome/g, (_, id) => JSON.stringify(steps[id]?.outcome ?? 'skipped'))
    .replace(/\bsuccess\(\)/g, String(success)).replace(/\bcancelled\(\)/g, 'false');
  assert.match(source.replace(/"[^"]*"|'[^']*'/g, ''), /^(?:true|false|[!=&|() ])*$/, `unknown expression: ${expression}`);
  return Function(`return (${source});`)();
}
const copyOf = run => `runs/${run}/members/live-members-index.json`;
const ready = (t, options) => { const store = new Store(t, options); store.liveIndex(RUN); store.layers(RUN, {na: 'north america', eu: 'europe'}); return store; };
function unchanged(store, result, before, why, code) {
  assert.deepEqual(store.snapshot(), before, 'nothing on staging changed');
  assert.deepEqual(result.writes, [], 'no rclone write');
  assert.match(result.log, why);
  assert.equal(result.code, code, result.log);
}

test('with every switch on, the live members index is a byte copy of the checked staging index, and the only write', t => {
  const store = ready(t), before = store.snapshot(), done = store.step('members', LIVE);
  assert.equal(done.code, 0, done.log);
  assert.equal(store.get(copyOf(RUN)), store.get(`runs/${RUN}/members/members-index.json`));
  assert.equal(done.writes.length, 1); assert.match(done.writes[0], /^copyto .* weatherx:.*\/runs\/2026121200\/members\/live-members-index\.json$/);
  const after = store.snapshot(); delete after[copyOf(RUN)];
  assert.deepEqual(after, before);
  const reads = calls => calls.filter(line => line.startsWith('cat') && line.includes('layer-')).map(line => line.replace(/ weatherx:.*\//, ' '));
  assert.deepEqual(reads(done.calls), ['cat --count 80 layer-eu.bin', 'cat --count 80 layer-na.bin', 'cat --offset 80 layer-eu.bin', 'cat --offset 80 layer-na.bin'],
    'the headers, then each body once');
  // the next slot finds it there and writes nothing
  const again = store.step('members', LIVE);
  assert.equal(again.code, 0); assert.deepEqual(again.writes, []); assert.match(again.log, /already has this live members index; nothing written/);
  assert.deepEqual(reads(again.calls), ['cat --count 80 layer-eu.bin', 'cat --count 80 layer-na.bin'], 'no body is read again');
});

test('only the exact value 1 of the live members switch starts the step, and its first line stops a forced start', t => {
  for (const value of [undefined, '', '0', 'true', '1 ', '11']) {
    const store = ready(t), before = store.snapshot(), vars = {...ON, FUSION_MEMBERS_LAYER_LIVE_SERVE: value};
    assert.equal(store.step('members', LIVE, {vars}).ran, false, `started with ${value}`);
    const forced = store.step('members', LIVE, {vars, force: true});
    assert.equal(forced.code, 1); assert.deepEqual(forced.calls, [], 'the switch is tested before anything is read');
    assert.deepEqual(store.snapshot(), before);
  }
});

test('the step needs the three switches under it, and says which one is off', t => {
  for (const name of ['FUSION_MEMBERS_LAYER', 'FUSION_MEMBERS_LAYER_STAGING_SERVE', 'FUSION_LEARNED_LIVE_SERVE']) for (const value of ['', '0', 'true']) {
    const store = ready(t), before = store.snapshot(), done = store.step('members', LIVE, {vars: {...ON, [name]: value}});
    unchanged(store, done, before, new RegExp(`also needs ${name}=1`), 1);
    assert.deepEqual(done.calls, []);
  }
  const store = ready(t), before = store.snapshot();
  unchanged(store, store.step('members', LIVE, {env: {HAVE_STAGING_KEY: 'false'}}), before, /staging data bucket\) are not set/, 1);
  unchanged(store, store.step('members', LIVE, {env: {RUN_ID: '2026121212'}}), before, /is not a 00 UTC run id/, 1);
});

test('a live index that is missing, unreadable, or names another run gives no copy', t => {
  for (const missing of [0, 3, 4]) {
    const store = ready(t, {missing}); rmSync(store.path('live-index.json'));
    unchanged(store, store.step('members', LIVE), store.snapshot(), /There is no live index/, 0);
  }
  const store = ready(t), before = store.snapshot();
  unchanged(store, store.step('members', LIVE, {fail: 'live-index'}), before, /the live index could not be read \(rclone exit 1\)/, 1);
  for (const run of [YESTERDAY, null]) {
    const other = ready(t); other.liveIndex(run);
    unchanged(other, other.step('members', LIVE), other.snapshot(), new RegExp(`The live index names run ${run}, not ${RUN}`), 0);
  }
  const broken = ready(t); broken.put('live-index.json', 'not json');
  unchanged(broken, broken.step('members', LIVE), broken.snapshot(), /the live index is not JSON/, 1);
});

test('a staging members index that is missing, unreadable, of another run, or describes no servable layer gives no copy', t => {
  const name = `runs/${RUN}/members/members-index.json`;
  for (const missing of [0, 3, 4]) {
    const store = ready(t, {missing}); rmSync(store.path(name));
    unchanged(store, store.step('members', LIVE), store.snapshot(), /Staging has no members layer of run 2026121200/, 0);
  }
  const store = ready(t), before = store.snapshot();
  unchanged(store, store.step('members', LIVE, {fail: 'cat .*members-index'}), before, /the staging members index could not be read \(rclone exit 1\)/, 1);
  const spoil = (change, why) => {
    const bad = ready(t), index = JSON.parse(bad.get(name)); change(index); bad.put(name, index);
    unchanged(bad, bad.step('members', LIVE), bad.snapshot(), why, 1);
  };
  spoil(index => { index.runId = YESTERDAY; }, /does not name run 2026121200/);
  spoil(index => { delete index.runId; }, /does not name run 2026121200/);
  const shape = /lists no region, or a layer without its own name or build id/;
  spoil(index => { index.regions = {}; }, shape);
  spoil(index => { delete index.regions; }, shape);
  spoil(index => { index.regions.na.key = 'layer-eu.bin'; }, shape);
  spoil(index => { index.regions['../na'] = {...index.regions.na, key: 'layer-../na.bin'}; }, shape);
  spoil(index => { index.regions.na.buildId = ''; }, shape);
  spoil(index => { delete index.regions.eu.buildId; }, shape);
  const kind = /is not a members index of schema version 1/;
  for (const version of [2, 0, '1', null]) spoil(index => { index.schemaVersion = version; }, kind);
  spoil(index => { delete index.schemaVersion; }, kind);
  spoil(index => { index.kind = 'weatherx-fusion-learned-index'; }, kind);
  spoil(index => { delete index.kind; }, kind);
  // the live Worker answers 502 for an index over 8 KiB; one of exactly 8 KiB is served, and so it is copied
  for (const [size, code] of [[8192, 0], [8193, 1]]) {
    const store = ready(t), index = store.get(name); store.put(name, index + ' '.repeat(size - index.length));
    const before = store.snapshot(), done = store.step('members', LIVE);
    if (code) unchanged(store, done, before, /is over the 8192 bytes the live Worker serves/, 1);
    else { assert.equal(done.code, 0, done.log); assert.equal(store.get(copyOf(RUN)).length, 8192); }
  }
});

test('a layer of another size, another build, missing or not in the index gives no copy', t => {
  const name = `runs/${RUN}/members/members-index.json`, bin = region => `runs/${RUN}/members/layer-${region}.bin`, sizes = /the layers of run 2026121200 .* are not the index's/;
  const bad = (change, why) => { const store = ready(t); change(store); unchanged(store, store.step('members', LIVE), store.snapshot(), why, 1); };
  const edit = (store, change) => { const index = JSON.parse(store.get(name)); change(index); store.put(name, index); };
  bad(store => edit(store, index => { index.regions.na.bytes += 1; }), sizes);
  bad(store => store.put(bin('eu'), Buffer.concat([readFileSync(store.path(bin('eu'))), Buffer.from('x')])), sizes);
  bad(store => rmSync(store.path(bin('eu'))), sizes);
  bad(store => store.put(bin('as'), 'a layer nobody lists'), sizes);
  // the same size but another build: in the index, or in the header of a layer (of either region)
  bad(store => edit(store, index => { index.regions.na.buildId = md('another build'); }), /layer-na\.bin of run 2026121200 is not the build the index names/);
  bad(store => store.put(bin('eu'), layer('EUROPE', 'eu').bytes), /layer-eu\.bin of run 2026121200 is not the build the index names/);
  const store = ready(t), before = store.snapshot();
  const unread = store.step('members', LIVE, {fail: 'count 80'});
  assert.equal(unread.code, 1); assert.deepEqual(store.snapshot(), before);
});

test('a layer whose header is of another run, region, format or version gives no copy, though its build id and size are right', t => {
  const bin = region => `runs/${RUN}/members/layer-${region}.bin`;
  const bad = (region, change) => {
    const store = ready(t), bytes = readFileSync(store.path(bin(region))); change(bytes); store.put(bin(region), bytes);
    const done = store.step('members', LIVE);
    unchanged(store, done, store.snapshot(), new RegExp(`the header of layer-${region}\\.bin is not one of region ${region} and run ${RUN}`), 1);
  };
  for (const region of ['na', 'eu']) {
    bad(region, bytes => bytes.write(YESTERDAY, 16));
    bad(region, bytes => bytes.write(region === 'na' ? 'eu' : 'na', 8));
    bad(region, bytes => bytes.write('na2', 8));
    bad(region, bytes => bytes.write('WXMC', 0));
    bad(region, bytes => bytes.writeUInt16LE(2, 4));
    bad(region, bytes => bytes.writeUInt16LE(96, 6));
    bad(region, bytes => bytes.fill(0, 0, 26));
  }
});

test('a layer whose body is not the build its header and the index name gives no copy, nor does a body that cannot be read whole', t => {
  const bin = region => `runs/${RUN}/members/layer-${region}.bin`, why = region => new RegExp(`the body of layer-${region}\\.bin of run ${RUN}, as read, is not the build the index names`);
  for (const region of ['na', 'eu']) for (const at of [80, -1]) {                             // the first and the last byte of the body
    const store = ready(t), bytes = readFileSync(store.path(bin(region))); bytes[at < 0 ? bytes.length + at : at] ^= 1; store.put(bin(region), bytes);
    unchanged(store, store.step('members', LIVE), store.snapshot(), why(region), 1);
  }
  const store = ready(t), before = store.snapshot();
  unchanged(store, store.step('members', LIVE, {fail: 'offset 80 .*layer-na'}), before, why('na'), 1);
  unchanged(store, store.step('members', LIVE, {short: 'offset 80 .*layer-na'}), before, why('na'), 1);
});

test('a copy that does not read back the same is removed again and the step fails', t => {
  const store = ready(t), before = store.snapshot(), done = store.step('members', LIVE, {spoil: 'live-members-index.json'});
  assert.equal(done.code, 1); assert.match(done.log, /does not read back as written; it is removed again/);
  assert.deepEqual(done.writes.map(line => line.split(' ')[0]), ['copyto', 'deletefile']);
  assert.deepEqual(store.snapshot(), before, 'the run has no live members index');
});

// The members job from its staging question to its end; what Python would do between them is given as outputs.
function membersJob(store, {vars = ON, layer = false, failed = false, issued = 'true'} = {}) {
  const steps = {issued: {outputs: {exists: issued}}};
  const has = store.step('members', "Does staging already have this run's layer (only with the publish switch on)", {vars, steps});
  steps.served = {outputs: has.outputs};
  steps.todo = {outputs: has.ran ? {layer: String(has.outputs.has !== 'true' && layer), work: String(layer)} : {}};
  steps.daily = {outcome: failed ? 'failure' : layer ? 'success' : 'skipped'};
  const results = {has};
  let success = !failed;
  for (const [key, name] of [['serve', SERVE_LAYER], ['live', LIVE], ['withdraw', WITHDRAW]]) {
    results[key] = store.step('members', name, {vars, steps, success});
    success = success && results[key].code === 0;
  }
  return results;
}
function build(store, run, regions) {
  const dir = join(store.temp, 'members/out', run, 'members'); mkdirSync(dir, {recursive: true});
  const built = Object.fromEntries(Object.entries(regions).map(([id, body]) => [id, layer(body, id, run)]));
  for (const [id, {bytes}] of Object.entries(built)) writeFileSync(join(dir, `layer-${id}.bin`), bytes);
  writeFileSync(join(dir, 'members-index.json'), text(membersIndex(run, built)));
}

test('the live index may move after the layer was served: the copy follows at the next members run, with nothing left to build', t => {
  const store = new Store(t); store.liveIndex(YESTERDAY);
  build(store, RUN, {na: 'north america'});
  const first = membersJob(store, {layer: true});
  assert.equal(first.serve.ran, true); assert.equal(first.serve.code, 0, first.serve.log);
  assert.equal(first.live.ran, true); assert.match(first.live.log, /names run 2026121100, not 2026121200/);
  assert.equal(store.get(copyOf(RUN)), null, 'no copy before the live index names the run: the live Worker answers 404');
  store.liveIndex(RUN);
  const second = membersJob(store);
  assert.equal(second.has.outputs.has, 'true'); assert.equal(second.serve.ran, false, 'nothing to serve');
  assert.equal(second.live.code, 0, second.live.log); assert.deepEqual(second.live.writes.length, 1);
  assert.equal(store.get(copyOf(RUN)), store.get(`runs/${RUN}/members/members-index.json`));
  assert.equal(second.withdraw.ran, false);
});

test('the copy also follows when an earlier step of the members job failed, or the issue could not be asked about', t => {
  for (const options of [{failed: true}, {issued: 'false'}, {issued: ''}]) {
    const store = ready(t), done = membersJob(store, options);
    assert.equal(done.live.ran, true); assert.equal(done.live.code, 0, done.live.log);
    assert.notEqual(store.get(copyOf(RUN)), null);
  }
});

test('a layer built again for the same run replaces the copy; a rebuild that stops half way gives no new copy', t => {
  const store = ready(t); store.step('members', LIVE);
  const first = store.get(copyOf(RUN));
  build(store, RUN, {na: 'North America', eu: 'Europe'});
  rmSync(store.path(`runs/${RUN}/members/members-index.json`));                            // staging no longer has the run's index
  const stopped = store.step('members', SERVE_LAYER, {steps: {served: {outputs: {publish: 'true'}}, todo: {outputs: {layer: 'true'}}, daily: {outcome: 'success'}}, fail: 'copyto .*members-index'});
  assert.equal(stopped.code, 1);
  assert.match(store.step('members', LIVE).log, /Staging has no members layer/);
  assert.equal(store.get(copyOf(RUN)), first, 'the older copy names a build whose layer header no longer matches: the card refuses it');
  const done = membersJob(store, {layer: true});
  assert.equal(done.live.code, 0, done.live.log);
  assert.notEqual(store.get(copyOf(RUN)), first);
  assert.equal(store.get(copyOf(RUN)), store.get(`runs/${RUN}/members/members-index.json`));
});

test('any of the four switches off: the serve job and the members job each remove every live copy and nothing else', t => {
  for (const job of ['serve', 'members']) for (const missing of [0, 3]) for (const off of [{FUSION_MEMBERS_LAYER_LIVE_SERVE: ''}, {FUSION_MEMBERS_LAYER_LIVE_SERVE: '0'},
    {FUSION_MEMBERS_LAYER_LIVE_SERVE: 'true'}, {FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}, {FUSION_MEMBERS_LAYER_STAGING_SERVE: 'true'}, {FUSION_MEMBERS_LAYER: ''}, {FUSION_MEMBERS_LAYER: 'true'},
    {FUSION_LEARNED_LIVE_SERVE: ''}, {FUSION_LEARNED_LIVE_SERVE: '0'}]) {
    const store = ready(t, {missing}), vars = {...ON, ...off}; store.layers(OLD); store.put(`runs/${RUN}/tile-1-1.bin.gz`, 'tile');
    const before = store.snapshot();
    for (const run of [RUN, OLD, '2026113000']) store.put(copyOf(run), 'a live copy');
    for (const success of [true, false]) {                                                  // also after a step before it failed
      const done = store.step(job, WITHDRAW, {vars, success});
      assert.equal(done.ran, true); assert.equal(done.code, 0, done.log);
      assert.equal(done.writes.length, success ? 3 : 0);
      assert.deepEqual(store.snapshot(), before);
    }
    const empty = new Store(t, {missing});
    assert.equal(empty.step(job, WITHDRAW, {vars}).code, 0, 'no run folder at all');
    const failed = store.step(job, WITHDRAW, {vars, fail: '^\\S+ lsf'});
    assert.equal(failed.code, 1); assert.match(failed.log, /could not be listed \(rclone exit 1\); the live members indexes are not withdrawn/);
  }
  for (const job of ['serve', 'members']) {
    const store = ready(t); store.put(copyOf(RUN), 'a live copy');
    assert.equal(store.step(job, WITHDRAW).ran, false, 'all four switches on: nothing is withdrawn');
    const forced = store.step(job, WITHDRAW, {force: true});
    assert.equal(forced.code, 1); assert.deepEqual(forced.calls, []);
  }
});

test('with FUSION_MEMBERS_LAYER off the members job never starts, and serve alone takes the live copies away', t => {
  assert.match(jobs.members.if, /vars\.FUSION_MEMBERS_LAYER == '1' && /); assert.doesNotMatch(jobs.serve.if, /FUSION_MEMBERS_LAYER/);
  const store = ready(t), before = store.snapshot();
  assert.equal(store.step('members', LIVE).code, 0); assert.notEqual(store.get(copyOf(RUN)), null);
  const done = store.step('serve', WITHDRAW, {vars: {...ON, FUSION_MEMBERS_LAYER: ''}});
  assert.equal(done.ran, true); assert.equal(done.code, 0, done.log); assert.match(done.log, /^::notice::withdrawn: the live members index of run 2026121200$/m);
  assert.deepEqual(store.snapshot(), before, 'the staging layer stays');
});

test('a live copy that cannot be deleted never keeps the others: newest first, all tried, the one left is named and the step fails', t => {
  const runs = [RUN, YESTERDAY, OLD];
  for (const job of ['serve', 'members']) for (const stuck of [[OLD], [RUN], [RUN, OLD], runs]) {
    const store = ready(t); for (const run of runs) store.put(copyOf(run), 'a live copy');
    const vars = {...ON, FUSION_MEMBERS_LAYER_LIVE_SERVE: ''};
    const done = store.step(job, WITHDRAW, {vars, fail: `deletefile .*/(?:${stuck.join('|')})/`});
    assert.deepEqual(done.writes.map(line => line.match(/^deletefile .*\/(\d{10})\/members\/live-members-index\.json$/)[1]), runs, 'every run, newest first');
    assert.deepEqual(runs.filter(run => store.get(copyOf(run)) !== null), stuck);
    assert.equal(done.code, 1);
    assert.match(done.log, new RegExp(`^::error::not withdrawn: the live members index of run ${stuck.join(' ')} could not be deleted`, 'm'));
    assert.deepEqual([...done.log.matchAll(/^::notice::withdrawn: the live members index of run (\d{10})$/gm)].map(match => match[1]), runs.filter(run => !stuck.includes(run)));
    const next = store.step(job, WITHDRAW, {vars});                                         // the next run tries again
    assert.equal(next.code, 0, next.log); assert.equal(next.writes.length, stuck.length); assert.equal(store.get(copyOf(OLD)), null);
  }
});

test('the staging withdrawal (publish switch off) takes the live copies with the folders, in both jobs', t => {
  for (const [job, name] of [['serve', 'Withdraw every members layer from staging (members publish switch off)'], ['members', 'Withdraw every members layer from staging (publish switch off)']]) {
    const store = ready(t); store.put(copyOf(RUN), 'a live copy'); store.put(copyOf(OLD), 'a live copy');
    const done = store.step(job, name, {vars: {...ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}});
    assert.equal(done.code, 0); assert.deepEqual(store.names('runs'), []);
  }
});

test('the live switch on with the staging switch off: no copy is written and the older ones go', t => {
  const store = ready(t); store.put(copyOf(OLD), 'a live copy');
  const done = membersJob(store, {vars: {...ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}});
  assert.equal(done.live.code, 1); assert.equal(done.withdraw.ran, true); assert.equal(done.withdraw.code, 0);
  assert.deepEqual(store.names().filter(name => name.includes('live-members')), []);
});

test('retention keeps the two newest members folders and the one of the run the live index names', t => {
  const served = {steps: {served: {outputs: {publish: 'true'}}, todo: {outputs: {layer: 'true'}}, daily: {outcome: 'success'}}};
  const folders = store => [...new Set(store.names('runs').map(name => name.split('/')[1]))];
  const day = (live, options = {}) => {
    const store = new Store(t, options); for (const run of [YESTERDAY, OLD, OLDER]) { store.layers(run); store.put(copyOf(run), 'a live copy'); }
    if (live !== undefined) store.put('live-index.json', live);
    build(store, RUN, {na: 'north america'});
    const done = store.step('members', SERVE_LAYER, {...served, ...options});
    assert.equal(done.code, 0, done.log);
    return {store, done};
  };
  const named = run => ({runs: {ecmwf_ifs: run}});
  const kept = day(named(OLDER));
  assert.deepEqual(folders(kept.store), [OLDER, YESTERDAY, RUN]);
  assert.equal(kept.store.get(copyOf(OLDER)), 'a live copy'); assert.match(kept.done.log, /kept: the members layer of run 2026120900/);
  assert.deepEqual(folders(day(named(OLD)).store), [OLD, YESTERDAY, RUN]);
  for (const run of [RUN, YESTERDAY]) assert.deepEqual(folders(day(named(run)).store), [YESTERDAY, RUN]);
  for (const missing of [0, 3, 4]) assert.deepEqual(folders(day(undefined, {missing}).store), [YESTERDAY, RUN], 'no live index: the two newest');
  // a live index that is there but tells no run: nothing is removed
  for (const [live, options] of [[named(null), {}], ['not json', {}], [named(OLDER), {fail: 'cat .*/live-index'}]]) {
    const unread = day(live, options);
    assert.deepEqual(folders(unread.store), [OLDER, OLD, YESTERDAY, RUN]); assert.match(unread.done.log, /no older members folder is removed this time/);
  }
});

test('the serve job never overwrites or deletes a live copy: its syncs and its tile retention leave members/ alone', t => {
  const store = ready(t), build = md('new tables'); store.step('members', LIVE);
  store.put('live-index.json', {buildId: md('tables'), runs: {ecmwf_ifs: RUN}, tiles: {count: 2}});         // not whole: the put step writes again
  store.put(`runs/${RUN}/tile-9-9.bin.gz`, 'a tile of an earlier build'); store.put('tile-9-9.bin.gz', 'the same, flat');
  for (const run of [OLD, OLDER, '2026120800', '2026120700']) { store.layers(run); store.put(copyOf(run), 'a live copy'); store.put(`runs/${run}/tile-1-1.bin.gz`, 'tile'); }
  const members = () => Object.fromEntries(Object.entries(store.snapshot()).filter(([name]) => name.includes('/members/')));
  const before = members(), served = join(store.temp, 'learned/served'); mkdirSync(served, {recursive: true});
  const index = {id: 'index-id', buildId: build, runs: {ecmwf_ifs: RUN}, tiles: {count: 1}};
  writeFileSync(join(served, 'index.json'), text(index)); writeFileSync(join(served, 'tile-1-1.bin.gz'), 'tile');
  writeFileSync(join(store.temp, 'learned/served.json'), text({run: RUN, target: 'staging', indexId: 'index-id', tiles: 1, opened: []}));
  const steps = {newest: {outputs: {run: RUN, build}}, current: {outputs: {serve: 'true'}}, issued: {outputs: {exists: 'true'}, outcome: 'success'}};
  const put = store.step('serve', 'Put the copy where the staging Worker reads it', {steps});
  assert.equal(put.code, 0, put.log); assert.equal(put.writes.filter(line => line.startsWith('sync')).length, 2);
  assert.equal(store.get(`runs/${RUN}/tile-9-9.bin.gz`), null, 'the sync does remove tiles'); assert.equal(store.get('tile-9-9.bin.gz'), null);
  assert.deepEqual(members(), before);
  const live = store.step('serve', 'Write the live index (live switch only; checks 1 to 3, then a byte copy of the staging index, last)', {steps});
  assert.equal(live.code, 0, live.log);
  const retain = store.step('serve', 'Keep the newest 3 run folders (never one either index names; tiles only)', {steps});
  assert.equal(retain.code, 0, retain.log); assert.match(retain.log, /removed: the tiles of run 2026120700/);
  assert.deepEqual(members(), before);
  assert.equal(store.step('serve', WITHDRAW, {steps}).ran, false);
});

test('only these steps name the live copy, and the fake store really holds files', t => {
  const holders = Object.entries(jobs).flatMap(([job, {steps}]) => steps.filter(step => String(step.run).replace(/^\s*#.*$/gm, '').includes('live-members-index')).map(step => `${job}: ${step.name}`));
  assert.deepEqual(holders, [`serve: ${WITHDRAW}`, `members: ${LIVE}`, `members: ${WITHDRAW}`]);
  const store = ready(t);
  assert.ok(statSync(store.path(`runs/${RUN}/members/layer-na.bin`)).size > 80);
});
