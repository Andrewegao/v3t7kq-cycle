// Which atmos commit and which Python packages each job of .github/workflows/fusion-learned.yml runs. serve and members
// decide what the staging and the live site show, so they run one declared atmos commit; the running comparison has its
// own; only the tasks that are started by hand alone follow atmos_ref, which offers master and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseWorkflow} from '../tools/workflow-inventory.mjs';
import {readDeclaration} from '../tools/atmos-source-pin.mjs';
import {canIssue, START} from '../tools/fusion-learned-early-start.mjs';

const PATH = '.github/workflows/fusion-learned.yml';
const source = readFileSync(new URL(`../${PATH}`, import.meta.url), 'utf8');
const parse = text => parseWorkflow(text, 'fusion-learned.yml').data;
const COMMIT = /^[a-f0-9]{40}$/;
const SERVING = ['serve', 'members'], COMPARISON = ['report', 'train', 'run', 'truth'];
const BY_HAND = ['members-backfill', 'backfill', 'replay-block', 'replay-score'];
const BY_HAND_REFS = ['${{ inputs.atmos_ref }}', "${{ github.event_name == 'workflow_dispatch' && inputs.atmos_ref || 'master' }}"];

const atmos = job => (job.steps ?? []).filter(step => /^actions\/checkout@/.test(step.uses ?? '') && step.with?.repository === 'weatherx-hq/atmos');
const mainRef = job => atmos(job).find(step => !step.with.path)?.with.ref;
// What is wrong with the atmos sources of one version of the workflow, in words; nothing when it is as described above.
function problems(text, declaration = readDeclaration()) {
  const {jobs, on} = parse(text), said = [];
  const declared = sha => (declaration.otherAtmosCommits.commits[sha] ?? []).includes(PATH);
  for (const [name, job] of Object.entries(jobs)) {
    if (![...SERVING, ...COMPARISON, ...BY_HAND].includes(name)) said.push(`${name}: unknown job`);
    if (!mainRef(job)) said.push(`${name}: no atmos checkout`);
    for (const step of atmos(job)) {
      const ref = String(step.with.ref);
      if (BY_HAND.includes(name) ? !BY_HAND_REFS.includes(ref) : !COMMIT.test(ref)) said.push(`${name}: ${ref} is not allowed here`);
      else if (COMMIT.test(ref) && !declared(ref)) said.push(`${name}: ${ref} is not declared for ${PATH}`);
    }
  }
  for (const group of [SERVING, COMPARISON])
    if (new Set(group.map(name => mainRef(jobs[name]))).size !== 1) said.push(`${group.join(', ')}: more than one commit`);
  const input = on.workflow_dispatch.inputs.atmos_ref;
  if (input.type !== 'choice' || input.default !== 'master' || JSON.stringify(input.options) !== '["master"]') said.push('atmos_ref offers something other than master');
  return said;
}
// The workflow with the ref line of one job's atmos checkout replaced.
function withRef(name, ref) {
  const from = source.indexOf(`\n  ${name}:\n`), at = source.indexOf(`          ref: ${mainRef(parse(source).jobs[name])}\n`, from);
  assert.ok(from > 0 && at > from, name);
  return source.slice(0, at) + `          ref: ${ref}\n` + source.slice(source.indexOf('\n', at) + 1);
}

test('serve and members run one declared atmos commit, the comparison its own, and only hand tasks follow atmos_ref', () => {
  assert.deepEqual(problems(source), []);
  const {jobs} = parse(source);
  assert.ok(source.includes(`check out one reviewed atmos commit, ${mainRef(jobs.serve).slice(0, 12)},`), 'the comment above serve names the commit');
  for (const name of BY_HAND) assert.doesNotMatch(jobs[name].if, /schedule/, `${name} starts by hand only`);
});

test('a branch, the input, an undeclared commit or two different commits in the serving jobs is refused', () => {
  for (const name of SERVING) {
    for (const ref of ['master', BY_HAND_REFS[0], BY_HAND_REFS[1]])
      assert.ok(problems(withRef(name, ref)).includes(`${name}: ${ref} is not allowed here`), `${name} ${ref}`);
    assert.ok(problems(withRef(name, 'a'.repeat(40))).includes(`${name}: ${'a'.repeat(40)} is not declared for ${PATH}`), name);
    assert.ok(problems(withRef(name, mainRef(parse(source).jobs.run))).includes('serve, members: more than one commit'), name);
  }
  const undeclared = structuredClone(readDeclaration());
  delete undeclared.otherAtmosCommits.commits[mainRef(parse(source).jobs.serve)];
  assert.equal(problems(source, undeclared).filter(line => /^(?:serve|members): .* is not declared/.test(line)).length, 2);
});

test('a hand start can choose master only, the early start sends that, and the run name says what is checked out', () => {
  const {on, 'run-name': title} = parse(source), {inputs} = on.workflow_dispatch;
  assert.deepEqual(problems(source.replace('options: [master]', 'options: [master, other]')), ['atmos_ref offers something other than master']);
  assert.ok(inputs.atmos_ref.options.includes(START.inputs.atmos_ref));
  const [, tasks] = /inputs\.task, \((.*?)\) && inputs\.atmos_ref \|\| 'fixed commits'\)/.exec(title);
  const named = tasks.split(' || ').map(test => /^inputs\.task == '([a-z-]+)'$/.exec(test)[1]);
  assert.deepEqual(named, ['backfill', 'replay', 'replay-score', 'members-backfill']);
  for (const task of named) assert.ok(inputs.task.options.includes(task), task);
  for (const [job, task] of [['backfill', 'backfill'], ['replay-block', 'replay'], ['replay-score', 'replay-score'], ['members-backfill', 'members-backfill']])
    assert.ok(parse(source).jobs[job].if.includes(`inputs.task == '${task}'`), job);
  assert.ok(canIssue({display_title: 'fusion learned: run (atmos fixed commits)'}), 'the early start still knows a hand start of run');
});

test('every learned job but the held train and run installs its packages from the lock, each checked by its hash', () => {
  const LOCKED = 'data/.venv/bin/pip install --require-hashes --only-binary=:all: -r data/requirements.lock';
  const HELD = 'data/.venv/bin/pip install --only-binary=eccodes,eccodeslib,eckitlib -r data/requirements.txt';
  const installs = {};
  for (const [name, job] of Object.entries(parse(source).jobs)) for (const step of job.steps)
    for (const line of (step.run ?? '').split('\n')) if (/\bpip3?\b.*\binstall\b|\buv\b.*\b(?:install|sync)\b/.test(line)) (installs[name] ??= []).push(line.trim());
  assert.deepEqual(installs, {train: [HELD], run: [HELD], serve: [LOCKED], members: [LOCKED], 'members-backfill': [LOCKED],
    backfill: [LOCKED], 'replay-block': [LOCKED], 'replay-score': [LOCKED]});
});
