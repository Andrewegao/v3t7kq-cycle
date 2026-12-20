// Extra models on the live site: the steps of .github/workflows/fusion-learned.yml that write and remove
// runs/<run>/members/live-members-index.json, run as GitHub runs them (bash -e) against a fake store. The fake rclone
// below keeps the staging bucket in a folder and answers a missing object the way the caller chooses, because an S3
// store reads it as empty with exit 0 and other stores exit 3 or 4. The words of the steps are pinned in
// scheduler/test-ui-release-contract.mjs. Near the end: the tables' own live index and the record that opens its fields.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {parseWorkflow} from '../tools/workflow-inventory.mjs';

const {jobs} = parseWorkflow(readFileSync(new URL('../.github/workflows/fusion-learned.yml', import.meta.url), 'utf8'), 'fusion-learned.yml').data;
const PREFIX = 'weatherx-data-staging/fusion-learned-staging/v1';
const RUN = '2026121200', YESTERDAY = '2026121100', OLD = '2026121000', OLDER = '2026120900';
const LIVE = 'Live members index (live members switch only; checks, then a byte copy of the staging members index)';
const WITHDRAW = 'Withdraw every live members index (any of the four switches it needs is off)';
const SERVED = "Does staging already have this run's layer (only with the publish switch on)";
const TODO = 'What is left to do for this run (members prefix, counted)', FULLER = 'May the new layer replace the published one (no key here)';
const MAKE = 'Make the live index (live switch only; the fields of the live record, no key here)';
const WRITE = 'Write the live index (live switch only; checks 1 to 4, then the one write, last)';
const SERVE_LAYER = "Serve the members layer to staging (owner's publish switch only)";
const RECORD = 'Check the live record of the regional models (live members switch only; no key here)';
// The atmos record of the regional models the live site may show, and the checked copy the record step hands to the live
// step. Every store starts with a copy that allows each model these tests name, so the steps behave as before the record.
const RECORD_FILE = 'ops/fusion/members-layer-live.v1.json', ALLOWED = 'members-layer-live.json';
const MODELS = ['cmc_gem_hrdps', 'dwd_icon_eu', 'metno_nordic_pp'];
const liveMembers = members => ({schemaVersion: 1, target: 'live', decided: '2026-12-14', source: 'x', members});
const WATCH_READ = 'Read what the regional watch compares (read only; no atmos code here)', WATCH = 'Regional watch W1 (forecasts only; no key here; never fails the job)';
const ELEMENTS_RECORD = 'Check the live records of the other elements (live members switch only; no key here)';
const ELEMENTS = 'Live entries of the other elements (live members switch only; only what their live records allow)';
const ELEMENTS_ALLOWED = 'members-layer-live-elements.json';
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
// FAKE_BACK 'mode:count': once a live copy was written, the next \`count\` reads of it go wrong: fail, short (cut off, exit 0), timeout.
if (process.env.FAKE_BACK && verb === 'cat' && names[0].endsWith('live-members-index.json')) {
  const [mode, count] = process.env.FAKE_BACK.split(':'), lines = fs.readFileSync(process.env.FAKE_LOG, 'utf8').split('\\n');
  const wrote = lines.findIndex(line => /copyto .*live-members-index\\.json$/.test(line));
  if (wrote >= 0 && lines.slice(wrote).filter(line => /cat .*live-members-index\\.json$/.test(line)).length <= Number(count)) {
    if (mode === 'short') fs.writeSync(1, fs.readFileSync(at(names[0])).subarray(0, 40 + lines.length));
    process.exit(mode === 'short' ? 0 : mode === 'timeout' ? 124 : 1);
  }
}
// FAKE_LOOK 'mode:count': the first \`count\` reads of yesterday's live copy go wrong in the same ways.
if (process.env.FAKE_LOOK && verb === 'cat' && names[0].endsWith('/2026121100/members/live-members-index.json')) {
  const [mode, count] = process.env.FAKE_LOOK.split(':'), seen = fs.readFileSync(process.env.FAKE_LOG, 'utf8').split('\\n').filter(line => /cat .*\\/2026121100\\/members\\/live-members-index\\.json$/.test(line)).length;
  if (seen <= Number(count)) { if (mode === 'empty') process.exit(0); if (mode === 'short') fs.writeSync(1, fs.readFileSync(at(names[0])).subarray(0, 40 + seen)); process.exit(mode === 'short' ? 0 : mode === 'timeout' ? 124 : 1); }
}
const missing = () => { console.error('not found'); process.exit(Number(process.env.FAKE_MISSING)); };
if (process.env.FAKE_FAIL && new RegExp(process.env.FAKE_FAIL).test(argv.join(' '))) { console.error('fake failure'); process.exit(1); }
// FAKE_ONCE: the first call it matches fails. FAKE_KILL 'n:before' or 'n:after': the step is killed around its n-th write.
const earlier = fs.readFileSync(process.env.FAKE_LOG, 'utf8').split('\\n').filter(Boolean);
if (process.env.FAKE_ONCE && new RegExp(process.env.FAKE_ONCE).test(argv.join(' ')) && earlier.filter(line => new RegExp(process.env.FAKE_ONCE).test(line)).length === 1) process.exit(1);
const writesSoFar = earlier.filter(line => !/^(?:--\\S+ )*(?:cat|lsf|atmos) /.test(line)).length, [killAt, killWhen] = (process.env.FAKE_KILL || '0:').split(':');
const kill = when => { if (!['cat', 'lsf'].includes(verb) && Number(killAt) === writesSoFar && killWhen === when) { process.kill(process.ppid, 'SIGKILL'); process.exit(1); } };
kill('before');
process.on('exit', () => kill('after'));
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
  // FAKE_SPOILS: only the first so many writes of that name are spoiled (unset: every one)
  const before = fs.readFileSync(process.env.FAKE_LOG, 'utf8').split('\\n').filter(line => /copyto /.test(line) && process.env.FAKE_SPOIL && line.endsWith(process.env.FAKE_SPOIL)).length;
  if (process.env.FAKE_SPOIL && names[1].endsWith(process.env.FAKE_SPOIL) && before <= Number(process.env.FAKE_SPOILS || 1e9)) fs.appendFileSync(at(names[1]), ' ');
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

// The canonical JSON of atmos data/fusion_learned_tables.py (sorted keys, no spaces), enough for the strings and
// integers of these indexes; a live index's id is the sha256 of it over the index without id.
const canon = value => Array.isArray(value) ? '[' + value.map(canon).join(',') + ']'
  : value !== null && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canon(value[key])).join(',') + '}' : JSON.stringify(value);
const sealed = ({id, ...body}) => ({...body, id: createHash('sha256').update(canon(body)).digest('hex')});
const TABLES_MODULE = `import json
MAX_INDEX_BYTES = 4 * 1024
def canonical_json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
`;

// Stand-ins for the private checkout: its Python with the members commands these steps call, and its store module.
// FAKE_ATMOS is 'before' for a checkout without needs-build and may-publish (argparse exits 2), FAKE_BREAK names one that
// crashes. FAKE_RH: the humidity switch is on, and the two commands add what atmos adds for it (an element switched on during
// the day: a run without its rh entries is asked for again, and goes out only with the very same temperature entries). With ATMOS_CHECKOUT=<a checkout with data/.venv> the two commands are the real ones.
const PYTHON = `#!${process.execPath}
const fs = require('node:fs'), {spawnSync} = require('node:child_process');
const [, script, command, ...args] = process.argv.slice(2), opt = name => args[args.indexOf(name) + 1];
// -c: the made live index's id and size check, run by the real python3 against the stand-in tables module in data/
if (script === '-c') process.exit(spawnSync('python3', ['-I', '-c', command, ...args], {stdio: 'inherit'}).status ?? 1);
const canon = ${canon.toString()}, sealed = ${sealed.toString().replace('createHash', "require('node:crypto').createHash")};
// live-index: the fields of the live record, in canonical bytes as atmos writes them; more than staging's record is refused.
// FAKE_LIVE_INDEX is what it writes instead.
if (script === 'data/build_fusion_learned.py' && command === 'live-index') {
  const json = file => JSON.parse(fs.readFileSync(file, 'utf8')), index = json(opt('--index')), open = name => json('ops/fusion/' + name + '.v1.json').elements;
  const live = open('learned-live-open'), staging = open('learned-owner-open');
  if (live.some(field => !staging.includes(field))) { console.error('not open on staging'); process.exit(1); }
  for (const field of live) index.elements[field] = {verdict: 'pass'};
  fs.writeFileSync(opt('--out'), process.env.FAKE_LIVE_INDEX || canon(sealed(index))); process.exit(0);
}
if (script !== 'data/fusion_members_daily.py') process.exit(9);
if (command !== 'plan' && process.env.FAKE_ATMOS === 'before') { console.error('invalid choice: ' + command); process.exit(2); }
if (!args.includes('--help')) fs.appendFileSync(process.env.FAKE_LOG, 'atmos ' + command + '\\n');
if (command === 'daily') { fs.appendFileSync(process.env.FAKE_LOG, 'atmos args ' + args.join(' ') + '\\n'); process.exit(0); }
if (command === 'plan') { console.log(JSON.stringify({ingest: ['cmc_gem_hrdps', 'dwd_icon_eu'], region: ['cmc_gem_hrdps', 'dwd_icon_eu']})); process.exit(0); }
if (args.includes('--help')) process.exit(0);
if (process.env.FAKE_BREAK === command) { console.error('crashed'); process.exit(1); }
if (process.env.ATMOS_CHECKOUT) {
  const root = process.env.ATMOS_CHECKOUT, done = spawnSync(root + '/data/.venv/bin/python', ['-I', root + '/' + script, command, ...args], {encoding: 'utf8'});
  process.stdout.write(done.stdout); process.stderr.write(done.stderr); process.exit(done.status);
}
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const old = read(opt('--published'));
const plain = index => canon(Object.fromEntries(Object.entries(index.regions).filter(([, entry]) => !entry.element)));
const lacks = process.env.FAKE_RH && old ? Object.keys(old.regions).filter(id => !old.regions[id].element && !old.regions[id + '-rh']).map(id => id + '-rh') : [];
if (command === 'needs-build') console.log(JSON.stringify({build: !old || (old.build?.complete === false && !process.env.FAKE_LATE) || lacks.length > 0}));
else if (command === 'may-publish') {
  const fresh = read(opt('--new')), named = index => Object.fromEntries(Object.entries(index.regions).map(([id, {members}]) => [id, members]));
  const parts = index => !index ? {} : old?.build && fresh.build ? index.build.samples : named(index), now = parts(fresh), had = parts(old);
  const lost = Object.entries(had).flatMap(([region, members]) => members.filter(m => !(now[region] || []).includes(m)).map(m => [region, m]));
  if (!lost.length && lacks.length && (old.build?.complete !== false || process.env.FAKE_LATE) && (plain(fresh) !== plain(old) || !lacks.some(id => fresh.regions[id]))) lost.push(['rh', 'temperature differs or not built']);
  console.log(JSON.stringify({publish: !lost.length, lost})); process.exit(lost.length ? 3 : 0);
} else process.exit(2);
`;
const STORE_MODULE = `
RCLONE = ["rclone"]
class BudgetStop(Exception): pass
class Target:
    def url(self, area): return f"weatherx:private/{area}"
def target_from_env(): return Target()
class OpsCounter:
    def __init__(self, target, day): self.spent = {"classA": 0, "classB": 0}
    def check(self, cost): pass
    def save(self): pass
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
  const buildId = md(Object.keys(regions).sort().map(id => `${id}:${regions[id].buildId}\n`).join(''));      // as atmos writes it
  return {schemaVersion: 1, kind: 'weatherx-fusion-members-index', runId: run, buildId, regions};
}
const text = value => `${JSON.stringify(value, null, 1)}\n`;

class Store {
  constructor(t, {missing = 0} = {}) {
    this.root = mkdtempSync(join(tmpdir(), 'members-live-'));
    t.after(() => rmSync(this.root, {recursive: true, force: true}));
    this.temp = join(this.root, 'temp'); this.bucket = join(this.root, 'bucket'); this.bin = join(this.root, 'bin'); this.missing = missing;
    for (const dir of [this.temp, this.bucket, this.bin]) mkdirSync(dir);
    writeFileSync(join(this.bin, 'rclone'), FAKE, {mode: 0o755});
    writeFileSync(join(this.bin, 'timeout'), '#!/bin/bash\nshift 3\nexec "$@"\n', {mode: 0o755});
    mkdirSync(join(this.temp, 'data/.venv/bin'), {recursive: true});
    writeFileSync(join(this.temp, 'data/.venv/bin/python'), PYTHON, {mode: 0o755}); writeFileSync(join(this.temp, 'data/fusion_learned_store.py'), STORE_MODULE);
    writeFileSync(join(this.temp, 'data/fusion_learned_tables.py'), TABLES_MODULE);
    this.allow(MODELS);
  }
  // the checked copy of the record as the record step leaves it (null: none)
  allow(members) { if (members === null) rmSync(join(this.temp, ALLOWED), {force: true}); else writeFileSync(join(this.temp, ALLOWED), text(liveMembers(members))); }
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
    const done = spawnSync('/bin/bash', ['-e', '-c', step.run], {encoding: 'utf8', cwd: this.temp, env: {...filled, RUN_ID: RUN, RUN_DATE: '2026-12-12', GITHUB_WORKSPACE: this.temp, ATMOS_CHECKOUT: process.env.ATMOS_CHECKOUT ?? '', RUNNER_TEMP: this.temp,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(this.root, 'summary'), PATH: `${this.bin}:${process.env.PATH}`, FAKE_STORE: this.bucket, FAKE_LOG: log,
      FAKE_MISSING: String(this.missing), FAKE_FAIL: fake.fail ?? '', FAKE_SPOIL: fake.spoil ?? '', FAKE_SHORT: fake.short ?? '', FAKE_ONCE: fake.once ?? '', FAKE_KILL: fake.kill ?? '', READ_PAUSE: '0', ...env}});
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => line.replace('--s3-no-check-bucket ', ''));
    return {ran: true, code: done.status ?? 137, calls, writes: calls.filter(line => !/^(?:cat|lsf|atmos) /.test(line)), log: done.stdout + done.stderr,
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

// A members index in the bytes atmos writes (data/fusion_members_layer.py update_index and mark_build: indent 1, ASCII,
// the keys in its order, grid and scale as floats, the index build id over "<id>:<buildId>\n" of every entry, sorted),
// written by python3 so that its floats are Python's. `entries` {id: {body, members, rh}}; `patch` {id: {field: value,
// or null to delete}} makes an entry malformed after it was built. An rh entry makes the index schema version 2.
const ATMOS_INDEX = `
import hashlib, json, sys
spec = json.loads(sys.argv[1])
grid = {"nawind": [70.75, -152.75, -0.025, 0.025], "na": [70.75, -152.75, -0.025, 0.025], "eu": [72.0, -25.0, -0.0625, 0.0625]}
regions = {}
for eid, e in spec["entries"].items():
    g = grid[eid.split("-")[0]]
    entry = {"key": "layer-%s.bin" % eid, "bytes": e["bytes"], "buildId": e["buildId"], "members": e["members"],
             "lat0": g[0], "lon0": g[1], "dlat": g[2], "dlon": g[3], "nlat": 3, "nlon": 4, "columns": 8, "firstHours": 6,
             "stepHours": 6, "headerBytes": 80, "bytesPerNode": 24, ("aScaleMs" if e["rh"] == "wind" else "aScalePct" if e["rh"] else "aScaleDegC"): 0.01,
             "aMissing": -32768, "sScale": 255, "sMissing": 0}
    if e["rh"]:
        entry["element"] = "wind_speed_10m" if e["rh"] == "wind" else "relative_humidity_2m"
    for field, value in spec["patch"].get(eid, {}).items():
        if value is None:
            entry.pop(field, None)
        else:
            entry[field] = value
    regions[eid] = entry
v2 = any(isinstance(v, dict) and v.get("element", "temperature_2m") != "temperature_2m" for v in regions.values())
text = "".join("%s:%s\\n" % (r, regions[r].get("buildId")) for r in sorted(regions))
index = {"schemaVersion": 2 if v2 else 1, "kind": "weatherx-fusion-members-index", "runId": spec["run"],
         "buildId": hashlib.sha256(text.encode("utf-8")).digest()[:16].hex(), "element": "temperature_2m", "units": "degC",
         "regions": {r: regions[r] for r in sorted(regions)}}
index["build"] = spec["build"]
sys.stdout.write(json.dumps(index, indent=1, sort_keys=False) + "\\n")
`;
const RH = {'na-rh': {body: 'north america rh', members: ['cmc_gem_hrdps'], rh: true}, 'eu-rh': {body: 'europe rh', members: ['dwd_icon_eu'], rh: true}};
const TEMPERATURE = {na: {body: 'north america', members: ['cmc_gem_hrdps']}, eu: {body: 'europe', members: ['dwd_icon_eu', 'metno_nordic_pp']}};
function atmosIndex(entries, patch = {}) {
  const spec = {run: RUN, patch, build: {complete: true, members: {cmc_gem_hrdps: 'ok', dwd_icon_eu: 'ok', metno_nordic_pp: 'ok'},
    samples: {eu: ['dwd_icon_eu', 'metno_nordic_pp'], na: ['cmc_gem_hrdps']}, missing: []}, entries: Object.fromEntries(Object.entries(entries)
    .map(([id, {body, members, rh = false}]) => { const {build, bytes} = layer(body, id, RUN); return [id, {bytes: bytes.length, buildId: build, members, rh}]; }))};
  const done = spawnSync('python3', ['-I', '-c', ATMOS_INDEX, JSON.stringify(spec)], {encoding: 'utf8'});
  assert.equal(done.status, 0, done.stderr);
  return done.stdout;
}
// A store whose run has the temperature layers and, with `rh`, the rh layers beside them (rh headers are version 2,
// which the step never reads), and the index of `entries` in atmos's bytes.
function atmosStore(t, entries, patch) {
  const store = new Store(t); store.liveIndex(RUN);
  for (const [id, {body, rh}] of Object.entries(entries)) {
    const {bytes} = layer(body, id, RUN); if (rh) bytes.writeUInt16LE(2, 4);
    store.put(`runs/${RUN}/members/layer-${id}.bin`, bytes);
  }
  store.put(`runs/${RUN}/members/members-index.json`, atmosIndex(entries, patch));
  return store;
}
const rhRead = calls => calls.filter(line => /-rh\.bin/.test(line) && !line.startsWith('lsf'));

test('a staging index of temperature alone (schema version 1, as atmos writes it) is copied byte for byte, as before', t => {
  const store = atmosStore(t, TEMPERATURE), index = store.get(`runs/${RUN}/members/members-index.json`);
  assert.equal(JSON.parse(index).schemaVersion, 1); assert.match(index, /"lat0": 72\.0,/);
  const before = store.snapshot(), done = store.step('members', LIVE);
  assert.equal(done.code, 0, done.log);
  assert.ok(readFileSync(store.path(copyOf(RUN))).equals(readFileSync(store.path(`runs/${RUN}/members/members-index.json`))));
  assert.equal(done.writes.length, 1); assert.match(done.writes[0], /^copyto \S+ weatherx:.*\/runs\/2026121200\/members\/live-members-index\.json$/);
  assert.match(done.log, /a byte copy of the staging members index, sha256/);
  assert.doesNotMatch(done.log, /another element/);
  const after = store.snapshot(); delete after[copyOf(RUN)]; assert.deepEqual(after, before);
});

test('a staging index with rh entries (schema version 2) goes live as the schema version 1 index of its temperature entries, byte for byte', t => {
  const store = atmosStore(t, {...TEMPERATURE, ...RH}), staged = JSON.parse(store.get(`runs/${RUN}/members/members-index.json`));
  assert.equal(staged.schemaVersion, 2); assert.deepEqual(Object.keys(staged.regions), ['eu', 'eu-rh', 'na', 'na-rh']);
  const before = store.snapshot(), done = store.step('members', LIVE);
  assert.equal(done.code, 0, done.log);
  // exactly the bytes atmos writes for the temperature entries alone (schema version 1, its own index build id, `build` kept)
  assert.equal(store.get(copyOf(RUN)), atmosIndex(TEMPERATURE));
  const copy = JSON.parse(store.get(copyOf(RUN)));
  assert.equal(copy.schemaVersion, 1); assert.deepEqual(Object.keys(copy.regions), ['eu', 'na']); assert.notEqual(copy.buildId, staged.buildId);
  assert.doesNotMatch(store.get(copyOf(RUN)), /rh|relative_humidity|aScalePct/);
  assert.match(done.log, /also lists \["eu-rh","na-rh"\] \(another element\); the live copy holds its temperature entries alone, as schema version 1/);
  assert.match(done.log, /\(the temperature entries alone of the staging members index, as schema version 1, sha256/);
  // the one write is the live index; no rh layer is read, written or copied, and staging is otherwise as it was
  assert.equal(done.writes.length, 1); assert.match(done.writes[0], /^copyto \S+ weatherx:.*\/runs\/2026121200\/members\/live-members-index\.json$/);
  assert.deepEqual(rhRead(done.calls), []);
  const after = store.snapshot(); delete after[copyOf(RUN)]; assert.deepEqual(after, before);
  assert.deepEqual(store.names(`runs/${RUN}/members`).filter(name => name.includes('-rh')), [`runs/${RUN}/members/layer-eu-rh.bin`, `runs/${RUN}/members/layer-na-rh.bin`]);
  // the next slot finds that copy and writes nothing; the copy passes the live record check of step 0
  const again = store.step('members', LIVE);
  assert.equal(again.code, 0, again.log); assert.deepEqual(again.writes, []); assert.match(again.log, /already has this live members index; nothing written/);
  // without its rh layers on staging the temperature copy is the same
  const bare = atmosStore(t, {...TEMPERATURE, ...RH});
  for (const id of Object.keys(RH)) rmSync(bare.path(`runs/${RUN}/members/layer-${id}.bin`));
  assert.equal(bare.step('members', LIVE).code, 0); assert.equal(bare.get(copyOf(RUN)), atmosIndex(TEMPERATURE));
  // one rh entry alone is left out as well
  const one = atmosStore(t, {...TEMPERATURE, 'na-rh': RH['na-rh']});
  assert.equal(one.step('members', LIVE).code, 0); assert.equal(one.get(copyOf(RUN)), atmosIndex(TEMPERATURE));
});

test('a malformed rh entry does not stop the temperature copy; an entry that claims temperature is still checked as one', t => {
  // atmos's readers ignore an entry of another element without touching the others, and the live copy never holds it
  const fine = [{'na-rh': {buildId: null}}, {'na-rh': {buildId: 'not hex'}, 'eu-rh': {key: 'layer-na.bin'}}, {'na-rh': {members: ['a_model_the_record_does_not_allow']}},
    {'na-rh': {aScalePct: null, bytes: 1}}, {'na-rh': {element: 'a_new_element'}}, {'eu-rh': {members: null, key: null}}];
  for (const patch of fine) {
    const store = atmosStore(t, {...TEMPERATURE, ...RH}, patch), before = store.snapshot(), done = store.step('members', LIVE);
    assert.equal(done.code, 0, `${JSON.stringify(patch)}: ${done.log}`);
    assert.equal(store.get(copyOf(RUN)), atmosIndex(TEMPERATURE), JSON.stringify(patch));
    assert.deepEqual(rhRead(done.calls), []);
    const after = store.snapshot(); delete after[copyOf(RUN)]; assert.deepEqual(after, before);
  }
  // an entry without `element` is temperature (atmos's rule), so an "rh" id without it is refused as a temperature id
  const shape = /lists no region, or a layer without its own name or build id/;
  for (const patch of [{'na-rh': {element: null}}, {'na-rh': {element: 'temperature_2m'}}]) {
    const store = atmosStore(t, {...TEMPERATURE, ...RH}, patch);
    unchanged(store, store.step('members', LIVE), store.snapshot(), shape, 1);
  }
  // a broken temperature entry beside rh entries is refused as before
  const broken = atmosStore(t, {...TEMPERATURE, ...RH}, {na: {buildId: ''}});
  unchanged(broken, broken.step('members', LIVE), broken.snapshot(), shape, 1);
  // schema version 2 without an entry of another element is not what atmos writes: refused as before
  const plain = atmosStore(t, TEMPERATURE), name = `runs/${RUN}/members/members-index.json`;
  plain.put(name, plain.get(name).replace('"schemaVersion": 1', '"schemaVersion": 2'));
  unchanged(plain, plain.step('members', LIVE), plain.snapshot(), /is not a members index of schema version 1/, 1);
  // bytes jq would not write back the same (here a number in another notation) are refused, not rewritten
  const odd = atmosStore(t, {...TEMPERATURE, ...RH});
  odd.put(name, odd.get(name).replace('"lat0": 72.0,', '"lat0": 7.2e1,'));
  unchanged(odd, odd.step('members', LIVE), odd.snapshot(), /has entries of another element, and jq does not write it back byte for byte/, 1);
  // a leftover layer of another element that the index does not list costs the temperature nothing (2026-12-20; before, it
  // stopped the copy); a leftover temperature layer still stops it
  for (const id of ['eu-rh', 'eu-wind']) {
    const stray = atmosStore(t, {...TEMPERATURE, 'na-rh': RH['na-rh']});
    stray.put(`runs/${RUN}/members/layer-${id}.bin`, layer('stray', id).bytes);
    assert.equal(stray.step('members', LIVE).code, 0, id); assert.equal(stray.get(copyOf(RUN)), atmosIndex(TEMPERATURE), id);
    // only these two names are known leftovers: anything else unlisted stops the copy
    for (const other of ['as', 'na-gust', 'na-rh-x', 'na-winds', 'abcdefghi-rh']) {
      stray.put(`runs/${RUN}/members/layer-${other}.bin`, Buffer.from('a file nobody lists')); rmSync(stray.path(copyOf(RUN)), {force: true});
      unchanged(stray, stray.step('members', LIVE), stray.snapshot(), /the layers of run 2026121200 .* are not the index's/, 1);
      rmSync(stray.path(`runs/${RUN}/members/layer-${other}.bin`));
    }
  }
});

// ---- the other elements on the live site: a live record of each, by name, then its entries beside the temperature's
const HUMIDITY = {relative_humidity_2m: {suffix: '-rh', scale: 'aScalePct', code: 1, members: ['cmc_gem_hrdps', 'dwd_icon_eu']}};
// atmosStore whose rh layers carry the element code, and the checked records as the record step leaves them
function elementStore(t, entries = {...TEMPERATURE, ...RH}, allowed = HUMIDITY, patch) {
  const store = atmosStore(t, entries, patch);
  for (const [id, {body, rh}] of Object.entries(entries)) if (rh) store.put(`runs/${RUN}/members/layer-${id}.bin`, rhLayer(body, id, {code: rh === 'wind' ? 2 : 1}));
  store.records = value => writeFileSync(join(store.temp, ELEMENTS_ALLOWED), JSON.stringify(value));
  store.records(allowed);
  // what one task=members run does at its end: the temperature's copy, then the other elements
  store.end = (options = {}) => [LIVE, ELEMENTS].map(name => store.step('members', name, {...options, env: {READ_PAUSE: '0', ...options.env}}));
  return store;
}
function rhLayer(body, id, {code = 1, version = 2, run = RUN} = {}) { const {bytes} = layer(body, id, run); bytes.writeUInt16LE(version, 4); bytes[76] = code; return bytes; }
const keys = store => Object.keys(JSON.parse(store.get(copyOf(RUN))).regions);
const schema = store => JSON.parse(store.get(copyOf(RUN))).schemaVersion;

test('with a humidity record the live copy is the staging index byte for byte; the next run writes nothing and reads no body again', t => {
  const store = elementStore(t), [first, second] = store.end();
  assert.deepEqual([first.code, second.code], [0, 0], first.log + second.log);
  assert.equal(store.get(copyOf(RUN)), store.get(`runs/${RUN}/members/members-index.json`));
  assert.deepEqual([schema(store), keys(store)], [2, ['eu', 'eu-rh', 'na', 'na-rh']]);
  assert.equal(second.writes.length, 1); assert.match(second.writes[0], /^copyto \S+ weatherx:.*\/runs\/2026121200\/members\/live-members-index\.json$/);
  const again = store.end();
  assert.deepEqual(again.map(x => [x.code, x.writes]), [[0, []], [0, []]], again.map(x => x.log).join());
  assert.deepEqual(again.flatMap(x => x.calls).filter(line => line.startsWith('cat --offset')), [], 'no layer is read whole again');
});

test('the way back: an emptied humidity record brings the schema version 1 index back with one task=members run, though the switch is still 1', t => {
  const on = {...ON, FUSION_MEMBERS_LAYER_RH: '1'};
  for (const gone of [{}, null]) {                                     // the record empty, or no checked records at all
    const store = elementStore(t); store.end({vars: on});
    assert.equal(schema(store), 2);
    if (gone) store.records(gone); else rmSync(join(store.temp, ELEMENTS_ALLOWED));
    const [first, second] = store.end({vars: on});
    assert.deepEqual([first.code, second.code], [0, 0], first.log + second.log);
    assert.equal(store.get(copyOf(RUN)), atmosIndex(TEMPERATURE), 'exactly the index an older card reads');
    assert.equal(schema(store), 1);
    assert.deepEqual(store.end({vars: on}).flatMap(x => x.writes), []);
  }
  // the live index still names an older run: that run's copy goes back too, though the day's step writes none
  const store = elementStore(t); store.end({vars: on});
  store.put(copyOf(YESTERDAY), store.get(copyOf(RUN)).replaceAll(RUN, YESTERDAY)); store.liveIndex(YESTERDAY); store.records({});
  const done = store.end({vars: on});
  assert.deepEqual(done.map(x => x.code), [0, 0], done.map(x => x.log).join());
  assert.equal(store.get(copyOf(RUN)), atmosIndex(TEMPERATURE));
  assert.equal(store.get(copyOf(YESTERDAY)), atmosIndex(TEMPERATURE).replaceAll(RUN, YESTERDAY), 'byte for byte what atmos writes for that run');
});

test('an entry the record does not name stays out: another model, another element, a wind entry without a wind record, a malformed one', t => {
  const only = {relative_humidity_2m: {...HUMIDITY.relative_humidity_2m, members: ['cmc_gem_hrdps']}};
  const store = elementStore(t, undefined, only); assert.deepEqual(store.end().map(x => x.code), [0, 0]);
  assert.deepEqual(keys(store), ['eu', 'na', 'na-rh']);
  const copy = JSON.parse(store.get(copyOf(RUN)));
  assert.equal(copy.buildId, md(Object.keys(copy.regions).map(id => `${id}:${copy.regions[id].buildId}\n`).join('')), 'the build id covers the entries left');
  for (const patch of [{element: 'wind_speed_10m'}, {element: 'a_new_element'}, {element: 5}, {aScalePct: 0.1}, {aScalePct: null}, {key: 'layer-na.bin'}, {buildId: 'not hex'}, {members: []}, {members: [7]}, {members: null}]) {
    const odd = elementStore(t, undefined, HUMIDITY, {'na-rh': patch}), done = odd.end();
    assert.deepEqual(done.map(x => x.code), [0, 0], `${JSON.stringify(patch)} ${done.map(x => x.log).join()}`);
    assert.deepEqual(keys(odd), ['eu', 'eu-rh', 'na'], JSON.stringify(patch));
  }
});

test('a humidity layer that is not the listed one stays out, the step fails, and the temperature and the other entry are live', t => {
  const name = `runs/${RUN}/members/layer-na-rh.bin`, body = RH['na-rh'].body;
  const bad = [[store => rmSync(store.path(name)), /not on staging with the listed size/], [store => store.put(name, rhLayer(body, 'na-rh', {code: 2})), /names another element/],
    [store => store.put(name, rhLayer(body, 'na-rh', {version: 1})), /not one of this entry and run/], [store => store.put(name, rhLayer(body, 'na-rh', {run: YESTERDAY})), /not one of this entry and run/],
    [store => store.put(name, rhLayer(body.replace('n', 'm'), 'na-rh')), /not of the build the index names/],
    [store => { const bytes = rhLayer(body, 'na-rh'); bytes[bytes.length - 1] ^= 1; store.put(name, bytes); }, /its body, as read, is not the build/]];
  for (const [change, why] of bad) {
    const store = elementStore(t); change(store);
    const [first, second] = store.end();
    assert.deepEqual([first.code, second.code], [0, 1], first.log + second.log); assert.match(second.log, why);
    assert.deepEqual(keys(store), ['eu', 'eu-rh', 'na']);
  }
});

test('the way back survives a bad read: one, cut-off or timed-out reads, and reads that never come back leave a good copy, never none', t => {
  const v1 = atmosIndex(TEMPERATURE), back = (env, fake = {}) => {
    const store = elementStore(t); store.end(); const v2 = store.get(copyOf(RUN)); store.records({});
    const done = store.step('members', ELEMENTS, {...fake, env: {READ_PAUSE: '0', ...env}});
    assert.deepEqual(done.writes.filter(line => line.startsWith('deletefile')), [], 'nothing is removed');
    return {store, v2, done, now: store.get(copyOf(RUN))};
  };
  for (const mode of ['fail', 'short', 'timeout']) for (const count of [1, 2, 3]) {
    const {done, now} = back({FAKE_BACK: `${mode}:${count}`});
    assert.deepEqual([done.code, now], [0, v1], `${mode} ${count}: ${done.log}`); assert.equal(done.writes.length, 1);
  }
  for (const mode of ['fail', 'timeout', 'short']) {                  // it never reads back: what was written stays, loudly
    const {store, done, now} = back({FAKE_BACK: `${mode}:99`});
    assert.deepEqual([done.code, now], [1, v1], done.log); assert.match(done.log, /::error::.*could not be read back in four tries, so nothing is removed/);
    assert.deepEqual(store.end().map(x => [x.code, x.writes]), [[0, []], [0, []]], 'the next run finds it right');
  }
  const {store, v2, done, now} = back({}, {fail: 'copyto '});          // the write itself failed: the copy from before stands
  assert.deepEqual([done.code, now], [1, v2]); assert.match(done.log, /still the one from before: the new one was not written\. It stays/);
  assert.deepEqual(store.end().map(x => x.code), [0, 0]); assert.equal(store.get(copyOf(RUN)), v1);
});

test('bytes proven wrong are replaced by the temperature alone; only if that is wrong as well is the copy removed', t => {
  const wrong = spoils => { const store = elementStore(t); store.step('members', LIVE); return [store, store.step('members', ELEMENTS, {spoil: 'live-members-index.json', env: {READ_PAUSE: '0', FAKE_SPOILS: spoils}})]; };
  const [once, first] = wrong('1');
  assert.equal(first.code, 1); assert.match(first.log, /the temperature alone is written back/); assert.equal(once.get(copyOf(RUN)), atmosIndex(TEMPERATURE));
  assert.deepEqual(first.writes.map(line => line.split(' ')[0]), ['copyto', 'copyto']);
  assert.deepEqual(once.end().map(x => x.code), [0, 0]); assert.equal(schema(once), 2, 'the next run brings the humidity back');
  const [twice, second] = wrong('9');
  assert.equal(second.code, 1); assert.match(second.log, /wrong twice over; it is removed/); assert.equal(twice.get(copyOf(RUN)), null);
  assert.deepEqual(second.writes.map(line => line.split(' ')[0]), ['copyto', 'copyto', 'deletefile']);
});

test('a step killed around its write leaves a whole copy; without a copy of the temperature nothing is written', t => {
  for (const kill of ['1:before', '1:after']) {
    const store = elementStore(t); store.end(); const v2 = store.get(copyOf(RUN)); store.records({});
    store.step('members', ELEMENTS, {kill, env: {READ_PAUSE: '0'}});
    assert.equal(store.get(copyOf(RUN)), kill === '1:before' ? v2 : atmosIndex(TEMPERATURE), kill);
    assert.deepEqual(store.end().map(x => x.code), [0, 0]); assert.equal(store.get(copyOf(RUN)), atmosIndex(TEMPERATURE));
  }
  const none = elementStore(t), snapshot = none.snapshot();
  unchanged(none, none.step('members', ELEMENTS), snapshot, /has no live members index, so no other element goes live/, 0);
  assert.equal(elementStore(t).step('members', ELEMENTS, {vars: {...ON, FUSION_MEMBERS_LAYER_LIVE_SERVE: ''}}).ran, false);
});

const WIND = {'na-wind': {body: 'north america wind', members: ['cmc_gem_hrdps'], rh: 'wind'}, 'eu-wind': {body: 'europe wind', members: ['metno_nordic_pp'], rh: 'wind'}};
const WIND_RECORD = {wind_speed_10m: {suffix: '-wind', scale: 'aScaleMs', code: 2, members: ['cmc_gem_hrdps', 'metno_nordic_pp']}};
test('wind goes live only with a record of wind by name: humidity\'s record alone never lets it in, and each element comes and goes alone', t => {
  const all = {...TEMPERATURE, ...RH, ...WIND}, store = elementStore(t, all, HUMIDITY);
  assert.deepEqual(store.end().map(x => x.code), [0, 0]);
  assert.deepEqual(keys(store), ['eu', 'eu-rh', 'na', 'na-rh']);
  store.records({...HUMIDITY, ...WIND_RECORD}); assert.deepEqual(store.end().map(x => x.code), [0, 0]);
  assert.equal(store.get(copyOf(RUN)), store.get(`runs/${RUN}/members/members-index.json`));
  store.records(WIND_RECORD); assert.deepEqual(store.end().map(x => x.code), [0, 0]);
  assert.deepEqual(keys(store), ['eu', 'eu-wind', 'na', 'na-wind']);
  store.records({}); assert.deepEqual(store.end().map(x => x.code), [0, 0]);
  assert.equal(store.get(copyOf(RUN)), atmosIndex(TEMPERATURE));
  // a plain region name hides nothing: the element decides, not the name
  const hidden = elementStore(t, {...TEMPERATURE, nawind: {...WIND['na-wind']}}, {...HUMIDITY, ...WIND_RECORD});
  assert.deepEqual(hidden.end().map(x => x.code), [0, 0]); assert.deepEqual(keys(hidden), ['eu', 'na']);
});

test('the record step: no record, an empty one and a valid one; one that is not valid, names another element or a model outside the temperature record allows nothing and fails', t => {
  const file = 'ops/fusion/members-layer-live-rh.v1.json', good = {schemaVersion: 1, target: 'live', element: 'relative_humidity_2m', members: ['cmc_gem_hrdps']};
  const run = record => {
    const store = new Store(t), git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {cwd: store.temp}).status, 0, args.join(' '));
    git('init', '-q'); mkdirSync(join(store.temp, 'ops/fusion'), {recursive: true}); writeFileSync(join(store.temp, 'README'), 'x');
    if (record !== null) writeFileSync(join(store.temp, file), typeof record === 'string' ? record : JSON.stringify(record));
    git('add', 'README', 'ops'); git('commit', '-qm', 'x');
    const done = store.step('members', ELEMENTS_RECORD);
    return [done.code, JSON.parse(readFileSync(join(store.temp, ELEMENTS_ALLOWED), 'utf8'))];
  };
  assert.deepEqual(run(null), [0, {}]);
  assert.deepEqual(run({...good, members: []}), [0, {}]);
  assert.deepEqual(run(good), [0, {relative_humidity_2m: {suffix: '-rh', scale: 'aScalePct', code: 1, members: ['cmc_gem_hrdps']}}]);
  for (const bad of ['{', {...good, target: 'staging'}, {...good, element: 'wind_speed_10m'}, {...good, schemaVersion: 2}, {...good, members: ['cmc_gem_hrdps', 'cmc_gem_hrdps']}, {...good, members: ['a_model_only_here']}]) {
    assert.deepEqual(run(bad), [1, {}], JSON.stringify(bad));
  }
});

test('with the committed records empty or missing, every entry of another element is dropped, whatever the switches say', t => {
  // the real record step on a checkout, then both live steps: the lock the server relies on (it goes by the live index alone)
  const extra = {...RH, 'na-wind': {body: 'north america wind', members: ['cmc_gem_hrdps'], rh: true}};
  for (const records of [{}, {rh: 'relative_humidity_2m'}, {rh: 'relative_humidity_2m', wind: 'wind_speed_10m'}]) {
    const store = elementStore(t, {...TEMPERATURE, ...extra}, HUMIDITY, {'na-wind': {element: 'wind_speed_10m', aScalePct: null, aScaleMs: 0.01}});
    const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {cwd: store.temp}).status, 0, args.join(' '));
    git('init', '-q'); mkdirSync(join(store.temp, 'ops/fusion'), {recursive: true}); writeFileSync(join(store.temp, 'ops/README'), 'x');
    for (const [name, element] of Object.entries(records)) writeFileSync(join(store.temp, `ops/fusion/members-layer-live-${name}.v1.json`), JSON.stringify({schemaVersion: 1, target: 'live', element, members: []}));
    git('add', 'ops'); git('commit', '-qm', 'x');
    const vars = {...ON, FUSION_MEMBERS_LAYER_RH: '1', FUSION_MEMBERS_LAYER_WIND: '1'};
    const done = [LIVE, ELEMENTS_RECORD, ELEMENTS].map(name => store.step('members', name, {vars}));
    assert.deepEqual(done.map(x => x.code), [0, 0, 0], done.map(x => x.log).join());
    assert.equal(store.get(copyOf(RUN)), atmosIndex(TEMPERATURE), JSON.stringify(records));
  }
});

test('the switch of relative humidity is only ever the repository variable, and its history asks for it', () => {
  for (const job of ['members', 'members-backfill']) assert.equal(jobs[job].env.FUSION_MEMBERS_LAYER_RH, '${{ vars.FUSION_MEMBERS_LAYER_RH }}');
  const source = readFileSync(new URL('../.github/workflows/fusion-learned.yml', import.meta.url), 'utf8');
  assert.equal((source.match(/FUSION_MEMBERS_LAYER_RH\s*[:=]/g) || []).length, 2, 'set nowhere else');
  const step = jobs['members-backfill'].steps[0], ask = (ELEMENT, rh) => spawnSync('/bin/bash', ['-e', '-c', step.run], {encoding: 'utf8', env: {PATH: process.env.PATH, FUSION_LEARNED_BAKE: '1',
    FUSION_MEMBERS_LAYER: '1', GITHUB_REF: 'refs/heads/main', MEMBERS_PREFIX: 'a', FUSION_LEARNED_R2_PREFIX: 'b', HAVE_DEPLOY_KEY: 'true', HAVE_R2_KEY: 'true', FUSION_LEARNED_ACCOUNT_PAID: '1',
    RUNS: '25', ELEMENT, FUSION_MEMBERS_LAYER_RH: rh, GITHUB_ENV: '/dev/null'}}).status;
  assert.equal(jobs.members.env.FUSION_MEMBERS_LAYER_WIND, '${{ vars.FUSION_MEMBERS_LAYER_WIND }}'); assert.equal(ask('wind', '1'), 1, 'wind asks for its own switch');
  assert.deepEqual([ask('', ''), ask('temperature', ''), ask('humidity', ''), ask('humidity', '1'), ask('rain', '1')], [0, 0, 1, 0, 1]);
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

test('the temperature\'s live copy survives a bad read: what was written or what stood there stays, never none', t => {
  // a run with a copy already live (one layer), and a fuller build of it on staging
  const full = () => { const store = new Store(t); store.liveIndex(RUN); store.layers(RUN, {na: 'north america'}); assert.equal(store.step('members', LIVE).code, 0);
    const old = store.get(copyOf(RUN)); store.layers(RUN, {na: 'north america', eu: 'europe'}); return [store, old, store.get(`runs/${RUN}/members/members-index.json`)]; };
  const gone = done => done.writes.filter(line => line.startsWith('deletefile'));
  for (const mode of ['fail', 'short', 'timeout']) for (const count of [1, 2, 3]) {
    const [store, , fresh] = full(), done = store.step('members', LIVE, {env: {FAKE_BACK: `${mode}:${count}`}});
    assert.deepEqual([done.code, store.get(copyOf(RUN)), gone(done)], [0, fresh, []], `${mode} ${count}: ${done.log}`);
  }
  for (const mode of ['fail', 'short', 'timeout']) {
    const [store, , fresh] = full(), done = store.step('members', LIVE, {env: {FAKE_BACK: `${mode}:99`}});
    assert.deepEqual([done.code, store.get(copyOf(RUN)), gone(done)], [1, fresh, []], done.log); assert.match(done.log, /::error::.*could not be read back in four tries, so nothing is removed/);
    const next = store.step('members', LIVE); assert.deepEqual([next.code, next.writes], [0, []], next.log);
  }
  const [store, old, fresh] = full(), done = store.step('members', LIVE, {fail: 'copyto '});
  assert.deepEqual([done.code, store.get(copyOf(RUN)), gone(done)], [1, old, []]); assert.match(done.log, /was not written; what stood there before stays/);
  assert.equal(store.step('members', LIVE).code, 0); assert.equal(store.get(copyOf(RUN)), fresh);
});

test('a live copy proven wrong is written once more, and removed only if it is wrong again', t => {
  const once = ready(t), first = once.step('members', LIVE, {spoil: 'live-members-index.json', env: {FAKE_SPOILS: '1'}});
  assert.equal(first.code, 0, first.log); assert.match(first.log, /::warning::.*is not what was written \(try 1 of 2\)/);
  assert.equal(once.get(copyOf(RUN)), once.get(`runs/${RUN}/members/members-index.json`));
  const store = ready(t), before = store.snapshot(), done = store.step('members', LIVE, {spoil: 'live-members-index.json'});
  assert.equal(done.code, 1); assert.match(done.log, /does not read back as written, twice over; it is removed/);
  assert.deepEqual(store.snapshot(), before); assert.deepEqual(done.writes.map(line => line.split(' ')[0]), ['copyto', 'copyto', 'deletefile']);
});

test('a copy with a model that must not be live goes at once, on the first read; a read cut off never removes an allowed one', t => {
  const reads = done => done.calls.filter(line => /^cat .*live-members-index\.json$/.test(line) && line.includes(YESTERDAY)).length;
  const at = members => { const store = ready(t), index = JSON.parse(store.get(`runs/${RUN}/members/members-index.json`)); index.regions.na.members = members; store.put(copyOf(YESTERDAY), index); return store; };
  const bad = at(['a_model_not_allowed']), gone = bad.step('members', LIVE);
  assert.equal(gone.code, 0, gone.log); assert.equal(bad.get(copyOf(YESTERDAY)), null); assert.equal(reads(gone), 1, 'no second look');
  assert.match(gone.log, /removed: the live members index of run 2026121100, because it names a model the live record does not allow/);
  assert.ok(gone.calls.findIndex(line => line.startsWith('deletefile') && line.includes(YESTERDAY)) < gone.calls.findIndex(line => line.startsWith('copyto')), 'before anything is written');
  // even if the write after it goes wrong, the forbidden copy of the day's own run is gone and never put back
  const own = ready(t), index = JSON.parse(own.get(`runs/${RUN}/members/members-index.json`)); index.regions.na.members = ['a_model_not_allowed']; own.put(copyOf(RUN), index);
  const failed = own.step('members', LIVE, {fail: 'copyto '}); assert.equal(failed.code, 1, failed.log); assert.equal(own.get(copyOf(RUN)), null);
  // an allowed copy whose first reads are cut off, each elsewhere, stays; the same for a read that fails
  for (const mode of ['short', 'fail', 'timeout']) {
    const fine = at(['cmc_gem_hrdps']), kept = fine.get(copyOf(YESTERDAY)), done = fine.step('members', LIVE, {env: {FAKE_LOOK: `${mode}:3`}});
    assert.equal(done.code, 0, done.log); assert.equal(fine.get(copyOf(YESTERDAY)), kept); assert.equal(reads(done), 4);
    const never = at(['cmc_gem_hrdps']), left = never.step('members', LIVE, {env: {FAKE_LOOK: `${mode}:99`}});
    assert.equal(left.code, 1); assert.match(left.log, /run 2026121100 could not be checked against the live record or removed/); assert.equal(never.get(copyOf(YESTERDAY)), kept); assert.deepEqual(left.writes, []);
  }
  // an emptied record takes every copy at once and unread, so a copy that cannot be read goes as well
  for (const look of ['', 'fail:99', 'timeout:99', 'empty:99']) {
    const none = at(['cmc_gem_hrdps']); none.allow([]); none.put(copyOf(OLD), 'not json');
    const cleared = none.step('members', LIVE, {env: {FAKE_LOOK: look}}); assert.equal(cleared.code, 0, cleared.log);
    assert.deepEqual(cleared.calls.filter(line => /^cat .*live-members-index/.test(line)), [], 'nothing is read');
    for (const run of [YESTERDAY, OLD]) assert.equal(none.get(copyOf(run)), null, look);
  }
});

test('both live steps look and read back with the same lines', () => {
  for (const start of ['stands\\(\\) \\{\\n', 'shape=[^\\n]*\\n(?:#[^\\n]*\\n)*look\\(\\) \\{\\n']) {
    const of = name => new RegExp(`\\n${start}[\\s\\S]*?\\n\\}\\n`).exec(`\n${jobs.members.steps.find(step => step.name === name).run}`)[0];
    assert.equal(of(LIVE), of(ELEMENTS));
  }
});

test('a read cut off or empty that reports success never passes for a copy of the temperature alone: forbidden humidity goes, or the step fails', t => {
  // yesterday's copy holds humidity that no record allows any more; the live index still names that run
  const held = () => { const store = elementStore(t); store.end(); const v2 = store.get(copyOf(RUN)).replaceAll(RUN, YESTERDAY);
    store.put(copyOf(YESTERDAY), v2); store.liveIndex(YESTERDAY); store.records({}); return [store, v2]; };
  const v1 = atmosIndex(TEMPERATURE).replaceAll(RUN, YESTERDAY), alone = /the live copies hold the temperature alone/;
  for (const mode of ['short', 'empty', 'fail', 'timeout']) {
    const [store] = held(), done = store.step('members', ELEMENTS, {env: {FAKE_LOOK: `${mode}:1`}});
    assert.deepEqual([done.code, store.get(copyOf(YESTERDAY))], [0, v1], `${mode}: ${done.log}`); assert.match(done.log, alone);
    const [never, v2] = held(), left = never.step('members', ELEMENTS, {env: {FAKE_LOOK: `${mode}:99`}});
    assert.deepEqual([left.code, never.get(copyOf(YESTERDAY))], [1, v2], `${mode}: ${left.log}`);
    assert.match(left.log, /::error::the live members index of run 2026121100 could not be read whole .* may still be live there/); assert.doesNotMatch(left.log, alone);
    assert.equal(never.get(copyOf(RUN)), atmosIndex(TEMPERATURE), 'the other copies are put right all the same');
    assert.deepEqual(left.writes.filter(line => line.startsWith('deletefile')), [], 'and nothing is removed: its temperature may be live');
    assert.deepEqual(never.end().map(x => x.code), [0, 0]); assert.equal(never.get(copyOf(YESTERDAY)), v1, 'the next run finishes it');
  }
  // a copy that says schema version 1 and still names another element is no copy of the temperature alone either
  const [odd, v2] = held(); odd.put(copyOf(YESTERDAY), v2.replace('"schemaVersion": 2', '"schemaVersion": 1'));
  assert.equal(odd.step('members', ELEMENTS).code, 0); assert.equal(odd.get(copyOf(YESTERDAY)), v1);
});

// The members job from its staging question to its end; what Python would do between them is given as outputs.
function membersJob(store, {vars = ON, layer = false, failed = false, issued = 'true'} = {}) {
  const steps = {issued: {outputs: {exists: issued}}};
  const has = store.step('members', SERVED, {vars, steps});
  steps.served = {outputs: has.outputs};
  steps.todo = {outputs: has.ran ? {layer: String(has.outputs.has !== 'true' && layer), work: String(layer)} : {}};
  steps.daily = {outcome: failed ? 'failure' : layer ? 'success' : 'skipped'};
  const results = {has};
  let success = !failed;
  for (const [key, name] of [['fuller', FULLER], ['serve', SERVE_LAYER], ['live', LIVE], ['withdraw', WITHDRAW]]) {
    results[key] = store.step('members', name, {vars, steps, success});
    if (key === 'fuller') steps.fuller = {outputs: results.fuller.outputs};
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
  const stopped = store.step('members', SERVE_LAYER, {steps: {served: {outputs: {publish: 'true'}}, todo: {outputs: {layer: 'true'}}, daily: {outcome: 'success'}, fuller: {outputs: {publish: 'true'}}}, fail: 'copyto .*members-index'});
  assert.equal(stopped.code, 1);
  assert.match(store.step('members', LIVE).log, /Staging has no members layer/);
  assert.equal(store.get(copyOf(RUN)), first, 'the older copy names a build whose layer header no longer matches: the card refuses it');
  const done = membersJob(store, {layer: true});
  assert.equal(done.live.code, 0, done.live.log);
  assert.notEqual(store.get(copyOf(RUN)), first);
  assert.equal(store.get(copyOf(RUN)), store.get(`runs/${RUN}/members/members-index.json`));
});

// One slot of the members job with every step that decides something run for real; only the build itself is given:
// `regions` {id: {body, members}} of what would be built, null for no layer at all. `marked` false: an index as before.
const WHOLE = {na: {body: 'north america', members: ['cmc_gem_hrdps']}, eu: {body: 'europe', members: ['dwd_icon_eu']}};
const PART = {eu: WHOLE.eu};
function slot(store, regions, {marked = true, vars = ON, env = {}, serve = {}, ...fake} = {}) {
  const steps = {issued: {outputs: {exists: 'true'}}}, results = {};
  let success = true;
  const run = (key, name, extra = {}) => {
    const done = results[key] = store.step('members', name, {vars, steps, success, ...extra, env: {...env, ...extra.env}});
    steps[key] = {outputs: done.outputs, outcome: !done.ran ? 'skipped' : done.code ? 'failure' : 'success'}; success = success && done.code === 0;
  };
  rmSync(join(store.temp, 'members'), {recursive: true, force: true});
  run('served', SERVED, fake); run('todo', TODO);
  results.built = success && steps.todo.outputs.layer === 'true';
  steps.daily = {outcome: success && steps.todo.outputs.work === 'true' ? 'success' : 'skipped'};
  if (results.built && regions) {
    build(store, RUN, Object.fromEntries(Object.entries(regions).map(([id, {body}]) => [id, body])));
    const file = join(store.temp, 'members/out', RUN, 'members/members-index.json'), index = JSON.parse(readFileSync(file, 'utf8'));
    for (const [id, {members, element}] of Object.entries(regions)) { index.regions[id].members = members; if (element) index.regions[id].element = element; }
    if (marked) index.build = record(regions);
    writeFileSync(file, text(index));
  }
  run('fuller', FULLER); run('serve', SERVE_LAYER, serve); run('live', LIVE);
  return results;
}
function record(regions) {
  const plan = Object.entries(WHOLE).flatMap(([region, {members}]) => members.map(member => ({region, member})));
  const missing = plan.filter(({region, member}) => !regions[region]?.members.includes(member)).map(entry => ({...entry, why: 'error'}));
  return {complete: !missing.length, members: Object.fromEntries(plan.map(({member}) => [member, 'ok'])),
    samples: Object.fromEntries(Object.entries(regions).filter(([, {element}]) => !element).map(([id, {members}]) => [id, members])), missing};      // the temperature's alone, as atmos
}
const indexName = `runs/${RUN}/members/members-index.json`;
const published = store => Object.keys(JSON.parse(store.get(indexName)).regions).sort();
const first = (t, regions, options) => { const store = new Store(t, options); store.liveIndex(RUN); assert.equal(slot(store, regions).live.code, 0); return store; };

test('a run whose published index is incomplete is built again at a later slot, and the live copy follows in the same job', t => {
  for (const missing of [0, 3, 4]) {
    const store = first(t, PART, {missing});
    assert.deepEqual(published(store), ['eu'], 'a partial build is published');
    assert.equal(store.get(copyOf(RUN)), store.get(indexName));
    const again = slot(store, WHOLE);
    assert.equal(again.built, true); assert.match(again.todo.log, /incomplete; it is built again/);
    assert.deepEqual(published(store), ['eu', 'na']);
    assert.equal(again.live.code, 0, again.live.log); assert.equal(store.get(copyOf(RUN)), store.get(indexName), 'the live copy is the new index');
    const before = store.snapshot(), last = slot(store, WHOLE);
    assert.equal(last.built, false, 'a complete one is not built again'); assert.deepEqual(store.snapshot(), before);
    assert.equal(last.fuller.ran, false); assert.equal(last.serve.ran, false);
  }
});

test('a poorer build never replaces a fuller one; one that is as complete does', t => {
  const two = {...PART, eu: {body: 'europe with two', members: ['dwd_icon_eu', 'metno_nordic_pp']}};
  for (const [had, now] of [[two, PART], [two, {na: WHOLE.na}], [PART, {na: WHOLE.na}], [PART, {eu: {body: 'other', members: ['metno_nordic_pp']}, na: WHOLE.na}]]) {
    const store = first(t, had), before = store.snapshot(), done = slot(store, now);
    assert.equal(done.built, true); assert.equal(done.fuller.code, 0, done.fuller.log); assert.match(done.fuller.log, /the published one stays/);
    assert.equal(done.serve.ran, false); assert.equal(done.live.code, 0, done.live.log); assert.deepEqual(store.snapshot(), before);
  }
  const store = first(t, PART), done = slot(store, {eu: {body: 'europe, newer', members: ['dwd_icon_eu']}});
  assert.equal(done.serve.ran, true); assert.equal(store.get(copyOf(RUN)), store.get(indexName));
  assert.equal(JSON.parse(store.get(indexName)).regions.eu.buildId, layer('europe, newer', 'eu').build);
  const none = first(t, PART), same = none.snapshot(), nothing = slot(none, null);                      // the rebuild made no layer at all
  assert.equal(nothing.serve.code, 0); assert.match(nothing.serve.log, /nothing served/); assert.deepEqual(none.snapshot(), same);
});

test('an index that does not say whether it is complete, or an atmos without the two commands, is treated as before', t => {
  for (const [marked, atmos] of [[false, ''], [false, 'before'], [true, 'before']]) {
    const store = new Store(t), env = {FAKE_ATMOS: atmos}; store.liveIndex(RUN);
    const built = slot(store, PART, {marked, env});
    assert.equal(built.built, true); assert.equal(built.serve.code, 0, built.serve.log); assert.deepEqual(published(store), ['eu'], 'no index yet: built and published');
    const before = store.snapshot(), again = slot(store, WHOLE, {marked, env});
    assert.equal(again.todo.code, 0, again.todo.log); assert.doesNotMatch(again.todo.log, /::warning::/); assert.equal(again.built, false, 'the run is on staging: not built again'); assert.deepEqual(store.snapshot(), before);
    assert.equal(again.live.code, 0);
  }
  const other = new Store(t); other.put(indexName, {...membersIndex(YESTERDAY, {}), runId: YESTERDAY});   // an index of another run counts as none
  assert.equal(slot(other, WHOLE, {env: {FAKE_ATMOS: 'before'}}).serve.code, 0); assert.deepEqual(published(other), ['eu', 'na']);
});

test('a published index that cannot be read is not taken for an absent one: nothing is built or published, the ingest goes on', t => {
  for (const fake of [{fail: 'cat .*members-index'}, {short: 'cat .*members-index'}]) {
    const store = first(t, PART), before = store.snapshot(), done = slot(store, WHOLE, fake);
    assert.equal(done.served.code, 0); assert.match(done.served.log, /could not be read \(rclone exit 1\)/); assert.equal(done.served.outputs.has, 'true');
    assert.equal(done.todo.outputs.ingest, 'true'); assert.equal(done.built, false); assert.doesNotMatch(done.todo.calls.join('\n'), /needs-build/);
    assert.deepEqual(store.snapshot(), before);
    assert.equal(slot(store, WHOLE).serve.code, 0); assert.deepEqual(published(store), ['eu', 'na'], 'the next slot brings it');
  }
});

test('a command that crashes changes nothing on staging: no rebuild without an answer, no publishing without one', t => {
  const store = first(t, PART), before = store.snapshot();
  const asked = slot(store, WHOLE, {env: {FAKE_BREAK: 'needs-build'}});
  assert.equal(asked.todo.code, 0); assert.match(asked.todo.log, /needs-build failed/); assert.equal(asked.built, false); assert.deepEqual(store.snapshot(), before);
  const compared = slot(store, WHOLE, {env: {FAKE_BREAK: 'may-publish'}});
  assert.equal(compared.fuller.code, 1); assert.match(compared.fuller.log, /may-publish failed \(exit 1\); nothing is published/);
  assert.equal(compared.serve.ran, false); assert.equal(compared.live.code, 0, 'the live copy of the older build stays'); assert.deepEqual(store.snapshot(), before);
});

// What a reader finds: the index on staging, if there is one, lists exactly the layers beside it and each is the listed
// build; and whatever the live copy still names is either that very build or a layer whose header tells the card (which
// compares it with the index, and ties every row it reads to that header) to show the learned value alone.
function trusted(store, why) {
  const files = store.names(`runs/${RUN}/members`).filter(name => /layer-[a-z]+\.bin$/.test(name)).map(name => name.replace(/.*layer-(.*)\.bin/, '$1')).sort();
  const holds = (region, {buildId}) => {
    if (!files.includes(region)) return false;
    const bytes = readFileSync(store.path(`runs/${RUN}/members/layer-${region}.bin`)), named = bytes.subarray(60, 76).toString('hex');
    assert.equal(named, md(bytes.subarray(80)), `${why}: the header of ${region} is its body's`);
    return named === buildId;
  };
  const index = store.get(indexName);
  if (index) {
    const {regions} = JSON.parse(index);
    assert.deepEqual(files, Object.keys(regions).sort(), `${why}: the index lists the layers there are`);
    for (const [region, entry] of Object.entries(regions)) assert.ok(holds(region, entry), `${why}: ${region} is the build the index names`);
  }
  const copy = store.get(copyOf(RUN));
  return {index: index !== null, live: copy ? Object.entries(JSON.parse(copy).regions).filter(([region, entry]) => holds(region, entry)).map(([region]) => region).sort() : []};
}
const NEWER = {na: WHOLE.na, eu: {body: 'europe, newer', members: ['dwd_icon_eu']}}, LATER = {eu: {body: 'europe, later', members: ['dwd_icon_eu']}};

test('a stop between the layers leaves no index: the run is built again, also past the hour after which nothing more is waited for', t => {
  const store = first(t, PART), copy = store.get(copyOf(RUN));
  const stopped = slot(store, NEWER, {serve: {fail: 'copyto .*layer-na'}});
  assert.equal(stopped.serve.code, 1); assert.equal(store.get(indexName), null);
  assert.equal(stopped.live.code, 0); assert.match(stopped.live.log, /Staging has no members layer of run/);
  assert.equal(store.get(copyOf(RUN)), copy); assert.deepEqual(trusted(store, 'stopped'), {index: false, live: []}, 'the older live copy names a layer that is gone');
  const next = slot(store, NEWER, {env: {FAKE_LATE: '1'}});
  assert.equal(next.built, true); assert.doesNotMatch(next.todo.calls.join('\n'), /needs-build/, 'there is no index to ask about');
  assert.equal(next.live.code, 0, next.live.log); assert.deepEqual(trusted(store, 'mended'), {index: true, live: ['eu', 'na']});
});

test('after a stop the next build is published even if it is poorer: the fuller one is no longer there to protect', t => {
  const two = {eu: {body: 'europe with two', members: ['dwd_icon_eu', 'metno_nordic_pp']}}, store = first(t, two);
  assert.equal(slot(store, {...two, eu: {...two.eu, body: 'again'}, na: WHOLE.na}, {serve: {fail: 'copyto .*layer-na'}}).serve.code, 1);
  const next = slot(store, PART);
  assert.equal(next.fuller.outputs.publish, 'true'); assert.equal(next.serve.code, 0, next.serve.log); assert.equal(next.live.code, 0, next.live.log);
  assert.deepEqual(trusted(store, 'poorer'), {index: true, live: ['eu']}); assert.equal(store.get(copyOf(RUN)), store.get(indexName));
});

test('a layer the new index does not list is removed, so a partial build after a stop reaches the live site', t => {
  const store = first(t, PART);
  assert.equal(slot(store, NEWER, {serve: {fail: 'copyto .*members-index'}}).serve.code, 1);
  assert.ok(store.get(`runs/${RUN}/members/layer-na.bin`)); assert.equal(store.get(indexName), null);
  store.put(`runs/${RUN}/members/layer-na.bin.old`, 'not a layer name');
  for (const regions of [LATER, PART]) {
    const next = slot(store, regions);
    assert.equal(next.serve.code, 0, next.serve.log); assert.equal(next.live.code, 0, next.live.log); assert.deepEqual(published(store), ['eu']);
    assert.equal(store.get(`runs/${RUN}/members/layer-na.bin`), null); assert.deepEqual(trusted(store, 'partial'), {index: true, live: ['eu']});
  }
  assert.ok(store.get(`runs/${RUN}/members/layer-na.bin.old`), 'nothing but layer files is removed');
});

// An rh layer of an earlier build (atmos format v2) that the new build has not: removed with the other unlisted layers, so
// the live step's layer check never refuses the temperature copy for it. One the new index lists stays.
const NA_RH = {body: 'north america rh', members: ['cmc_gem_hrdps'], element: 'relative_humidity_2m'};
const removed = done => done.serve.writes.filter(line => line.startsWith('deletefile ')).map(line => line.replace(/.*\//, '')).sort();
for (const kind of ['rh', 'wind']) test(`a leftover ${kind} layer the new index does not list never costs the temperature, and goes with the other unlisted layers`, t => {
  const store = first(t, PART);
  for (const id of [`na-${kind}`, `eu-${kind}`]) store.put(`runs/${RUN}/members/layer-${id}.bin`, layer(`stale ${id}`, id).bytes);
  const stale = store.step('members', LIVE);
  assert.equal(stale.code, 0, stale.log); assert.equal(store.get(copyOf(RUN)), store.get(indexName), 'the temperature is live beside it');
  const next = slot(store, WHOLE);
  assert.equal(next.serve.code, 0, next.serve.log); assert.deepEqual(published(store), ['eu', 'na']);
  assert.deepEqual(removed(next), [`layer-eu-${kind}.bin`, `layer-na-${kind}.bin`, 'members-index.json']);
  assert.match(next.serve.log, new RegExp(`removed: layer-na-${kind}\\.bin, which the new index does not list`));
  assert.deepEqual(store.names(`runs/${RUN}/members`).map(name => name.replace(/.*\//, '')), ['layer-eu.bin', 'layer-na.bin', 'live-members-index.json', 'members-index.json']);
  for (const id of ['eu', 'na']) assert.ok(readFileSync(store.path(`runs/${RUN}/members/layer-${id}.bin`)).equals(layer(WHOLE[id].body, id).bytes));
  assert.equal(next.live.code, 0, next.live.log); assert.equal(store.get(copyOf(RUN)), store.get(indexName));
});

test('an rh layer the new index lists stays; one of another region that it does not list goes', t => {
  const store = first(t, PART);
  store.put(`runs/${RUN}/members/layer-eu-rh.bin`, layer('stale eu-rh', 'eu-rh').bytes);
  const next = slot(store, {...WHOLE, 'na-rh': NA_RH});
  assert.equal(next.serve.code, 0, next.serve.log); assert.deepEqual(published(store), ['eu', 'na', 'na-rh']);
  assert.deepEqual(removed(next), ['layer-eu-rh.bin', 'members-index.json']);
  assert.ok(readFileSync(store.path(`runs/${RUN}/members/layer-na-rh.bin`)).equals(layer(NA_RH.body, 'na-rh').bytes));
  assert.equal(store.get(`runs/${RUN}/members/layer-eu-rh.bin`), null);
  // the live copy holds the temperature entries alone
  assert.equal(next.live.code, 0, next.live.log); assert.deepEqual(Object.keys(JSON.parse(store.get(copyOf(RUN))).regions).sort(), ['eu', 'na']);
});

test('without rh files the serve step removes and writes what it did before', t => {
  const store = first(t, PART), next = slot(store, WHOLE);
  assert.equal(next.serve.code, 0, next.serve.log);
  assert.deepEqual(next.serve.writes.map(line => line.replace(/ \S*\/temp\/\S*\/(layer-\w+\.bin|members-index\.json) /, ' $1 ').replace(/ weatherx:\S*\//, ' ')),
    ['deletefile members-index.json', 'copyto layer-eu.bin layer-eu.bin', 'copyto layer-na.bin layer-na.bin', 'copyto members-index.json members-index.json']);
  assert.doesNotMatch(next.serve.log, /removed: /);
});

test('killed at any point of the publishing, staging never has an index of layers that are gone, and the next slot repairs it', t => {
  // before: two layers published and one nobody lists, so that every kind of write happens; then a rebuild of one of them
  const before = first(t, PART); before.put(`runs/${RUN}/members/layer-as.bin`, layer('asia', 'as').bytes);
  const start = () => { const store = new Store(t); cpSync(before.bucket, store.bucket, {recursive: true}); return store; };
  const whole = slot(start(), NEWER), writes = whole.serve.writes.map(line => line.replace(/ .*\//, ' '));
  assert.deepEqual(writes, ['deletefile members-index.json', 'copyto layer-eu.bin', 'copyto layer-na.bin', 'deletefile layer-as.bin', 'copyto members-index.json'],
    'the old index first, the new one last');
  for (let n = 1; n <= writes.length; n++) for (const when of ['before', 'after']) for (const [name, then] of [['the same', NEWER], ['a poorer', LATER]]) {
    const why = `killed ${when} write ${n}, then ${name} build`, store = start();
    assert.equal(slot(store, NEWER, {serve: {kill: `${n}:${when}`}}).serve.code, 137, why);
    if (n === 1 && when === 'before') rmSync(store.path(`runs/${RUN}/members/layer-as.bin`));            // nothing had changed yet
    const left = trusted(store, why), done = n === writes.length && when === 'after';
    assert.equal(left.index, done || (n === 1 && when === 'before'), why);
    const next = slot(store, then, {env: {FAKE_LATE: '1'}});
    if (!left.index) assert.equal(next.built, true, why);
    assert.equal(next.live.code, 0, `${why}: ${next.live.log}`);
    const after = trusted(store, why);
    assert.equal(after.index, true, why); assert.deepEqual(after.live, published(store), why); assert.equal(store.get(copyOf(RUN)), store.get(indexName), why);
  }
});

test('a rebuild that gained nothing writes nothing, so a failed upload cannot cost the layer that is there', t => {
  const store = first(t, PART), before = store.snapshot(), again = slot(store, PART, {serve: {fail: 'copyto|deletefile'}});
  assert.equal(again.built, true); assert.equal(again.fuller.outputs.publish, 'true'); assert.equal(again.serve.ran, true); assert.equal(again.serve.code, 0, again.serve.log);
  assert.deepEqual(again.serve.writes, []); assert.match(again.serve.log, /::notice::Staging already has exactly this members layer of run 2026121200/);
  assert.deepEqual(again.live.writes, []); assert.deepEqual(store.snapshot(), before);
  // the live step still runs after it, and makes its copy when that is missing
  rmSync(store.path(copyOf(RUN)));
  const copied = slot(store, PART);
  assert.deepEqual(copied.serve.writes, []); assert.equal(copied.live.writes.length, 1); assert.deepEqual(store.snapshot(), before);
});

test('an equal index whose layers are not all in place is repaired, and one differing byte is served as usual', t => {
  const both = {na: {body: 'north america', members: []}, eu: WHOLE.eu}, bin = region => `runs/${RUN}/members/layer-${region}.bin`;      // na lacks its member: incomplete
  const foreign = layer('EUROPE', 'eu').bytes;
  for (const [why, spoil] of [['missing', store => rmSync(store.path(bin('eu')))], ['another build', store => store.put(bin('eu'), foreign)],
    ['another size', store => store.put(bin('na'), Buffer.concat([readFileSync(store.path(bin('na'))), Buffer.from('x')]))], ['one too many', store => store.put(bin('as'), layer('asia', 'as').bytes)]]) {
    const store = first(t, both), before = store.snapshot(); spoil(store);
    assert.notDeepEqual(store.snapshot(), before);
    const done = slot(store, both);
    assert.equal(done.serve.code, 0, done.serve.log); assert.doesNotMatch(done.serve.log, /already has exactly/, why);
    assert.match(done.serve.writes[0], /^deletefile .*members-index\.json$/, why); assert.deepEqual(store.snapshot(), before, why); assert.equal(done.live.code, 0, why);
  }
  const store = first(t, both), old = store.get(indexName); store.put(indexName, `${old} `);
  const done = slot(store, both);
  assert.deepEqual(done.serve.writes.map(line => line.replace(/ .*\//, ' ')), ['deletefile members-index.json', 'copyto layer-eu.bin', 'copyto layer-na.bin', 'copyto members-index.json']);
  assert.equal(store.get(indexName), old); assert.equal(store.get(copyOf(RUN)), old);
});

test('an equal index whose layer list or header cannot be read stops with an error and removes nothing', t => {
  const store = first(t, PART), before = store.snapshot();
  for (const [fail, what] of [['lsf .*--format sp .*/members/$', 'the list of its layers'], ['cat --count 80 .*/layer-', 'the header of layer-[a-z]+\\.bin']]) {
    const done = slot(store, PART, {serve: {fail}});
    assert.equal(done.serve.code, 1, done.serve.log); assert.match(done.serve.log, new RegExp(`::error::the index of run ${RUN} is unchanged, but ${what} on staging could not be read`));
    assert.deepEqual(done.serve.writes, []); assert.deepEqual(store.snapshot(), before);
  }
});

test('one failed upload is tried once more; an index that cannot be removed stops the step before a layer is touched', t => {
  for (const once of ['copyto .*layer-na', 'copyto .*layer-eu', 'copyto .*members-index']) {
    const store = first(t, PART), done = slot(store, NEWER, {serve: {once}});
    assert.equal(done.serve.code, 0, done.serve.log); assert.equal(done.serve.writes.filter(line => new RegExp(once).test(line)).length, 2); assert.equal(done.live.code, 0);
    assert.deepEqual(trusted(store, once), {index: true, live: ['eu', 'na']});
  }
  const store = first(t, PART), before = store.snapshot(), stuck = slot(store, NEWER, {serve: {fail: 'deletefile'}});
  assert.equal(stuck.serve.code, 1); assert.match(stuck.serve.log, /could not be removed \(rclone exit 1\); its layers stay as they are/); assert.deepEqual(store.snapshot(), before);
  const listing = first(t, PART), unlisted = slot(listing, NEWER, {serve: {fail: 'lsf --files-only'}});
  assert.equal(unlisted.serve.code, 1); assert.deepEqual(trusted(listing, 'unlisted'), {index: false, live: []});
});

// ---- a build that only adds humidity or wind to the published index: the old index stays until the new one replaces it
const EU_RH = {body: 'europe rh', members: ['dwd_icon_eu'], element: 'relative_humidity_2m'}, BOTH_RH = {...WHOLE, 'na-rh': NA_RH, 'eu-rh': EU_RH};
const LATE_RH = {env: {FAKE_RH: '1', FAKE_LATE: '1'}}, short = line => line.replace(/ .*\//, ' ');
const inFolder = (store, run = RUN) => store.names(`runs/${run}/members`).map(name => name.replace(/.*\//, ''));
// What must hold at any moment: there is an index, and every layer it names is there, whole, and the build it names; the
// same for the live copy. `spare` are layers that no index names.
function standing(store, why) {
  const files = inFolder(store).filter(name => name.startsWith('layer-')), named = new Set();
  for (const name of [indexName, copyOf(RUN)]) {
    assert.ok(store.get(name), `${why}: ${name} is there`);
    for (const {key, bytes, buildId} of Object.values(JSON.parse(store.get(name)).regions)) {
      assert.ok(files.includes(key), `${why}: ${key} is there`);
      const body = readFileSync(store.path(`runs/${RUN}/members/${key}`)); named.add(key);
      assert.deepEqual([body.length, body.subarray(60, 76).toString('hex'), md(body.subarray(80))], [bytes, buildId, buildId], `${why}: ${key}`);
    }
  }
  return {index: published(store), spare: files.filter(name => !named.has(name))};
}
const again = (t, from) => { const store = new Store(t); cpSync(from.bucket, store.bucket, {recursive: true}); return store; };
const onlyAdded = (store, before, names) => { const after = store.snapshot(); for (const name of names) delete after[`runs/${RUN}/members/${name}`]; const was = {...before}; for (const name of names) delete was[`runs/${RUN}/members/${name}`]; assert.deepEqual(after, was); };

test('a build that only adds entries of another element removes nothing: new layers, read back, then the index in one write', t => {
  for (const missing of [0, 3, 4]) {
    const store = first(t, WHOLE, {missing}), before = store.snapshot(), old = store.get(indexName), copy = store.get(copyOf(RUN)), done = slot(store, BOTH_RH, LATE_RH);
    assert.equal(done.built, true); assert.equal(done.serve.code, 0, done.serve.log); assert.match(done.serve.log, /This build only adds to the published index of run 2026121200/);
    assert.deepEqual(done.serve.writes.map(short), ['copyto layer-eu-rh.bin', 'copyto layer-na-rh.bin', 'copyto members-index.json']);
    const calls = done.serve.calls.map(short), wrote = calls.indexOf('copyto members-index.json');
    for (const id of ['eu-rh', 'na-rh']) assert.ok(calls.indexOf(`cat layer-${id}.bin`) > calls.indexOf(`copyto layer-${id}.bin`) && calls.indexOf(`cat layer-${id}.bin`) < wrote, `${id} is read back before the index names it`);
    assert.deepEqual(standing(store, 'added'), {index: ['eu', 'eu-rh', 'na', 'na-rh'], spare: []}); onlyAdded(store, before, ['layer-eu-rh.bin', 'layer-na-rh.bin', 'members-index.json']);
    assert.equal(done.live.code, 0, done.live.log); assert.equal(store.get(copyOf(RUN)), copy, 'the temperature on the live site is untouched'); assert.notEqual(store.get(indexName), old);
    // a later slot: nothing is built, nothing written
    const last = store.snapshot(), next = slot(store, BOTH_RH, LATE_RH);
    assert.equal(next.built, false); assert.equal(next.serve.ran, false); assert.deepEqual(next.live.writes, []); assert.deepEqual(store.snapshot(), last);
  }
});

// the serve step alone on a build made by hand, with what the first step kept of the published index
function serveOver(store, regions, {kept = store.get(indexName), change, ...fake} = {}) {
  rmSync(join(store.temp, 'members'), {recursive: true, force: true});
  build(store, RUN, Object.fromEntries(Object.entries(regions).map(([id, {body}]) => [id, body])));
  const file = join(store.temp, 'members/out', RUN, 'members/members-index.json'), index = JSON.parse(readFileSync(file, 'utf8'));
  for (const [id, {members, element}] of Object.entries(regions)) { index.regions[id].members = members; if (element) index.regions[id].element = element; }
  change?.(index); writeFileSync(file, text(index));
  if (kept === null) rmSync(join(store.temp, 'members-published.json'), {force: true}); else writeFileSync(join(store.temp, 'members-published.json'), kept);
  return store.step('members', SERVE_LAYER, {steps: {served: {outputs: {publish: 'true'}}, todo: {outputs: {layer: 'true'}}, daily: {outcome: 'success'}, fuller: {outputs: {publish: 'true'}}}, ...fake});
}

test('wind entries are added the same way, also beside humidity that is already published', t => {
  const store = first(t, WHOLE), wind = {'na-wind': {...NA_RH, element: 'wind_speed_10m'}, 'eu-wind': {...EU_RH, element: 'wind_speed_10m'}};
  assert.equal(serveOver(store, BOTH_RH).code, 0);
  const done = serveOver(store, {...BOTH_RH, ...wind});
  assert.equal(done.code, 0, done.log); assert.deepEqual(done.writes.map(short), ['copyto layer-eu-wind.bin', 'copyto layer-na-wind.bin', 'copyto members-index.json']);
  assert.deepEqual(standing(store, 'wind'), {index: ['eu', 'eu-rh', 'eu-wind', 'na', 'na-rh', 'na-wind'], spare: []});
});

test('an added layer that cannot be uploaded or read back, or an index that cannot be written, leaves the old index and its layers', t => {
  const begin = first(t, WHOLE), old = begin.get(indexName), copy = begin.get(copyOf(RUN));
  for (const [fake, left] of [[{fail: 'copyto .*layer-eu-rh'}, []], [{fail: 'copyto .*layer-na-rh'}, ['layer-eu-rh.bin']], [{spoil: 'layer-eu-rh.bin'}, ['layer-eu-rh.bin']], [{spoil: 'layer-na-rh.bin'}, ['layer-eu-rh.bin', 'layer-na-rh.bin']],
    [{fail: ' cat .*layer-eu-rh'}, ['layer-eu-rh.bin']], [{short: ' cat .*layer-na-rh'}, ['layer-eu-rh.bin', 'layer-na-rh.bin']], [{fail: 'copyto .*members-index'}, ['layer-eu-rh.bin', 'layer-na-rh.bin']],
    [{fail: 'lsf --files-only --include'}, ['layer-eu-rh.bin', 'layer-na-rh.bin']]]) {
    const why = JSON.stringify(fake), store = again(t, begin), done = slot(store, BOTH_RH, {...LATE_RH, serve: fake});
    assert.equal(done.serve.code, 1, why); assert.deepEqual([store.get(indexName), store.get(copyOf(RUN))], [old, copy], why);
    assert.deepEqual(standing(store, why), {index: ['eu', 'na'], spare: left}, why);
    assert.equal(done.live.code, 0, `${why}: ${done.live.log}`); assert.deepEqual(done.live.writes, [], 'the live copy stays as it is');
    // a later slot that builds another temperature never replaces it; one that builds the same completes the run
    const other = again(t, store), before = other.snapshot(), refused = slot(other, {...BOTH_RH, eu: {...WHOLE.eu, body: 'europe, newer'}}, LATE_RH);
    assert.equal(refused.built, true); assert.equal(refused.fuller.outputs.publish, 'false', why); assert.equal(refused.serve.ran, false); assert.deepEqual(other.snapshot(), before, why);
    const next = slot(store, BOTH_RH, LATE_RH);
    assert.equal(next.serve.code, 0, next.serve.log); assert.equal(next.live.code, 0, next.live.log); assert.deepEqual(standing(store, `${why}, next`), {index: ['eu', 'eu-rh', 'na', 'na-rh'], spare: []});
    assert.equal(store.get(copyOf(RUN)), copy); assert.ok(!next.serve.writes.some(line => line.startsWith('deletefile')), why);
  }
  // one failure is tried once more
  for (const fake of [{once: 'copyto .*layer-eu-rh'}, {once: ' cat .*layer-na-rh'}, {once: 'copyto .*members-index'}, {spoil: 'layer-na-rh.bin', env: {FAKE_RH: '1', FAKE_LATE: '1', FAKE_SPOILS: '1'}}]) {
    const store = again(t, begin), done = slot(store, BOTH_RH, {...LATE_RH, serve: fake});
    assert.equal(done.serve.code, 0, done.serve.log); assert.deepEqual(standing(store, JSON.stringify(fake)).spare, []);
  }
});

test('killed at any point of an adding build, staging and the live site keep a whole index, and the next slot completes the run', t => {
  const begin = first(t, WHOLE), old = begin.get(indexName), copy = begin.get(copyOf(RUN)), writes = slot(again(t, begin), BOTH_RH, LATE_RH).serve.writes.length;
  assert.equal(writes, 3);
  for (let n = 1; n <= writes; n++) for (const when of ['before', 'after']) {
    const why = `killed ${when} write ${n}`, store = again(t, begin), done = slot(store, BOTH_RH, {...LATE_RH, serve: {kill: `${n}:${when}`}}), finished = n === writes && when === 'after';
    assert.equal(done.serve.code, 137, why); assert.equal(store.get(indexName) === old, !finished, why); assert.equal(store.get(copyOf(RUN)), copy, why);
    assert.deepEqual(standing(store, why).index, finished ? ['eu', 'eu-rh', 'na', 'na-rh'] : ['eu', 'na'], why);
    const other = again(t, store), kept = other.get(indexName); slot(other, {...BOTH_RH, na: {...WHOLE.na, body: 'north america, newer'}}, LATE_RH);
    assert.equal(other.get(indexName), kept, `${why}, then another temperature`); assert.equal(other.get(copyOf(RUN)), copy, why);
    const next = slot(store, BOTH_RH, LATE_RH);
    assert.equal(next.built, !finished, why); assert.equal(next.live.code, 0, why); assert.deepEqual(standing(store, why), {index: ['eu', 'eu-rh', 'na', 'na-rh'], spare: []}); assert.equal(store.get(copyOf(RUN)), copy, why);
  }
});

test('a layer left over by a stopped adding build reaches no site, and goes when the next build does not bring it', t => {
  const store = elementStore(t, TEMPERATURE), [live] = store.end(), copy = store.get(copyOf(RUN));
  assert.equal(live.code, 0, live.log); store.put(`runs/${RUN}/members/layer-na-rh.bin`, rhLayer('left over', 'na-rh'));
  const after = store.end();
  assert.deepEqual(after.map(step => [step.code, step.writes]), [[0, []], [0, []]], after.map(step => step.log).join()); assert.equal(store.get(copyOf(RUN)), copy);
  const begin = first(t, WHOLE);
  assert.equal(slot(begin, BOTH_RH, {...LATE_RH, serve: {fail: 'copyto .*layer-na-rh'}}).serve.code, 1); assert.deepEqual(standing(begin, 'stopped').spare, ['layer-eu-rh.bin']);
  const next = slot(begin, {...WHOLE, 'na-rh': NA_RH}, LATE_RH);
  assert.equal(next.serve.code, 0, next.serve.log); assert.deepEqual(next.serve.writes.map(short), ['copyto layer-na-rh.bin', 'deletefile layer-eu-rh.bin', 'copyto members-index.json']);
  assert.deepEqual(standing(begin, 'next'), {index: ['eu', 'na', 'na-rh'], spare: []});
});

test('anything but an addition is published in the order of before: the old index first, the new one last', t => {
  const begin = first(t, WHOLE), {na} = WHOLE, old = JSON.parse(begin.get(indexName));
  for (const [why, regions, options = {}] of [['another temperature', {...BOTH_RH, eu: {...WHOLE.eu, body: 'europe, newer'}}], ['other models of one region', {...BOTH_RH, eu: {...WHOLE.eu, members: ['metno_nordic_pp']}}],
    ['a region less', {na, 'na-rh': NA_RH}], ['a new region as well', {...BOTH_RH, as: {body: 'asia', members: ['dwd_icon_eu']}}], ['a new region alone', {...WHOLE, as: {body: 'asia', members: ['dwd_icon_eu']}}],
    ['no index was published', BOTH_RH, {kept: null}], ['an empty read of it', BOTH_RH, {kept: ''}], ['cut off', BOTH_RH, {kept: begin.get(indexName).slice(0, 60)}], ['of another run', BOTH_RH, {kept: text({...old, runId: YESTERDAY})}],
    ['an entry without its own file name', BOTH_RH, {change: index => { index.regions['na-rh'].key = 'layer-na.bin'; }}]]) {
    const store = again(t, begin), done = serveOver(store, regions, options);
    assert.equal(done.code, 0, `${why}: ${done.log}`); assert.equal(short(done.writes[0]), 'deletefile members-index.json', why); assert.equal(short(done.writes.at(-1)), 'copyto members-index.json', why);
    assert.doesNotMatch(done.log, /only adds/, why);
  }
});

test('an adding build touches nothing unless staging still has exactly the index it was compared with, and can be read', t => {
  const begin = first(t, WHOLE), old = begin.get(indexName), index = JSON.parse(old);
  for (const [why, fake, said] of [['unreadable', {fail: 'cat .*members-index'}, /does not read as the one this build was compared with \(rclone exit 1\)/], ['cut off', {short: 'cat .*members-index'}, /does not read as the one/],
    ['its layers not listed', {fail: 'lsf .*--format sp'}, /the list of the layers on staging could not be read/], ['a header not read', {fail: 'cat --count 80 .*layer-na'}, /the header of layer-na\.bin on staging could not be read/]]) {
    const store = again(t, begin), done = slot(store, BOTH_RH, {...LATE_RH, serve: fake});
    unchanged(store, done.serve, begin.snapshot(), said, 1); assert.match(done.serve.log, /::error::.*nothing is removed or uploaded/, why);
  }
  for (const there of [null, `${old} `, text({...index, buildId: md('another')})]) {
    const store = again(t, begin); if (there === null) rmSync(store.path(indexName)); else store.put(indexName, there);
    const before = store.snapshot(); unchanged(store, serveOver(store, BOTH_RH, {kept: old}), before, /does not read as the one this build was compared with/, 1);
  }
  // one bad read is read again
  const store = again(t, begin), done = serveOver(store, BOTH_RH, {once: 'cat .*members-index'});
  assert.equal(done.code, 0, done.log); assert.ok(!done.writes.some(line => line.startsWith('deletefile')));
  // a published layer that is not in place: there is nothing whole to keep, so the run is published as a whole
  const bin = region => `runs/${RUN}/members/layer-${region}.bin`;
  for (const spoil of [store => rmSync(store.path(bin('eu'))), store => store.put(bin('eu'), layer('EUROPE', 'eu').bytes), store => store.put(bin('na'), Buffer.concat([readFileSync(store.path(bin('na'))), Buffer.from('x')]))]) {
    const bad = again(t, begin); spoil(bad);
    const mended = serveOver(bad, BOTH_RH);
    assert.equal(mended.code, 0, mended.log); assert.match(mended.log, /::warning::a layer that the published index of run 2026121200 names is not in place/); assert.equal(short(mended.writes[0]), 'deletefile members-index.json');
    assert.deepEqual(standing(bad, 'mended'), {index: ['eu', 'eu-rh', 'na', 'na-rh'], spare: []});
  }
});

test('when the learned state cannot be restored the members are still ingested, without a layer', t => {
  const name = 'Ingest each scheduled member and build the layer when needed (on the runner)', pull = jobs.members.steps.find(({id}) => id === 'pull');
  assert.equal(pull['continue-on-error'], true, 'the job goes on after it');
  for (const [layerWanted, pulled, flag, warns] of [['true', 'success', false, false], ['true', 'failure', true, true], ['false', 'skipped', true, false]]) {
    const store = first(t, PART); mkdirSync(join(store.temp, 'members'), {recursive: true});
    const done = store.step('members', name, {steps: {todo: {outputs: {layer: layerWanted}}, pull: {outcome: pulled}, pullm: {outcome: 'success'}}});
    assert.equal(done.ran, true); assert.equal(done.code, 0, done.log);
    assert.equal(/^atmos args .*--no-layer$/m.test(done.calls.join('\n')), flag); assert.equal(/::warning::the learned state could not be restored/.test(done.log), warns);
  }
  const store = first(t, PART);
  assert.equal(store.step('members', name, {steps: {todo: {outputs: {layer: 'true'}}, pull: {outcome: 'success'}, pullm: {outcome: 'failure'}}}).ran, false);
});

test('with the publish switch off nothing is asked about a published index, and nothing is published', t => {
  const store = first(t, PART), before = store.snapshot(), done = slot(store, WHOLE, {vars: {...ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}});
  assert.deepEqual(done.served.calls, []); assert.doesNotMatch(done.todo.calls.join('\n'), /needs-build/);
  assert.equal(done.fuller.ran, false); assert.equal(done.serve.ran, false); assert.deepEqual(store.snapshot(), before);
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
  const served = {steps: {served: {outputs: {publish: 'true'}}, todo: {outputs: {layer: 'true'}}, daily: {outcome: 'success'}, fuller: {outputs: {publish: 'true'}}}};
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

// The member display's live copy first (atmos docs/FUSION_MEMBERS_DISPLAY.md, "Contract for the live step"): the live Worker
// keeps a display body up to 48 h while a run's live display copy lists it, so the retention removes that copy, alone,
// before the run's members folder, and keeps the folder when it cannot.
test('retention removes a run\'s live display copy before its members folder, and keeps the folder when it cannot', t => {
  const served = {steps: {served: {outputs: {publish: 'true'}}, todo: {outputs: {layer: 'true'}}, daily: {outcome: 'success'}, fuller: {outputs: {publish: 'true'}}}};
  const displayCopy = run => `runs/${run}/members/display/live-display-index.json`;
  const day = (options = {}) => {
    const store = new Store(t); for (const run of [YESTERDAY, OLD, OLDER]) { store.layers(run); store.put(displayCopy(run), 'a live display copy'); store.put(`runs/${run}/members/display/frame-eu-x-${'a'.repeat(32)}-000.png`, 'frame'); }
    store.put('live-index.json', JSON.stringify({runs: {ecmwf_ifs: YESTERDAY}}));
    build(store, RUN, {na: 'north america'});
    const done = store.step('members', SERVE_LAYER, {...served, ...options});
    assert.equal(done.code, 0, done.log);
    return {store, done};
  };
  const {store, done} = day();
  for (const run of [OLD, OLDER]) {
    const first = done.writes.findIndex(line => line.includes(`runs/${run}/`));
    assert.deepEqual(done.writes.slice(first, first + 2), [`deletefile weatherx:weatherx-data-staging/fusion-learned-staging/v1/${displayCopy(run)}`, `purge weatherx:weatherx-data-staging/fusion-learned-staging/v1/runs/${run}/members`], `run ${run}: the live display copy, then the folder`);
    assert.deepEqual(store.names(`runs/${run}`), []);
  }
  assert.equal(store.get(displayCopy(YESTERDAY)), 'a live display copy', 'the two newest keep theirs');
  // the copy of one run cannot be removed: that run keeps its whole members folder this time; the other goes
  const stuck = day({fail: `deletefile .*/${OLDER}/members/display/live-display-index\\.json`});
  assert.equal(stuck.store.get(displayCopy(OLDER)), 'a live display copy'); assert.ok(stuck.store.names(`runs/${OLDER}/members`).length > 2);
  assert.deepEqual(stuck.store.names(`runs/${OLD}`), []);
  assert.match(stuck.done.log, /::warning::the live display index of run 2026120900 could not be removed \(rclone exit 1\), so its members folder stays this time \(the live copy goes first\)\./);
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
  writeFileSync(join(store.temp, 'learned/live-index.json'), text({...index, elements: {}}));
  store.put('index.json', {...index, elements: {}});
  const live = store.step('serve', WRITE, {steps});
  assert.equal(live.code, 0, live.log);
  const retain = store.step('serve', 'Keep the newest 3 run folders (never one either index names; tiles only)', {steps});
  assert.equal(retain.code, 0, retain.log); assert.match(retain.log, /removed: the tiles of run 2026120700/);
  assert.deepEqual(members(), before);
  assert.equal(store.step('serve', WITHDRAW, {steps}).ran, false);
});

// The tables' live index. Staging serves the fields of its record; the run's built index has every field pending.
const FIELDS = ['precip6h', 'rh', 'temp', 'wind10'], TABLES = {newest: {outputs: {run: RUN, build: md('tables')}, outcome: 'success'}, issued: {outputs: {exists: 'true'}, outcome: 'success'}};
const tablesIndex = (open, more = {}) => ({id: `staging ${open}`, buildId: md('tables'), runs: {ecmwf_ifs: RUN}, tiles: {count: 1, sha256: 'tiles'}, lapse: {tempKPerKm: -2},
  elements: Object.fromEntries(FIELDS.map(field => [field, {verdict: open.includes(field) ? 'pass' : 'pending'}])), ...more});
const shown = index => Object.entries(JSON.parse(index).elements).filter(([, {verdict}]) => verdict === 'pass').map(([field]) => field);
const local = (store, name, value) => { mkdirSync(dirname(join(store.temp, name)), {recursive: true}); writeFileSync(join(store.temp, name), typeof value === 'string' ? value : text(value)); };
const opened = (target, elements) => ({schemaVersion: target === 'staging' && elements.some(field => field !== 'temp') ? 2 : 1, target, elements});
function tables(t, staging, live) {
  const store = new Store(t);
  store.put('index.json', tablesIndex(staging)); store.put(`runs/${RUN}/tile-1-1.bin.gz`, 'tile');
  local(store, 'learned/built-index.json', tablesIndex([], {id: 'built'})); local(store, 'data/build_fusion_learned.py', 'v = sub.add_parser("live-index", help="the index the live site reads")');
  local(store, 'ops/fusion/learned-owner-open.v1.json', opened('staging', staging)); local(store, 'ops/fusion/learned-live-open.v1.json', opened('live', live));
  return store;
}

test('a field open on staging only never reaches the live index; it does once the live record names it', t => {
  const store = tables(t, ['temp', 'wind10'], ['temp']), staged = store.snapshot();
  const slot = () => { const made = store.step('serve', MAKE, {steps: TABLES}); assert.equal(made.code, 0, made.log); assert.deepEqual(made.calls, []); return store.step('serve', WRITE, {steps: TABLES}); };
  const first = slot();
  assert.equal(first.code, 0, first.log); assert.match(first.log, /now names run 2026121200 \(fields shown: \["temp"\]/);
  assert.equal(first.writes.length, 1); assert.match(first.writes[0], /^copyto .*\/learned\/live-index\.json weatherx:.*\/v1\/live-index\.json$/);
  const live = store.get('live-index.json'), {elements, id, ...rest} = JSON.parse(live), {elements: _, id: __, ...staging} = JSON.parse(store.get('index.json'));
  assert.deepEqual(shown(live), ['temp']); assert.deepEqual(shown(store.get('index.json')), ['temp', 'wind10']); assert.deepEqual(rest, staging);
  const after = store.snapshot(); delete after['live-index.json']; assert.deepEqual(after, staged);
  const again = slot(); assert.deepEqual(again.writes, []); assert.match(again.log, /nothing written/);
  local(store, 'ops/fusion/learned-live-open.v1.json', opened('live', ['temp', 'wind10']));
  assert.equal(slot().writes.length, 1); assert.deepEqual(shown(store.get('live-index.json')), ['temp', 'wind10']);
  local(store, 'ops/fusion/learned-live-open.v1.json', opened('live', []));                        // and taken out again
  assert.equal(slot().writes.length, 1); assert.deepEqual(shown(store.get('live-index.json')), []);
});

test('the staging record is schemaVersion 1 or, for more than temperature, 2, which the job from before the live record refuses', t => {
  const store = tables(t, ['temp'], ['temp']), path = 'ops/fusion/learned-owner-open.v1.json';
  local(store, 'data/build_fusion_learned.py', 'serve-copy live-index'); local(store, 'data/fusion_learned_store.py', '');
  writeFileSync(join(store.bin, 'git'), '#!/bin/sh\necho 0000000\n', {mode: 0o755});
  // the check as it was on main until the live index had a record of its own
  const OLD = `jq -e '.schemaVersion == 1 and .target == "staging" and (.elements | type == "array")' ${path} >/dev/null`;
  const taken = record => {
    local(store, path, record);
    return [store.step('serve', "Verify a clean atmos checkout that carries the served copy and the owner's record").code === 0,
      spawnSync('/bin/bash', ['-e', '-c', OLD], {cwd: store.temp}).status === 0];
  };
  const record = (schemaVersion, elements, target = 'staging') => ({schemaVersion, target, elements});
  assert.deepEqual(taken(record(1, ['temp'])), [true, true]);                                     // today's record
  for (const open of [['temp'], ['temp', 'wind10'], ['temp', 'rh', 'wind10'], []]) assert.deepEqual(taken(record(2, open)), [true, false]);
  for (const field of ['wind10', 'rh']) assert.deepEqual(taken(record(1, ['temp', field])), [false, true]);      // the dangerous ones: never written
  for (const bad of [record(3, ['temp']), record('2', ['temp']), record(2, 'temp'), record(2, ['temp'], 'live'), {target: 'staging', elements: ['temp']}]) assert.deepEqual(taken(bad), [false, false]);
  const steps = jobs.serve.steps.map(({name, run}) => ({name, writes: /rclone\b.*\b(?:copy|copyto|sync|delete|deletefile)\b/.test(String(run))}));
  const check = steps.findIndex(({name}) => name.startsWith('Verify a clean atmos checkout that carries'));
  assert.ok(check > 0 && steps.slice(0, check).every(({writes}) => !writes));
});

test('the live index the old job left, a byte copy of the staging index, is taken over without a write', t => {
  const store = tables(t, ['temp'], ['temp']), made = store.step('serve', MAKE, {steps: TABLES});
  assert.equal(made.code, 0, made.log);
  const same = readFileSync(join(store.temp, 'learned/live-index.json'));                         // equal records, equal bytes
  store.put('index.json', same); store.put('live-index.json', same);
  const before = store.snapshot(), done = store.step('serve', WRITE, {steps: TABLES});
  assert.equal(done.code, 0, done.log); assert.match(done.log, /nothing written/); assert.deepEqual(done.writes, []); assert.deepEqual(store.snapshot(), before);
});

test('without a live record that staging allows no live index is made, the older one stays, and retention still runs', t => {
  const bad = (change, why, env = {}) => {
    const store = tables(t, ['temp', 'wind10'], ['temp']); store.put('live-index.json', 'the older one'); change(store);
    const before = store.snapshot(), done = store.step('serve', MAKE, {steps: TABLES, env});
    assert.equal(done.code === 0, false, done.log); assert.match(done.log, why); assert.deepEqual(store.snapshot(), before);
    const steps = {...TABLES, make_live: {outcome: 'failure'}};
    assert.equal(store.step('serve', WRITE, {steps, success: false}).ran, false);
    assert.equal(store.step('serve', 'Keep the newest 3 run folders (never one either index names; tiles only)', {steps, success: false}).ran, true);
  };
  const path = 'ops/fusion/learned-live-open.v1.json';
  bad(store => rmSync(join(store.temp, path)), /this atmos commit has no live record/);
  bad(store => local(store, 'data/build_fusion_learned.py', 'serve-copy only'), /no live-index command/);
  bad(store => local(store, 'data/build_fusion_learned.py', '# the live-index command comes later'), /no live-index command/);   // a mention is not the command
  bad(store => local(store, path, opened('staging', ['temp'])), /is not a live record/);
  bad(store => local(store, path, opened('live', ['temp', 'rh'])), /learned-live-open\.v1\.json names a field the staging record does not; the live index is not written/);
  bad(() => {}, /opens a field the live record does not name/, {FAKE_LIVE_INDEX: canon(sealed(tablesIndex(['temp', 'wind10'])))});
  // the made index's id must be the sha256 of its canonical body, its bytes that canonical form, and the whole index within atmos MAX_INDEX_BYTES
  const idOrSize = /the live index id is not the hash of its body, the file is not in canonical form, or it is over the atmos size limit \(MAX_INDEX_BYTES\); it is not written/;
  bad(() => {}, idOrSize, {FAKE_LIVE_INDEX: canon({...sealed(tablesIndex(['temp'])), id: 'f'.repeat(64)})});
  bad(() => {}, idOrSize, {FAKE_LIVE_INDEX: canon({...sealed(tablesIndex(['temp'])), lapse: {tempKPerKm: -3}})});
  bad(() => {}, idOrSize, {FAKE_LIVE_INDEX: canon(sealed(tablesIndex(['temp'], {attribution: 'x'.repeat(4096)})))});
  bad(() => {}, idOrSize, {FAKE_LIVE_INDEX: canon((({id, ...body}) => body)(sealed(tablesIndex(['temp']))))});
  bad(() => {}, idOrSize, {FAKE_LIVE_INDEX: JSON.stringify(sealed(tablesIndex(['temp'])), null, 1)});        // a valid id, padded: not canonical bytes
  bad(() => {}, idOrSize, {FAKE_LIVE_INDEX: canon(sealed(tablesIndex(['temp']))) + '\n'});                     // a valid id, a trailing newline
});

test('check 4: an index of other tiles, or that shows a field staging does not show now, is not written', t => {
  const write = (made, why) => {
    const store = tables(t, ['temp'], ['temp']); store.put('live-index.json', 'the older one'); if (made) local(store, 'learned/live-index.json', made);
    const before = store.snapshot();
    const done = store.step('serve', WRITE, {steps: TABLES}); assert.notEqual(done.code, 0); assert.match(done.log, why);
    assert.deepEqual(done.writes, []); assert.deepEqual(store.snapshot(), before);
  };
  const why = /live check 4\); the live index is not written/;
  write(null, why);
  write('not json', why);
  write(tablesIndex(['temp', 'wind10']), why);
  write(tablesIndex(['temp'], {tiles: {count: 1, sha256: 'other'}}), why);
  write(tablesIndex(['temp'], {elements: {temp: {verdict: 'pass'}}}), why);
});

// The live record of the regional models (atmos ops/fusion/members-layer-live.v1.json): a step without a key checks it and
// hands the live step a copy; the live step writes only an index whose every model the record allows.
// The step reads the record from the checked-out commit: the fake checkout is a git repository holding the record
// (undefined: a commit without it); `edited` is what the working tree says afterwards (undefined: the same).
const GIT_ENV = {...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid'};
const git = (store, ...args) => { const done = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {cwd: store.temp, env: GIT_ENV, encoding: 'utf8'}); assert.equal(done.status, 0, done.stderr); };
function checkout(store, record, edited) {
  rmSync(join(store.temp, '.git'), {recursive: true, force: true}); rmSync(join(store.temp, 'ops'), {recursive: true, force: true});
  git(store, 'init', '-q'); local(store, 'README', 'atmos');
  if (record !== undefined) local(store, RECORD_FILE, record);
  git(store, 'add', 'README', ...(record !== undefined ? [RECORD_FILE] : [])); git(store, 'commit', '-q', '-m', 'atmos');
  if (edited !== undefined) local(store, RECORD_FILE, edited);
}
const recordStep = (store, record, options = {}, {stale = false, edited} = {}) => {
  checkout(store, record, edited);
  if (!stale) store.allow(null);
  return store.step('members', RECORD, options);
};
const allowedCopy = store => existsSync(join(store.temp, ALLOWED)) ? readFileSync(join(store.temp, ALLOWED), 'utf8') : null;
const staged = (store, change) => { const index = JSON.parse(store.get(indexName)); change(index); store.put(indexName, index); };

test('with the live members switch unset neither the record step nor the live step runs, and the job writes as before', t => {
  for (const value of [undefined, '', '0', 'true', '1 ', '11']) {
    const vars = {...ON, FUSION_MEMBERS_LAYER_LIVE_SERVE: value}, store = ready(t); store.put(copyOf(OLD), 'a live copy');
    assert.equal(recordStep(store, liveMembers([]), {vars}).ran, false, `started with ${value}`);
    const forced = store.step('members', RECORD, {vars, force: true});
    assert.equal(forced.code, 1); assert.equal(allowedCopy(store), null, 'a forced start stops at its first line');
    store.allow(MODELS);
    const done = membersJob(store, {vars});
    assert.equal(done.live.ran, false); assert.equal(done.withdraw.ran, true); assert.equal(done.withdraw.code, 0, done.withdraw.log);
    assert.deepEqual(done.withdraw.writes.map(line => line.replace(/ weatherx:.*\/runs\//, ' ')), ['deletefile 2026121000/members/live-members-index.json']);
  }
  const step = jobs.members.steps.find(({name}) => name === RECORD), names = jobs.members.steps.map(({name}) => name);
  assert.equal(step.if, jobs.members.steps.find(({name}) => name === LIVE).if, 'the same `if` as the live step');
  assert.equal(names.indexOf(RECORD) + 1, names.indexOf(LIVE), 'right before the live step');
  assert.doesNotMatch(JSON.stringify(step), /secrets|rclone|RCLONE/, 'the record step holds no key and calls no store');
});

test('a valid record is handed on as it is; a missing or invalid one writes nothing and leaves the live copies', t => {
  for (const members of [[], ['dwd_icon_eu'], MODELS]) {
    const store = ready(t), done = recordStep(store, liveMembers(members));
    assert.equal(done.code, 0, done.log); assert.deepEqual(done.calls, []);
    assert.equal(allowedCopy(store), readFileSync(join(store.temp, RECORD_FILE), 'utf8'));
  }
  const invalid = /::error::ops\/fusion\/members-layer-live\.v1\.json is not a live record of unique model ids/;
  for (const [name, record, why] of [['no record', undefined, /::error::this atmos commit has no ops\/fusion\/members-layer-live\.v1\.json/],
    ['not JSON', 'not json', invalid], ['two records in one file', `${text(liveMembers([]))}${text(liveMembers(MODELS))}`, invalid],
    ['schemaVersion 2', {...liveMembers(MODELS), schemaVersion: 2}, invalid], ["schemaVersion '1'", {...liveMembers(MODELS), schemaVersion: '1'}, invalid],
    ['no schemaVersion', (({schemaVersion, ...rest}) => rest)(liveMembers(MODELS)), invalid], ['target staging', {...liveMembers(MODELS), target: 'staging'}, invalid],
    ['no target', (({target, ...rest}) => rest)(liveMembers(MODELS)), invalid], ['no members', (({members, ...rest}) => rest)(liveMembers(MODELS)), invalid],
    ['members null', liveMembers(null), invalid], ['members a string', liveMembers('dwd_icon_eu'), invalid], ['members an object', liveMembers({dwd_icon_eu: true}), invalid],
    ['an id twice', liveMembers(['dwd_icon_eu', 'dwd_icon_eu']), invalid], ['an id not a string', liveMembers(['dwd_icon_eu', 1]), invalid],
    ['an empty id', liveMembers(['']), invalid], ['an id null', liveMembers([null]), invalid]]) {
    const store = ready(t); store.step('members', LIVE); store.put(copyOf(OLD), 'a live copy');
    const checked = recordStep(store, record);
    assert.equal(checked.code, 1, name); assert.match(checked.log, why, name); assert.equal(allowedCopy(store), null, name);
    staged(store, index => { index.regions.na.members = ['another_model']; });                      // what the record would refuse
    const before = store.snapshot(), live = store.step('members', LIVE, {success: false});
    assert.equal(live.ran, true, name);
    unchanged(store, live, before, /::error::there is no checked live record of the regional models/, 1);
    assert.deepEqual(live.calls, [], `${name}: nothing is read or removed`);
  }
});

test('an index whose every model the record allows gives the same copy as before, a model outside it gives none', t => {
  for (const members of [MODELS, ['cmc_gem_hrdps'], ['cmc_gem_hrdps', 'other_model']]) {
    const store = ready(t), before = store.snapshot(); store.allow(members);
    const done = store.step('members', LIVE);
    assert.equal(done.code, 0, done.log); assert.equal(done.writes.length, 1);
    assert.equal(store.get(copyOf(RUN)), store.get(indexName), 'a byte copy of the staging index');
    const after = store.snapshot(); delete after[copyOf(RUN)]; assert.deepEqual(after, before);
  }
  for (const [members, change, named] of [[['dwd_icon_eu'], () => {}, /\(cmc_gem_hrdps\)/], [MODELS, index => { index.regions.eu.members = ['dwd_icon_eu', 'icon_d2']; }, /\(icon_d2\)/],
    [MODELS, index => { delete index.regions.na.members; }, /\(a region without a list of models\)/], [MODELS, index => { index.regions.na.members = 'cmc_gem_hrdps'; }, /a region without a list of models/],
    [MODELS, index => { index.regions.na.members = {k: 'cmc_gem_hrdps'}; }, /\(a region without a list of models\)/]]) {
    const store = ready(t); store.allow(members); staged(store, change);
    const before = store.snapshot(), done = store.step('members', LIVE);
    unchanged(store, done, before, /::error::the staging members index of run 2026121200 names a model the live record does not allow/, 1);
    assert.match(done.log, named);
    assert.doesNotMatch(done.calls.join('\n'), /layer-/, 'refused before any layer is read');
    assert.match(done.log, /no live members index is written for it and the run had none\./);
  }
});

test("a refused index takes the run's earlier live copy with it, though that copy names only models the record allows", t => {
  const store = ready(t); store.allow(['cmc_gem_hrdps']);
  assert.equal(store.step('members', LIVE).code, 0); const earlier = store.get(copyOf(RUN)); assert.notEqual(earlier, null);
  staged(store, index => { index.regions.eu.members = ['dwd_icon_eu']; });
  const done = store.step('members', LIVE);
  assert.equal(done.code, 1, done.log); assert.match(done.log, /names a model the live record does not allow \(dwd_icon_eu\), so no live members index is written for it and the run's earlier one is removed\./);
  assert.deepEqual(done.writes.map(line => line.replace(/ weatherx:.*\/runs\//, ' ')), ['deletefile 2026121200/members/live-members-index.json']);
  assert.equal(store.get(copyOf(RUN)), null);
  const stuck = ready(t); stuck.allow(['cmc_gem_hrdps']); stuck.step('members', LIVE); staged(stuck, index => { index.regions.eu.members = ['dwd_icon_eu']; });
  const failed = stuck.step('members', LIVE, {fail: 'deletefile'});
  assert.equal(failed.code, 1); assert.match(failed.log, /could not be removed \(rclone exit 1\)/);
});

test('an identical live copy of an index the record no longer allows is removed: the record is asked before "already copied"', t => {
  const store = ready(t); assert.equal(store.step('members', LIVE).code, 0);
  assert.equal(store.get(copyOf(RUN)), store.get(indexName));
  store.allow(['dwd_icon_eu']);                                                               // narrowed: cmc_gem_hrdps is out
  const done = store.step('members', LIVE);
  assert.equal(done.code, 1, done.log); assert.doesNotMatch(done.log, /already has this live members index/);
  assert.equal(store.get(copyOf(RUN)), null); assert.equal(done.writes.filter(line => line.startsWith('copyto')).length, 0);
});

test('an empty record: no regional model on the live site, every live copy goes and none is written', t => {
  for (const live of [RUN, YESTERDAY]) {
    const store = ready(t); store.step('members', LIVE); store.liveIndex(live);
    store.layers(OLD); store.put(copyOf(OLD), store.get(`runs/${OLD}/members/members-index.json`));
    store.put(copyOf(YESTERDAY), text({...membersIndex(YESTERDAY, {}), regions: {na: {members: []}}}));   // one that names no model
    const others = Object.fromEntries(Object.entries(store.snapshot()).filter(([name]) => !name.endsWith('live-members-index.json')));
    store.allow([]);
    const done = store.step('members', LIVE);
    assert.equal(done.code, 0, done.log); assert.match(done.log, /::notice::The live record allows no regional model/);
    assert.deepEqual(done.writes.map(line => line.split(' ')[0]), ['deletefile', 'deletefile', 'deletefile']);
    assert.deepEqual(store.snapshot(), others, 'every live copy is gone, nothing else changed');
    assert.deepEqual(store.step('members', LIVE).writes, [], 'and the next slot writes nothing');
  }
});

test('the sweep: a live copy of any run naming a model outside the record goes; one that cannot be read or listed stops the step', t => {
  const store = ready(t); store.allow(['cmc_gem_hrdps', 'dwd_icon_eu']);
  const copy = (run, members) => store.put(copyOf(run), text({...membersIndex(run, {}), regions: {na: {members}}}));
  copy(YESTERDAY, ['dwd_icon_eu']); copy(OLD, ['metno_nordic_pp']); copy(OLDER, ['cmc_gem_hrdps', 'metno_nordic_pp']); store.put(copyOf('2026120800'), 'not json');
  store.liveIndex(YESTERDAY);                                                                  // the run itself gets no copy
  const done = store.step('members', LIVE);
  assert.equal(done.code, 0, done.log); assert.match(done.log, /names run 2026121100, not 2026121200/);
  assert.deepEqual(done.writes.map(line => line.match(/\/(\d{10})\/members\//)[1]), [OLD, OLDER, '2026120800'], 'newest first');
  assert.deepEqual(store.names('runs').filter(name => name.endsWith('live-members-index.json')), [copyOf(YESTERDAY)]);
  for (const [fail, why] of [['cat .*/2026121100/members/live-members', /the live members index of run 2026121100 could not be checked against the live record or removed/],
    ['^\\S+ lsf -R', /runs\/ could not be listed \(rclone exit 1\), so the live copies are not checked/]]) {
    const again = ready(t); again.put(copyOf(YESTERDAY), 'a live copy'); again.put(copyOf(OLD), 'not json either');
    const left = again.step('members', LIVE, {fail});
    assert.equal(left.code, 1, left.log); assert.match(left.log, why);
    assert.equal(again.get(copyOf(RUN)), null, 'nothing written');
  }
  const stuck = ready(t); stuck.put(copyOf(OLD), 'not json'); stuck.put(copyOf(OLDER), 'not json');
  const failed = stuck.step('members', LIVE, {fail: `deletefile .*/${OLD}/`});
  assert.equal(failed.code, 1); assert.match(failed.log, /the live members index of run 2026121000 could not be checked/);
  assert.equal(stuck.get(copyOf(OLDER)), null, 'the others still go'); assert.equal(stuck.get(copyOf(RUN)), null);
});

test('the record is read from the checked-out commit: an edit in the working tree after checkout allows nothing more', t => {
  const store = ready(t), done = recordStep(store, liveMembers(['dwd_icon_eu']), {}, {edited: liveMembers(MODELS)});
  assert.equal(done.code, 0, done.log); assert.deepEqual(JSON.parse(allowedCopy(store)).members, ['dwd_icon_eu']);
  const before = store.snapshot(), live = store.step('members', LIVE);
  unchanged(store, live, before, /names a model the live record does not allow \(cmc_gem_hrdps\)/, 1);
  const added = ready(t), missing = recordStep(added, undefined, {}, {edited: liveMembers(MODELS)});         // a record only in the working tree
  assert.equal(missing.code, 1); assert.match(missing.log, /this atmos commit has no ops\/fusion\/members-layer-live\.v1\.json/); assert.equal(allowedCopy(added), null);
});

test('a copy left in the runner by an earlier step is never used: the record step removes it first', t => {
  for (const record of [undefined, 'not json', liveMembers(['dwd_icon_eu', 'dwd_icon_eu'])]) {
    const store = ready(t);                                                                       // the store's copy allows every model
    const done = recordStep(store, record, {}, {stale: true});
    assert.equal(done.code, 1, done.log); assert.equal(allowedCopy(store), null, 'the stale copy is gone');
    const before = store.snapshot();
    unchanged(store, store.step('members', LIVE, {success: false}), before, /there is no checked live record/, 1);
  }
});

test('a staging members index or a live copy that is more than one JSON document is not taken for one', t => {
  const store = ready(t), index = store.get(indexName);
  for (const two of [`"x"\n${index}`, `${index}${index}`, `${index}{}\n`]) {
    store.put(indexName, two);
    const before = store.snapshot();
    unchanged(store, store.step('members', LIVE), before, /::error::the staging members index is not exactly one JSON document/, 1);
  }
  const swept = ready(t), copy = swept.get(indexName);
  swept.put(copyOf(OLD), `${copy}${copy}`); swept.put(copyOf(OLDER), text({...membersIndex(OLDER, {}), regions: {na: {members: {k: 'cmc_gem_hrdps'}}}}));
  swept.put(copyOf(YESTERDAY), text({...membersIndex(YESTERDAY, {}), regions: {na: {members: ['metno_nordic_pp', 'other_model']}}}));
  const done = swept.step('members', LIVE);
  assert.equal(done.code, 0, done.log);
  assert.match(done.log, /::notice::removed: the live members index of run 2026121000, because it is not one members index with a list of models for each region/);
  assert.match(done.log, /::notice::removed: the live members index of run 2026120900, because it is not one members index with a list of models for each region/);
  assert.match(done.log, /::notice::removed: the live members index of run 2026121100, because it names a model the live record does not allow/);
  for (const run of [OLD, OLDER, YESTERDAY]) assert.equal(swept.get(copyOf(run)), null);
  const empty = ready(t); empty.put(copyOf(OLD), copy); empty.allow([]);
  assert.match(empty.step('members', LIVE).log, /::notice::removed: the live members index of run 2026121000, because the live record allows no regional model/);
});

test('only these steps name the live copy, and the fake store really holds files', t => {
  const holders = Object.entries(jobs).flatMap(([job, {steps}]) => steps.filter(step => String(step.run).replace(/^\s*#.*$/gm, '').includes('live-members-index')).map(step => `${job}: ${step.name}`));
  assert.deepEqual(holders, [`serve: ${WITHDRAW}`, `members: ${LIVE}`, `members: ${ELEMENTS}`, `members: ${WITHDRAW}`, `members: ${WATCH_READ}`]);
  const store = ready(t);
  assert.ok(statSync(store.path(`runs/${RUN}/members/layer-na.bin`)).size > 80);
});

// The regional watch (atmos data/fusion_members_watch.py), the last two steps of the members job. `answer` is what the
// stand-in for atmos's Python prints and how it ends; the arguments it was given are in the calls.
const ISSUED = {issued: {outputs: {exists: 'true'}}, todo: {outcome: 'success', outputs: {layer: 'true'}}};
function watching(t, answer = 'echo "regional-watch run=$RUN_ID ok checks=models"') {
  const store = ready(t), got = name => { const file = join(store.temp, 'members/watch', name); return existsSync(file) ? readFileSync(file, 'utf8') : null; };
  writeFileSync(join(store.bin, 'timeout'), '#!/bin/bash\nshift 3\nexec "$@"\n', {mode: 0o755});
  writeFileSync(join(store.temp, 'data/.venv/bin/python'), `#!/bin/bash\necho "atmos $*" >> "$FAKE_LOG"\n${answer}\n`, {mode: 0o755});
  writeFileSync(join(store.temp, 'data/fusion_members_watch.py'), '');
  return {store, got, run: (name, options = {}) => store.step('members', name, {steps: ISSUED, ...options})};
}

test('the watch reader only reads: an object the store does not have is an empty file, a failed read is no file', t => {
  for (const missing of [3, 4]) {
    const {store, got, run} = watching(t); store.missing = missing; store.layers(YESTERDAY);
    const before = store.snapshot(); unchanged(store, run(WATCH_READ), before, /^$/, 0);
    assert.equal(got('index.json'), store.get(`runs/${RUN}/members/members-index.json`));
    assert.equal(got('previous-index.json'), store.get(`runs/${YESTERDAY}/members/members-index.json`));
    assert.equal(got('live-index.json'), store.get('live-index.json')); assert.equal(got('live-copy.json'), '');
    store.put(copyOf(RUN), 'the copy'); assert.equal(run(WATCH_READ).code, 0); assert.equal(got('live-copy.json'), 'the copy');
    assert.match(run(WATCH_READ, {fail: 'live-members-index'}).log, /could not read live-copy\.json \(rclone exit 1\)/); assert.equal(got('live-copy.json'), null);
    run(WATCH_READ, {fail: 'live-index'}); assert.deepEqual([got('live-index.json'), got('live-copy.json')], [null, null]);
    const off = run(WATCH_READ, {vars: {...ON, FUSION_MEMBERS_LAYER_LIVE_SERVE: ''}}); assert.equal(off.calls.length, 2); assert.equal(got('live-index.json'), null);
    rmSync(store.path(`runs/${RUN}/members/members-index.json`)); run(WATCH_READ); assert.equal(got('index.json'), '');             // the serve step failed: staging has none
    run(WATCH_READ, {fail: `${RUN}/members/members-index`}); assert.equal(got('index.json'), null);
  }
  const {run} = watching(t); assert.equal(run(WATCH_READ, {vars: {...ON, FUSION_MEMBERS_LAYER_STAGING_SERVE: ''}}).ran, false);
});

test('the watch never fails the job, never stays silent, and is given what the reader read', t => {
  const {store, run} = watching(t), done = run(WATCH); assert.equal(done.code, 0); assert.doesNotMatch(done.log, /::warning::/);
  const built = join(store.temp, 'members/out', RUN, 'members'); mkdirSync(built, {recursive: true}); writeFileSync(join(built, 'members-index.json'), '{}');
  const states = / --state \S+\/learned\/state --members-state \S+\/members\/state\b/, live = / --live-index \S+\/watch\/live-index\.json --live-copy \S+\/watch\/live-copy\.json$/;
  const index = /--run 2026-12-12 --index \S+\/members\/watch\/index\.json --previous-index \S+\/members\/watch\/previous-index\.json/;     // never the runner's own build
  const call = options => run(WATCH, options).calls[0];
  for (const said of [done.calls[0], call()]) for (const part of [index, states, live]) assert.match(said, part);
  const later = call({steps: {...ISSUED, todo: {outcome: 'success', outputs: {layer: 'false'}}}}); assert.match(later, index); assert.doesNotMatch(later, states); assert.match(later, live);
  assert.match(call({steps: {...ISSUED, todo: {outcome: 'failure'}}}), states);                                                       // not silent about it
  const off = call({vars: {...ON, FUSION_MEMBERS_LAYER_LIVE_SERVE: ''}}); assert.match(off, index); assert.doesNotMatch(off, /--live/);
  const warn = watching(t, 'echo "regional-watch run=$RUN_ID warn offset checks=models"; exit 3').run(WATCH); assert.equal(warn.code, 0); assert.match(warn.log, /^::warning::regional-watch run=2026121200 warn offset checks=models$/m);
  for (const broken of ['exit 1', 'kill -9 $$', 'echo "Traceback"; exit 1', 'exit 0']) {
    const bad = watching(t, broken).run(WATCH); assert.equal(bad.code, 0); assert.match(bad.log, /^::warning::regional-watch run=2026121200 warn unchecked$/m);
  }
});
