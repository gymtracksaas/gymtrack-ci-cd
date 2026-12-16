import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkLiveRevision, checkPassingJobs, checkRun, selectTargetPipelineId, statusBinding,
} from '../scripts/publish-gitlab-status.mjs';
import { gateJobs } from '../scripts/check-job-policy.mjs';

const sourceSha = 'a'.repeat(40);
const workflowSha = 'b'.repeat(40);
const binding = { sourceBranch: 'ci/test', sourceRef: 'refs/heads/ci/test', sourceSha,
  iid: '42', runId: '150', workflowSha, shards: '2', protectedBranch: false };
const browser = 'member-browser-validation';
const policy = Object.fromEntries(gateJobs.map(name => [name, true]));
const job = (name, conclusion = 'success') => ({
  name, conclusion, status: 'completed', run_id: 150, run_attempt: 1, head_sha: workflowSha,
});
const inventory = () => [...gateJobs.filter(name => name !== browser), 'validation-gate',
  `${browser} (1/2)`, `${browser} (2/2)`].map(name => job(name));
const receipt = jobs => ({ jobs, total_count: jobs.length });

test('the protected job inventory rejects a failure, missing shard, or changed attempt', () => {
  assert.doesNotThrow(() => checkPassingJobs(receipt(inventory()), policy, binding));
  assert.throws(() => checkPassingJobs(receipt(inventory().slice(0, -1)), policy, binding), /Required browser shard/);
  const failed = inventory();
  failed.find(item => item.name === 'app-validation').conclusion = 'failure';
  assert.throws(() => checkPassingJobs(receipt(failed), policy, binding), /app-validation/);
  const rerun = inventory();
  rerun[0].run_attempt = 2;
  assert.throws(() => checkPassingJobs(receipt(rerun), policy, binding), /identity/);
});

test('only the trusted plan can authorize a skip', () => {
  const jobs = inventory();
  jobs.find(item => item.name === 'database-validation').conclusion = 'skipped';
  assert.throws(() => checkPassingJobs(receipt(jobs), policy, binding), /database-validation/);
  const selective = { ...policy, 'database-validation': false };
  assert.doesNotThrow(() => checkPassingJobs(receipt(jobs), selective, binding));
  assert.throws(() => checkPassingJobs(receipt(jobs), selective,
    { ...binding, protectedBranch: true }), /Unexpected skip/);
});

test('GitHub reports an unexpanded matrix name when the plan skips browsers', () => {
  const skipped = job('member-browser-validation (${{ matrix.shard }}/${{ inputs.browser_shards }})', 'skipped');
  const jobs = [...inventory().slice(0, -2), skipped];
  const selective = { ...policy, [browser]: false };
  assert.doesNotThrow(() => checkPassingJobs(receipt(jobs), selective, binding));
  assert.throws(() => checkPassingJobs(receipt(jobs), policy, binding), /Unexpected GitHub job/);
  assert.throws(() => checkPassingJobs(receipt([...jobs, job(browser, 'skipped')]), selective, binding), /duplicated/);
});

test('a stale GitLab SHA, draft, or mismatched workflow cannot publish', () => {
  const branch = { name: binding.sourceBranch, commit: { id: sourceSha } };
  const mr = { iid: 42, state: 'opened', draft: false, target_branch: 'develop',
    source_branch: binding.sourceBranch, source_project_id: 86933795, target_project_id: 86933795, sha: sourceSha };
  assert.doesNotThrow(() => checkLiveRevision(branch, mr, binding));
  assert.throws(() => checkLiveRevision(branch, { ...mr, draft: true }, binding), /not open and ready/);
  assert.throws(() => checkLiveRevision({ ...branch, commit: { id: workflowSha } }, mr, binding), /moved/);
  const run = { id: 150, repository: { full_name: 'EGA-BUILDS/gymtrack-ci-cd' }, event: 'workflow_dispatch',
    workflow_id: 435677871, head_branch: 'main', head_sha: workflowSha, run_attempt: 1,
    display_title: `Gymtrack · ${binding.sourceRef} · ${sourceSha} · full · browser ×2` };
  assert.doesNotThrow(() => checkRun(run, binding));
  assert.throws(() => checkRun({ ...run, head_sha: sourceSha }, binding), /does not match/);
});

test('the publisher and the plan share one branch-name rule', () => {
  const environment = {
    GITHUB_REPOSITORY: 'EGA-BUILDS/gymtrack-ci-cd', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '150', GITHUB_SHA: workflowSha, SOURCE_SHA: sourceSha, MERGE_REQUEST_IID: '42', BROWSER_SHARDS: '4',
  };
  assert.equal(statusBinding({ ...environment, SOURCE_REF: 'refs/heads/release/1.2.0' }).sourceBranch,
    'release/1.2.0');
  assert.equal(statusBinding({ ...environment, MERGE_REQUEST_IID: undefined, SOURCE_REF: 'refs/heads/develop' })
    .protectedBranch, true);
  assert.throws(() => statusBinding({ ...environment, SOURCE_REF: 'refs/heads/develop' }),
    /Invalid workflow or GitLab revision binding/);
  for (const ref of ['refs/heads/', 'refs/heads/../heads/develop', 'refs/heads/a..b', 'refs/heads/.hidden',
    'refs/heads/a b', 'refs/heads/a\\b']) {
    assert.throws(() => statusBinding({ ...environment, SOURCE_REF: ref }),
      /Invalid workflow or GitLab revision binding/, ref);
  }
});

test('selectTargetPipelineId attaches to active MR pipelines but ignores skipped [skip ci] pipelines', () => {
  const canonical = {
    id: 777, source: 'merge_request_event', sha: sourceSha, project_id: 86933795, status: 'running',
  };
  assert.equal(selectTargetPipelineId({ head_pipeline: canonical }, sourceSha), 777);
  assert.equal(selectTargetPipelineId({ head_pipeline: { ...canonical, status: 'skipped' } }, sourceSha), null);
  assert.equal(selectTargetPipelineId({ head_pipeline: { ...canonical, source: 'push' } }, sourceSha), null);
  assert.equal(selectTargetPipelineId({ head_pipeline: { ...canonical, sha: workflowSha } }, sourceSha), null);
  assert.equal(selectTargetPipelineId({ head_pipeline: { ...canonical, project_id: 1 } }, sourceSha), null);
  assert.equal(selectTargetPipelineId(null, sourceSha), null);
});
