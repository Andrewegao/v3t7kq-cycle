import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {chainDecision, cycle, eligibleMs, main, servedRun, triggerAdmitted, INDEX, LANE, MAX_ATTEMPTS, MIN_GAP_MINUTES,
  PUBLISH_TITLE, STUCK_MINUTES} from '../tools/sea-planner-chain.mjs';

// 2026-12-06 07:12Z: the first component bake request after the 00Z run became eligible (04:35Z).
const NOW = Date.parse('2026-12-06T07:12:30Z');
const REPO_ID = 1061234567;
const at = minutes => new Date(NOW - minutes * 60000).toISOString();
const sea = (minutes, status = 'completed', id = 1, event = 'workflow_dispatch', title = PUBLISH_TITLE) =>
  ({id, path: '.github/workflows/sea-planner-refresh.yml', status, event, display_title: title, created_at: at(minutes), run_started_at: at(minutes)});
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const bake = {id: 47621694078, path: '.github/workflows/catalog-bake.yml', event: 'schedule', head_branch: 'main',
  repository: {id: REPO_ID}, head_repository: {id: REPO_ID}};
const pointer = run => {
  const body = Buffer.from(`forecast ${run}`);
  return {schemaVersion: 1, runId: run, initializedAt: `${run.slice(0, 4)}-${run.slice(4, 6)}-${run.slice(6, 8)}T${run.slice(8)}:00:00Z`,
    bytes: body.length, sha256: createHash('sha256').update(body).digest('hex')};
};

// active: {status: [runs]}; created: the lane runs listed by the n-th poll after the dispatch.
function fixture({lanes = [], active = {}, trigger = bake, served = pointer('2026120512'), index = 200, type = 'application/json', dispatch = 204, created = () => []} = {}) {
  const requests = [];let polls = 0;
  const fetcher = async (url, init = {}) => {
    const json = (value, status = 200) => new Response(JSON.stringify(value), {status});
    if (url === INDEX) { requests.push({method: init.method, path: 'INDEX'});
      return new Response(JSON.stringify(index === 200 ? served : {error: {code: 'not_found'}}), {status: index, headers: type === null ? {} : {'content-type': type}}); }
    const path = url.replace('https://api.github.com/repos/Andrewegao/v3t7kq-cycle', '');
    requests.push({method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined});
    if (path === `/actions/runs/${bake.id}`) return json(trigger);
    const status = /\/workflows\/sea-planner-refresh\.yml\/runs\?branch=main&status=([a-z_]+)&per_page=10$/.exec(path);
    if (status) return json({workflow_runs: active[status[1]] ?? []});
    if (path === '/actions/workflows/sea-planner-refresh.yml/runs?branch=main&per_page=30') return json({workflow_runs: lanes});
    if (path === '/actions/workflows/sea-planner-refresh.yml/runs?branch=main&event=workflow_dispatch&per_page=5') return json({workflow_runs: [...created(++polls), ...lanes]});
    if (path === '/actions/workflows/sea-planner-refresh.yml/dispatches') return new Response(null, {status: dispatch});
    return new Response('{}', {status: 404});
  };
  return {requests, fetcher, polls: () => polls, dispatches: () => requests.filter(r => r.method === 'POST')};
}
const env = (ENABLED = 'true') => ({ENABLED, GH_TOKEN: 'fixture', GITHUB_RUN_ID: '47621700001', TRIGGER_RUN_ID: String(bake.id), GITHUB_REPOSITORY_ID: String(REPO_ID)});
const sleeps = [];const sleep = async ms => { sleeps.push(ms); };
const quiet = async fn => { const log = console.log, lines = [];console.log = text => lines.push(text);
  try { return {result: await fn(), text: lines.join('\n')}; } finally { console.log = log; } };

test('the eligible run matches tools/sea-planner-refresh.py cycle() (4 h 35 min after init)', () => {
  // Same table as tests/test_sea_planner_refresh.py test_window_and_expiry.
  for (const [hour, minute, expected] of [[4, 34, '2026112912'], [4, 45, '2026113000'], [5, 25, '2026113000'],
    [16, 45, '2026113012'], [17, 25, '2026113012']])
    assert.equal(cycle(Date.UTC(2026, 10, 30, hour, minute)), expected);
  assert.equal(cycle(Date.UTC(2026, 11, 1, 4, 35)), '2026120100');
  assert.equal(cycle(Date.UTC(2026, 11, 1, 4, 34, 59)), '2026113012');
  assert.equal(cycle(Date.UTC(2027, 0, 1, 2, 0)), '2026123112', 'year boundary');
  assert.equal(cycle(Date.UTC(2026, 11, 6, 16, 34, 59)), '2026120600');
  assert.equal(cycle(Date.UTC(2026, 11, 6, 16, 35, 0)), '2026120612');
  assert.equal(cycle(Date.UTC(2027, 0, 1, 4, 34, 59)), '2026123112', 'year end, one second before 04:35');
  assert.equal(cycle(Date.UTC(2027, 0, 1, 4, 35, 0)), '2027010100', 'year end, exactly 04:35');
  assert.equal(new Date(eligibleMs('2026120600')).toISOString(), '2026-12-06T04:35:00.000Z');
  // The Python source still carries the same rule; a change there must change this tool too.
  assert.match(read('tools/sea-planner-refresh.py'), /t = now - timedelta\(hours=4, minutes=35\)\n    return t\.strftime\('%Y%m%d'\) \+ \('00' if t\.hour < 12 else '12'\)/);
});

test('dispatches publish mode when the due run is not served and the lane is idle, then waits for the new run', async () => {
  assert.equal(LANE, 'sea-planner-refresh.yml');assert.equal(MIN_GAP_MINUTES, 25);
  const due = fixture({lanes: [sea(500, 'completed', 2, 'schedule')], created: poll => poll >= 2 ? [sea(0, 'queued', 99)] : []});
  sleeps.length = 0;
  const {result, text} = await quiet(() => main(env(), NOW, due.fetcher, sleep));
  assert.equal(result, 0);
  assert.deepEqual(due.dispatches(), [{method: 'POST', path: '/actions/workflows/sea-planner-refresh.yml/dispatches',
    body: {ref: 'main', inputs: {mode: 'publish'}}}]);
  assert.equal(due.polls(), 2);assert.deepEqual(sleeps, [3000, 3000]);
  assert.match(text, /dispatched sea-planner-refresh\.yml mode=publish \(run 99\)[\s\S]*run 2026120600 is due and the data edge serves 2026120512/);
  for (const status of ['queued', 'pending', 'waiting', 'requested', 'in_progress'])
    assert.ok(due.requests.some(r => r.path === `/actions/workflows/sea-planner-refresh.yml/runs?branch=main&status=${status}&per_page=10`), status);
});

test('a served due run is the cheap no-op: one trigger check and one public read, nothing else', async () => {
  for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON ;charset=UTF-8']) {
    const served = fixture({served: pointer('2026120600'), type});
    const {result} = await quiet(() => main(env(), NOW, served.fetcher, sleep));
    assert.equal(result, 0);
    assert.deepEqual(served.requests.map(r => r.path), [`/actions/runs/${bake.id}`, 'INDEX'], type);
  }
  // Before 04:35Z the 12Z run of the previous day is still the due one.
  assert.equal(chainDecision({enabled: 'true', served: '2026120512', lane: [], active: [], now: Date.parse('2026-12-06T04:34:00Z')}).dispatch, false);
  assert.equal(chainDecision({enabled: 'true', served: '2026120512', lane: [], active: [], now: Date.parse('2026-12-06T04:35:00Z')}).dispatch, true);
});

test('does not dispatch while a non-schedule publish run started within 25 minutes; schedule runs do not hold it back', async () => {
  for (const minutes of [5, 25]) {
    const recent = fixture({lanes: [sea(minutes, 'completed', 3)]});
    assert.equal((await quiet(() => main(env(), NOW, recent.fetcher, sleep))).result, 0);
    assert.deepEqual(recent.dispatches(), [], `${minutes} min`);
  }
  assert.equal(chainDecision({enabled: 'true', served: '2026120512', lane: [sea(5, 'completed', 3, 'schedule'), sea(26, 'completed', 4)], active: [], now: NOW}).dispatch, true);
  // A qualify dispatch is not a publish attempt and does not hold the chain back.
  assert.equal(chainDecision({enabled: 'true', served: '2026120512', lane: [sea(5, 'completed', 5, 'workflow_dispatch', 'Sea planner NOAA corridor (qualify)')], active: [], now: NOW}).dispatch, true);
});

test('recovers a failed attempt after 25 minutes, and turns red (no dispatch) at four attempts for one cycle', async () => {
  assert.equal(MAX_ATTEMPTS, 4);
  const three = [sea(30, 'completed', 13), sea(60, 'completed', 12), sea(90, 'completed', 11)];
  assert.equal(chainDecision({enabled: 'true', served: '2026120512', lane: three, active: [], now: NOW}).dispatch, true);
  // Attempts before this cycle became eligible (04:35Z, 157 min before NOW) do not count.
  assert.equal(chainDecision({enabled: 'true', served: '2026120512', lane: [...three, sea(160, 'completed', 10)], active: [], now: NOW}).dispatch, true);
  const four = fixture({lanes: [...three, sea(120, 'completed', 10)]});
  const {result, text} = await quiet(() => main(env(), NOW, four.fetcher, sleep));
  assert.equal(result, 1);assert.deepEqual(four.dispatches(), []);
  assert.match(text, /BLOCKED[\s\S]*4 publish runs since run 2026120600 became eligible \(13, 12, 11, 10\)/);
});

test('stays green while a Sea run is active, and turns red naming a run active for more than 60 minutes', async () => {
  assert.equal(STUCK_MINUTES, 60);
  for (const status of ['queued', 'pending', 'waiting', 'requested', 'in_progress']) {
    const busy = fixture({lanes: [sea(40)], active: {[status]: [sea(20, status, 5)]}});
    assert.equal((await quiet(() => main(env(), NOW, busy.fetcher, sleep))).result, 0);
    assert.deepEqual(busy.dispatches(), [], status);
    const stuck = fixture({lanes: [sea(90)], active: {[status]: [sea(61, status, 47701232551)]}});
    const {result, text} = await quiet(() => main(env(), NOW, stuck.fetcher, sleep));
    assert.equal(result, 1);assert.deepEqual(stuck.dispatches(), []);
    assert.match(text, new RegExp(`BLOCKED[\\s\\S]*run 47701232551 \\(sea-planner-refresh\\.yml\\) is ${status} since 61 min ago`));
  }
});

test('does not dispatch when the variable is unset or not exactly true, and then reads nothing', async () => {
  for (const value of [undefined, '', 'false', 'TRUE']) {
    const off = fixture();
    assert.equal((await quiet(() => main({...env(), ENABLED: value}, NOW, off.fetcher, sleep))).result, 0);
    assert.deepEqual(off.requests, [], String(value));
  }
});

test('refuses a trigger that is not this repository\'s catalog-bake.yml on main', async () => {
  assert.equal(triggerAdmitted(bake, String(REPO_ID)), true);
  assert.equal(triggerAdmitted({...bake, event: 'workflow_dispatch'}, REPO_ID), true);
  for (const trigger of [{...bake, head_repository: {id: 999}}, {...bake, repository: {id: 999}, head_repository: {id: 999}},
    {...bake, event: 'pull_request'}, {...bake, event: 'pull_request_target'}, {...bake, path: '.github/workflows/evil.yml'},
    {...bake, head_branch: 'feature'}, {...bake, head_repository: null}]) {
    const forged = fixture({trigger});
    await assert.rejects(main(env(), NOW, forged.fetcher, sleep), /refusing trigger run 47621694078/, JSON.stringify(trigger));
    assert.deepEqual(forged.dispatches(), []);
    assert.ok(!forged.requests.some(r => r.path === 'INDEX'));
  }
  await assert.rejects(main({...env(), GITHUB_REPOSITORY_ID: ''}, NOW, fixture().fetcher, sleep), /refusing trigger run/);
  await assert.rejects(main({...env(), TRIGGER_RUN_ID: ''}, NOW, fixture().fetcher, sleep), /refusing trigger run/);
});

test('a missing or malformed public index never authorizes a dispatch (the chain never bootstraps Sea)', async () => {
  const absent = fixture({index: 404});
  await assert.rejects(main(env(), NOW, absent.fetcher, sleep), /answered 404; the chain never bootstraps Sea/);
  assert.deepEqual(absent.dispatches(), []);
  const good = pointer('2026120600');
  assert.equal(servedRun(good), '2026120600');
  for (const bad of [null, [], {...good, extra: 1}, {...good, schemaVersion: 2}, {...good, runId: '2026120606'},
    {...good, initializedAt: '2026-12-06T12:00:00Z'}, {...good, sha256: 'A'.repeat(64)}, {...good, bytes: 0}, {...good, bytes: 5 * 1024 * 1024}]) {
    assert.throws(() => servedRun(bad), /invalid public Sea index/, JSON.stringify(bad));
    const malformed = fixture({served: bad});
    await assert.rejects(main(env(), NOW, malformed.fetcher, sleep), /invalid public Sea index/);
    assert.deepEqual(malformed.dispatches(), []);
  }
});

test('a public run newer than the due run is an error (as in tools/sea-planner-refresh.py), never a dispatch', async () => {
  // At 07:12Z on 12-06 the due run is 2026120600; 2026120612 is not eligible until 16:35Z.
  const future = fixture({served: pointer('2026120612')});
  await assert.rejects(main(env(), NOW, future.fetcher, sleep), /public Sea run 2026120612 is newer than the due run 2026120600/);
  assert.deepEqual(future.dispatches(), []);
  assert.deepEqual(future.requests.map(r => r.path), [`/actions/runs/${bake.id}`, 'INDEX']);
  assert.throws(() => chainDecision({enabled: 'true', served: '2026120612', lane: [], active: [], now: NOW}), /newer than the due run/);
});

test('a public index that is not application/json never authorizes a dispatch', async () => {
  for (const type of [null, 'text/plain', 'text/html; charset=utf-8', 'application/jsonx', 'application/problem+json', '']) {
    const wrong = fixture({type});
    await assert.rejects(main(env(), NOW, wrong.fetcher, sleep), /unexpected public Sea index content type/, String(type));
    assert.deepEqual(wrong.dispatches(), [], String(type));
    assert.ok(!wrong.requests.some(r => r.path.includes('sea-planner-refresh.yml')), String(type));
  }
});

test('an unavailable Actions API, a refused dispatch or a dispatch that never lists is red and never retried', async () => {
  await assert.rejects(main(env(), NOW, async () => new Response('', {status: 503}), sleep), /github-api-503/);
  const refused = fixture({dispatch: 422});
  await assert.rejects(main(env(), NOW, refused.fetcher, sleep), /github-api-422 POST/);
  assert.equal(refused.dispatches().length, 1);
  const lost = fixture();
  assert.equal((await quiet(() => main(env(), NOW, lost.fetcher, async () => {}))).result, 1);
  assert.equal(lost.dispatches().length, 1);assert.equal(lost.polls(), 10);
  await assert.rejects(main({...env(), GITHUB_RUN_ID: ''}, NOW, fixture().fetcher, sleep), /run id and token required/);
});

test('the chain link is a secret-free workflow that can only dispatch the Sea workflow in publish mode', () => {
  const chain = read('.github/workflows/sea-planner-chain.yml'), catalog = read('.github/workflows/catalog-bake.yml');
  const lane = read('.github/workflows/sea-planner-refresh.yml'), tool = read('tools/sea-planner-chain.mjs');
  assert.match(catalog, /^name: WeatherX component bake$/m);
  assert.match(chain, /on:\n  workflow_run:\n    workflows: \[WeatherX component bake\]\n    types: \[requested\]\n    branches: \[main\]\njobs:/);
  const condition = chain.split('    if: >-\n')[1].split('\n    # Serializes')[0];
  for (const part of ["vars.PRODUCTION_SEA_PLANNER_ENABLED == 'true'",
    "(github.event.workflow_run.event == 'workflow_dispatch' || github.event.workflow_run.event == 'schedule')",
    'github.event.workflow_run.head_repository.full_name == github.repository', "github.event.workflow_run.head_branch == 'main'"])
    assert.ok(condition.includes(part), part);
  assert.match(chain, /TRIGGER_RUN_ID: \$\{\{ github\.event\.workflow_run\.id \}\}/);
  assert.match(chain, /group: weatherx-sea-planner-chain\n\s+cancel-in-progress: false/);
  assert.match(chain, /permissions:\n      contents: read\n      actions: write\n/);
  assert.doesNotMatch(chain, /secrets\.|environment:|contents: write|write-all|ssh-key/);
  assert.match(chain, /run: node tools\/sea-planner-chain\.mjs$/m);
  assert.equal((tool.match(/\/dispatches/g) || []).length, 1);
  assert.match(tool, /`\/actions\/workflows\/\$\{LANE\}\/dispatches`, env\.GH_TOKEN, fetcher, \{ref: 'main', inputs: \{mode: 'publish'\}\}/);
  assert.doesNotMatch(tool, /\/cancel|\/enable|\/rerun|method: 'PUT'|method: 'DELETE'/);
  // The Sea workflow keeps its crons as the fallback, its publish input and its run name (counted as attempts).
  assert.match(lane, /- cron: '45 4,16 \* \* \*'\n    - cron: '25 5,17 \* \* \*'/);
  assert.match(lane, /options: \[qualify, publish\]/);
  assert.match(lane, /run-name: "Sea planner NOAA corridor \(\$\{\{ github\.event_name == 'schedule' && 'publish' \|\| inputs\.mode \}\}\)"/);
});
