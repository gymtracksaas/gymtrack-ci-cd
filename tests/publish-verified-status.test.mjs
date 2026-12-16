import assert from 'node:assert/strict';
import test from 'node:test';
import { gateJobs } from '../scripts/check-job-policy.mjs';
import {
  parseValidationRunTitle,
  publishVerifiedStatus,
  verifyArtifactInventory,
  verifyMainAncestor,
  verifyPlanArtifact,
} from '../scripts/publish-verified-status.mjs';

const sourceSha = 'a'.repeat(40);
const runWorkflowSha = 'b'.repeat(40);
const currentMainSha = 'c'.repeat(40);
const browser = 'member-browser-validation';
const policy = Object.fromEntries(gateJobs.map(name => [name, true]));

const job = (name, conclusion = 'success', overrides = {}) => ({
  name, conclusion, status: 'completed', run_id: 49901032448, run_attempt: 1, head_sha: runWorkflowSha, ...overrides,
});

const fullJobs = () => [
  ...gateJobs.filter(name => name !== browser).map(name => job(name)),
  job(`${browser} (1/4)`),
  job(`${browser} (2/4)`),
  job(`${browser} (3/4)`),
  job(`${browser} (4/4)`),
  job('validation-gate'),
  job('publish-gitlab-status', 'skipped'),
];

const validRun = (overrides = {}) => ({
  id: 49901032448,
  repository: { full_name: 'EGA-BUILDS/gymtrack-ci-cd' },
  event: 'workflow_dispatch',
  workflow_id: 435677871,
  head_branch: 'main',
  head_sha: runWorkflowSha,
  run_attempt: 1,
  status: 'completed',
  conclusion: 'success',
  display_title: `Gymtrack · refs/heads/perf/149-test · ${sourceSha} · full · browser ×4`,
  ...overrides,
});

const validPlanDoc = (overrides = {}) => ({
  source_ref: 'refs/heads/perf/149-test',
  source_sha: sourceSha,
  validation_profile: 'full',
  browser_shards: '4',
  policy,
  ...overrides,
});

const validArtifacts = (overrides = {}) => ({
  total_count: 1,
  artifacts: [{ name: 'plan-policy-1', expired: false, workflow_run: { id: 49901032448 }, ...overrides }],
});

const validMr = (overrides = {}) => ({
  iid: 319,
  state: 'opened',
  draft: false,
  target_branch: 'develop',
  source_branch: 'perf/149-test',
  source_project_id: 86933795,
  target_project_id: 86933795,
  sha: sourceSha,
  head_pipeline: {
    id: 3209629714,
    source: 'merge_request_event',
    sha: sourceSha,
    project_id: 86933795,
    status: 'skipped',
  },
  ...overrides,
});

const baseEnv = (overrides = {}) => ({
  GITHUB_REPOSITORY: 'EGA-BUILDS/gymtrack-ci-cd',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: currentMainSha,
  GITHUB_RUN_ATTEMPT: '1',
  TARGET_RUN_ID: '49901032448',
  MERGE_REQUEST_IID: '319',
  PLAN_POLICY_FILE: '/tmp/plan-policy/plan-policy.json',
  ...overrides,
});

test('parseValidationRunTitle accepts full validation titles and rejects non-full or malformed titles', () => {
  assert.deepEqual(
    parseValidationRunTitle(`Gymtrack · refs/heads/feat/1-demo · ${sourceSha} · full · browser ×4`),
    { sourceRef: 'refs/heads/feat/1-demo', sourceSha, shards: '4' },
  );
  assert.deepEqual(
    parseValidationRunTitle(`Gymtrack · refs/heads/feat/1-demo · ${sourceSha} · full · browser ×2`),
    { sourceRef: 'refs/heads/feat/1-demo', sourceSha, shards: '2' },
  );
  for (const bad of [
    null,
    `Gymtrack · refs/heads/develop · ${sourceSha} · shared · browser ×4`,
    `Gymtrack · refs/heads/feat/1-demo · ${sourceSha} · full · browser ×3`,
    `Gymtrack · refs/tags/v1 · ${sourceSha} · full · browser ×4`,
    'Gymtrack · refs/heads/feat/1-demo',
  ]) {
    assert.throws(() => parseValidationRunTitle(bad), /title does not match/, String(bad));
  }
});

test('verifyMainAncestor and verifyArtifactInventory fail closed on untrusted provenance', () => {
  assert.doesNotThrow(() => verifyMainAncestor({ status: 'identical' }));
  assert.doesNotThrow(() => verifyMainAncestor({ status: 'ahead' }));
  for (const bad of [null, { status: 'behind' }, { status: 'diverged' }]) {
    assert.throws(() => verifyMainAncestor(bad), /not on refs\/heads\/main/);
  }
  assert.doesNotThrow(() => verifyArtifactInventory(validArtifacts(), '49901032448'));
  assert.throws(() => verifyArtifactInventory({ total_count: 0, artifacts: [] }, '49901032448'), /exactly one/);
  assert.throws(() => verifyArtifactInventory(validArtifacts({ expired: true }), '49901032448'), /exactly one/);
  assert.throws(() => verifyArtifactInventory(validArtifacts({ workflow_run: { id: 999 } }), '49901032448'), /exactly one/);
  assert.throws(() => verifyArtifactInventory({ total_count: 2, artifacts: [validArtifacts().artifacts[0]] }, '49901032448'), /incomplete/);
});

test('verifyPlanArtifact rejects mismatched revision, profile, shards, or policy shape', () => {
  const binding = { sourceRef: 'refs/heads/perf/149-test', sourceSha, shards: '4' };
  assert.deepEqual(verifyPlanArtifact(validPlanDoc(), binding), policy);
  assert.throws(() => verifyPlanArtifact(validPlanDoc({ source_sha: runWorkflowSha }), binding), /does not match/);
  assert.throws(() => verifyPlanArtifact(validPlanDoc({ validation_profile: 'shared' }), binding), /does not match/);
  assert.throws(() => verifyPlanArtifact(validPlanDoc({ browser_shards: '2' }), binding), /does not match/);
  assert.throws(() => verifyPlanArtifact(validPlanDoc({ policy: { plan: true } }), binding), /Incomplete validation job policy/);
});

test('publishVerifiedStatus verifies an existing --no-report run and publishes GitLab status without reusing a skipped pipeline', async () => {
  const gitlabPosts = [];
  const githubPaths = [];
  const posted = await publishVerifiedStatus(baseEnv(), {
    readPlan: () => validPlanDoc(),
    githubApi: async (path) => {
      githubPaths.push(path);
      if (path === '/actions/runs/49901032448') return validRun();
      if (path === `/compare/${runWorkflowSha}...${currentMainSha}`) return { status: 'ahead' };
      if (path === '/actions/runs/49901032448/artifacts?per_page=100') return validArtifacts();
      if (path === '/actions/runs/49901032448/attempts/1/jobs?per_page=100') {
        const jobs = fullJobs();
        return { total_count: jobs.length, jobs };
      }
      throw new Error(`Unexpected GitHub path: ${path}`);
    },
    gitlabApi: async (path, body) => {
      if (path === 'repository/branches/perf%2F149-test') return { name: 'perf/149-test', commit: { id: sourceSha } };
      if (path === 'merge_requests/319') return validMr();
      if (path === `statuses/${sourceSha}`) {
        gitlabPosts.push(body);
        return { sha: sourceSha, status: body.state };
      }
      throw new Error(`Unexpected GitLab path: ${path}`);
    },
  });
  assert.deepEqual(posted, { sha: sourceSha, status: 'success' });
  assert.deepEqual(gitlabPosts, [{
    state: 'success',
    name: 'Blacksmith / Gymtrack validation',
    target_url: 'https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/49901032448',
    description: 'Verified full validation',
    ref: 'perf/149-test',
  }]);
  assert.ok(githubPaths.includes(`/compare/${runWorkflowSha}...${currentMainSha}`));
});

test('publishVerifiedStatus refuses failed runs, draft MRs, stale SHAs, protected branches, and unmerged workflow SHAs', async () => {
  const invoke = ({ run = validRun(), mr = validMr(), compare = { status: 'identical' }, branchSha = sourceSha, jobs = fullJobs() } = {}) =>
    publishVerifiedStatus(baseEnv(), {
      readPlan: () => validPlanDoc(),
      githubApi: async (path) => {
        if (path === '/actions/runs/49901032448') return run;
        if (path.startsWith('/compare/')) return compare;
        if (path.endsWith('/artifacts?per_page=100')) return validArtifacts();
        if (path.endsWith('/jobs?per_page=100')) return { total_count: jobs.length, jobs };
        throw new Error(path);
      },
      gitlabApi: async (path) => {
        if (path.startsWith('repository/branches/')) return { name: 'perf/149-test', commit: { id: branchSha } };
        if (path === 'merge_requests/319') return mr;
        throw new Error(`Should not publish: ${path}`);
      },
    });

  await assert.rejects(invoke({ run: validRun({ conclusion: 'failure' }) }), /not completed successfully/);
  await assert.rejects(invoke({ run: validRun({ run_attempt: 2 }) }), /does not match/);
  await assert.rejects(invoke({ compare: { status: 'diverged' } }), /not on refs\/heads\/main/);
  await assert.rejects(invoke({ mr: validMr({ draft: true }) }), /not open and ready/);
  await assert.rejects(invoke({ branchSha: currentMainSha }), /moved/);
  await assert.rejects(
    invoke({ run: validRun({ display_title: `Gymtrack · refs/heads/develop · ${sourceSha} · full · browser ×4` }) }),
    /Invalid workflow or GitLab revision binding/,
  );
  const failedJobs = fullJobs();
  failedJobs.find(item => item.name === 'database-validation').conclusion = 'skipped';
  await assert.rejects(invoke({ jobs: failedJobs }), /database-validation/);
});
