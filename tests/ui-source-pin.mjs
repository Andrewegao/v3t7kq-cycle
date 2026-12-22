// Every scratch folder made here (repository copies, synthetic Atmos repositories, the stub npm folder) is removed:
// a test's own folders when that test ends, the two shared synthetic repositories when the file ends, also when a
// test fails. Set KEEP_TEST_TEMP=1 to keep them for inspection.
import test, {after, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename, dirname, join, relative} from 'node:path';
import {ROOT, TEXT_SITES, LISTED_FILES, DECLARATION, FIXTURE, DOC, RELEASE_GUARD, WRITTEN_FILES, checkSites, closurePaths, compareDigests, moveCombinedRegistrations} from '../tools/ui-source-pin.mjs';
import {PUBLIC_COMBINED_ACCOUNT_SOURCES, PUBLIC_COMBINED_ONBOARDING_SOURCES, PUBLIC_COMBINED_INTRO_SOURCE_SHA256} from '../tools/ui-public-combined.mjs';

const SITE_FILES = [...new Set([...TEXT_SITES.map(site => site.path), DECLARATION, FIXTURE])].sort();
const HAS_INVENTORY = existsSync(join(ROOT, 'tools/inventory/node_modules/yaml'));
// The other profiles' controller pins share the same ref expressions and must never move.
const OTHER_PINS = ['b9db38dd22eed1da56c6c4dd4140480da7e89153', '6fcec22638f6696be71daa2f2e974ebc4b24318e', '25c402db5149daa018e349a34a4beeba1f2dca45'];
const REBIND_PIN_FILES = ['.github/workflows/ui-rebind-current.yml', 'tools/ui-rebind-archive.mjs', 'tools/ui-rebind-current.mjs'];

test('every combined UI pin site agrees on main', () => {
  const {pin, sites, problems} = checkSites();
  assert.deepEqual(problems, []);
  assert.match(pin, /^[a-f0-9]{40}$/);
  assert.equal(sites.length, 18);
  assert.equal(SITE_FILES.length, 11, 'the eleven files every re-pin since #466 touched');
  assert.deepEqual(WRITTEN_FILES, SITE_FILES);
  const cli = spawnSync(process.execPath, [join(ROOT, 'tools/ui-source-pin.mjs'), '--check'], {encoding: 'utf8'});
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, new RegExp(`agree at 18 sites: ${pin}`));
});

const ENV = {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_COMMITTER_DATE: '2026-11-21T02:52:09Z', GIT_AUTHOR_DATE: '2026-11-21T02:52:09Z'};
const git = (cwd, ...args) => {
  const run = spawnSync('git', args, {cwd, encoding: 'utf8', env: ENV});
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};
const commitAll = (root, message) => { git(root, 'add', '-A'); git(root, 'commit', '-q', '--allow-empty', '-m', message); };
const perTest = [], perFile = [];
const removeAll = list => { for (const dir of list.splice(0)) if (process.env.KEEP_TEST_TEMP !== '1') rmSync(dir, {recursive: true, force: true}); };
afterEach(() => removeAll(perTest));
after(() => removeAll(perFile));
const scratch = (prefix, list = perTest) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); list.push(dir); return dir; };
// A clean Git copy of this repository (only the inventory's own node_modules, kept untracked).
function copyRepo() {
  const root = scratch('ui-source-pin-');
  cpSync(ROOT, root, {recursive: true, filter: source => {
    const path = relative(ROOT, source);
    return path !== '.git' && (basename(source) !== 'node_modules' || path === 'tools/inventory/node_modules');
  }});
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.git/info/exclude'), 'node_modules/\n');
  commitAll(root, 'copy');
  return root;
}
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), {recursive: true}); writeFileSync(join(root, path), text); };
const entries = map => Object.entries(map).map(([name, digest]) => `  '${name}': '${digest}',`);
// Shaped like Atmos app/src/build/publicReleaseGuard.ts: intro constant, then the two frozen maps with comments.
function guardSource({intro = PUBLIC_COMBINED_INTRO_SOURCE_SHA256, onboarding = PUBLIC_COMBINED_ONBOARDING_SOURCES,
  account = PUBLIC_COMBINED_ACCOUNT_SOURCES, before = [], inAccount = []} = {}) {
  return [...before, `export const PRODUCTION_INTRO_SOURCE_SHA256 = '${intro}';`,
    'export const PRODUCTION_ONBOARDING_SOURCE_SHA256: Readonly<Record<string, string>> = Object.freeze({',
    '  // Reviewed mobile follow-up.', ...entries(onboarding), '});',
    'export const STAGING_ACCOUNT_SOURCE_SHA256: Readonly<Record<string, string>> = Object.freeze({',
    '  // Re-pinned 2026-09-25: UI only.', ...entries(account), ...inAccount, '});', ''].join('\n');
}
const without = (map, key) => Object.fromEntries(Object.entries(map).filter(([name]) => name !== key));
const ICON = 'onboarding/Icon.tsx';

// Synthetic Atmos: A (current pin) -> B (closure identical) -> C (an inventory file changed). Off B, never
// on master unless a test points origin/master there: guard variants. E: off A, never merged.
function syntheticAtmos() {
  const atmos = scratch('ui-source-pin-atmos-', perFile);
  git(atmos, 'init', '-q', '-b', 'master');
  const {inventory, sparse} = closurePaths(ROOT, checkSites().pin);
  for (const path of new Set([...inventory, ...sparse])) put(atmos, path, `// ${path}\n`);
  put(atmos, RELEASE_GUARD, guardSource());
  commitAll(atmos, 'Merge pull request #1 from weatherx-hq/a');
  const commit = (message, edit) => { edit(); commitAll(atmos, message); return git(atmos, 'rev-parse', 'HEAD'); };
  const A = git(atmos, 'rev-parse', 'HEAD');
  const B = commit('Merge pull request #2 from weatherx-hq/b', () => { put(atmos, 'docs/notes.md', 'outside\n'); put(atmos, 'app/src/map.ts', 'inside\n'); });
  const C = commit('Merge pull request #3 from weatherx-hq/c', () => put(atmos, inventory[0], '// reviewed bytes changed\n'));
  const off = (branch, base, guard) => { git(atmos, 'checkout', '-q', '-b', branch, base); return commit(branch, () => put(atmos, RELEASE_GUARD, guard)); };
  const guards = {
    // Icon.tsx leaves the onboarding map but survives in a comment and in the account map.
    moved: off('moved', B, guardSource({onboarding: without(PUBLIC_COMBINED_ONBOARDING_SOURCES, ICON),
      before: [`// '${ICON}': '${PUBLIC_COMBINED_ONBOARDING_SOURCES[ICON]}',`], inAccount: [`  '${ICON}': '${PUBLIC_COMBINED_ONBOARDING_SOURCES[ICON]}',`]})),
    extra: off('extra', B, guardSource({onboarding: {...PUBLIC_COMBINED_ONBOARDING_SOURCES, 'onboarding/New.ts': 'e'.repeat(64)}})),
    // Only the intro moves; the onboarding map still carries ProductionAccountIntro.tsx at the old digest.
    intro: off('intro', B, guardSource({intro: 'd'.repeat(64)})),
  };
  git(atmos, 'checkout', '-q', '-b', 'e', A);
  const E = commit('Unmerged branch', () => put(atmos, 'app/src/side.ts', 'side\n'));
  // A local branch spelled origin/master must not stand in for the remote-tracking ref.
  git(atmos, 'branch', 'origin/master', E);
  return {atmos, A, B, C, E, guards, inventory, master: ref => git(atmos, 'update-ref', 'refs/remotes/origin/master', ref)};
}
// Point the copy's pin at synthetic commit A, the way the real pin points at a real Atmos commit.
function pinCopyTo(root, sha) {
  const {pin} = checkSites();
  for (const path of SITE_FILES) {
    const file = join(root, path);
    let text = readFileSync(file, 'utf8');
    if (path === DECLARATION) {
      const registry = JSON.parse(text);
      registry.otherAtmosCommits.commits = moveCombinedRegistrations(registry.otherAtmosCommits.commits, pin, sha);
      text = JSON.stringify(registry, null, 2) + '\n';
    } else if (path === 'docs/WORKFLOWS.md') {
      for (const site of TEXT_SITES.filter(site => site.path === path)) {
        text = text.replace(site.re, match => match.replace(pin, sha));
      }
    } else {
      text = text.replaceAll(pin, sha);
    }
    writeFileSync(file, text);
  }
  assert.deepEqual(checkSites(root).problems, []);
  assert.equal(checkSites(root).pin, sha);
  commitAll(root, 'pin to synthetic A');
}
const snapshot = root => Object.fromEntries(SITE_FILES.map(path => [path, readFileSync(join(root, path), 'utf8')]));
const setPin = (root, atmos, sha, extra = [], env = process.env) => spawnSync(process.execPath,
  [join(root, 'tools/ui-source-pin.mjs'), '--set', sha, '--atmos', atmos, ...(extra.includes('--npm-ci') ? [] : ['--no-npm-ci']),
    ...extra.filter(arg => arg !== '--npm-ci')], {cwd: root, encoding: 'utf8', env});

const repo = syntheticAtmos();
test('moving the ordinary pin preserves historical registrations at both the old and new SHA', () => {
  const other = 'tools/independent.mjs';
  const move = moveCombinedRegistrations({[repo.B]:[other], [repo.A]:[...LISTED_FILES,...REBIND_PIN_FILES]}, repo.A, repo.B);
  assert.deepEqual(move[repo.A], REBIND_PIN_FILES);
  assert.deepEqual(move[repo.B], [...LISTED_FILES,other].sort());
});
const pinnedCopy = () => { const root = copyRepo(); pinCopyTo(root, repo.A); return root; };
const changedLines = (a, b) => { const x = a.split('\n'), y = b.split('\n'); assert.equal(x.length, y.length); return x.flatMap((line, i) => line === y[i] ? [] : [i]); };

test('a hand edit of one pin site is reported by --check', () => {
  const root = copyRepo(), {pin} = checkSites();
  const file = join(root, 'tests/ui-workflow.mjs');
  writeFileSync(file, readFileSync(file, 'utf8').replace(pin, 'a'.repeat(40)));
  assert.match(checkSites(root).problems.join('\n'), /tests\/ui-workflow\.mjs \(COMBINED_ATMOS_SHA\): a{40} disagrees/);
});

test('--set rewrites only the pin swap at every site, records the old pin, and regenerates the inventory',
  {skip: !HAS_INVENTORY && 'needs npm ci --ignore-scripts --prefix tools/inventory'}, () => {
    const root = pinnedCopy();repo.master(repo.C);
    const before = snapshot(root), swapped = path => before[path].replaceAll(repo.A, repo.B);
    const run = setPin(root, repo.atmos, repo.B, ['--note', 'Atmos #2 adds a map module.', '--history', 'qualified in run 1']);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(checkSites(root).problems, []);
    assert.equal(checkSites(root).pin, repo.B);
    const after = snapshot(root);
    const archived = '43a451dfa423600c1bbe376ce3c0f26ce491a769';
    const archivedPaths = JSON.parse(after[DECLARATION]).otherAtmosCommits.commits[archived];
    assert.ok(LISTED_FILES.every(path => !archivedPaths.includes(path)));
    for (const path of REBIND_PIN_FILES) {
      assert.ok(archivedPaths.includes(path), path);
      assert.equal(readFileSync(join(root, path), 'utf8'), readFileSync(join(ROOT, path), 'utf8'), path);
    }
    assert.deepEqual(SITE_FILES.filter(path => after[path] !== before[path]), SITE_FILES);
    // Pure swaps: workflows, UI tests and the declaration change by the SHA alone.
    for (const path of ['.github/workflows/ui-release.yml', '.github/workflows/ui-staging.yml', 'tests/ui-controller-checkout.mjs',
      'tests/ui-public-combined.mjs', 'tests/ui-workflow.mjs', DECLARATION]) assert.equal(after[path], swapped(path), path);
    for (const path of ['.github/workflows/ui-release.yml', '.github/workflows/ui-staging.yml', 'tests/ui-controller-checkout.mjs', 'docs/WORKFLOWS.md'])
      for (const other of OTHER_PINS) {
        const count = text => text.split(other).length - 1;
        assert.ok(count(before[path]) > 0 && count(after[path]) === count(before[path]), `${path}: ${other} untouched`);
      }
    // The two constants also get their one comment line; WORKFLOWS.md also gets its source digest line.
    for (const [path, line] of [['tools/ui-combined-source-guard.mjs', /^\/\/ Reviewed merged source: Merge pull request #2 from weatherx-hq\/b; fresh staging/],
      ['tools/ui-public-combined.mjs', /^\/\/ Reviewed merged source: Merge pull request #2 from weatherx-hq\/b; new-source staging/],
      ['docs/WORKFLOWS.md', /^Source digest \(registry and workflow bytes\): `[a-f0-9]{64}`\.$/]]) {
      const lines = changedLines(swapped(path), after[path]);
      assert.equal(lines.length, 1, path);
      assert.match(after[path].split('\n')[lines[0]], line, path);
    }
    const tree = git(repo.atmos, 'rev-parse', `${repo.B}^{tree}`), master = git(repo.atmos, 'rev-parse', 'refs/remotes/origin/master');
    const fixture = JSON.parse(after[FIXTURE]), provenance = fixture.stagingBuild.provenance;
    assert.ok(provenance.startsWith(`Merged Atmos source ${repo.B}, tree ${tree}, committed 2026-11-21T02:52:09Z; Merge pull request #2 from weatherx-hq/b. Supersedes ${repo.A}. Between pins, 1 commits and 2 files changed, 1 of them inside the UI closure. Atmos #2 adds a map module. It is an ancestor of Atmos refs/remotes/origin/master (${master});`), provenance);
    const expectedFixture = JSON.parse(swapped(FIXTURE));expectedFixture.stagingBuild.provenance = provenance;
    assert.deepEqual(fixture, expectedFixture);
    const expectedDoc = before[DOC].replace(`reviewed merged \`${repo.A}\``, `reviewed merged \`${repo.B}\``)
      .replace(/^Pin \([^)\n]*\): (Merged Atmos source [^\n]*)$/m, (_, old) => `Pin (fresh staging qualification pending): ${provenance}\n\nHistorical pin (qualified in run 1): ${old}`);
    assert.equal(after[DOC], expectedDoc, 'the old Pin line moves verbatim below the new one');
    assert.match(run.stdout, /^Pin the combined UI source to reviewed Atmos /);
    assert.match(run.stdout, new RegExp(`ancestor of Atmos refs/remotes/origin/master \\(${master}\\)`));
    const inventory = spawnSync(process.execPath, ['tools/workflow-inventory.mjs', '--check'], {cwd: root, encoding: 'utf8'});
    assert.equal(inventory.status, 0, inventory.stderr);
  });

for (const [name, target, master, message] of [
  ['a changed controller closure', () => repo.C, () => repo.C, /controller closure changed[\s\S]*a human must review/],
  ['a reviewed digest missing from its map (present only in a comment and the wrong map)', () => repo.guards.moved, () => repo.guards.moved,
    [/PRODUCTION_ONBOARDING_SOURCE_SHA256: onboarding\/Icon\.tsx 5eeaba1d\w+ missing in Atmos/, /STAGING_ACCOUNT_SOURCE_SHA256: onboarding\/Icon\.tsx \w+ declared in Atmos but not/]],
  ['an extra digest in an Atmos map', () => repo.guards.extra, () => repo.guards.extra, /PRODUCTION_ONBOARDING_SOURCE_SHA256: onboarding\/New\.ts e{64} declared in Atmos but not/],
  ['intro-only drift', () => repo.guards.intro, () => repo.guards.intro, /PRODUCTION_INTRO_SOURCE_SHA256 is d{64} in Atmos, 727d639d\w+ in tools/],
  ['a commit that is not an ancestor of origin/master', () => repo.E, () => repo.C, /is not an ancestor of refs\/remotes\/origin\/master/],
]) test(`--set refuses ${name} and changes nothing`, () => {
  const root = pinnedCopy();repo.master(master());
  const before = snapshot(root);
  const run = setPin(root, repo.atmos, target());
  assert.notEqual(run.status, 0);
  for (const each of [message].flat()) assert.match(run.stderr, each);
  if (target() === repo.C) assert.match(run.stderr, new RegExp(repo.inventory[0].replaceAll('.', '\\.')));
  assert.deepEqual(snapshot(root), before);
});

test('the intro check reads the PRODUCTION_INTRO_SOURCE_SHA256 declaration, not any occurrence of the digest', () => {
  assert.deepEqual(compareDigests(guardSource()), []);
  // ProductionAccountIntro.tsx in the onboarding map carries the same digest; that alone must not satisfy the intro.
  assert.equal(PUBLIC_COMBINED_ONBOARDING_SOURCES['onboarding/ProductionAccountIntro.tsx'], PUBLIC_COMBINED_INTRO_SOURCE_SHA256);
  assert.match(compareDigests(guardSource().replace(/^export const PRODUCTION_INTRO_SOURCE_SHA256 = .*\n/m, '')).join('\n'), /exactly once, found 0/);
  assert.match(compareDigests(guardSource({inAccount: ["  'client.ts' + 'x': 'y',"]})).join('\n'), /unrecognised line/);
});

test('--master-ref is gone: master is always refs/remotes/origin/master, even with a local branch named origin/master', () => {
  const root = pinnedCopy();repo.master(repo.C);
  assert.equal(git(repo.atmos, 'rev-parse', 'refs/heads/origin/master'), repo.E);
  assert.match(setPin(root, repo.atmos, repo.E, ['--master-ref', repo.E]).stderr, /unknown or incomplete argument: --master-ref/);
  assert.match(setPin(root, repo.atmos, repo.E).stderr, new RegExp(`not an ancestor of refs/remotes/origin/master \\(${repo.C}\\)`));
});

test('--set refuses an empty controller inventory or sparse path list', () => {
  for (const edit of [fixture => { fixture.controllers.find(row => row.pin === repo.A).files = []; },
    fixture => { fixture.stagingBuild.paths = []; }]) {
    const root = pinnedCopy();repo.master(repo.C);
    const fixture = JSON.parse(readFileSync(join(root, FIXTURE), 'utf8'));edit(fixture);
    writeFileSync(join(root, FIXTURE), `${JSON.stringify(fixture, null, 2)}\n`);commitAll(root, 'empty');
    const before = snapshot(root), run = setPin(root, repo.atmos, repo.B);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /must both be non-empty/);
    assert.deepEqual(snapshot(root), before);
  }
});

test('--summary, --note and --history must be one line without control characters', () => {
  const root = pinnedCopy();repo.master(repo.C);
  const before = snapshot(root);
  for (const [flag, value] of [['--summary', 'ok\nexport const UI_SOURCE = 1;'], ['--note', 'tab\there'], ['--history', 'x\r']]) {
    const run = setPin(root, repo.atmos, repo.B, [flag, value]);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, new RegExp(`${flag} must be one line`));
  }
  assert.deepEqual(snapshot(root), before);
});

test('--set refuses a dirty working tree, and fails before writing when npm ci fails', () => {
  const root = pinnedCopy();repo.master(repo.C);
  writeFileSync(join(root, 'README.md'), 'local edit\n');
  assert.match(setPin(root, repo.atmos, repo.B).stderr, /uncommitted changes:\n {2}README\.md/);
  git(root, 'checkout', '--', 'README.md');
  const bin = scratch('ui-source-pin-bin-');
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho "npm unavailable" >&2\nexit 1\n');chmodSync(join(bin, 'npm'), 0o755);
  const before = snapshot(root);
  const run = setPin(root, repo.atmos, repo.B, ['--npm-ci'], {...process.env, PATH: `${bin}:${process.env.PATH}`});
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /npm ci --ignore-scripts --prefix tools\/inventory failed[\s\S]*npm unavailable/);
  assert.deepEqual(snapshot(root), before);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

test('a failure after the first write restores every pin file', () => {
  const root = pinnedCopy();repo.master(repo.C);
  writeFileSync(join(root, 'ops/workflows.json'), '{ not json');commitAll(root, 'break the inventory');
  const before = snapshot(root), run = setPin(root, repo.atmos, repo.B);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /workflow-inventory\.mjs --write failed[\s\S]*every pin file was restored/);
  assert.deepEqual(snapshot(root), before);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

// ---- Reviewed re-pin: --reviewed <record> moves a changed closure only when the record matches Atmos Git exactly.
const sha256 = text => createHash('sha256').update(text).digest('hex');
const CLIENT = 'app/src/platform/client.ts';
const PAGES_CLIENT = 'ops/release/pages-client.mjs', JOURNEYS = 'app/e2e/public-release-journeys.mjs';
// A second synthetic Atmos whose A -> R move changes one inventory file, the release guard (client.ts digest) and
// adds one inventory file; S moves nothing inside the closure. The copy's own digests and harness hashes are set to
// the synthetic bytes, so every check runs against real Git blobs.
function reviewedAtmos() {
  const atmos = scratch('ui-source-pin-reviewed-', perFile);
  git(atmos, 'init', '-q', '-b', 'master');
  const {inventory, sparse} = closurePaths(ROOT, checkSites().pin);
  for (const path of new Set([...inventory, ...sparse])) put(atmos, path, `// ${path}\n`);
  const account = {...PUBLIC_COMBINED_ACCOUNT_SOURCES, 'client.ts': sha256('client v1\n')};
  put(atmos, CLIENT, 'client v1\n');
  put(atmos, RELEASE_GUARD, guardSource({account}));
  commitAll(atmos, 'Merge pull request #10 from weatherx-hq/a');
  const A = git(atmos, 'rev-parse', 'HEAD');
  const changed = inventory.find(path => path.endsWith('layer-switch-surface.mjs')) ?? inventory[0];
  put(atmos, changed, '// reviewed new bytes\n');
  put(atmos, 'ops/release/new-helper.mjs', '// joins the closure\n');
  put(atmos, CLIENT, 'client v2\n');
  put(atmos, RELEASE_GUARD, guardSource({account: {...account, 'client.ts': sha256('client v2\n')}}));
  commitAll(atmos, 'Merge pull request #11 from weatherx-hq/r');
  const R = git(atmos, 'rev-parse', 'HEAD');
  put(atmos, 'docs/notes.md', 'outside\n');
  commitAll(atmos, 'Merge pull request #12 from weatherx-hq/s');
  const S = git(atmos, 'rev-parse', 'HEAD');
  // Off A: one closure path gone (or no longer a regular file) per commit, each the parent of a merge master reaches.
  const gone = {};
  for (const path of [PAGES_CLIENT, JOURNEYS, 'app/e2e/layer-switch-tint.mjs', 'link']) {
    git(atmos, 'checkout', '-q', '--detach', A);
    const real = path === 'link' ? PAGES_CLIENT : path;
    rmSync(join(atmos, real));
    if (path === 'link') symlinkSync('elsewhere.mjs', join(atmos, real));
    commitAll(atmos, `without ${path}`);
    gone[path] = git(atmos, 'rev-parse', 'HEAD');
  }
  const M = git(atmos, 'commit-tree', `${S}^{tree}`, ...[S, ...Object.values(gone)].flatMap(sha => ['-p', sha]), '-m', 'merge');
  git(atmos, 'update-ref', 'refs/remotes/origin/master', M);
  return {atmos, A, R, S, changed, account, gone};
}
const rv = reviewedAtmos();
const blobAt = (commit, path) => { const run = spawnSync('git', ['-C', rv.atmos, 'rev-parse', '--verify', '--quiet', `${commit}:${path}`], {encoding: 'utf8'}); return run.status === 0 ? run.stdout.trim() : null; };
const REVIEW = 'ops/ui-source-reviews/synthetic.json';
const note = 'reviewed line by line for the synthetic move';
function goodRecord(from = rv.A, to = rv.R) {
  const files = {};
  for (const path of [rv.changed, 'ops/release/new-helper.mjs', RELEASE_GUARD]) files[path] = {from: blobAt(from, path), to: blobAt(to, path), review: note};
  return {schemaVersion: 1, profile: 'production-account-ru-kk-wind100-onboarding-v2', from, to, files,
    inventory: {add: ['ops/release/new-helper.mjs'], remove: []},
    digests: {STAGING_ACCOUNT_SOURCE_SHA256: {'client.ts': {path: CLIENT, from: sha256('client v1\n'), to: sha256('client v2\n'),
      fromBlob: blobAt(from, CLIENT), toBlob: blobAt(to, CLIENT), review: note}}}, mustResolve: [], resolved: []};
}
// A copy pinned to synthetic A, with the copy's digests and recorded harness hashes equal to A's bytes.
function reviewedCopy(record) {
  const root = copyRepo(); pinCopyTo(root, rv.A);
  const combined = join(root, 'tools/ui-public-combined.mjs');
  writeFileSync(combined, readFileSync(combined, 'utf8').replace(`'client.ts': '${PUBLIC_COMBINED_ACCOUNT_SOURCES['client.ts']}'`, `'client.ts': '${rv.account['client.ts']}'`));
  const fixture = JSON.parse(readFileSync(join(root, FIXTURE), 'utf8')), row = fixture.controllers.find(item => item.pin === rv.A);
  const layer = join(root, 'tools/ui-release-layer-guard.mjs');
  let layerText = readFileSync(layer, 'utf8');
  for (const path of Object.keys(row.releaseLayerFiles)) {
    layerText = layerText.replace(`'${path}':'${row.releaseLayerFiles[path]}'`, `'${path}':'${sha256(`// ${path}\n`)}'`);
    row.releaseLayerFiles[path] = sha256(`// ${path}\n`);
  }
  row.publicJourneyHarnessSha256 = sha256('// app/e2e/public-release-journeys.mjs\n');
  writeFileSync(layer, layerText);
  writeFileSync(join(root, FIXTURE), `${JSON.stringify(fixture, null, 2)}\n`);
  if (record) put(root, REVIEW, `${JSON.stringify(record, null, 2)}\n`);
  commitAll(root, 'synthetic digests, harness hashes and review');
  return root;
}
const REVIEWED_FILES = [...SITE_FILES, 'tools/ui-release-layer-guard.mjs'].sort();
const reviewedSnapshot = root => Object.fromEntries(REVIEWED_FILES.map(path => [path, readFileSync(join(root, path), 'utf8')]));

test('--set --reviewed moves a changed closure when the record matches Atmos Git, and writes digests, inventory and harness hashes',
  {skip: !HAS_INVENTORY && 'needs npm ci --ignore-scripts --prefix tools/inventory'}, () => {
    const record = {...goodRecord(), mustResolve: ['the synthetic question is settled first'], resolved: ['another question, settled by a reviewer']};
    const root = reviewedCopy(record);
    const before = reviewedSnapshot(root);
    const run = setPin(root, rv.atmos, rv.R, ['--reviewed', REVIEW, '--history', 'qualified in run 1']);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(checkSites(root).problems, []);
    assert.equal(checkSites(root).pin, rv.R);
    const fixture = JSON.parse(readFileSync(join(root, FIXTURE), 'utf8')), row = fixture.controllers.find(item => item.pin === rv.R);
    assert.ok(row.files.includes('ops/release/new-helper.mjs'));
    assert.deepEqual(row.files, [...row.files].sort());
    const surface = Object.keys(row.releaseLayerFiles).find(path => path === rv.changed);
    if (surface) assert.equal(row.releaseLayerFiles[surface], sha256('// reviewed new bytes\n'));
    const layer = readFileSync(join(root, 'tools/ui-release-layer-guard.mjs'), 'utf8');
    for (const [path, value] of Object.entries(row.releaseLayerFiles)) assert.ok(layer.includes(` '${path}':'${value}',`), path);
    const combined = readFileSync(join(root, 'tools/ui-public-combined.mjs'), 'utf8');
    assert.ok(combined.includes(`  'client.ts': '${sha256('client v2\n')}',`));
    assert.ok(!combined.includes(sha256('client v1\n')));
    // Every other digest line is untouched.
    assert.deepEqual(changedLines(before['tools/ui-public-combined.mjs'].replaceAll(rv.A, rv.R), combined).length, 2, 'the summary comment and the client.ts line');
    assert.match(fixture.stagingBuild.provenance, /Reviewed, not mechanical: 3 controller closure files changed, joined or left the closure/);
    assert.match(fixture.stagingBuild.provenance, new RegExp(`${REVIEW.replaceAll('.', '\\.')} reviews each one`));
    assert.match(run.stdout, /This is a reviewed re-pin/);
    assert.equal(readFileSync(join(root, REVIEW), 'utf8'), `${JSON.stringify(record, null, 2)}\n`, 'the record itself is never rewritten');
    assert.match(run.stdout, /Must be resolved before any staging run:\n- the synthetic question is settled first\n\nAlready resolved:\n- another question, settled by a reviewer\n/);
  });

for (const [name, edit, message] of [
  ['a changed closure file missing from the record', record => { delete record.files[rv.changed]; }, /files\..*is missing: it changed in the closure/],
  ['a wrong new blob id', record => { record.files[rv.changed].to = 'f'.repeat(40); }, /records [a-f0-9]{40} -> f{40}, Atmos Git has/],
  ['a wrong old blob id', record => { record.files[RELEASE_GUARD].from = 'e'.repeat(40); }, /records e{40} -> /],
  ['an unchanged file in the record', record => { record.files['ops/release/release-fuse.mjs'] = {from: null, to: 'a'.repeat(40), review: note}; }, /files\.ops\/release\/release-fuse\.mjs is not a changed, added or removed closure file/],
  ['an inventory addition without its file entry', record => { delete record.files['ops/release/new-helper.mjs']; }, /new-helper\.mjs is missing: it joins the closure/],
  ['a record for other commits', record => { record.from = rv.R; }, /the review covers/],
  ['a wrong new digest', record => { record.digests.STAGING_ACCOUNT_SOURCE_SHA256['client.ts'].to = 'c'.repeat(64); }, /client\.ts records .* the move is/],
  ['a wrong digest blob', record => { record.digests.STAGING_ACCOUNT_SOURCE_SHA256['client.ts'].toBlob = 'd'.repeat(40); }, /client\.ts records blobs/],
  ['a missing digest entry', record => { record.digests = {}; }, /digests\.STAGING_ACCOUNT_SOURCE_SHA256\.client\.ts is missing/],
  ['an unchanged digest in the record', record => { record.digests.PRODUCTION_ONBOARDING_SOURCE_SHA256 = {[ICON]: {path: `app/src/${ICON}`, from: 'a'.repeat(64), to: 'b'.repeat(64), fromBlob: 'a'.repeat(40), toBlob: 'b'.repeat(40), review: note}}; }, /Icon\.tsx did not change between the pins/],
  ['a review too short to be a review', record => { record.files[rv.changed].review = 'ok'; }, /must be one line of review text/],
  ['a record without its must-resolve list', record => { delete record.mustResolve; }, /missing mustResolve/],
  ['a must-resolve entry that says nothing', record => { record.mustResolve = ['todo']; }, /mustResolve\[0\] must be one line of review text/],
  ['an unknown field', record => { record.approvedBy = 'someone'; }, /unexpected approvedBy/],
]) test(`--set --reviewed refuses ${name} and changes nothing`, () => {
  const record = goodRecord(); edit(record);
  const root = reviewedCopy(record), before = reviewedSnapshot(root);
  const run = setPin(root, rv.atmos, rv.R, ['--reviewed', REVIEW]);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, message);
  assert.deepEqual(reviewedSnapshot(root), before);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

test('--reviewed never moves a mechanical or unreviewed change, and the record must be committed in its own folder', () => {
  // Closure unchanged A -> S except through R: S still carries R's changes, so a record for A -> R cannot move to S.
  const root = reviewedCopy(goodRecord());
  assert.match(setPin(root, rv.atmos, rv.S, ['--reviewed', REVIEW]).stderr, /the review covers [a-f0-9]{40} -> [a-f0-9]{40}, not/);
  // Without --reviewed the mechanical rule is unchanged: the changed closure is refused and listed.
  assert.match(setPin(root, rv.atmos, rv.R).stderr, /controller closure changed[\s\S]*a human must review/);
  assert.match(setPin(root, rv.atmos, rv.R, ['--reviewed', 'tools/review.json']).stderr, /--reviewed must name a file ops\/ui-source-reviews\//);
  const loose = reviewedCopy(null);
  writeFileSync(join(loose, '.git/info/exclude'), 'node_modules/\nops/ui-source-reviews/\n');
  put(loose, REVIEW, `${JSON.stringify(goodRecord(), null, 2)}\n`);
  assert.match(setPin(loose, rv.atmos, rv.R, ['--reviewed', REVIEW]).stderr, /is not committed/);
});

test('a reviewed record that covers no change is refused: a mechanical move stays mechanical', () => {
  // Pin the copy at R (its digests and harness at R's bytes), then a record R -> S with nothing in it.
  const root = reviewedCopy(goodRecord());
  assert.equal(setPin(root, rv.atmos, rv.R, ['--reviewed', REVIEW]).status, HAS_INVENTORY ? 0 : 1);
  if (!HAS_INVENTORY) return;
  commitAll(root, 'moved to R');
  const empty = {schemaVersion: 1, profile: 'production-account-ru-kk-wind100-onboarding-v2', from: rv.R, to: rv.S, files: {}, inventory: {add: [], remove: []}, digests: {}, mustResolve: [], resolved: []};
  put(root, 'ops/ui-source-reviews/empty.json', `${JSON.stringify(empty)}\n`); commitAll(root, 'empty review');
  assert.match(setPin(root, rv.atmos, rv.S, ['--reviewed', 'ops/ui-source-reviews/empty.json']).stderr, /covers no change: the move is mechanical/);
  assert.equal(setPin(root, rv.atmos, rv.S).status, 0, 'the same move passes the mechanical rule');
});

// A record that names the one closure file that went away, exactly as Atmos Git has it.
const goneRecord = (path, to) => ({schemaVersion: 1, profile: 'production-account-ru-kk-wind100-onboarding-v2', from: rv.A, to,
  files: {[path]: {from: blobAt(rv.A, path), to: blobAt(to, path), review: note}}, inventory: {add: [], remove: []}, digests: {}, mustResolve: [], resolved: []});
for (const [name, key, path, message] of [
  ['a deleted controller file', PAGES_CLIENT, PAGES_CLIENT, /controller inventory file ops\/release\/pages-client\.mjs is not a regular file at /],
  ['a controller file that became a symlink', 'link', PAGES_CLIENT, /controller inventory file ops\/release\/pages-client\.mjs is not a regular file at /],
  ['a deleted journey harness', JOURNEYS, JOURNEYS, /public journey harness app\/e2e\/public-release-journeys\.mjs does not exist at /],
  ['a deleted layer harness', 'app/e2e/layer-switch-tint.mjs', 'app/e2e/layer-switch-tint.mjs', /app\/e2e\/layer-switch-tint\.mjs does not exist at /],
]) test(`--set --reviewed refuses ${name}, however exactly the record states it`, () => {
  const to = rv.gone[key], root = reviewedCopy(goneRecord(path, to)), before = reviewedSnapshot(root);
  const run = setPin(root, rv.atmos, to, ['--reviewed', REVIEW]);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, message);
  assert.doesNotMatch(run.stderr, /the review covers|records .* Atmos Git has/, 'refused for the missing file, not for a bad record');
  assert.deepEqual(reviewedSnapshot(root), before);
});

test('--set --reviewed refuses to drop the journey harness from the inventory once its file is gone', () => {
  const to = rv.gone[JOURNEYS], record = goneRecord(JOURNEYS, to);
  record.inventory.remove = [JOURNEYS];
  const root = reviewedCopy(record), before = reviewedSnapshot(root);
  const run = setPin(root, rv.atmos, to, ['--reviewed', REVIEW]);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /public journey harness app\/e2e\/public-release-journeys\.mjs does not exist at /);
  assert.deepEqual(reviewedSnapshot(root), before);
});

// The pin moves forward only, on both routes: the new commit must descend from the pinned one.
const NOT_FORWARD = /does not descend from the pinned [a-f0-9]{40}: the pin moves forward only/;
test('--set refuses to move the pin backward or sideways on the mechanical route', () => {
  const root = copyRepo(); pinCopyTo(root, repo.B); repo.master(repo.C);
  const before = snapshot(root);
  const back = setPin(root, repo.atmos, repo.A);
  assert.notEqual(back.status, 0);
  assert.match(back.stderr, NOT_FORWARD);
  // E branched off A beside B: same closure, on master once merged, but not a descendant of B.
  repo.master(git(repo.atmos, 'commit-tree', `${repo.C}^{tree}`, '-p', repo.C, '-p', repo.E, '-m', 'merge e'));
  const side = setPin(root, repo.atmos, repo.E);
  repo.master(repo.C);
  assert.notEqual(side.status, 0);
  assert.match(side.stderr, NOT_FORWARD);
  assert.doesNotMatch(side.stderr, /not an ancestor of/);
  assert.deepEqual(snapshot(root), before);
});

test('--set --reviewed refuses to move the pin backward with a mirrored record',
  {skip: !HAS_INVENTORY && 'needs npm ci --ignore-scripts --prefix tools/inventory'}, () => {
    const forward = goodRecord(), root = reviewedCopy(forward);
    assert.equal(setPin(root, rv.atmos, rv.R, ['--reviewed', REVIEW]).status, 0);
    commitAll(root, 'moved to R');
    const flip = entry => ({...entry, from: entry.to, to: entry.from, ...(entry.fromBlob ? {fromBlob: entry.toBlob, toBlob: entry.fromBlob} : {})});
    const each = map => Object.fromEntries(Object.entries(map).map(([name, entry]) => [name, flip(entry)]));
    const mirrored = {...forward, from: rv.R, to: rv.A, files: each(forward.files), inventory: {add: [], remove: forward.inventory.add},
      digests: Object.fromEntries(Object.entries(forward.digests).map(([map, entries]) => [map, each(entries)]))};
    put(root, 'ops/ui-source-reviews/back.json', `${JSON.stringify(mirrored, null, 2)}\n`); commitAll(root, 'mirrored record');
    const before = reviewedSnapshot(root), run = setPin(root, rv.atmos, rv.A, ['--reviewed', 'ops/ui-source-reviews/back.json']);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, NOT_FORWARD);
    assert.doesNotMatch(run.stderr, /Atmos Git has|the move is/, 'the mirrored record itself is exact');
    assert.deepEqual(reviewedSnapshot(root), before);
  });

test('--set refuses malformed input before reading Atmos', () => {
  const root = pinnedCopy();
  assert.match(setPin(root, repo.atmos, 'not-a-sha').stderr, /full lowercase 40-character/);
  assert.match(setPin(root, repo.atmos, repo.A).stderr, /already pinned/);
  assert.match(setPin(root, join(repo.atmos, 'missing'), repo.B).stderr, /--atmos needs/);
});
