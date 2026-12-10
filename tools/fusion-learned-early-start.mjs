#!/usr/bin/env node
// Starts fusion-learned.yml (task=run) once a day from the component-bake chain
// (fusion-learned-early-start.yml, docs/fusion-learned-early-start.md). PHASE=check only reads and answers
// due=true or due=false; PHASE=start repeats every check and then sends one start. Anything that cannot be
// read waits for the next bake run and leaves the job green. Exit 1 only after a start was sent and not
// confirmed, and one red run stops every later start that day.
import {appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const API = 'https://api.github.com/repos/Andrewegao/v3t7kq-cycle';
export const SITE = 'https://weatherx.org/api/v1/point-series';
export const LANE = 'fusion-learned.yml';
export const CHAIN = 'fusion-learned-early-start.yml';
export const TRIGGER_WORKFLOW = '.github/workflows/catalog-bake.yml';
export const START = Object.freeze({ref: 'main', inputs: Object.freeze({task: 'run', atmos_ref: 'master'})});
export const STARTER = 'github-actions[bot]';
export const FIRST_HOUR = 8, LAST_HOUR = 18;
// ecmwf first: it is the last of the three to reach a new run, so a check that must wait usually reads one.
export const MODELS = Object.freeze(['ecmwf', 'gfs', 'aifs']);
// Names in fusion-learned.yml that say what a per-run job did (pinned by tests/fusion-learned-early-start.mjs).
export const RUN_JOB = 'per-run tables and shadow issue';
export const STORE_STEP = 'Store the shadow issue';
export const WORK_STEP = 'Restore bake state from the private prefix';
const POLLS = 10, POLL_MS = 3000, DAY = 86_400_000;
const ID = /^[1-9]\d{0,19}$/;

// Today's 00 UTC run inside the hours the site can be on it, otherwise null. Never a 12 UTC run.
export function target(now) {
  const at = new Date(now), hour = at.getUTCHours();
  if (!(hour >= FIRST_HOUR && hour <= LAST_HOUR)) return null;
  return {run: `${at.toISOString().slice(0, 10).replaceAll('-', '')}00`, midnight: Math.floor(now / DAY) * DAY};
}

// The newest learned runs, every task and branch: all of them share one lock, whose newest waiting run
// replaces an older waiting one. A start is therefore sent only when nothing at all is unfinished.
export function laneAnswer(runs, midnight) {
  for (const run of runs) {
    if (run?.path !== `.github/workflows/${LANE}` || !ID.test(String(run.id ?? '')) || typeof run.status !== 'string'
      || !Number.isFinite(Date.parse(run.created_at ?? ''))) throw new Error('the learned run list could not be understood');
  }
  const today = runs.filter(run => Date.parse(run.created_at) >= midnight);
  const started = today.find(ownStart);
  if (started) return {go: false, reason: `this check already started run ${started.id} today`};
  const active = runs.find(run => run.status !== 'completed');
  if (active) return {go: false, reason: `learned run ${active.id} is ${active.status}`};
  return {go: true, today};
}
// Only this workflow starts a learned run with the workflow token; people and timed slots have another actor.
export const ownStart = run => run.event === 'workflow_dispatch' && run.actor?.login === STARTER;

export function siteAnswer(model, answer, run) {
  const served = typeof answer?.runId === 'string' && /^\d{10}$/.test(answer.runId) ? answer.runId : 'unknown';
  if (answer?.model !== model || served !== run) return {go: false, reason: `the site's ${model} is on run ${served}, not ${run}`};
  if (answer.quality === 'stale') return {go: false, reason: `the site's ${model} is stale`};
  return {go: true};
}

// Did one of today's per-run jobs store the forecast, or find it already stored and skip the work?
export function issued(jobs) {
  return jobs.some(job => {
    if (job?.name !== RUN_JOB) return false;
    const step = name => job.steps?.find(row => row.name === name)?.conclusion;
    return step(STORE_STEP) === 'success' || (job.conclusion === 'success' && step(WORK_STEP) === 'skipped');
  });
}

export function triggerAdmitted(run, repositoryId) {
  return run?.path === TRIGGER_WORKFLOW && ['workflow_dispatch', 'schedule'].includes(run.event) && run.head_branch === 'main'
    && ID.test(String(repositoryId ?? '')) && String(run.repository?.id) === String(repositoryId)
    && String(run.head_repository?.id) === String(repositoryId);
}

const defaultSleep = ms => new Promise(done => setTimeout(done, ms));

// Returns {due, started, code, reason}. code 1 only after a start was sent and not confirmed.
export async function main(env = process.env, clock = Date.now, fetcher = fetch, sleep = defaultSleep) {
  const wait = reason => ({due: false, started: false, code: 0, reason});
  if (env.EARLY_START !== '1' || env.LEARNED_BAKE !== '1') return wait('a switch is off');
  if (!['check', 'start'].includes(env.PHASE)) return wait('unknown phase');
  if (env.GITHUB_RUN_ATTEMPT !== '1') return wait('a rerun never starts anything');
  if (!env.GH_TOKEN || !ID.test(env.TRIGGER_RUN_ID ?? '')) return wait('no token or bake run id');
  const today = target(clock());
  if (!today) return wait(`outside ${FIRST_HOUR}:00 to ${LAST_HOUR}:59 UTC`);

  const github = (path, init = {}) => fetcher(`${API}${path}`, {method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), ...init,
    headers: {accept: 'application/vnd.github+json', authorization: `Bearer ${env.GH_TOKEN}`, 'x-github-api-version': '2022-11-28',
      'user-agent': 'weatherx-fusion-learned-early-start', ...init.headers}});
  const read = async (path, key) => {
    const response = await github(path);
    if (response.status !== 200) throw new Error(`GitHub answered ${response.status}`);
    const value = await response.json();
    if (key && (!Array.isArray(value?.[key]) || !Number.isSafeInteger(value.total_count)
      || value[key].length !== Math.min(value.total_count, 100))) throw new Error('GitHub answered an incomplete list');
    return key ? value[key] : value;
  };
  const lane = () => read(`/actions/workflows/${LANE}/runs?per_page=100`, 'workflow_runs');
  const site = async () => {
    const hour = Math.floor(clock() / 3_600_000) * 3_600_000;
    for (const model of MODELS) {
      const query = new URLSearchParams({lat: '40', lon: '-100', variables: 'temperature',
        start: new Date(hour).toISOString(), end: new Date(hour + 6 * 3_600_000).toISOString()});
      const response = await fetcher(`${SITE}/${model}?${query}`, {redirect: 'error', cache: 'no-store', credentials: 'omit',
        headers: {'user-agent': 'WeatherX-fusion-learned-early-start/1'}, signal: AbortSignal.timeout(20_000)});
      if (response.status !== 200) return {go: false, reason: `the site's ${model} answered ${response.status}`};
      const answer = siteAnswer(model, await response.json(), today.run);
      if (!answer.go) return answer;
    }
    return {go: true};
  };

  let before;
  try {
    // The cheap, common answers first: one list, then the site, then the job steps of today's earlier runs.
    const listed = laneAnswer(await lane(), today.midnight);
    if (!listed.go) return wait(listed.reason);
    const live = await site();
    if (!live.go) return wait(live.reason);
    for (const run of listed.today)
      if (/^fusion learned: (?:run \(|schedule 17 (?:10|14|17|20) )/.test(run.display_title ?? '')
        && issued(await read(`/actions/runs/${run.id}/jobs?per_page=100`, 'jobs'))) return wait(`run ${run.id} already issued ${today.run}`);
    if (env.PHASE === 'check') return {due: true, started: false, code: 0, reason: `${today.run} is live on the site and not issued yet`};

    if (!triggerAdmitted(await read(`/actions/runs/${env.TRIGGER_RUN_ID}`), env.GITHUB_REPOSITORY_ID))
      return wait('the bake run is not this repository\'s own on main');
    const since = encodeURIComponent(`>=${new Date(today.midnight).toISOString().slice(0, 19)}Z`);
    if ((await read(`/actions/workflows/${CHAIN}/runs?status=failure&created=${since}&per_page=100`, 'workflow_runs')).length)
      return wait('an earlier start today was sent and not confirmed; a person must look');
    // Last of all, so that as little time as possible passes between this answer and the start.
    before = await lane();
    const last = laneAnswer(before, today.midnight);
    if (!last.go) return wait(last.reason);
    if (target(clock())?.run !== today.run) return wait('the hours have passed');
  } catch (error) {
    return wait(`could not read everything (${error.message}); the next bake run asks again`);
  }

  // One start, never repeated. From here on anything but a confirmed run is red.
  const sent = {due: false, started: true, code: 1};
  let answer;
  try {
    const response = await github(`/actions/workflows/${LANE}/dispatches`, {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify(START)});
    answer = String(response.status);
    await response.body?.cancel();
  } catch (error) { answer = error.name; }
  // Stay here until the new run is listed, so the next check sees it and stops.
  const known = new Set(before.map(run => run.id));
  for (let poll = 0; poll < POLLS; poll += 1) {
    await sleep(POLL_MS);
    try {
      const created = (await lane()).find(run => !known.has(run.id) && ownStart(run));
      if (created) return {...sent, code: 0, reason: `started learned run ${created.id} for ${today.run}`};
    } catch { /* not listed yet */ }
  }
  return {...sent, reason: `a start for ${today.run} was sent (answer ${answer}) and no new run was listed; nothing more is sent today`};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(result => {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${result.due}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.reason}\n`);
    console.log(`${result.code ? '::error::' : ''}${result.reason}`);
    process.exitCode = result.code;
  });
}
