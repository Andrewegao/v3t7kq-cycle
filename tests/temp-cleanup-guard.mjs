// Guard: no test may leave anything behind in the temp directory.
//
// Every other test file runs here in a child process of its own whose temp directory (TMPDIR, TMP, TEMP) is a
// private, empty folder made for that one file. When the child has ended the folder must be empty again. Because
// each file is judged by its own folder, whatever other programs write to the shared temp directory at the same
// time can neither hide a leftover nor cause a false alarm.
//
// Only leftovers fail this guard. Whether a file's own tests pass is reported by that file's ordinary run; a file
// that fails or cannot start here (a missing tool, a missing private input) must still leave nothing, and is listed
// at the end so a reader can see what was exercised only in part.
//
//   node --test tests/temp-cleanup-guard.mjs
//   TEMP_GUARD_ONLY=ui-source-pin,atmos-source-pin node --test tests/temp-cleanup-guard.mjs    part of the suite
//   TEMP_GUARD_JOBS=2 node --test tests/temp-cleanup-guard.mjs                                  fewer at a time
//
// It runs the suite a second time (minutes), so no CI step names it. The guard's own folders are always removed.
import {after, describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync} from 'node:fs';
import {availableParallelism, tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SELF = basename(fileURLToPath(import.meta.url));
const MINUTES = 15;
// Node's own module compile cache, switched on by some runners; it is one fixed folder that is reused, not a leftover.
const NOT_A_LEFTOVER = new Set(['node-compile-cache']);
const guardRoot = realpathSync(mkdtempSync(join(tmpdir(), 'temp-guard-')));
after(() => rmSync(guardRoot, {recursive: true, force: true, maxRetries: 5}));

const list = (folder, pattern) => readdirSync(join(ROOT, folder)).filter(name => pattern.test(name) && name !== SELF).sort()
  .map(name => `${folder}/${name}`);
const runs = [
  ...list('tests', /\.mjs$/).map(path => ({name: path, command: process.execPath, args: ['--test', path]})),
  ...list('tests', /\.py$/).map(path => ({name: path, command: 'python3', args: [path]})),
  ...list('scheduler', /^test-.*\.mjs$/).map(path => ({name: path, command: process.execPath, args: ['--test', path]})),
];
const vitest = join(ROOT, 'scheduler/node_modules/vitest/vitest.mjs');
if (existsSync(vitest)) runs.push({name: 'scheduler/test (vitest)', command: process.execPath, args: [vitest, 'run'], cwd: join(ROOT, 'scheduler')});
const only = (process.env.TEMP_GUARD_ONLY ?? '').split(',').map(part => part.trim()).filter(Boolean);
const selected = only.length ? runs.filter(run => only.some(part => run.name.includes(part))) : runs;
const jobs = Math.max(1, Number(process.env.TEMP_GUARD_JOBS) || Math.min(4, availableParallelism()));

let folders = 0;
// Runs one command with a private temp directory and returns what it left there.
function leftovers({command, args, cwd = ROOT}) {
  const temp = join(guardRoot, String(folders++));
  mkdirSync(temp);
  const env = {...process.env, TMPDIR: temp, TMP: temp, TEMP: temp, PYTHONDONTWRITEBYTECODE: '1'};
  // A nested test runner must report as a runner of its own, and nothing may be kept on request here.
  delete env.NODE_TEST_CONTEXT;
  delete env.KEEP_TEST_TEMP;
  return new Promise(done => {
    // Its own process group, so a file that does not end is stopped together with everything it started.
    const child = spawn(command, args, {cwd, env, stdio: 'ignore', detached: true});
    let ended = 'ended';
    const timer = setTimeout(() => { ended = `did not end within ${MINUTES} minutes`; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, MINUTES * 60_000);
    const finish = status => {
      clearTimeout(timer);
      const left = readdirSync(temp).filter(name => !NOT_A_LEFTOVER.has(name)).sort();
      rmSync(temp, {recursive: true, force: true, maxRetries: 5});
      done({left, status});
    };
    child.once('error', error => finish(`did not start: ${error.code ?? error.message}`));
    child.once('exit', (code, signal) => finish(ended !== 'ended' ? ended : signal ? `ended by ${signal}` : code === 0 ? 'passed' : `exit code ${code}`));
  });
}

const partial = [];
describe('no test leaves anything in the temp directory', {concurrency: jobs}, () => {
  it('this guard sees a folder that a child process leaves behind', async () => {
    const {left, status} = await leftovers({command: process.execPath,
      args: ['-e', "require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'left-behind-'))"]});
    assert.equal(status, 'passed');
    assert.equal(left.length, 1, 'the private temp directory is the one the child uses');
    assert.match(left[0], /^left-behind-/);
  });
  it('a selection names at least one test file', () => assert.ok(selected.length > 0, `TEMP_GUARD_ONLY=${only.join(',')} matches nothing`));
  for (const run of selected) it(run.name, async () => {
    const {left, status} = await leftovers(run);
    if (status !== 'passed') partial.push(`${run.name}: ${status}`);
    assert.deepEqual(left, [], `${run.name} (${status}) left ${left.length} entr${left.length === 1 ? 'y' : 'ies'} in its temp directory`);
  });
  after(() => { if (partial.length) console.log(`Checked for leftovers although the file itself did not pass here:\n  ${partial.join('\n  ')}`); });
});
