import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseWorkflow} from '../tools/workflow-inventory.mjs';
import {CHAIN, FIRST_HOUR, issued, LANE, LAST_HOUR, main, MISSED_HOUR, MODELS, RUN_JOB, SITE, siteAnswer, START, STARTER, STORE_STEP,
  target, todayRuns, triggerAdmitted, WORK_STEP} from '../tools/fusion-learned-early-start.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workflow = name => parseWorkflow(read(`.github/workflows/${name}`), name).data;
const API = 'https://api.github.com/repos/Andrewegao/v3t7kq-cycle';
const REPO_ID = 1061234567, OWNER = 'a-person';
const TODAY = '2026121000', YESTERDAY_12 = '2026120912', TODAY_12 = '2026121012';
const ms = time => Date.parse(`2026-12-10T${time}:00Z`);
const bake = {id: 48501684144, path: '.github/workflows/catalog-bake.yml', event: 'workflow_dispatch', head_branch: 'main',
  repository: {id: REPO_ID}, head_repository: {id: REPO_ID}};
const lane = (id, created, {title = 'fusion learned: run (atmos master)', event = 'workflow_dispatch', status = 'completed', actor = OWNER} = {}) =>
  ({id, path: `.github/workflows/${LANE}`, display_title: title, event, status, created_at: created, actor: {login: actor}});
const timed = (id, created, cron, status) => lane(id, created, {title: `fusion learned: schedule ${cron} * * *`, event: 'schedule', status});
const runJob = (steps, conclusion = 'success') => ({name: RUN_JOB, conclusion, steps: Object.entries(steps).map(([name, value]) => ({name, conclusion: value}))});
const ISSUED = [runJob({[WORK_STEP]: 'success', [STORE_STEP]: 'success'})];
const ALREADY = [runJob({[WORK_STEP]: 'skipped', [STORE_STEP]: 'skipped'})];
const GAVE_UP = [runJob({[WORK_STEP]: 'success', [STORE_STEP]: 'skipped'})];

// GitHub and the site as one check sees them. `lists` overrides the learned list read by read.
class World {
  constructor({time = '09:08', site = TODAY, quality = 'good', runs = [], jobs = {}, trigger = bake, post = 'listed', red = []} = {}) {
    Object.assign(this, {now: ms(time), site, quality, runs, jobs, trigger, post, red, requests: [], next: 900, listings: 0});
  }
  served(model) { return typeof this.site === 'string' ? this.site : this.site[model]; }
  fetcher = async (url, init = {}) => {
    const json = (value, status = 200) => new Response(JSON.stringify(value), {status});
    const list = (key, rows) => json({total_count: rows.length, [key]: rows.slice(0, 100)});
    const method = init.method ?? 'GET';
    this.requests.push({method, url, body: init.body ? JSON.parse(init.body) : undefined});
    if (url.startsWith(`${SITE}/`)) {
      const model = new URL(url).pathname.split('/').at(-1);
      return json({model, runId: this.served(model), quality: this.quality});
    }
    const path = url.replace(API, '');
    if (method === 'POST' && path === `/actions/workflows/${LANE}/dispatches`) {
      if (this.post === 'listed' || this.post === 'lost-but-listed')
        this.runs = [lane(this.next++, new Date(this.now).toISOString(), {actor: STARTER, status: 'in_progress'}), ...this.runs];
      if (this.post === 'lost-but-listed') throw Object.assign(new Error('timeout'), {name: 'TimeoutError'});
      return new Response(null, {status: typeof this.post === 'number' ? this.post : 204});
    }
    if (path === `/actions/workflows/${LANE}/runs?per_page=100`) { this.listings += 1; this.onList?.(this.listings); return list('workflow_runs', this.runs); }
    if (path === `/actions/runs/${bake.id}`) return json(this.trigger);
    if (path.startsWith(`/actions/workflows/${CHAIN}/runs?status=failure&created=%3E%3D2026-12-10T00%3A00%3A00Z`)) return list('workflow_runs', this.red);
    const job = /^\/actions\/runs\/(\d+)\/jobs\?per_page=100$/.exec(path);
    if (job) return list('jobs', this.jobs[job[1]] ?? []);
    return new Response('{}', {status: 404});
  };
  async phase(PHASE, env = {}) {
    return main({PHASE, EARLY_START: '1', LEARNED_BAKE: '1', GH_TOKEN: 'fixture', GITHUB_RUN_ATTEMPT: '1',
      TRIGGER_RUN_ID: String(bake.id), GITHUB_REPOSITORY_ID: String(REPO_ID), ...env}, () => this.now, this.fetcher, async () => {});
  }
  // One whole workflow run: the start job runs only after a check that answered start; a red run is remembered.
  async bakeRun() {
    const check = await this.phase('check');
    if (check.act === 'missed') this.red = [{id: 2}, ...this.red];
    if (check.act !== 'start') return check;
    const start = await this.phase('start');
    if (start.code) this.red = [{id: 1}, ...this.red];
    return start;
  }
  get posts() { return this.requests.filter(row => row.method !== 'GET'); }
}

test('the site on today\'s 00 UTC run and nothing issued: one start, as task=run on master', async () => {
  const world = new World();
  assert.deepEqual(await world.phase('check'), {act: 'start', started: false, code: 0, reason: `${TODAY} is live on the site and not issued yet`});
  assert.deepEqual(world.posts, [], 'a check only reads');
  const started = await world.phase('start');
  assert.deepEqual({started: started.started, code: started.code}, {started: true, code: 0});
  assert.deepEqual(world.posts.map(({method, url, body}) => ({method, url, body})), [{method: 'POST', url: `${API}/actions/workflows/fusion-learned.yml/dispatches`,
    body: {ref: 'main', inputs: {task: 'run', atmos_ref: 'master'}}}]);
});

test('the site rule is the learned job\'s own: ecmwf on today\'s run, gfs on any run, neither stale', async () => {
  assert.deepEqual(MODELS, ['ecmwf', 'gfs']);
  const waiting = new World({site: {ecmwf: YESTERDAY_12, gfs: TODAY}});
  assert.match((await waiting.bakeRun()).reason, new RegExp(`the site's ecmwf is on run ${YESTERDAY_12}`)); assert.deepEqual(waiting.posts, []);
  waiting.site = TODAY; waiting.now += 600_000;
  assert.equal((await waiting.bakeRun()).started, true);
  // gfs (and aifs, which nothing asks about) have moved on to 06 UTC by midday: still a start, up to the last hour.
  for (const time of ['09:08', '13:08', '18:58'])
    assert.equal((await new World({time, site: {ecmwf: TODAY, gfs: '2026121006', aifs: '2026121006'}}).bakeRun()).started, true, time);
  assert.match((await new World({quality: 'stale'}).bakeRun()).reason, /ecmwf is stale/);
  assert.equal(siteAnswer('gfs', {model: 'gfs', runId: '2026121006', quality: 'stale'}, TODAY).go, false);
  assert.equal(siteAnswer('gfs', {model: 'gfs', quality: 'complete'}, TODAY).go, false, 'no gfs run');
  // The learned job's step still says exactly this.
  const ready = workflow(LANE).jobs.run.steps.find(step => step.id === 'ready').run;
  assert.ok(ready.includes('if [ "$ecmwf_run" = "$RUN_ID" ] && [ "$ecmwf_quality" != stale ] && [ "$gfs_run" != none ] && [ "$gfs_quality" != stale ]; then'));
  for (const bad of [null, {}, {model: 'gfs', runId: TODAY}, {model: 'ecmwf', runId: 2026121000}]) assert.equal(siteAnswer('ecmwf', bad, TODAY).go, false);
  const down = new World();
  for (const broken of [async () => new Response('', {status: 503}), async () => { throw new Error('offline'); }, async () => new Response('<html>')])
    for (const PHASE of ['check', 'start']) {
      const fetcher = down.fetcher, answer = await Object.assign(new World(), {fetcher: async (url, init) => url.startsWith(SITE) ? broken() : fetcher(url, init)}).phase(PHASE);
      assert.deepEqual([answer.act, answer.started, answer.code], ['wait', false, 0]);
    }
  assert.deepEqual(down.posts, []);
});

test('never for the 12 UTC run, and never outside the hours', async () => {
  for (let minute = 0; minute < 24 * 60; minute += 1) {
    const now = Date.UTC(2026, 11, 10, 0, minute), got = target(now), hour = Math.floor(minute / 60);
    assert.equal(got?.run ?? null, hour >= FIRST_HOUR && hour <= MISSED_HOUR ? TODAY : null);
    if (got) assert.equal(got.late, hour === MISSED_HOUR);
  }
  for (const site of [TODAY_12, YESTERDAY_12, '2026120900', {ecmwf: TODAY_12, gfs: TODAY_12}]) {
    const world = new World({time: '18:40', site});
    assert.equal((await world.bakeRun()).started, false); assert.deepEqual(world.posts, []);
  }
  for (const time of ['00:05', '07:59', '20:00', '23:59']) {
    const world = new World({time});
    for (const PHASE of ['check', 'start']) assert.match((await world.phase(PHASE)).reason, /^outside 8:00 to 19:59 UTC$/);
    assert.deepEqual(world.requests, [], 'nothing is even read');
  }
});

// A day of bake runs every ten minutes. `outcome(n)` is what became of the n-th start: [status, jobs].
async function day(outcome, options = {}) {
  const world = new World({site: YESTERDAY_12, runs: [timed(1, '2026-12-10T08:49:59Z', '17 20')], jobs: {1: GAVE_UP}, ...options});
  const starts = [], missed = [];
  for (let now = ms('00:08'); now < ms('23:59'); now += 10 * 60_000) {
    world.now = now; world.site = now < ms('09:05') ? YESTERDAY_12 : now < ms('20:55') ? TODAY : TODAY_12;
    world.runs.filter(run => run.actor.login === STARTER).reverse().forEach((run, n) => { [run.status, world.jobs[run.id]] = outcome(n); });
    const answer = await world.bakeRun();
    if (answer.started) starts.push(new Date(now).toISOString().slice(11, 16));
    if (answer.act === 'missed') missed.push(new Date(now).toISOString().slice(11, 16));
  }
  assert.equal(world.posts.length, starts.length);
  return {starts, missed};
}

test('never twice for a run that was issued or is unfinished: a whole day of bake runs sends one start', async () => {
  for (const jobs of [ISSUED, ALREADY, [runJob({[WORK_STEP]: 'success', [STORE_STEP]: 'success'}, 'failure')]])
    assert.deepEqual(await day(() => ['completed', jobs]), {starts: ['09:08'], missed: []}, 'the first bake run after the site switched');
  for (const status of ['queued', 'pending', 'in_progress']) assert.deepEqual(await day(() => [status, []]), {starts: ['09:08'], missed: []});
  // The next day is a new run.
  const next = new World({runs: [lane(5, '2026-12-09T09:08:00Z', {actor: STARTER}), lane(6, '2026-12-09T11:08:00Z', {actor: STARTER})]});
  assert.equal((await next.bakeRun()).started, true);
});

test('one more start, three hours or more later, only when this workflow\'s own run ended without issuing; never a third', async () => {
  for (const jobs of [GAVE_UP, [runJob({}, 'failure')], [runJob({}, 'cancelled')], []]) {
    assert.deepEqual(await day(n => ['completed', n === 0 ? jobs : ISSUED]), {starts: ['09:08', '12:08'], missed: []});
    assert.deepEqual(await day(() => ['completed', jobs]), {starts: ['09:08', '12:08'], missed: ['19:08']}, 'never a third, and the miss is said once');
  }
  // A late first start still gets its second only inside the hours.
  for (const [time, started] of [['18:58', true], ['19:08', false]])
    assert.equal((await new World({time, runs: [lane(10, '2026-12-10T15:58:00Z', {actor: STARTER})], jobs: {10: GAVE_UP}}).bakeRun()).started, started);
  assert.equal((await new World({time: '18:57', runs: [lane(10, '2026-12-10T15:58:00Z', {actor: STARTER})], jobs: {10: GAVE_UP}}).bakeRun()).started, false);
  // Issued since by a person or a timed slot: no second start.
  const own = lane(10, '2026-12-10T09:08:00Z', {actor: STARTER});
  for (const by of [lane(11, '2026-12-10T09:40:00Z'), timed(11, '2026-12-10T09:40:00Z', '17 10')]) {
    const world = new World({time: '12:18', runs: [by, own], jobs: {10: GAVE_UP, 11: ISSUED}});
    for (const PHASE of ['check', 'start']) assert.match((await world.phase(PHASE)).reason, /run 11 already issued/);
    assert.deepEqual(world.posts, []);
  }
  // Another learned job under way holds the second start back like the first.
  const busy = new World({time: '12:18', runs: [lane(12, '2026-12-10T10:00:00Z', {title: 'fusion learned: truth (atmos master)', status: 'in_progress'}), own], jobs: {10: GAVE_UP}});
  assert.match((await busy.bakeRun()).reason, /learned run 12 is in_progress/);
  // The site must still be able to issue it, and what the first run did must be readable.
  assert.equal((await new World({time: '12:18', site: TODAY_12, runs: [own], jobs: {10: GAVE_UP}}).bakeRun()).started, false);
  const blind = new World({time: '12:18', runs: [own]}), fetcher = blind.fetcher;
  blind.fetcher = async (url, init) => url.includes('/jobs?') ? new Response('', {status: 502}) : fetcher(url, init);
  for (const PHASE of ['check', 'start']) assert.match((await blind.phase(PHASE)).reason, /could not read everything/);
  assert.deepEqual(blind.posts, []);
});

test('a day nothing issued turns red once, from 19:00, and starts nothing then', async () => {
  // ECMWF too late all day: no start was possible, and it is said.
  const late = new World({time: '19:08', site: YESTERDAY_12, runs: [timed(1, '2026-12-10T08:49:59Z', '17 20')], jobs: {1: GAVE_UP}});
  assert.equal((await late.bakeRun()).act, 'missed');
  for (let check = 0; check < 5; check += 1) { late.now += 600_000; assert.equal((await late.bakeRun()).reason, 'this workflow is already red today'); }
  assert.deepEqual(late.posts, []);
  // Already red for an unconfirmed start: not said twice.
  assert.equal((await new World({time: '19:08', red: [{id: 1}]}).bakeRun()).act, 'wait');
  // Issued by anyone, or still being issued: nothing to say. Another job under way does not hide a miss.
  assert.match((await new World({time: '19:08', runs: [lane(7, '2026-12-10T15:00:00Z')], jobs: {7: ISSUED}}).bakeRun()).reason, /already issued/);
  assert.match((await new World({time: '19:08', runs: [lane(7, '2026-12-10T18:58:00Z', {status: 'in_progress'})]}).bakeRun()).reason, /may still issue/);
  assert.equal((await new World({time: '19:08', runs: [lane(7, '2026-12-10T18:58:00Z', {title: 'fusion learned: train (atmos master)', status: 'in_progress'})]}).bakeRun()).act, 'missed');
  // Unreadable is not a miss; and the start job starts nothing in this hour even if it runs.
  const down = new World({time: '19:08'}); down.fetcher = async () => new Response('', {status: 503});
  assert.equal((await down.bakeRun()).act, 'wait');
  const start = new World({time: '19:08'}); assert.match((await start.phase('start')).reason, /^outside/); assert.deepEqual(start.requests, []);
  // A start job that runs past the hour does not send.
  const slow = new World({time: '18:59'}); slow.onList = n => { if (n === 2) slow.now = ms('19:00'); };
  assert.match((await slow.phase('start')).reason, /the hours have passed/); assert.deepEqual(slow.posts, []);
});

test('never twice: a start whose answer was lost or refused is not sent again', async () => {
  const lost = new World({post: 'lost-but-listed'});
  assert.equal((await lost.bakeRun()).code, 0, 'GitHub took it and lists it');
  assert.equal((await lost.bakeRun()).started, false); assert.equal(lost.posts.length, 1);
  for (const post of [500, 422, 'accepted-never-listed']) {
    const world = new World({post});
    const first = await world.bakeRun();
    assert.deepEqual([first.started, first.code], [true, 1], 'red');
    for (let check = 0; check < 5; check += 1) { world.now += 600_000;
      const later = await world.bakeRun(); assert.equal(later.started, false); assert.match(later.reason, /sent and not confirmed/); }
    assert.equal(world.posts.length, 1);
  }
  const rerun = new World();
  for (const PHASE of ['check', 'start']) assert.match((await rerun.phase(PHASE, {GITHUB_RUN_ATTEMPT: '2'})).reason, /rerun/);
  assert.deepEqual(rerun.requests, []);
});

test('never a run that is already issued, by hand or by a timed slot; one that gave up does not count', async () => {
  for (const jobs of [ISSUED, ALREADY]) for (const run of [lane(7, '2026-12-10T08:59:00Z'), timed(7, '2026-12-10T08:59:00Z', '17 10')]) {
    const world = new World({runs: [run], jobs: {7: jobs}});
    for (const PHASE of ['check', 'start']) assert.match((await world.phase(PHASE)).reason, /run 7 already issued 2026121000/);
    assert.deepEqual(world.posts, []);
  }
  for (const jobs of [GAVE_UP, [runJob({[WORK_STEP]: 'skipped'}, 'failure')], [{name: 'weekly training', conclusion: 'success', steps: []}], [], undefined])
    assert.equal((await new World({runs: [lane(7, '2026-12-10T08:59:00Z')], jobs: {7: jobs}}).bakeRun()).started, true);
  // Yesterday's issue is another run's, and is not read.
  const yesterday = new World({runs: [lane(7, '2026-12-09T17:33:32Z')], jobs: {7: ISSUED}});
  assert.equal((await yesterday.bakeRun()).started, true);
  // The step names above are the learned workflow's own, and its own skip of an issued run stands behind this check.
  const run = workflow(LANE).jobs.run;
  assert.equal(run.name, RUN_JOB);
  const step = name => run.steps.find(row => row.name === name);
  assert.equal(step(STORE_STEP).if, "${{ steps.issue.outputs.store == 'true' }}");
  assert.equal(step(WORK_STEP).if, "${{ steps.issued.outputs.exists == 'false' }}");
  assert.match(run.steps.find(row => row.id === 'issued').name, /^Skip a run whose shadow issue is already in the private store/);
  assert.equal(issued([]), false);
});

test('never overlaps or displaces another learned job: anything unfinished means wait, whatever its task, branch or state', async () => {
  for (const title of ['truth (atmos master)', 'report (atmos master)', 'train (atmos master)', 'serve (atmos master)', 'replay (atmos master)',
    'run (atmos master)', 'schedule 47 21 * * *', 'schedule 17 4 * * 1', 'schedule 7 6 * * 1'])
    for (const status of ['queued', 'in_progress', 'pending', 'waiting', 'requested', 'a state GitHub adds later']) {
      const run = lane(8, '2026-12-09T23:30:00Z', {title: `fusion learned: ${title}`, status, event: 'schedule'});
      const world = new World({runs: [run]});
      for (const PHASE of ['check', 'start']) assert.match((await world.phase(PHASE)).reason, /learned run 8 is/);
      assert.deepEqual(world.posts, []);
      run.status = 'completed'; world.now += 600_000;
      assert.equal((await world.bakeRun()).started, true, 'and the next bake run after it ends starts');
    }
  // One that appears while the start job is still checking is seen by its last read, which is the request right before the start.
  const late = new World();
  late.onList = n => { if (n === 3) late.runs = [lane(8, '2026-12-10T09:07:59Z', {title: 'fusion learned: truth (atmos master)', status: 'queued'})]; };
  assert.match((await late.bakeRun()).reason, /learned run 8 is queued/); assert.deepEqual(late.posts, []);
  const clean = new World(); await clean.bakeRun();
  const post = clean.requests.findIndex(row => row.method === 'POST');
  assert.equal(clean.requests[post - 1].url, `${API}/actions/workflows/${LANE}/runs?per_page=100`);
  // A list that is short or strange is never "nothing is running".
  for (const answer of [{total_count: 3, workflow_runs: []}, {workflow_runs: []}, {total_count: 1, workflow_runs: [{}]}, {}]) {
    const fetcher = async url => url.startsWith(API) ? new Response(JSON.stringify(answer)) : new Response('{}', {status: 404});
    const result = await Object.assign(new World(), {fetcher}).phase('start');
    assert.deepEqual([result.started, result.code], [false, 0]); assert.match(result.reason, /could not read everything/);
  }
  assert.throws(() => todayRuns([lane(1, 'not a time')], 0));
  // The learned workflow still holds its one lock, and nothing here holds or cancels it.
  assert.deepEqual(workflow(LANE).concurrency, {group: 'fusion-learned-private-store', 'cancel-in-progress': false});
});

test('off switch: without it, or without the learned workflow\'s own, nothing is read or started', async () => {
  for (const env of [{EARLY_START: undefined}, {EARLY_START: ''}, {EARLY_START: '0'}, {EARLY_START: 'true'}, {LEARNED_BAKE: undefined}, {LEARNED_BAKE: '0'}, {PHASE: 'other'}, {GH_TOKEN: ''}, {TRIGGER_RUN_ID: ''}])
    for (const PHASE of ['check', 'start']) {
      const world = new World(), answer = await world.phase(PHASE, env);
      assert.deepEqual([answer.act, answer.started, answer.code], ['wait', false, 0]); assert.deepEqual(world.requests, []);
    }
});

test('refuses a trigger that is not this repository\'s component bake on main', async () => {
  assert.equal(triggerAdmitted(bake, String(REPO_ID)), true);
  for (const trigger of [{...bake, head_repository: {id: 999}}, {...bake, event: 'pull_request'}, {...bake, path: '.github/workflows/other.yml'},
    {...bake, head_branch: 'feature'}, {...bake, head_repository: null}, null]) {
    const world = new World({trigger});
    assert.match((await world.bakeRun()).reason, /not this repository's own/); assert.deepEqual(world.posts, []);
  }
});

test('the quiet checks are cheap: two requests once issued, and while the site is still on an older run', async () => {
  const done = new World({time: '12:08', runs: [lane(5, '2026-12-10T09:08:00Z', {actor: STARTER})], jobs: {5: ISSUED}});
  await done.bakeRun(); assert.equal(done.requests.length, 2);
  const early = new World({site: YESTERDAY_12});
  await early.bakeRun(); assert.equal(early.requests.length, 2);
  const start = new World({runs: [1, 2, 3, 4].map(id => timed(id, '2026-12-10T05:00:00Z', '17 10')), jobs: {1: GAVE_UP, 2: GAVE_UP, 3: GAVE_UP, 4: GAVE_UP}});
  await start.bakeRun();
  assert.equal(start.requests.filter(row => row.url.startsWith(API)).length, 15, 'the one check that starts');
  assert.equal(start.requests.filter(row => row.url.startsWith(SITE)).length, 4);
});

// The declared `if` of each job, evaluated: GitHub's operators here read the same in JavaScript.
const condition = (job, context) => new Function('vars', 'github', 'needs', 'contains',
  `return (${job.if.replace(/^\$\{\{|\}\}$/g, '')})`)(context.vars, context.github, context.needs, (text, part) => String(text ?? '').includes(part));
const context = ({vars = {FUSION_LEARNED_EARLY_START: '1', FUSION_LEARNED_BAKE: '1'}, run = {}, act = 'start', attempt = 1} = {}) => ({vars,
  github: {run_attempt: attempt, repository: 'o/r', event: {workflow_run: {event: 'workflow_dispatch', head_branch: 'main', created_at: '2026-12-10T09:08:39Z',
    head_repository: {full_name: 'o/r'}, ...run}}}, needs: {check: {outputs: {act}}}});

test('merging alone starts nothing: every job is off until the variable is 1, and then only for this repository\'s bake on main, 08 to 19 UTC', () => {
  const {check, start, missed} = workflow(CHAIN).jobs;
  assert.deepEqual(Object.keys(workflow(CHAIN).jobs), ['check', 'start', 'missed']);
  assert.equal(condition(check, context()), true); assert.equal(condition(start, context()), true); assert.equal(condition(missed, context({act: 'missed'})), true);
  for (const vars of [{}, {FUSION_LEARNED_BAKE: '1'}, {FUSION_LEARNED_EARLY_START: '0', FUSION_LEARNED_BAKE: '1'}, {FUSION_LEARNED_EARLY_START: '1'}, {FUSION_LEARNED_EARLY_START: 'true', FUSION_LEARNED_BAKE: '1'}])
    for (const [job, act] of [[check], [start, 'start'], [missed, 'missed']]) assert.equal(condition(job, context({vars, act})), false, JSON.stringify(vars));
  for (const [job, act] of [[check], [start, 'start'], [missed, 'missed']]) assert.equal(condition(job, context({attempt: 2, act})), false);
  for (const run of [{event: 'pull_request'}, {head_branch: 'x'}, {head_repository: {full_name: 'fork/r'}}]) assert.equal(condition(check, context({run})), false);
  assert.equal(condition(check, context({run: {event: 'schedule'}})), true);
  for (const act of ['wait', 'missed', '', null]) assert.equal(condition(start, context({act})), false);
  for (const act of ['wait', 'start', '', null]) assert.equal(condition(missed, context({act})), false);
  assert.deepEqual([missed.permissions, missed.steps.length], [{}, 1]); assert.equal(missed.name, "learned temperature: today's run not issued"); assert.match(missed.steps[0].run, /Before 20:00 UTC/); assert.match(missed.steps[0].run, /^echo "::error::.*"\nexit 1\n$/);
  for (let hour = 0; hour < 24; hour += 1)
    assert.equal(condition(check, context({run: {created_at: `2026-12-10T${String(hour).padStart(2, '0')}:08:39Z`}})), hour >= FIRST_HOUR && hour <= MISSED_HOUR, String(hour));
  assert.deepEqual([FIRST_HOUR, LAST_HOUR, MISSED_HOUR], [8, 18, 19]);
});

test('cannot slow or fail the bake, and cannot loop', () => {
  const data = workflow(CHAIN), names = readdirSync(new URL('../.github/workflows/', import.meta.url)).filter(name => /\.ya?ml$/.test(name));
  assert.deepEqual(data.on, {workflow_run: {workflows: ['WeatherX component bake'], types: ['requested'], branches: ['main']}});
  assert.equal(workflow('catalog-bake.yml').name, 'WeatherX component bake');
  assert.deepEqual(data.concurrency, {group: 'weatherx-fusion-learned-early-start', 'cancel-in-progress': false});
  for (const name of names.filter(name => name !== CHAIN)) {
    const source = read(`.github/workflows/${name}`);
    assert.ok(!source.includes('weatherx-fusion-learned-early-start'), `${name} shares the lock`);
    assert.ok(!source.includes(`workflows/${CHAIN}`) || name === 'scheduler-ci.yml', `${name} reads or starts this workflow`);
    // Neither this workflow nor the one it starts starts anything in turn.
    const chained = workflow(name).on?.workflow_run?.workflows ?? [];
    assert.ok(!chained.includes(data.name) && !chained.includes(workflow(LANE).name), `${name} chains off a learned run`);
  }
  assert.ok(!/^\s+workflow_run:/m.test(read(`.github/workflows/${LANE}`)));
  for (const job of Object.values(data.jobs)) assert.ok(job['timeout-minutes'] <= 10);
  assert.equal(data.jobs.check['continue-on-error'], true, 'a broken check never turns the run red');
  assert.equal(data.jobs.start['continue-on-error'], undefined);
});

test('holds no secret, no environment and the same token rights as the other chains, and can start one thing only', () => {
  const source = read(`.github/workflows/${CHAIN}`), tool = read('tools/fusion-learned-early-start.mjs'), {jobs, permissions} = workflow(CHAIN);
  assert.deepEqual(permissions, {contents: 'read'});
  assert.deepEqual(jobs.check.permissions, {contents: 'read', actions: 'read'});
  assert.deepEqual(jobs.start.permissions, workflow('sea-planner-chain.yml').jobs.dispatch.permissions);
  assert.doesNotMatch(source.replace(/^\s*#.*$/gm, ''), /secrets|environment:|write-all|ssh-key|upload-artifact|actions\/cache/);
  assert.equal((tool.match(/method: 'POST'/g) || []).length, 1); assert.equal((tool.match(/\/dispatches/g) || []).length, 1);
  assert.doesNotMatch(tool, /\/cancel|\/enable|\/disable|\/rerun|method: '(?:PUT|PATCH|DELETE)'/);
  assert.deepEqual(START, {ref: 'main', inputs: {task: 'run', atmos_ref: 'master'}}); assert.ok(Object.isFrozen(START.inputs));
  // The learned workflow keeps its gates and its four timed slots for this run.
  const learned = workflow(LANE);
  for (const cron of ['17 10 * * *', '17 14 * * *', '17 17 * * *', '17 20 * * *']) assert.ok(learned.on.schedule.some(row => row.cron === cron));
  assert.match(learned.jobs.run.if, /vars\.FUSION_LEARNED_BAKE == '1' && github\.ref == 'refs\/heads\/main'/);
  assert.match(learned.jobs.run.if, /github\.event_name == 'workflow_dispatch' && inputs\.task == 'run'/);
  assert.ok(learned.on.workflow_dispatch.inputs.task.options.includes(START.inputs.task));
  assert.match(read('.github/workflows/scheduler-ci.yml'), /node --test tests\/fusion-learned-early-start\.mjs/);
});

test('the tables step acts on the comparison\'s verdict for temperature only: wind10 and rh are printed, an odd file stops it', t => {
  const step = workflow('fusion-learned.yml').jobs.run.steps.find(({name}) => name === 'Build the private tables for this run');
  const temp = mkdtempSync(join(tmpdir(), 'print-first-')), stored = join(temp, 'learned/state/verdicts/latest.json');
  t.after(() => rmSync(temp, {recursive: true, force: true}));
  mkdirSync(join(temp, 'data/.venv/bin'), {recursive: true});
  mkdirSync(join(temp, 'learned/state/verdicts'), {recursive: true});
  // The runner's Python: the step's own script runs as it is, the bake only notes the verdict file it was given.
  writeFileSync(join(temp, 'data/.venv/bin/python'), `#!/bin/bash
if [ "$2" = - ]; then exec python3 "$@"; fi
echo '{}' > "$RUNNER_TEMP/given.json"
while [ $# -gt 0 ]; do if [ "$1" = --verdicts ]; then cp "$2" "$RUNNER_TEMP/given.json"; fi; shift; done
`);
  chmodSync(join(temp, 'data/.venv/bin/python'), 0o755);
  const run = text => {
    rmSync(join(temp, 'given.json'), {force: true}); rmSync(join(temp, 'summary.md'), {force: true}); rmSync(stored, {force: true});
    if (text !== null) writeFileSync(stored, text);
    const {status} = spawnSync('/bin/bash', ['-e', '-c', step.run], {cwd: temp, encoding: 'utf8', env: {PATH: process.env.PATH, RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: join(temp, 'summary.md'), RUN_ID: TODAY, RUN_DATE: '2026-12-10', ATMOS_SHA: 'a'.repeat(40)}});
    if (text !== null) assert.equal(readFileSync(stored, 'utf8'), text);                       // the stored verdict is only read
    return {status, given: existsSync(join(temp, 'given.json')) ? JSON.parse(readFileSync(join(temp, 'given.json'), 'utf8')) : null,
      printed: existsSync(join(temp, 'summary.md')) ? readFileSync(join(temp, 'summary.md'), 'utf8') : ''};
  };
  const pending = {precip6h: 'pending', rh: 'pending', temp: 'pending', wind10: 'pending'};
  assert.deepEqual(run(null), {status: 0, given: {}, printed: ''});                            // no report yet
  for (const change of [{}, {wind10: 'fail'}, {rh: 'fail'}, {temp: 'fail'}, {temp: 'pass', rh: 'pass', wind10: 'pass'}]) {
    const verdicts = {...pending, ...change}, {status, given, printed} = run(JSON.stringify(verdicts));
    assert.deepEqual({status, given}, {status: 0, given: {precip6h: 'pending', temp: verdicts.temp}});
    for (const [element, verdict] of Object.entries(verdicts)) assert.ok(printed.split(';')[0].includes(`"${element}": "${verdict}"`));
  }
  const {wind10, ...noWind} = pending;
  for (const odd of ['', '{"temp":', '[]', 'null', '{}', JSON.stringify({verdicts: pending}), JSON.stringify(noWind), JSON.stringify({...pending, rh: 'FAIL'})]) {
    const {status, given} = run(odd);
    assert.notEqual(status, 0, odd);
    assert.equal(given, null, odd);                                                           // no tables: never read as all pending
  }
});
