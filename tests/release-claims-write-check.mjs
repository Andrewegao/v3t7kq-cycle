import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import test from 'node:test';

const read = name => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const workflow = read('release-claims-write-check.yml');
const script = workflow.split('          set -euo pipefail\n')[1].replace(/^ {10}/gm, '');

test('the storage check is manual, main only, deletes nothing and uses the publish step of the whole bake', () => {
  assert.match(workflow, /\non:\n  workflow_dispatch:\n\npermissions: \{\}\n/);
  assert.match(workflow, /if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(workflow, /schedule:|delete(?:file)? |purge|rclone (?:sync|move)/);
  const publish = read('bake.yml').split('      - name: bake → gate → publish immutable data release\n')[1].split('      - name:')[0];
  const own = workflow.split('        env:\n')[1].split('        run: |')[0].trimEnd().split('\n');
  assert.equal(own.length, 8);
  for (const line of own) assert.ok(publish.includes(line.trimEnd() + '\n'), line);
  for (const line of read('bake.yml').match(/.*rclone-v1\.75\.0-linux-amd64.*\n/g)) assert.ok(workflow.includes(line.trim()), line);
  // A release ID starts with a letter or a digit.
  assert.match(script, /^id="_write-check-/m);
});

test('only a key that may write, list and read, on storage that refuses the second write, passes', () => {
  const mocks = `
    sleep() { :; }
    stored="$(mktemp)"; trap 'rm -f "$stored"' RETURN
    rclone() {
      if [[ "$1" == lsf ]]; then
        [[ "$MODE" == list-denied ]] && { echo 'StatusCode: 403, AccessDenied secret-marker' >&2; return 1; }
        [[ "$MODE" == list-unreadable ]] && { echo '<html>'; return 0; }
        [[ "$2" == */rest/* ]] || echo "$id.json"
        return 0
      fi
      if [[ "$2" == "$work"/* ]]; then
        [[ "$MODE" == denied ]] && { echo 'StatusCode: 403, AccessDenied secret-marker' >&2; return 1; }
        [[ "$*" == *'If-None-Match: *'* ]] || return 70
        if [[ -s "$stored" ]]; then
          [[ "$MODE" == unconditional ]] && { cat "$2" > "$stored"; return 0; }
          [[ "$MODE" == throttled ]] && { echo 'StatusCode: 429, TooManyRequests' >&2; return 1; }
          [[ "$MODE" == unreadable ]] && { echo 'unexpected answer' >&2; return 1; }
          echo 'StatusCode: 412, PreconditionFailed secret-marker' >&2; return 1
        fi
        cat "$2" > "$stored"; return 0
      fi
      if [[ "$MODE" == read-unreadable ]]; then echo '<html>' > "$3"; else cat "$stored" > "$3"; fi
    }
  `;
  for (const [mode, passes, last] of [
    ['good', 6, 'pass: object unchanged'], ['denied', 0, 'fail: first write'],
    ['list-denied', 1, 'fail: listing'], ['list-unreadable', 1, 'fail: listing'],
    ['read-unreadable', 3, 'fail: read back'], ['unconditional', 4, 'fail: second write refused'],
    ['throttled', 4, 'fail: second write refused'], ['unreadable', 4, 'fail: second write refused'],
  ]) {
    const result = spawnSync('/bin/bash', ['-c', `set -euo pipefail\n${mocks}\n${script}`], { encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', MODE: mode, R2_REMOTE: 'remote:bucket', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1' } });
    const lines = result.stdout.trim().split('\n');
    assert.equal(result.status, mode === 'good' ? 0 : 1, `${mode}: ${result.stderr}`);
    assert.equal(lines.at(-1), last, mode);
    assert.equal(lines.filter(line => line.startsWith('pass: ')).length, passes, mode);
    assert.equal(result.stderr, '', mode);
    assert.ok(lines.every(line => /^(pass|fail): [a-z ]+$/.test(line)), mode);
  }
});
