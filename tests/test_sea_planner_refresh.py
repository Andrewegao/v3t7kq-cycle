import hashlib
import importlib.util
import json
import io
import urllib.error
from email.message import Message
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location('sea_refresh', Path(__file__).resolve().parents[1] / 'tools/sea-planner-refresh.py')
sea = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sea)


class RefreshTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'sea-candidate'
        self.root.mkdir()
        self.now = datetime.now(timezone.utc)
        self.run = sea.cycle(self.now)
        self.old = (datetime.strptime(self.run, '%Y%m%d%H') - timedelta(hours=12)).strftime('%Y%m%d%H')
        self.new_pointer = self.make_pointer(self.run, b'new weather')
        self.old_pointer = self.make_pointer(self.old, b'previous weather')
        (self.root / 'index.json').write_bytes(self.new_pointer)
        self.folder = self.root / 'runs' / self.run
        self.folder.mkdir(parents=True)
        (self.folder / 'forecast.json').write_bytes(b'new weather')
        self.env = {'GITHUB_RUN_ID': '100', 'GITHUB_RUN_ATTEMPT': '1', 'EXPECTED_RUN': self.run,
                    'GITHUB_REPOSITORY': 'Andrewegao/v3t7kq-cycle', 'GITHUB_REF': 'refs/heads/main',
                    'GITHUB_EVENT_NAME': 'workflow_dispatch', 'RUNNER_TEMP': self.temp.name, 'ATMOS_SHA': 'b' * 40,
                    'SEA_CONTROLLER_DIGEST': sea.digest(), 'PRODUCTION_SEA_PLANNER_ENABLED': 'true',
                    'APPROVED_PUBLISHER_SHA': 'a' * 40, 'CATALOG_PROMOTION_KEY': 'fixture', 'PUBLISHER_ATMOS_SHA': 'a' * 40, 'PATH': os.environ['PATH']}

    def make_pointer(self, run, body):
        t = datetime.strptime(run, '%Y%m%d%H')
        return json.dumps({'schemaVersion': 1, 'runId': run, 'initializedAt': t.strftime('%Y-%m-%dT%H:%M:%SZ'),
                           'bytes': len(body), 'sha256': hashlib.sha256(body).hexdigest()}).encode()

    def test_window_and_expiry(self):
        for hour, minute, expected in [(4, 34, '2026112912'), (4, 45, '2026113000'), (5, 25, '2026113000'),
                                       (16, 45, '2026113012'), (17, 25, '2026113012')]:
            self.assertEqual(sea.cycle(datetime(2026, 11, 30, hour, minute, tzinfo=timezone.utc)), expected)
        p = json.loads(self.new_pointer)
        stamp = datetime.fromisoformat(p['initializedAt'].replace('Z', '+00:00'))
        self.assertFalse(sea.fresh(p, stamp + timedelta(hours=18)))
        self.assertTrue(sea.fresh(p, stamp + timedelta(hours=17, minutes=59)))

    def test_overlapping_gate_keeps_source_read_only_and_recovery_bounded(self):
        now = datetime(2026, 11, 30, 5, 25, tzinfo=timezone.utc)
        row = dict(id=10, display_title='Sea planner NOAA corridor (publish)', head_branch='main', head_sha='b' * 40, status='in_progress',
                   created_at='2026-11-30T05:12:00Z')
        self.assertTrue(sea.earlier_collection([row], 11, 'b' * 40, now, 'publish'))
        self.assertFalse(sea.earlier_collection([dict(row, status='completed')], 11, 'b' * 40, now, 'publish'))
        self.assertFalse(sea.earlier_collection([row], 11, 'b' * 40, now, 'qualify'))
        self.assertFalse(sea.earlier_collection([row], 10, 'b' * 40, now, 'publish'))
        self.assertFalse(sea.earlier_collection([dict(row, created_at='2026-11-30T04:45:00Z')], 11, 'b' * 40, now, 'publish'))

    def test_digest_or_qualified_run_mismatch_cannot_publish(self):
        with patch.dict(os.environ, self.env), patch.object(sea, 'snapshot', side_effect=AssertionError('should not reach storage')):
            (self.folder / 'forecast.json').write_bytes(b'wrong weather')
            with self.assertRaisesRegex(ValueError, 'hash mismatch'):
                sea.publish(self.root)
        with patch.dict(os.environ, dict(self.env, EXPECTED_RUN=self.old)):
            with self.assertRaisesRegex(ValueError, 'another NOAA cycle'):
                sea.publish(self.root)

    def test_first_publication_refuses_bad_or_missing_digest_before_writes(self):
        for value in (None, '', 'bad', 'F' * 64, 'f' * 64):
            env = self.env.copy()
            if value is not None:
                env['PRODUCTION_SEA_PLANNER_BOOTSTRAP_SHA256'] = value
            with self.subTest(value=value), patch.dict(os.environ, env, clear=True), \
                 patch.object(sea, 'snapshot', return_value=(None, 5)), \
                 patch.object(sea, 'served', side_effect=AssertionError('unexpected read beyond gate')), \
                 patch.object(sea.subprocess, 'run', side_effect=AssertionError('unexpected writer')):
                with self.assertRaisesRegex(ValueError, 'reviewed staging forecast'):
                    sea.main('publish')

    def test_approved_first_publication_uses_empty_component_precondition(self):
        self.check_publication(first=True, approved=sea.sha(b'new weather'))

    def test_recurring_publication_preserves_previous_revision_independently_of_bootstrap(self):
        self.check_publication(first=False, approved='0' * 64)

    def test_recurring_publication_needs_no_bootstrap_variable(self):
        self.check_publication(first=False, approved=None)

    def check_publication(self, first, approved):
        previous = {'rootPrefix': 'components/sea-planner/prior/', 'manifestSha256': 'd' * 64,
                    'generationTime': json.loads(self.old_pointer)['initializedAt']}
        prior = None if first else previous
        previous_digest = None if first else previous['manifestSha256']
        env = self.env.copy()
        if approved is not None:
            env['PRODUCTION_SEA_PLANNER_BOOTSTRAP_SHA256'] = approved
        stamp = f'sea-planner-{self.run}-100-1'
        key = f'components/sea-planner/{stamp}/component.json'
        expected_files = {'index.json': self.new_pointer, f'runs/{self.run}/forecast.json': b'new weather'}
        if not first:
            expected_files[f'runs/{self.old}/forecast.json'] = b'previous weather'
        rows = [{'path': k, 'size': len(expected_files[k]), 'sha256': sea.sha(expected_files[k])} for k in sorted(expected_files)]
        manifest = {'schemaVersion': 1, 'generationTime': json.loads(self.new_pointer)['initializedAt'],
                    'inventorySha256': sea.sha(json.dumps(rows, separators=(',', ':')).encode()), 'artifactId': stamp,
                    'rootPrefix': key.removesuffix('component.json'), 'mounts': [sea.MOUNT], 'componentId': sea.COMPONENT,
                    'objectCount': len(expected_files), 'quality': {'status': 'passed'}}
        manifest_raw = json.dumps(manifest).encode()
        manifest_digest = sea.sha(manifest_raw)
        calls = []

        def read(bucket, name, limit):
            self.assertEqual(bucket, sea.BUCKET)
            return {previous['rootPrefix'] + 'index.json': self.old_pointer,
                    previous['rootPrefix'] + f'runs/{self.old}/forecast.json': b'previous weather',
                    key: manifest_raw}[name]

        def execute(cmd, env, **unused):
            if cmd[0] == 'bash':
                calls.append('stage')
                self.assertEqual(env['PROMOTE'], '0')
                self.assertEqual(env['EXPECTED_COMPONENT_MANIFEST_SHA256'], previous_digest or '')
                self.assertEqual(env['EXPECTED_CATALOG_ROLLBACK_EPOCH'], '5')
                if not first:
                    self.assertEqual((self.root / f'runs/{self.old}/forecast.json').read_bytes(), b'previous weather')
                Path(env['COMPONENT_RECEIPT_FILE']).write_text(json.dumps({'manifestKey': key, 'manifestSha256': manifest_digest,
                                'expectedPreviousManifestSha256': previous_digest, 'expectedRollbackEpoch': 5}))
            else:
                calls.append('promote')
                self.assertEqual(cmd[-4:], [key, manifest_digest, previous_digest or '', '5'])
                self.assertEqual(set(env), {'PATH', 'CATALOG_PROMOTION_KEY'})

        with patch.dict(os.environ, env, clear=True), \
             patch.object(sea, 'served', return_value=None), patch.object(sea, 'snapshot', return_value=(prior, 5)), \
             patch.object(sea, 'r2', side_effect=read), patch.object(sea.subprocess, 'run', side_effect=execute), \
             patch.object(sea.subprocess, 'check_output', side_effect=[self.env['PUBLISHER_ATMOS_SHA'], b'']):
            sea.main('publish')
        self.assertEqual(calls, ['stage', 'promote'])

    def test_bootstrap_accepts_only_an_identified_weather_edge_miss(self):
        headers = Message()
        headers['Content-Type'] = 'application/json'
        def check(code):
            error = urllib.error.HTTPError(sea.ORIGIN, 404, 'Missing', headers, io.BytesIO(
                json.dumps({'error': {'code': code}}).encode()))
            with patch.object(sea.urllib.request, 'build_opener') as opener:
                opener.return_value.open.side_effect = error
                try:
                    return sea.served('index.json', 4096, absent=True)
                finally:
                    request = opener.return_value.open.call_args.args[0]
                    self.assertIn('WeatherX Sea', request.get_header('User-agent'))
        self.assertIsNone(check('not_found'))
        with self.assertRaisesRegex(ValueError, 'unrecognized'):
            check('unknown')

    def test_an_unexpected_served_index_prevents_bootstrap(self):
        with patch.dict(os.environ, dict(self.env, PRODUCTION_SEA_PLANNER_BOOTSTRAP_SHA256=sea.sha(b'new weather'))), \
             patch.object(sea, 'snapshot', return_value=(None, 0)), \
             patch.object(sea, 'served', return_value=self.old_pointer), patch.object(sea.subprocess, 'run', side_effect=AssertionError):
            with self.assertRaisesRegex(ValueError, 'replace'):
                sea.publish(self.root)


if __name__ == '__main__':
    unittest.main()
