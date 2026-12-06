#!/usr/bin/env node
// Dispatches sea-planner-refresh.yml (mode=publish) from the component-bake chain (sea-planner-chain.yml)
// when Sea publication is enabled, the newest eligible 00/12 UTC run (4 h 35 min after init, the same
// rule as tools/sea-planner-refresh.py cycle()) is not the one the public data edge serves, no Sea run
// is queued, pending, waiting or in progress, and the newest non-schedule publish run started more
// than 25 minutes ago. At most four non-schedule publish runs are started per NOAA cycle; past that the
// chain turns red instead of dispatching again. It re-verifies that the triggering run is this
// repository's own catalog-bake.yml on main. It can dispatch only sea-planner-refresh.yml in publish
// mode; the dispatched run repeats its own reviewed served-cycle check before fetching NOAA.
// The Sea workflow file and tools/sea-planner-refresh.py are untouched, so the reviewed controller
// digest (PRODUCTION_SEA_PLANNER_CONTROLLER_SHA256) is unchanged.
import {appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const API = 'https://api.github.com/repos/Andrewegao/v3t7kq-cycle';
export const INDEX = 'https://weatherx.org/data-atmos/sea-planner/index.json';
export const LANE = 'sea-planner-refresh.yml';
export const TRIGGER_WORKFLOW = '.github/workflows/catalog-bake.yml';
export const PUBLISH_TITLE = 'Sea planner NOAA corridor (publish)';
export const ELIGIBLE_MINUTES = 4 * 60 + 35;
export const MIN_GAP_MINUTES = 25;
export const MAX_ATTEMPTS = 4;
export const STUCK_MINUTES = 60;
export const ACTIVE = Object.freeze(['queued', 'pending', 'waiting', 'requested', 'in_progress']);
const POLLS = 10, POLL_MS = 3000;
const RUN = /^\d{8}(00|12)$/;
const started = run => run.run_started_at ?? run.created_at;
const minutesSince = (value, now) => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? Math.floor((now - time) / 60000) : null;
};

// Same as tools/sea-planner-refresh.py cycle(): the 00/12 UTC run that is eligible at `now`.
export function cycle(now) {
  const t = new Date(now - ELIGIBLE_MINUTES * 60000);
  const day = t.toISOString().slice(0, 10).replaceAll('-', '');
  return day + (t.getUTCHours() < 12 ? '00' : '12');
}

export const initMs = run => Date.UTC(+run.slice(0, 4), +run.slice(4, 6) - 1, +run.slice(6, 8), +run.slice(8, 10));
export const eligibleMs = run => initMs(run) + ELIGIBLE_MINUTES * 60000;

// The public Sea index (same shape tools/sea-planner-refresh.py pointer() accepts); returns its runId.
export function servedRun(value) {
  const keys = ['bytes', 'initializedAt', 'runId', 'schemaVersion', 'sha256'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== keys.join())
    throw new Error('invalid public Sea index');
  const {runId, initializedAt} = value;
  if (value.schemaVersion !== 1 || typeof runId !== 'string' || !RUN.test(runId)
    || new Date(initMs(runId)).toISOString().replace('.000Z', 'Z') !== initializedAt
    || !/^[a-f0-9]{64}$/.test(value.sha256 ?? '') || !Number.isSafeInteger(value.bytes) || value.bytes <= 0 || value.bytes > 4 * 1024 * 1024)
    throw new Error('invalid public Sea index');
  return runId;
}

// A workflow_run event matches by workflow name only; accept just this repository's own bake on main.
export function triggerAdmitted(run, repositoryId) {
  return run?.path === TRIGGER_WORKFLOW && ['workflow_dispatch', 'schedule'].includes(run.event) && run.head_branch === 'main'
    && /^[1-9]\d*$/.test(String(repositoryId ?? '')) && String(run.repository?.id) === String(repositoryId)
    && String(run.head_repository?.id) === String(repositoryId);
}

// served: the public runId; lane: the lane's newest runs; active: lane runs in any ACTIVE status.
// Returns {dispatch, stuck, reason}. A schedule run neither resets the gap nor counts as an attempt:
// GitHub delivers this repository's schedules hours late, and each one stands aside on its own.
export function chainDecision({enabled, served, lane, active, now}) {
  if (enabled !== 'true') return {dispatch: false, stuck: false, reason: 'PRODUCTION_SEA_PLANNER_ENABLED is not `true`'};
  const target = cycle(now);
  // Like tools/sea-planner-refresh.py (`public Sea run is newer than target`): a public run newer than the
  // due one is an error, not "already served".
  if (served > target) throw new Error(`public Sea run ${served} is newer than the due run ${target}`);
  if (served >= target) return {dispatch: false, stuck: false, reason: `the data edge already serves run ${served} (due run ${target})`};
  for (const run of active) {
    const minutes = minutesSince(started(run), now);
    if (minutes === null || minutes > STUCK_MINUTES)
      return {dispatch: false, stuck: true, reason: `run ${run.id} (${LANE}) is ${run.status} since ${minutes ?? 'an unknown time'} min ago (more than ${STUCK_MINUTES}); the owner must inspect or cancel it`};
  }
  if (active.length) return {dispatch: false, stuck: false, reason: `run ${active[0].id} (${LANE}) is ${active[0].status}`};
  const since = eligibleMs(target);
  const attempts = lane.filter(run => run.event !== 'schedule' && run.display_title === PUBLISH_TITLE
    && Number.isFinite(Date.parse(run.created_at ?? '')) && Date.parse(run.created_at) >= since);
  if (attempts.length >= MAX_ATTEMPTS)
    return {dispatch: false, stuck: true, reason: `${attempts.length} publish runs since run ${target} became eligible (${attempts.map(run => run.id).join(', ')}) have not served it (limit ${MAX_ATTEMPTS}); the data edge still serves ${served}; the owner must inspect`};
  const newest = lane.find(run => run.event !== 'schedule' && run.display_title === PUBLISH_TITLE);
  const minutes = newest ? minutesSince(started(newest), now) : null;
  if (newest && (minutes === null || minutes <= MIN_GAP_MINUTES))
    return {dispatch: false, stuck: false, reason: `the newest non-schedule publish run ${newest.id} started ${minutes ?? 'at an unknown time'} min ago (needs more than ${MIN_GAP_MINUTES})`};
  return {dispatch: true, stuck: false, reason: `run ${target} is due and the data edge serves ${served}; ${attempts.length} earlier publish attempt(s) for it`};
}

async function github(method, path, token, fetcher, body) {
  const response = await fetcher(`${API}${path}`, {method, headers: {accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', ...(body ? {'content-type': 'application/json'} : {})},
  ...(body ? {body: JSON.stringify(body)} : {}), redirect: 'error', signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error(`github-api-${response.status} ${method} ${path.split('?')[0]}`);
  return response.status === 204 ? null : response.json().catch(() => null);
}

async function publicIndex(fetcher) {
  const response = await fetcher(INDEX, {method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
    headers: {accept: 'application/json', 'cache-control': 'no-cache', 'user-agent': 'WeatherX Sea chain'}, signal: AbortSignal.timeout(20000)});
  if (response.status !== 200) throw new Error(`public Sea index answered ${response.status}; the chain never bootstraps Sea (docs/sea-planner-refresh.md)`);
  // Python's get_content_type(): the media type before any `;` parameters, trimmed and lowercased.
  if ((response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new Error('unexpected public Sea index content type');
  const text = await response.text();
  if (!text || text.length > 4096) throw new Error('invalid public Sea index size');
  return servedRun(JSON.parse(text));
}

const defaultSleep = ms => new Promise(done => setTimeout(done, ms));
export async function main(env = process.env, now = Date.now(), fetcher = fetch, sleep = defaultSleep) {
  const report = text => { console.log(text); if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`); };
  if (!/^[1-9]\d{0,19}$/.test(env.GITHUB_RUN_ID ?? '') || !env.GH_TOKEN) throw new Error('run id and token required');
  if (env.ENABLED !== 'true') { report(`## Sea chain: not dispatched\n\n${chainDecision({enabled: env.ENABLED, served: '', lane: [], active: [], now}).reason}.`); return 0; }
  const get = path => github('GET', path, env.GH_TOKEN, fetcher);
  if (!/^[1-9]\d{0,19}$/.test(env.TRIGGER_RUN_ID ?? '') || !triggerAdmitted(await get(`/actions/runs/${env.TRIGGER_RUN_ID}`), env.GITHUB_REPOSITORY_ID))
    throw new Error(`refusing trigger run ${String(env.TRIGGER_RUN_ID ?? '').replace(/[^0-9]/g, '')}: not this repository's catalog-bake.yml on main (workflow_dispatch or schedule)`);
  // The cheap, common answer first: the due run is already public, so nothing else is read.
  const served = await publicIndex(fetcher);
  if (served >= cycle(now)) { report(`## Sea chain: not dispatched\n\n${chainDecision({enabled: 'true', served, lane: [], active: [], now}).reason}.`); return 0; }
  const runs = async query => (await get(query))?.workflow_runs ?? [];
  const active = [];
  for (const status of ACTIVE) active.push(...await runs(`/actions/workflows/${LANE}/runs?branch=main&status=${status}&per_page=10`));
  const lane = await runs(`/actions/workflows/${LANE}/runs?branch=main&per_page=30`);
  const decision = chainDecision({enabled: env.ENABLED, served, lane, active, now});
  if (decision.stuck) { report(`## Sea chain: BLOCKED\n\n${decision.reason}.`); return 1; }
  if (!decision.dispatch) { report(`## Sea chain: not dispatched\n\n${decision.reason}.`); return 0; }
  const seen = new Set(lane.map(run => run.id));
  await github('POST', `/actions/workflows/${LANE}/dispatches`, env.GH_TOKEN, fetcher, {ref: 'main', inputs: {mode: 'publish'}});
  // Hold the concurrency group until the new run is listed, so the next chain run cannot dispatch again.
  for (let poll = 0; poll < POLLS; poll += 1) {
    await sleep(POLL_MS);
    const created = (await runs(`/actions/workflows/${LANE}/runs?branch=main&event=workflow_dispatch&per_page=5`)).find(run => !seen.has(run.id));
    if (created) {
      report(`## Sea chain: dispatched ${LANE} mode=publish (run ${created.id})\n\n${decision.reason}; chain run ${env.GITHUB_RUN_ID}.`);
      return 0;
    }
  }
  report(`## Sea chain: dispatched ${LANE}, but no new run was listed within ${POLLS * POLL_MS / 1000} s\n\nThe next chain run may not see it; check the lane's run list.`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
}
