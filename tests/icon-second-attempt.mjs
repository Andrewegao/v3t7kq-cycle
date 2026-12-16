import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chainDecision, dueRun, eligibleMs, main, nearWholeBake, servedRun, triggerAdmitted, ACTIVE, ELIGIBLE_MINUTES, ICON_TITLE,
  INDEX, LANE, MAX_ATTEMPTS, MIN_GAP_MINUTES, QUIET_AFTER_MINUTES, QUIET_BEFORE_MINUTES, STUCK_MINUTES, WHOLE_BAKE_HOURS,
  WHOLE_BAKE_MINUTE} from '../tools/icon-second-attempt.mjs';

// 2026-12-16 19:08Z: the 14:35Z whole bake lost ICON, the 12Z run is complete and 00Z is served.
const NOW = Date.parse('2026-12-16T19:08:30Z');
const REPO_ID = 1061234567;
const ALL = 'bake: all models + whole-data maintenance';
const at = minutes => new Date(NOW - minutes * 60000).toISOString();
// A run that started `minutes` ago and, when completed, ended `ended` minutes ago.
const run = (minutes, {id = 1, title = ICON_TITLE, status = 'completed', ended = minutes - 30, event = 'workflow_dispatch'} = {}) =>
  ({id, path: '.github/workflows/bake.yml', status, event, display_title: title, created_at: at(minutes), run_started_at: at(minutes), updated_at: at(ended)});
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const bake = {id: 49848679160, path: '.github/workflows/catalog-bake.yml', event: 'workflow_dispatch', head_branch: 'main',
  repository: {id: REPO_ID}, head_repository: {id: REPO_ID}};
const pointer = id => ({model: 'icon', runs: [{init_time: `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(8)}:00:00Z`, path: `runs/${id}/`}], schemaVersion: 1});
const decide = over => chainDecision({enabled: 'true', served: '2026121600', lane: [], active: [], now: NOW, ...over});

// active: {status: [runs]}; created: the bake.yml runs listed by the n-th poll after the dispatch.
function fixture({lanes = [], active = {}, trigger = bake, served = pointer('2026121600'), index = 200, dispatch = 204, created = () => [], list} = {}) {
  const requests = [];let polls = 0;
  const fetcher = async (url, init = {}) => {
    const json = (value, status = 200) => new Response(JSON.stringify(value), {status});
    if (url === INDEX) { requests.push({method: init.method, path: 'INDEX'});return json(served, index); }
    const path = url.replace('https://api.github.com/repos/Andrewegao/v3t7kq-cycle', '');
    requests.push({method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined});
    if (path === `/actions/runs/${bake.id}`) return json(trigger);
    if (list && path.includes('/runs?')) return list(path);
    const status = /\/workflows\/bake\.yml\/runs\?status=([a-z_]+)&per_page=30$/.exec(path);
    if (status) return json({workflow_runs: active[status[1]] ?? []});
    if (path === '/actions/workflows/bake.yml/runs?branch=main&per_page=50') return json({workflow_runs: lanes});
    if (path === '/actions/workflows/bake.yml/runs?branch=main&event=workflow_dispatch&per_page=5') return json({workflow_runs: [...created(++polls), ...lanes]});
    if (path === '/actions/workflows/bake.yml/dispatches') return new Response(null, {status: dispatch});
    return json({}, 404);
  };
  return {requests, fetcher, polls: () => polls, dispatches: () => requests.filter(r => r.method === 'POST')};
}
const env = (ENABLED = 'true') => ({ENABLED, GH_TOKEN: 'fixture', GITHUB_RUN_ID: '49848693999', TRIGGER_RUN_ID: String(bake.id), GITHUB_REPOSITORY_ID: String(REPO_ID)});
const sleeps = [];const sleep = async ms => { sleeps.push(ms); };
const quiet = async fn => { const log = console.log, lines = [];console.log = text => lines.push(text);
  try { return {result: await fn(), text: lines.join('\n')}; } finally { console.log = log; } };

test('the due run is the newest six-hour run at least 3 h 10 min old', () => {
  assert.equal(ELIGIBLE_MINUTES, 190);
  for (const [time, expected] of [['2026-12-16T15:09:59Z', '2026121606'], ['2026-12-16T15:10:00Z', '2026121612'], ['2026-12-16T21:09:59Z', '2026121612'],
    ['2026-12-16T21:10:00Z', '2026121618'], ['2026-12-17T03:09:00Z', '2026121618'], ['2027-01-01T03:09:59Z', '2026123118'], ['2027-01-01T03:10:00Z', '2027010100']])
    assert.equal(dueRun(Date.parse(time)), expected, time);
  assert.equal(new Date(eligibleMs('2026121612')).toISOString(), '2026-12-16T15:10:00.000Z');
});

test('dispatches model=icon once when the due run is not served and nothing is active, then waits for the new run', async () => {
  assert.equal(LANE, 'bake.yml');
  const due = fixture({lanes: [run(273, {title: ALL, id: 2})],
    created: poll => poll >= 2 ? [run(0, {id: 99, status: 'queued'})] : [run(0, {id: 98, status: 'queued', title: 'bake: gfs only (whole-data maintenance skipped)'})]});
  sleeps.length = 0;
  const {result, text} = await quiet(() => main(env(), NOW, due.fetcher, sleep));
  assert.equal(result, 0);
  assert.deepEqual(due.dispatches(), [{method: 'POST', path: '/actions/workflows/bake.yml/dispatches', body: {ref: 'main', inputs: {model: 'icon'}}}]);
  assert.equal(due.polls(), 2, 'another new run is not taken for the ICON run');assert.deepEqual(sleeps, [3000, 3000]);
  assert.match(text, /dispatched bake\.yml model=icon \(run 99\)[\s\S]*run 2026121612 should be complete and the site serves 2026121600/);
  for (const status of ['queued', 'pending', 'waiting', 'requested', 'in_progress'])
    assert.ok(due.requests.some(r => r.path === `/actions/workflows/bake.yml/runs?status=${status}&per_page=30`), status);
});

test('does not dispatch when the variable is unset or not exactly true, and then reads nothing', async () => {
  for (const value of [undefined, '', 'false', 'TRUE', '1']) {
    const off = fixture();
    const {result, text} = await quiet(() => main({...env(), ENABLED: value}, NOW, off.fetcher, sleep));
    assert.equal(result, 0);assert.deepEqual(off.requests, [], String(value));
    assert.match(text, /ICON_SECOND_ATTEMPT_ENABLED is not `true`/);
  }
});

test('a served due run, or a newer one, is a no-op that reads no run list', async () => {
  for (const [served, now] of [['2026121612', NOW], ['2026121618', Date.parse('2026-12-16T20:59:00Z')]]) {
    const done = fixture({served: pointer(served)});
    assert.equal((await quiet(() => main(env(), now, done.fetcher, sleep))).result, 0);
    assert.deepEqual(done.requests.map(r => r.path), [`/actions/runs/${bake.id}`, 'INDEX'], served);
  }
});

test('never dispatches near a whole-bake slot, where an active bake.yml run would make the scheduler skip that bake', async () => {
  const [, minute, hours] = /WHOLE_BAKE_CRON = '(\d+) ([\d,]+) \* \* \*'/.exec(read('scheduler/src/schedules.ts'));
  assert.equal(WHOLE_BAKE_MINUTE, +minute);assert.deepEqual([...WHOLE_BAKE_HOURS], hours.split(',').map(Number));
  const lookback = /DEDUPE_LOOKBACK_MS = (\d+) \* 60_000;/.exec(read('scheduler/src/schedules.ts'));
  const timeout = /timeout-minutes: (\d+)/.exec(read('.github/workflows/icon-second-attempt.yml'));
  assert.ok(QUIET_BEFORE_MINUTES > Number(lookback[1]) + Number(timeout[1]) + 10, 'the last dispatch is far older than the scheduler lookback');
  assert.equal(QUIET_AFTER_MINUTES, 15);
  for (const hour of ['02', '08', '14', '20']) {
    const near = time => nearWholeBake(Date.parse(`2026-12-16T${hour}:${time}Z`));
    for (const time of ['00:00', '25:00', '35:00', '49:59']) assert.equal(near(time), true, `${hour}:${time}`);
    assert.equal(near('50:00'), false);
    assert.equal(nearWholeBake(Date.parse(`2026-12-16T${hour}:00:00Z`) - 1000), false);
  }
  const slot = fixture();
  assert.equal((await quiet(() => main(env(), Date.parse('2026-12-16T20:08:30Z'), slot.fetcher, sleep))).result, 0);
  assert.deepEqual(slot.requests.map(r => r.path), [`/actions/runs/${bake.id}`, 'INDEX']);
});

test('stays green while a run that can collect ICON is active; another model\'s single run does not hold it back', async () => {
  for (const status of ACTIVE) for (const title of [ALL, ICON_TITLE, 'bake: recovery of icon from run 33925520386 (whole-data maintenance skipped)',
    'bake: recovery of run 33925520386 (all models + whole-data maintenance)', 'bake: staging Wind100 only (whole-data maintenance skipped)', 'bake', undefined]) {
    const busy = fixture({active: {[status]: [run(40, {id: 5, status, title})]}});
    assert.equal((await quiet(() => main(env(), NOW, busy.fetcher, sleep))).result, 0);
    assert.deepEqual(busy.dispatches(), [], `${status} ${title}`);
  }
  for (const model of ['gfs', 'ecmwf', 'hrrr-ak', 'arome-antilles'])
    assert.equal(decide({active: [run(40, {status: 'in_progress', title: `bake: ${model} only (whole-data maintenance skipped)`})]}).dispatch, true, model);
});

test('a run active for more than 8 hours, or with no readable start, turns the chain red without a dispatch', async () => {
  assert.equal(STUCK_MINUTES, 480);
  assert.equal(decide({active: [run(480, {status: 'waiting', title: ALL})]}).stuck, false);
  assert.equal(decide({active: [{id: 6, status: 'queued', display_title: ALL}]}).stuck, true);
  const stuck = fixture({active: {waiting: [run(481, {id: 37521254217, status: 'waiting', title: ALL})]}});
  const {result, text} = await quiet(() => main(env(), NOW, stuck.fetcher, sleep));
  assert.equal(result, 1);assert.deepEqual(stuck.dispatches(), []);
  assert.match(text, /BLOCKED[\s\S]*run 37521254217 \(bake\.yml\) is waiting since 481 min ago/);
});

test('at most two ICON-only runs per ICON run, whoever started them and however they ended', async () => {
  assert.equal(MAX_ATTEMPTS, 2);
  // 12Z became eligible at 15:10Z, 238 min before NOW.
  assert.equal(decide({lane: [run(60, {id: 11})]}).dispatch, true);
  assert.equal(decide({lane: [run(60, {id: 12}), run(239, {id: 11})]}).dispatch, true, 'an attempt for the previous run does not count');
  const two = fixture({lanes: [run(60, {id: 12}), run(100, {id: 13, title: ALL}), run(238, {id: 11, event: 'schedule'})]});
  const {result, text} = await quiet(() => main(env(), NOW, two.fetcher, sleep));
  assert.equal(result, 0);assert.deepEqual(two.dispatches(), []);
  assert.match(text, /2 ICON-only runs \(12, 11\) have not brought run 2026121612; the limit is 2/);
});

test('waits until the last ICON-only run ended more than ten minutes ago, so its result is public first', () => {
  assert.equal(MIN_GAP_MINUTES, 10);
  assert.equal(decide({lane: [run(60, {ended: 10})]}).dispatch, false);
  assert.equal(decide({lane: [run(60, {ended: 11})]}).dispatch, true);
  assert.equal(decide({lane: [{...run(60), updated_at: undefined}]}).dispatch, false);
  assert.equal(decide({lane: [{...run(60), created_at: undefined}]}).dispatch, false);
  assert.equal(decide({lane: [run(20, {title: ALL, ended: 1})]}).dispatch, true, 'only ICON-only runs set the gap');
});

test('refuses a trigger that is not this repository\'s catalog-bake.yml on main', async () => {
  assert.equal(triggerAdmitted(bake, String(REPO_ID)), true);
  assert.equal(triggerAdmitted({...bake, event: 'schedule'}, REPO_ID), true);
  for (const trigger of [{...bake, head_repository: {id: 999}}, {...bake, repository: {id: 999}, head_repository: {id: 999}},
    {...bake, event: 'pull_request'}, {...bake, event: 'pull_request_target'}, {...bake, path: '.github/workflows/evil.yml'},
    {...bake, head_branch: 'feature'}, {...bake, head_repository: null}]) {
    const forged = fixture({trigger});
    await assert.rejects(main(env(), NOW, forged.fetcher, sleep), /refusing trigger run 49848679160/, JSON.stringify(trigger));
    assert.deepEqual(forged.requests.map(r => r.path), [`/actions/runs/${bake.id}`]);
  }
  await assert.rejects(main({...env(), GITHUB_REPOSITORY_ID: ''}, NOW, fixture().fetcher, sleep), /refusing trigger run/);
  await assert.rejects(main({...env(), TRIGGER_RUN_ID: ''}, NOW, fixture().fetcher, sleep), /refusing trigger run/);
});

test('a missing or malformed public index never authorizes a dispatch', async () => {
  const good = pointer('2026121600'), row = good.runs[0];
  assert.equal(servedRun(good, NOW), '2026121600');
  for (const bad of [null, [], {...good, model: 'gfs'}, {...good, schemaVersion: 2}, {...good, runs: []}, {...good, runs: [row, row]},
    {...good, runs: {0: row, length: 1}}, {...good, runs: [{...row, path: 'runs/2026121603/'}]}, {...good, runs: [{...row, path: 'runs/2026121606/'}]},
    {...good, runs: [{...row, init_time: undefined}]}, pointer('2026133100'), pointer('2026121700')]) {
    const malformed = fixture({served: bad});
    await assert.rejects(main(env(), NOW, malformed.fetcher, sleep), /invalid public ICON index/, JSON.stringify(bad));
    assert.deepEqual(malformed.dispatches(), []);
  }
  const absent = fixture({index: 404});
  await assert.rejects(main(env(), NOW, absent.fetcher, sleep), /public ICON index answered 404/);
  assert.deepEqual(absent.dispatches(), []);
});

test('an unreadable run list, a refused dispatch or a dispatch that never lists is red and never retried', async () => {
  await assert.rejects(main(env(), NOW, async () => new Response('', {status: 503}), sleep), /github-api-503/);
  for (const list of [() => new Response('', {status: 502}), () => new Response('{}'), () => new Response('not json')]) {
    const blind = fixture({list});
    await assert.rejects(main(env(), NOW, blind.fetcher, sleep), /github-api-502|unreadable bake\.yml run list/);
    assert.deepEqual(blind.dispatches(), []);
  }
  const refused = fixture({dispatch: 422});
  await assert.rejects(main(env(), NOW, refused.fetcher, sleep), /github-api-422 POST/);
  assert.equal(refused.dispatches().length, 1);
  const lost = fixture();
  assert.equal((await quiet(() => main(env(), NOW, lost.fetcher, async () => {}))).result, 1);
  assert.equal(lost.dispatches().length, 1);assert.equal(lost.polls(), 10);
  await assert.rejects(main({...env(), GITHUB_RUN_ID: ''}, NOW, fixture().fetcher, sleep), /run id and token required/);
});

test('the chain link is a secret-free workflow that can only dispatch an ICON-only bake', () => {
  const chain = read('.github/workflows/icon-second-attempt.yml'), tool = read('tools/icon-second-attempt.mjs');
  assert.match(read('.github/workflows/catalog-bake.yml'), /^name: WeatherX component bake$/m);
  assert.match(chain, /on:\n  workflow_run:\n    workflows: \[WeatherX component bake\]\n    types: \[requested\]\n    branches: \[main\]\njobs:/);
  const condition = chain.split('    if: >-\n')[1].split('\n    # Serializes')[0];
  for (const part of ["vars.ICON_SECOND_ATTEMPT_ENABLED == 'true'",
    "(github.event.workflow_run.event == 'workflow_dispatch' || github.event.workflow_run.event == 'schedule')",
    'github.event.workflow_run.head_repository.full_name == github.repository', "github.event.workflow_run.head_branch == 'main'"])
    assert.ok(condition.includes(part), part);
  assert.match(chain, /group: weatherx-icon-second-attempt\n\s+cancel-in-progress: false/);
  assert.match(chain, /permissions:\n      contents: read\n      actions: write\n/);
  assert.doesNotMatch(chain, /secrets\.|environment:|contents: write|write-all|ssh-key/);
  assert.match(chain, /run: node tools\/icon-second-attempt\.mjs$/m);
  assert.equal((tool.match(/\/dispatches/g) || []).length, 1);
  assert.match(tool, /`\/actions\/workflows\/\$\{LANE\}\/dispatches`, env\.GH_TOKEN, fetcher, \{ref: 'main', inputs: \{model: 'icon'\}\}/);
  assert.doesNotMatch(tool, /\/cancel|\/enable|\/rerun|method: 'PUT'|method: 'DELETE'/);
});

test('bake.yml still titles and runs model=icon as this chain relies on', () => {
  const lane = read('.github/workflows/bake.yml'), publisher = read('.github/workflows/publish-current-model-production.yml');
  const job = name => lane.split(`\n  ${name}:\n`)[1].split(/\n  [a-z][a-z0-9-]*:\n/)[0];
  assert.equal(ICON_TITLE, 'bake: icon only (whole-data maintenance skipped)');
  assert.ok(lane.includes("(inputs.model != '' && inputs.model != 'all') && format('bake: {0} only (whole-data maintenance skipped)', inputs.model)"));
  assert.match(lane, /options: \[all, [^\]]*\bicon\b/);
  assert.match(job('regional-icon'), /inputs\.model == 'icon'\)/);
  assert.match(job('publish-icon'), /needs: regional-icon\n[\s\S]*needs\.regional-icon\.result == 'success'/);
  // Whole maintenance needs every core collector, so an ICON-only run never enters its lock; and it
  // never waits for a publisher, so an ICON publisher of either run cannot hold it.
  assert.match(job('bake'), /needs\.core-ecmwf\.result == 'success' && needs\.core-gfs\.result == 'success'/);
  assert.doesNotMatch(/\n    needs: \[([^\]]+)\]/.exec(job('bake'))[1], /publish-/);
  assert.doesNotMatch(lane.split('\njobs:\n')[0], /\nconcurrency:/);
  assert.match(publisher, /concurrency:\n      group: weatherx-component-production-\$\{\{ inputs\.model \}\}\n      cancel-in-progress: false/);
});
