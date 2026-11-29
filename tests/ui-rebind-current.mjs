import assert from 'node:assert/strict';
import test from 'node:test';
import {checkRebindContext} from '../tools/ui-rebind-current.mjs';

const previous = 'e79c8dcc-84db-4a1b-b248-959319786b1a';
const env = {
  GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted', GITHUB_JOB:'rebind',
  GITHUB_REPOSITORY:'Andrewegao/v3t7kq-cycle', GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_REF:'refs/heads/main', GITHUB_SHA:'a'.repeat(40), GITHUB_WORKFLOW_SHA:'a'.repeat(40),
  GITHUB_WORKFLOW_REF:'Andrewegao/v3t7kq-cycle/.github/workflows/ui-rebind-current.yml@refs/heads/main',
  UI_RELEASES_ENABLED:'true', UI_ISOLATION_APPROVED:'true', UI_DEPLOYMENT_HOLD_UNTIL:'2026-01-01',
  STAGING_RUN_ID:'44914682406', STAGING_RUN_ATTEMPT:'1', ATMOS_SHA:'43a451dfa423600c1bbe376ce3c0f26ce491a769',
  MODEL_SELECTION_SHA256:'production-account-ru-kk-wind100-onboarding-v2',
  CANDIDATE_DIGEST:'d86fc69c3101b3766d58018150b116b2cc109ff6a02d5b2590bc230f47cc6139',
  REBIND_PREVIOUS:previous, REBIND_CONFIRM:'REBIND-CENTRAL:'+previous,
};
test('binding refresh requires the approved source, archive, predecessor and protected manual workflow',()=>{
  const now = Date.parse('2026-11-29T00:00:00Z');
  checkRebindContext(env,now);
  for (const key of Object.keys(env)) {
    assert.throws(()=>checkRebindContext({...env,[key]:'wrong'},now),undefined,key);
  }
  assert.throws(()=>checkRebindContext({...env,UI_DEPLOYMENT_HOLD_UNTIL:'2027-01-01'},now));
});
