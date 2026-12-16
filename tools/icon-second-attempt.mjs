#!/usr/bin/env node
// Dispatches bake.yml with model=icon from the component-bake chain (icon-second-attempt.yml) when the
// newest ICON run that should be complete (3 h 10 min after init) is newer than the one the site serves.
// A whole bake asks for ICON once, on one machine, and a lost collection otherwise waits for the next
// whole bake; this asks again on a new machine. It dispatches nothing while a bake.yml run that can
// collect ICON is active, near a whole-bake slot, within ten minutes of the last ICON-only run or after
// two ICON-only runs for the same ICON run. It re-verifies that the triggering run is this repository's
// own catalog-bake.yml on main. It can dispatch only bake.yml with model=icon: that run's collector and
// publisher, their locks and their refusal of an older run are unchanged.
import {appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const API = 'https://api.github.com/repos/Andrewegao/v3t7kq-cycle';
export const INDEX = 'https://weatherx.org/data/icon/index.json';
export const LANE = 'bake.yml';
export const TRIGGER_WORKFLOW = '.github/workflows/catalog-bake.yml';
// bake.yml's run-name for inputs.model=icon; counts the attempts (tests pin it to bake.yml).
export const ICON_TITLE = 'bake: icon only (whole-data maintenance skipped)';
// A single-model run of another model never collects or publishes ICON. Every other title may.
const OTHER_MODEL = /^bake: (?!icon )[a-z]+(?:-[a-z]+)* only \(whole-data maintenance skipped\)$/;
export const ELIGIBLE_MINUTES = 3 * 60 + 10;
export const MAX_ATTEMPTS = 2;
export const MIN_GAP_MINUTES = 10;
// A whole bake holds its run for up to 70 min of collection, a lock wait and 300 min of maintenance.
export const STUCK_MINUTES = 8 * 60;
// The scheduler Worker dispatches the whole bake at 02:35, 08:35, 14:35 and 20:35 UTC, and skips that
// bake when ANY bake.yml run created in the ten minutes before the slot is still active (scheduler/src
// DEDUPE_LOOKBACK_MS). No dispatch from 35 min before the slot to 15 min after it. The job's 4 min
// timeout keeps a decision made just before the window far outside those ten minutes.
export const WHOLE_BAKE_HOURS = Object.freeze([2, 8, 14, 20]);
export const WHOLE_BAKE_MINUTE = 35;
export const QUIET_BEFORE_MINUTES = 35;
export const QUIET_AFTER_MINUTES = 15;
export const ACTIVE = Object.freeze(['queued', 'pending', 'waiting', 'requested', 'in_progress']);
const POLLS = 10, POLL_MS = 3000;
const CYCLE_MS = 6 * 3600000;
const started = run => run.run_started_at ?? run.created_at;
const minutesSince = (value, now) => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? Math.floor((now - time) / 60000) : null;
};

export const initMs = run => Date.UTC(+run.slice(0, 4), +run.slice(4, 6) - 1, +run.slice(6, 8), +run.slice(8, 10));
export const eligibleMs = run => initMs(run) + ELIGIBLE_MINUTES * 60000;
const runId = ms => new Date(ms).toISOString().slice(0, 13).replace(/[-T]/g, '');

// The newest 00/06/12/18 UTC run that is at least ELIGIBLE_MINUTES old at `now`.
export const dueRun = now => runId(Math.floor((now - ELIGIBLE_MINUTES * 60000) / CYCLE_MS) * CYCLE_MS);

export function nearWholeBake(now) {
  const date = new Date(now), minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  return WHOLE_BAKE_HOURS.some(hour => {
    const offset = minute - (hour * 60 + WHOLE_BAKE_MINUTE);
    return offset >= -QUIET_BEFORE_MINUTES && offset < QUIET_AFTER_MINUTES;
  });
}

// The public single-run ICON index; returns its run as YYYYMMDDHH.
export function servedRun(value, now) {
  const row = value?.runs?.[0], run = /^runs\/(\d{8}(?:00|06|12|18))\/$/.exec(row?.path ?? '')?.[1];
  if (value?.schemaVersion !== 1 || value.model !== 'icon' || !Array.isArray(value.runs) || value.runs.length !== 1 || !run
    || runId(initMs(run)) !== run || row.init_time !== new Date(initMs(run)).toISOString().replace('.000Z', 'Z') || initMs(run) > now)
    throw new Error('invalid public ICON index');
  return run;
}

// A workflow_run event matches by workflow name only; accept just this repository's own bake on main.
export function triggerAdmitted(run, repositoryId) {
  return run?.path === TRIGGER_WORKFLOW && ['workflow_dispatch', 'schedule'].includes(run.event) && run.head_branch === 'main'
    && /^[1-9]\d*$/.test(String(repositoryId ?? '')) && String(run.repository?.id) === String(repositoryId)
    && String(run.head_repository?.id) === String(repositoryId);
}

// The checks that need no Actions API read; null when the run list has to decide.
function standAside({enabled, served, now}) {
  if (enabled !== 'true') return 'ICON_SECOND_ATTEMPT_ENABLED is not `true`';
  const due = dueRun(now);
  if (served >= due) return `the site already serves run ${served} (due run ${due})`;
  if (nearWholeBake(now)) return 'a whole bake is about to start or has just started and asks for ICON itself';
  return null;
}

// served: the public run; lane: the newest bake.yml runs; active: bake.yml runs in any ACTIVE status.
// Returns {dispatch, stuck, reason}.
export function chainDecision({enabled, served, lane, active, now}) {
  const hold = (reason, stuck = false) => ({dispatch: false, stuck, reason});
  const aside = standAside({enabled, served, now});
  if (aside) return hold(aside);
  const due = dueRun(now);
  const blocking = active.filter(run => !OTHER_MODEL.test(run.display_title ?? ''));
  for (const run of blocking) {
    const minutes = minutesSince(started(run), now);
    if (minutes === null || minutes > STUCK_MINUTES)
      return hold(`run ${run.id} (${LANE}) is ${run.status} since ${minutes ?? 'an unknown time'} min ago (more than ${STUCK_MINUTES}); the owner must inspect or cancel it`, true);
  }
  if (blocking.length) return hold(`run ${blocking[0].id} (${LANE}) is ${blocking[0].status}`);
  // Any ICON-only run since the due run became eligible is an attempt for it, whoever started it.
  const icon = lane.filter(run => run.display_title === ICON_TITLE);
  if (icon.some(run => !Number.isFinite(Date.parse(run.created_at ?? '')))) return hold('an ICON-only run has no readable start time');
  const attempts = icon.filter(run => Date.parse(run.created_at) >= eligibleMs(due));
  if (attempts.length >= MAX_ATTEMPTS)
    return hold(`${attempts.length} ICON-only runs (${attempts.map(run => run.id).join(', ')}) have not brought run ${due}; the limit is ${MAX_ATTEMPTS} and the next whole bake tries again. The site still serves ${served}`);
  for (const run of icon) {
    const minutes = minutesSince(run.updated_at, now);
    if (minutes === null || minutes <= MIN_GAP_MINUTES)
      return hold(`ICON-only run ${run.id} ended ${minutes ?? 'at an unknown time'} min ago (needs more than ${MIN_GAP_MINUTES})`);
  }
  return {dispatch: true, stuck: false, reason: `run ${due} should be complete and the site serves ${served}; ${attempts.length} earlier ICON-only run(s) for it`};
}

async function github(method, path, token, fetcher, body) {
  const response = await fetcher(`${API}${path}`, {method, headers: {accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', ...(body ? {'content-type': 'application/json'} : {})},
  ...(body ? {body: JSON.stringify(body)} : {}), redirect: 'error', signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error(`github-api-${response.status} ${method} ${path.split('?')[0]}`);
  return response.status === 204 ? null : response.json().catch(() => null);
}

async function publicIndex(fetcher, now) {
  const response = await fetcher(INDEX, {method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
    headers: {accept: 'application/json', 'cache-control': 'no-cache', 'user-agent': 'WeatherX ICON chain'}, signal: AbortSignal.timeout(20000)});
  if (response.status !== 200) throw new Error(`public ICON index answered ${response.status}`);
  const text = await response.text();
  if (!text || text.length > 4096) throw new Error('invalid public ICON index size');
  return servedRun(JSON.parse(text), now);
}

const defaultSleep = ms => new Promise(done => setTimeout(done, ms));
export async function main(env = process.env, now = Date.now(), fetcher = fetch, sleep = defaultSleep) {
  const report = text => { console.log(text); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`); };
  const aside = reason => { report(`## ICON second attempt: not dispatched\n\n${reason}.`); return 0; };
  if (!/^[1-9]\d{0,19}$/.test(env.GITHUB_RUN_ID ?? '') || !env.GH_TOKEN) throw new Error('run id and token required');
  if (env.ENABLED !== 'true') return aside(standAside({enabled: env.ENABLED}));
  const get = path => github('GET', path, env.GH_TOKEN, fetcher);
  if (!/^[1-9]\d{0,19}$/.test(env.TRIGGER_RUN_ID ?? '') || !triggerAdmitted(await get(`/actions/runs/${env.TRIGGER_RUN_ID}`), env.GITHUB_REPOSITORY_ID))
    throw new Error(`refusing trigger run ${String(env.TRIGGER_RUN_ID ?? '').replace(/[^0-9]/g, '')}: not this repository's catalog-bake.yml on main (workflow_dispatch or schedule)`);
  const served = await publicIndex(fetcher, now);
  const early = standAside({enabled: env.ENABLED, served, now});
  if (early) return aside(early);
  // A list that cannot be read must never look like an idle lane.
  const runs = async query => {
    const rows = (await get(query))?.workflow_runs;
    if (!Array.isArray(rows)) throw new Error('unreadable bake.yml run list');
    return rows;
  };
  const active = [];
  for (const status of ACTIVE) active.push(...await runs(`/actions/workflows/${LANE}/runs?status=${status}&per_page=30`));
  const lane = await runs(`/actions/workflows/${LANE}/runs?branch=main&per_page=50`);
  const decision = chainDecision({enabled: env.ENABLED, served, lane, active, now});
  if (decision.stuck) { report(`## ICON second attempt: BLOCKED\n\n${decision.reason}.`); return 1; }
  if (!decision.dispatch) return aside(decision.reason);
  const seen = new Set(lane.map(run => run.id));
  await github('POST', `/actions/workflows/${LANE}/dispatches`, env.GH_TOKEN, fetcher, {ref: 'main', inputs: {model: 'icon'}});
  // Hold the concurrency group until the new run is listed, so the next chain run cannot dispatch again.
  for (let poll = 0; poll < POLLS; poll += 1) {
    await sleep(POLL_MS);
    const created = (await runs(`/actions/workflows/${LANE}/runs?branch=main&event=workflow_dispatch&per_page=5`))
      .find(run => !seen.has(run.id) && run.display_title === ICON_TITLE);
    if (created) {
      report(`## ICON second attempt: dispatched ${LANE} model=icon (run ${created.id})\n\n${decision.reason}; chain run ${env.GITHUB_RUN_ID}.`);
      return 0;
    }
  }
  report(`## ICON second attempt: dispatched ${LANE}, but no new ICON-only run was listed within ${POLLS * POLL_MS / 1000} s\n\nThe next chain run may not see it; check the lane's run list.`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
}
