"""Protected Sea forecast collector handoff and single-component release."""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path


WORKFLOW = '.github/workflows/sea-planner-refresh.yml'
ROOT = Path(__file__).resolve().parents[1]
ORIGIN = 'https://weatherx.org'
MOUNT = 'data-atmos/sea-planner/'
COMPONENT = 'sea-planner'
BUCKET = 'weatherx:weatherx-components-production'
CONTROL = 'weatherx:weatherx-data-production'
MAX = 4 * 1024 * 1024
UTC = timezone.utc


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def digest():
    return sha(b''.join(p.read_bytes() for p in [ROOT / WORKFLOW, Path(__file__).resolve()]))


def cycle(now):
    t = now - timedelta(hours=4, minutes=35)
    return t.strftime('%Y%m%d') + ('00' if t.hour < 12 else '12')


def pointer(raw, payload=None):
    obj = json.loads(raw)
    require(isinstance(obj, dict) and set(obj) == {'schemaVersion', 'runId', 'initializedAt', 'sha256', 'bytes'}, 'invalid Sea index')
    run = obj['runId']
    require(isinstance(run, str) and re.fullmatch('[0-9]{8}(00|12)', run), 'invalid Sea run')
    require(obj['schemaVersion'] == 1 and datetime.strptime(run, '%Y%m%d%H').strftime('%Y-%m-%dT%H:%M:%SZ') == obj['initializedAt']
            and re.fullmatch('[a-f0-9]{64}', obj['sha256']) and type(obj['bytes']) is int and 0 < obj['bytes'] <= MAX, 'invalid Sea pointer')
    if payload is not None:
        require(obj['bytes'] == len(payload) and obj['sha256'] == sha(payload), 'Sea forecast hash mismatch')
    return obj


class Direct(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def served(path, cap, absent=False):
    try:
        request = urllib.request.Request(f'{ORIGIN}/{MOUNT}{path}', headers={
            'User-Agent': 'WeatherX Sea forecast release (support@weatherx.org)', 'Accept': 'application/json'})
        with urllib.request.build_opener(Direct()).open(request, timeout=20) as response:
            require(response.status == 200 and response.headers.get_content_type() == 'application/json', 'unexpected public Sea response')
            raw = response.read(cap + 1)
            require(0 < len(raw) <= cap, 'invalid public Sea response size')
            return raw
    except urllib.error.HTTPError as e:
        if absent and e.code == 404:
            require(e.headers.get_content_type() == 'application/json', 'unexpected public Sea 404 content')
            detail = json.loads(e.read(4097))
            require(detail.get('error', {}).get('code') == 'not_found', 'unrecognized Sea data edge response')
            return None
        raise


def fresh(item, now):
    init = datetime.fromisoformat(item['initializedAt'].replace('Z', '+00:00'))
    return timedelta() <= now - init < timedelta(hours=18)


def earlier_collection(rows, current_id, head_sha, now, mode):
    # A qualifying-only dispatch cannot satisfy a publication request. An older collection
    # gets one normal NOAA transfer interval before a recovery may independently proceed.
    title = f'Sea planner NOAA corridor ({mode})'
    for row in rows:
        if (type(row.get('id')) is int and row['id'] < current_id and row.get('display_title') == title
                and row.get('head_branch') == 'main' and row.get('head_sha') == head_sha and row.get('status') in ('queued', 'in_progress')):
            started = datetime.fromisoformat(row['created_at'].replace('Z', '+00:00'))
            if timedelta() <= now - started < timedelta(minutes=20) and cycle(started) == cycle(now):
                return True
    return False


def duplicate_collection(now, env):
    # Read Actions metadata only in the public preflight. NOAA and the producer never see this token.
    mode = env['REQUESTED_MODE']
    require(mode in ('qualify', 'publish'), 'unknown collection mode')
    result = subprocess.run(['gh', 'api', '--method', 'GET',
        'repos/Andrewegao/v3t7kq-cycle/actions/workflows/sea-planner-refresh.yml/runs',
        '-f', 'branch=main', '-f', 'per_page=100',
        '-f', 'created=>=' + (now - timedelta(minutes=20)).strftime('%Y-%m-%dT%H:%M:%SZ'),
        '--jq', '.workflow_runs | map({id,created_at,display_title,head_branch,head_sha,status})'],
        check=True, capture_output=True, timeout=20, env={k: env[k] for k in ('HOME', 'PATH', 'GH_TOKEN')})
    return earlier_collection(json.loads(result.stdout), int(env['GITHUB_RUN_ID']), env['GITHUB_SHA'], now, mode)


def r2(bucket, key, cap):
    data = subprocess.check_output(['rclone', 'cat', bucket + '/' + key, '--count', str(cap + 1),
                                    '--s3-no-check-bucket', '--retries', '1', '--low-level-retries', '1'], timeout=120)
    require(0 < len(data) <= cap, 'invalid R2 object size')
    return data


def snapshot():
    index = json.loads(r2(CONTROL, 'catalogs/current.json', 64 * 1024))
    require(index.get('schemaVersion') == 2 and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,95}', index['catalogId']), 'invalid catalog pointer')
    raw = r2(CONTROL, 'catalogs/snapshots/' + index['catalogId'] + '.json', 16 * 1024 ** 2)
    require(sha(raw) == index['catalogSha256'], 'catalog digest mismatch')
    obj = json.loads(raw)
    require(obj['schemaVersion'] == 2 and obj['sequence'] == index['sequence'], 'catalog sequence mismatch')
    for key, entry in obj['components'].items():
        for mount in entry['mounts']:
            if mount.startswith(MOUNT):
                require(key == COMPONENT and entry['mounts'] == [MOUNT], 'Sea mount already claimed')
    prior = obj['components'].get(COMPONENT)
    if prior:
        prefix = r'components/sea-planner/[A-Za-z0-9][A-Za-z0-9._-]{0,95}/'
        require(prior.get('mounts') == [MOUNT] and re.fullmatch(prefix, prior['rootPrefix'])
                and re.fullmatch('[a-f0-9]{64}', prior['manifestSha256']) and not prior.get('objectLayout'), 'invalid active component')
    epoch = obj.get('rollbackEpoch', 0)
    require(type(epoch) is int and epoch >= 0, 'invalid rollback epoch')
    return prior, epoch


def publish(candidate):
    index_file = candidate / 'index.json'
    require(index_file.is_file() and not index_file.is_symlink() and index_file.stat().st_size <= 4096, 'bad qualified index')
    raw = index_file.read_bytes()
    item = pointer(raw)
    run = item['runId']
    require(run == os.environ['EXPECTED_RUN'], 'qualified artifact belongs to another NOAA cycle')
    member = 'runs/' + run + '/forecast.json'
    require((candidate / member).is_file() and not (candidate / member).is_symlink() and (candidate / member).stat().st_size <= MAX, 'artifact exceeds Sea bounds')
    candidate_bytes = (candidate / member).read_bytes()
    pointer(raw, candidate_bytes)
    require(sorted(str(p.relative_to(candidate)) for p in candidate.rglob('*') if p.is_file()) == sorted(['index.json', member])
            and not any(p.is_symlink() for p in candidate.rglob('*')), 'unexpected candidate entry')
    require(fresh(item, datetime.now(UTC)), 'stale candidate')
    admitted = {'index.json': raw, member: candidate_bytes}
    prior, epoch = snapshot()
    if prior:
        old_raw = r2(BUCKET, prior['rootPrefix'] + 'index.json', 4096)
        old = pointer(old_raw)
        require(old['runId'] <= run and datetime.fromisoformat(prior['generationTime'].replace('Z', '+00:00'))
                == datetime.fromisoformat(old['initializedAt'].replace('Z', '+00:00')), 'Sea rollback or identity mismatch')
        previous = 'runs/' + old['runId'] + '/forecast.json'
        previous_data = r2(BUCKET, prior['rootPrefix'] + previous, MAX)
        pointer(old_raw, previous_data)
        if old['runId'] == run:
            require(old == item, 'same Sea run has different weather')
            return
        previous_file = candidate / previous
        previous_file.parent.mkdir(parents=True)
        previous_file.write_bytes(previous_data)
        admitted[previous] = previous_data
    else:
        # pointer() has independently verified candidate_bytes against the index SHA.
        # First promotion must select the exact bytes exercised on staging and in hosted qualification.
        approved = os.environ.get('PRODUCTION_SEA_PLANNER_BOOTSTRAP_SHA256', '')
        require(re.fullmatch('[a-f0-9]{64}', approved) and approved == item['sha256'],
                'first Sea publication requires the reviewed staging forecast SHA-256')
        require(served('index.json', 4096, absent=True) is None, 'first publication would replace an existing whole-release Sea dataset')
    build = os.environ['GITHUB_RUN_ID'] + '-' + os.environ['GITHUB_RUN_ATTEMPT']
    require(re.fullmatch(r'[1-9][0-9]{0,19}-[1-9][0-9]{0,3}', build), 'invalid build id')
    artifact = f'sea-planner-{run}-{build}'
    publisher = Path('publisher').resolve()
    require(subprocess.check_output(['git', '-C', publisher, 'rev-parse', 'HEAD'], text=True).strip() == os.environ['PUBLISHER_ATMOS_SHA']
            and not subprocess.check_output(['git', '-C', publisher, 'status', '--porcelain']), 'publisher checkout differs from approved pin')
    prior_digest = prior['manifestSha256'] if prior else ''
    with tempfile.TemporaryDirectory() as scratch:
        receipt = Path(scratch) / 'receipt.json'
        env = {k: v for k, v in os.environ.items() if k in ('HOME', 'PATH', 'CATALOG_PROMOTION_KEY') or k.startswith('RCLONE_CONFIG_WEATHERX_')}
        env.update(SOURCE_DIR=str(candidate), COMPONENT_ID=COMPONENT, MOUNT=MOUNT, GENERATION_TIME=item['initializedAt'],
                   ARTIFACT_ID=artifact, COMPONENT_R2_REMOTE=BUCKET, CATALOG_ENDPOINT=ORIGIN + '/api/platform/internal/catalog',
                   PROMOTE='0', EXPECTED_CATALOG_ROLLBACK_EPOCH=str(epoch), EXPECTED_COMPONENT_MANIFEST_SHA256=prior_digest,
                   COMPONENT_RECEIPT_FILE=str(receipt), COMPONENT_QUALITY_CHECKS='crossing_coverage,forecast_horizon,physical_ranges')
        subprocess.run(['bash', publisher / 'ops/platform/publish-r2-component.sh'], env=env, check=True, timeout=300)
        proof = json.loads(receipt.read_bytes())
        key = f'components/{COMPONENT}/{artifact}/component.json'
        require(proof['manifestKey'] == key and proof['expectedRollbackEpoch'] == epoch
                and proof['expectedPreviousManifestSha256'] == (prior_digest or None), 'bad staged precondition')
        manifest_bytes = r2(BUCKET, key, 64 * 1024)
        manifest = json.loads(manifest_bytes)
        rows = [{'path': name, 'size': len(admitted[name]), 'sha256': sha(admitted[name])} for name in sorted(admitted)]
        inventory_digest = sha(json.dumps(rows, separators=(',', ':')).encode())
        require(sha(manifest_bytes) == proof['manifestSha256'] and manifest.get('mounts') == [MOUNT]
                and manifest['componentId'] == COMPONENT and manifest['objectCount'] == len(rows)
                and manifest['artifactId'] == artifact and manifest['rootPrefix'] == key.removesuffix('component.json')
                and manifest['inventorySha256'] == inventory_digest and manifest['schemaVersion'] == 1
                and datetime.fromisoformat(manifest['generationTime'].replace('Z', '+00:00')) ==
                datetime.fromisoformat(item['initializedAt'].replace('Z', '+00:00'))
                and manifest['quality']['status'] == 'passed', 'bad staged manifest')
        require(fresh(item, datetime.now(UTC)), 'candidate expired before promotion')
        subprocess.run(['node', publisher / 'ops/platform/submit-catalog-mutation.mjs', 'promote', env['CATALOG_ENDPOINT'],
                        key, proof['manifestSha256'], prior_digest, str(epoch)], env={'PATH': env['PATH'],
                        'CATALOG_PROMOTION_KEY': env['CATALOG_PROMOTION_KEY']}, check=True, timeout=100)


def main(action):
    if action == 'digest':
        print(digest())
        return
    e = os.environ
    require(e['GITHUB_REPOSITORY'] == 'Andrewegao/v3t7kq-cycle' and e['GITHUB_REF'] == 'refs/heads/main'
            and e['GITHUB_EVENT_NAME'] in ('schedule', 'workflow_dispatch'), 'unsupported event')
    require(e['SEA_CONTROLLER_DIGEST'] == digest() and re.fullmatch('[a-f0-9]{40}', e['ATMOS_SHA']), 'unreviewed production source or controller')
    if action == 'plan':
        run = cycle(datetime.now(UTC))
        data = served('index.json', 4096, absent=True)
        active = pointer(data) if data else None
        if active:
            require(active['runId'] <= run, 'public Sea run is newer than target')
            if active['runId'] == run:
                pointer(data, served('runs/' + run + '/forecast.json', MAX))
        needed = active is None or active['runId'] < run
        if needed and duplicate_collection(datetime.now(UTC), e):
            print('An earlier collection of this NOAA cycle is already running.')
            needed = False
        with open(e['GITHUB_OUTPUT'], 'a') as out:
            print(f'needed={str(needed).lower()}\nrun={run}', file=out)
        return
    candidate = (Path(e['RUNNER_TEMP']) / 'sea-candidate').resolve()
    if action == 'publish':
        require(e['PRODUCTION_SEA_PLANNER_ENABLED'] == 'true' and re.fullmatch('[a-f0-9]{40}', e['PUBLISHER_ATMOS_SHA']) and e['APPROVED_PUBLISHER_SHA'] == e['PUBLISHER_ATMOS_SHA'], 'production publication disabled')
        publish(candidate)
        return
    require(action == 'verify', 'unknown action')
    item = pointer((candidate / 'index.json').read_bytes())
    for i in range(12):
        raw = served('index.json', 4096, absent=True)
        if raw and pointer(raw) == item:
            pointer(raw, served('runs/' + item['runId'] + '/forecast.json', MAX))
            print('verified public Sea forecast', item['runId'], item['sha256'])
            return
        if i < 11:
            time.sleep(10)
    raise ValueError('published Sea run did not appear within 110 seconds')


if __name__ == '__main__':
    main(sys.argv[1])
