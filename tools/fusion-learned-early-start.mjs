#!/usr/bin/env node
// Starts fusion-learned.yml (task=run) from the component-bake chain (fusion-learned-early-start.yml,
// docs/fusion-learned-early-start.md). PHASE=check only reads and answers act=start, act=missed or act=wait;
// PHASE=start repeats every check and then sends one start. A second start of the day needs the first to
// have ended without issuing the forecast; there is never a third. Anything that cannot be read waits for
// the next bake run and leaves the job green. Exit 1 only after a start was sent and not confirmed, and one
// red run stops every later start that day.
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
// Starts from 08:00 to 18:59 UTC. In the hour after, a forecast that was never issued turns the workflow red.
export const FIRST_HOUR = 8, LAST_HOUR = 18, MISSED_HOUR = 19;
export const MAX_STARTS = 2, RETRY_MS = 3 * 3_600_000;
// The models the learned job itself asks about. ecmwf first: a check that must wait usually reads only that.
export const MODELS = Object.freeze(['ecmwf', 'gfs']);
// Names in fusion-learned.yml that say what a per-run job did (pinned by tests/fusion-learned-early-start.mjs).
export const RUN_JOB = 'per-run tables and shadow issue';
export const STORE_STEP = 'Store the shadow issue';
export const WORK_STEP = 'Restore bake state from the private prefix';
const POLLS = 10, POLL_MS = 3000, DAY = 86_400_000;
const ID = /^[1-9]\d{0,19}$/;

// Today's 00 UTC run inside the hours this workflow works, otherwise null. Never a 12 UTC run.
export function target(now) {
  const at = new Date(now), hour = at.getUTCHours();
  if (!(hour >= FIRST_HOUR && hour <= MISSED_HOUR)) return null;
  return {run: `${at.toISOString().slice(0, 10).replaceAll('-', '')}00`, midnight: Math.floor(now / DAY) * DAY, late: hour > LAST_HOUR};
}

// The newest learned runs, every task and branch: all of them share one lock, whose newest waiting run
// replaces an older waiting one. A start is therefore sent only when nothing at all is unfinished.
export function todayRuns(runs, midnight) {
  for (const run of runs) {
    if (run?.path !== `.github/workflows/${LANE}` || !ID.test(String(run.id ?? '')) || typeof run.status !== 'string'
      || !Number.isFinite(Date.parse(run.created_at ?? ''))) throw new Error('the learned run list could not be understood');
  }
  return runs.filter(run => Date.parse(run.created_at) >= midnight);
}
export function laneAnswer(runs, {midnight}, now) {
  const today = todayRuns(runs, midnight), own = today.filter(ownStart);
  if (own.length >= MAX_STARTS) return {go: false, reason: `this workflow already started runs ${own.map(run => run.id).join(' and ')} today`};
  const active = runs.find(run => run.status !== 'completed');
  if (active) return {go: false, reason: `learned run ${active.id} is ${active.status}`};
  if (own.some(run => now - Date.parse(run.created_at) < RETRY_MS)) return {go: false, reason: `this workflow started run ${own[0].id} less than three hours ago`};
  return {go: true, today, own};
}
// The learned runs that can issue the day's forecast: task=run and its four timed slots.
export const canIssue = run => /^fusion learned: (?:run \(|schedule 17 (?:10|14|17|20) )/.test(run.display_title ?? '');
// Only this workflow starts a learned run with the workflow token; people and timed slots have another actor.
export const ownStart = run => run.event === 'workflow_dispatch' && run.actor?.login === STARTER;

// The learned job's own rule (its step `Ask the public point API whether this run can be issued`): ecmwf on
// today's run, gfs on any run, neither stale. gfs and aifs move on to the 06 UTC run by midday.
export function siteAnswer(model, answer, run) {
  const served = typeof answer?.runId === 'string' && /^\d{10}$/.test(answer.runId) ? answer.runId : 'unknown';
  if (answer?.model !== model || served === 'unknown' || (model === 'ecmwf' && served !== run)) return {go: false, reason: `the site's ${model} is on run ${served}, not ${run}`};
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

// Returns {act, started, code, reason}. act: what the check answers (start, missed or wait). code 1 only after
// a start was sent and not confirmed.
export async function main(env = process.env, clock = Date.now, fetcher = fetch, sleep = defaultSleep) {
  const wait = reason => ({act: 'wait', started: false, code: 0, reason});
  if (env.EARLY_START !== '1' || env.LEARNED_BAKE !== '1') return wait('a switch is off');
  if (!['check', 'start'].includes(env.PHASE)) return wait('unknown phase');
  if (env.GITHUB_RUN_ATTEMPT !== '1') return wait('a rerun never starts anything');
  if (!env.GH_TOKEN || !ID.test(env.TRIGGER_RUN_ID ?? '')) return wait('no token or bake run id');
  const today = target(clock());
  if (!today || (today.late && env.PHASE === 'start')) return wait(`outside ${FIRST_HOUR}:00 to ${MISSED_HOUR}:59 UTC`);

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
  // The first of these runs whose job says the forecast is issued, newest first.
  const issuer = async runs => {
    for (const run of runs) if (issued(await read(`/actions/runs/${run.id}/jobs?per_page=100`, 'jobs'))) return run;
    return null;
  };
  // Runs of this workflow that are red today: a start sent and not confirmed, or a missed day already said.
  const redToday = () => read(`/actions/workflows/${CHAIN}/runs?status=failure&created=${encodeURIComponent(`>=${new Date(today.midnight).toISOString().slice(0, 19)}Z`)}&per_page=100`, 'workflow_runs');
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
    if (today.late) {
      if ((await redToday()).length) return wait('this workflow is already red today');
      const runs = todayRuns(await lane(), today.midnight).filter(canIssue);
      const busy = runs.find(run => run.status !== 'completed');
      if (busy) return wait(`learned run ${busy.id} may still issue ${today.run}`);
      const by = await issuer(runs);
      if (by) return wait(`run ${by.id} already issued ${today.run}`);
      return {act: 'missed', started: false, code: 0, reason: `${today.run} was not issued by any learned run today`};
    }
    // The cheap, common answers first: one list, what our own start did, then the site, then the job steps of
    // today's other runs.
    const listed = laneAnswer(await lane(), today, clock());
    if (!listed.go) return wait(listed.reason);
    let by = await issuer(listed.own);
    if (!by) {
      const live = await site();
      if (!live.go) return wait(live.reason);
      by = await issuer(listed.today.filter(run => canIssue(run) && !ownStart(run)));
    }
    if (by) return wait(`run ${by.id} already issued ${today.run}`);
    if (env.PHASE === 'check') return {act: 'start', started: false, code: 0, reason: `${today.run} is live on the site and not issued yet`};

    if (!triggerAdmitted(await read(`/actions/runs/${env.TRIGGER_RUN_ID}`), env.GITHUB_REPOSITORY_ID))
      return wait('the bake run is not this repository\'s own on main');
    if ((await redToday()).length) return wait('an earlier start today was sent and not confirmed; a person must look');
    // Last of all, so that as little time as possible passes between this answer and the start.
    before = await lane();
    const last = laneAnswer(before, today, clock());
    if (!last.go) return wait(last.reason);
    if (target(clock())?.run !== today.run || target(clock()).late) return wait('the hours have passed');
  } catch (error) {
    return wait(`could not read everything (${error.message}); the next bake run asks again`);
  }

  // One start per call, never repeated here. From here on anything but a confirmed run is red.
  const sent = {act: 'wait', started: true, code: 1};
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
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `act=${result.act}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.reason}\n`);
    console.log(`${result.code ? '::error::' : ''}${result.reason}`);
    process.exitCode = result.code;
  });
}
