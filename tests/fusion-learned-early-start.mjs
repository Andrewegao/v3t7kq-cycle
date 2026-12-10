import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {parseWorkflow} from '../tools/workflow-inventory.mjs';
import {CHAIN, FIRST_HOUR, issued, LANE, LAST_HOUR, laneAnswer, main, MODELS, RUN_JOB, SITE, siteAnswer, START, STARTER, STORE_STEP,
  target, triggerAdmitted, WORK_STEP} from '../tools/fusion-learned-early-start.mjs';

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
  // One whole workflow run: the start job runs only after a check that answered due; a red start is remembered.
  async bakeRun() {
    const check = await this.phase('check');
    if (!check.due) return check;
    const start = await this.phase('start');
    if (start.code) this.red = [{id: 1}, ...this.red];
    return start;
  }
  get posts() { return this.requests.filter(row => row.method !== 'GET'); }
}

test('three models on today\'s 00 UTC run and nothing issued: one start, as task=run on master', async () => {
  const world = new World();
  assert.deepEqual(await world.phase('check'), {due: true, started: false, code: 0, reason: `${TODAY} is live on the site and not issued yet`});
  assert.deepEqual(world.posts, [], 'a check only reads');
  const started = await world.phase('start');
  assert.deepEqual({started: started.started, code: started.code}, {started: true, code: 0});
  assert.deepEqual(world.posts.map(({method, url, body}) => ({method, url, body})), [{method: 'POST', url: `${API}/actions/workflows/fusion-learned.yml/dispatches`,
    body: {ref: 'main', inputs: {task: 'run', atmos_ref: 'master'}}}]);
});

test('waits while any of the three models is not on the 00 UTC run, stale or unreadable, then starts', async () => {
  for (const model of MODELS) {
    const world = new World({site: {ecmwf: TODAY, gfs: TODAY, aifs: TODAY, [model]: YESTERDAY_12}});
    assert.match((await world.bakeRun()).reason, new RegExp(`the site's ${model} is on run ${YESTERDAY_12}`));
    assert.deepEqual(world.posts, []);
    world.site = TODAY; world.now += 600_000;
    assert.equal((await world.bakeRun()).started, true);
  }
  assert.deepEqual([...MODELS].sort(), ['aifs', 'ecmwf', 'gfs']);
  assert.equal(siteAnswer('gfs', {model: 'gfs', runId: TODAY, quality: 'stale'}, TODAY).go, false);
  for (const bad of [null, {}, {model: 'gfs', runId: TODAY}, {model: 'ecmwf', runId: 2026121000}]) assert.equal(siteAnswer('ecmwf', bad, TODAY).go, false);
  const down = new World();
  for (const broken of [async () => new Response('', {status: 503}), async () => { throw new Error('offline'); }, async () => new Response('<html>')])
    for (const PHASE of ['check', 'start']) {
      const fetcher = down.fetcher, answer = await Object.assign(new World(), {fetcher: async (url, init) => url.startsWith(SITE) ? broken() : fetcher(url, init)}).phase(PHASE);
      assert.deepEqual([answer.due, answer.started, answer.code], [false, false, 0]);
    }
  assert.deepEqual(down.posts, []);
});

test('never for the 12 UTC run, and never outside the hours', async () => {
  for (let minute = 0; minute < 24 * 60; minute += 1) {
    const now = Date.UTC(2026, 11, 10, 0, minute), got = target(now), hour = Math.floor(minute / 60);
    assert.equal(got?.run ?? null, hour >= FIRST_HOUR && hour <= LAST_HOUR ? TODAY : null);
  }
  for (const site of [TODAY_12, YESTERDAY_12, '2026120900', {ecmwf: TODAY, gfs: TODAY_12, aifs: TODAY_12}]) {
    const world = new World({time: '18:40', site});
    assert.equal((await world.bakeRun()).started, false); assert.deepEqual(world.posts, []);
  }
  for (const time of ['00:05', '07:59', '19:00', '23:59']) {
    const world = new World({time});
    for (const PHASE of ['check', 'start']) assert.match((await world.phase(PHASE)).reason, /^outside 8:00 to 18:59 UTC$/);
    assert.deepEqual(world.requests, [], 'nothing is even read');
  }
});

test('never twice for one run: a whole day of bake runs sends one start, whatever became of it', async () => {
  for (const [status, jobs] of [['in_progress', []], ['completed', ISSUED], ['completed', GAVE_UP], ['completed', [runJob({}, 'failure')]], ['completed', [runJob({}, 'cancelled')]]]) {
    const world = new World({site: YESTERDAY_12, runs: [timed(1, '2026-12-10T08:49:59Z', '17 20')], jobs: {1: GAVE_UP}});
    let starts = 0;
    for (let now = ms('00:08'); now < ms('23:59'); now += 10 * 60_000) {
      world.now = now;
      world.site = now < ms('09:05') ? YESTERDAY_12 : now < ms('20:55') ? TODAY : TODAY_12;
      const own = world.runs.find(run => run.actor.login === STARTER);
      if (own) { own.status = status; world.jobs[own.id] = jobs; }
      if ((await world.bakeRun()).started) starts += 1;
    }
    assert.equal(starts, 1); assert.equal(world.posts.length, 1, status);
    assert.equal(world.runs.find(run => run.actor.login === STARTER).created_at, '2026-12-10T09:08:00.000Z', 'the first bake run after the site switched');
  }
  // The next day is a new run.
  const next = new World({runs: [lane(5, '2026-12-09T09:08:00Z', {actor: STARTER})]});
  assert.equal((await next.bakeRun()).started, true);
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
  assert.throws(() => laneAnswer([lane(1, 'not a time')], 0));
  // The learned workflow still holds its one lock, and nothing here holds or cancels it.
  assert.deepEqual(workflow(LANE).concurrency, {group: 'fusion-learned-private-store', 'cancel-in-progress': false});
});

test('off switch: without it, or without the learned workflow\'s own, nothing is read or started', async () => {
  for (const env of [{EARLY_START: undefined}, {EARLY_START: ''}, {EARLY_START: '0'}, {EARLY_START: 'true'}, {LEARNED_BAKE: undefined}, {LEARNED_BAKE: '0'}, {PHASE: 'other'}, {GH_TOKEN: ''}, {TRIGGER_RUN_ID: ''}])
    for (const PHASE of ['check', 'start']) {
      const world = new World(), answer = await world.phase(PHASE, env);
      assert.deepEqual([answer.due, answer.started, answer.code], [false, false, 0]); assert.deepEqual(world.requests, []);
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

test('the quiet checks are cheap: one request once started, two while the site is still on an older run', async () => {
  const done = new World({runs: [lane(5, '2026-12-10T09:08:00Z', {actor: STARTER})]});
  await done.bakeRun(); assert.equal(done.requests.length, 1);
  const early = new World({site: YESTERDAY_12});
  await early.bakeRun(); assert.equal(early.requests.length, 2);
  const start = new World({runs: [1, 2, 3, 4].map(id => timed(id, '2026-12-10T05:00:00Z', '17 10')), jobs: {1: GAVE_UP, 2: GAVE_UP, 3: GAVE_UP, 4: GAVE_UP}});
  await start.bakeRun();
  assert.equal(start.requests.filter(row => row.url.startsWith(API)).length, 15, 'the one check that starts');
  assert.equal(start.requests.filter(row => row.url.startsWith(SITE)).length, 6);
});

// The declared `if` of each job, evaluated: GitHub's operators here read the same in JavaScript.
const condition = (job, context) => new Function('vars', 'github', 'needs', 'contains',
  `return (${job.if.replace(/^\$\{\{|\}\}$/g, '')})`)(context.vars, context.github, context.needs, (text, part) => String(text ?? '').includes(part));
const context = ({vars = {FUSION_LEARNED_EARLY_START: '1', FUSION_LEARNED_BAKE: '1'}, run = {}, due = 'true', attempt = 1} = {}) => ({vars,
  github: {run_attempt: attempt, repository: 'o/r', event: {workflow_run: {event: 'workflow_dispatch', head_branch: 'main', created_at: '2026-12-10T09:08:39Z',
    head_repository: {full_name: 'o/r'}, ...run}}}, needs: {check: {outputs: {due}}}});

test('merging alone starts nothing: both jobs are off until the variable is 1, and then only for this repository\'s bake on main, 08 to 18 UTC', () => {
  const {check, start} = workflow(CHAIN).jobs;
  assert.equal(condition(check, context()), true); assert.equal(condition(start, context()), true);
  for (const vars of [{}, {FUSION_LEARNED_BAKE: '1'}, {FUSION_LEARNED_EARLY_START: '0', FUSION_LEARNED_BAKE: '1'}, {FUSION_LEARNED_EARLY_START: '1'}, {FUSION_LEARNED_EARLY_START: 'true', FUSION_LEARNED_BAKE: '1'}])
    for (const job of [check, start]) assert.equal(condition(job, context({vars})), false, JSON.stringify(vars));
  for (const job of [check, start]) assert.equal(condition(job, context({attempt: 2})), false);
  for (const run of [{event: 'pull_request'}, {head_branch: 'x'}, {head_repository: {full_name: 'fork/r'}}]) assert.equal(condition(check, context({run})), false);
  assert.equal(condition(check, context({run: {event: 'schedule'}})), true);
  for (const due of ['false', '', undefined]) assert.equal(condition(start, context({due: due ?? null})), false);
  for (let hour = 0; hour < 24; hour += 1)
    assert.equal(condition(check, context({run: {created_at: `2026-12-10T${String(hour).padStart(2, '0')}:08:39Z`}})), hour >= FIRST_HOUR && hour <= LAST_HOUR, String(hour));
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
  assert.equal(data.jobs.check['continue-on-error'], true, 'a broken check is never read as a sent start');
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
