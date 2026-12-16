import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { checkJobPolicy, checkPolicyShape } from './check-job-policy.mjs';
import { sourceBranchPattern } from './validation-plan.mjs';

const repository = 'EGA-BUILDS/gymtrack-ci-cd';
const workflowId = 435677871;
const project = 86933795;
const shaPattern = /^[a-f0-9]{40}$/;
const positiveInteger = /^[1-9][0-9]*$/;

export function statusBinding(env) {
  const { SOURCE_SHA: sourceSha, SOURCE_REF: sourceRef, MERGE_REQUEST_IID: iid,
    GITHUB_RUN_ID: runId, GITHUB_SHA: workflowSha, GITHUB_RUN_ATTEMPT: attempt,
    BROWSER_SHARDS: shards, GITHUB_REPOSITORY: repo, GITHUB_REF: workflowRef } = env;
  const sourceBranch = sourceRef?.slice('refs/heads/'.length);
  const protectedBranch = sourceBranch === 'develop' || sourceBranch === 'main';
  if (repo !== repository || workflowRef !== 'refs/heads/main' || attempt !== '1' ||
      !positiveInteger.test(runId) || !shaPattern.test(workflowSha) || !shaPattern.test(sourceSha) ||
      !sourceRef?.startsWith('refs/heads/') || !sourceBranchPattern.test(sourceBranch) ||
      !['2', '4'].includes(shards) || (protectedBranch ? Boolean(iid) : !positiveInteger.test(iid))) {
    throw new Error('Invalid workflow or GitLab revision binding');
  }
  return { sourceSha, sourceRef, sourceBranch, iid, runId, workflowSha, shards, protectedBranch };
}

export function checkRun(run, binding) {
  const { sourceRef, sourceSha, runId, workflowSha, shards } = binding;
  if (String(run.id) !== runId || run.repository?.full_name !== repository ||
      run.event !== 'workflow_dispatch' || run.workflow_id !== workflowId ||
      run.head_branch !== 'main' || run.head_sha !== workflowSha || run.run_attempt !== 1 ||
      run.display_title !== `Gymtrack · ${sourceRef} · ${sourceSha} · full · browser ×${shards}`) {
    throw new Error('GitHub run does not match this candidate and workflow');
  }
}

export function checkLiveRevision(branch, mr, binding) {
  const { sourceBranch, sourceSha, iid, protectedBranch } = binding;
  if (branch.name !== sourceBranch || branch.commit?.id !== sourceSha) {
    throw new Error('GitLab source branch moved');
  }
  if (!protectedBranch && (String(mr?.iid) !== iid || mr.state !== 'opened' ||
      mr.draft !== false || mr.target_branch !== 'develop' || mr.source_branch !== sourceBranch ||
      mr.source_project_id !== project || mr.target_project_id !== project || mr.sha !== sourceSha)) {
    throw new Error('GitLab merge request is not open and ready at the exact candidate SHA');
  }
}

export function checkPassingJobs(receipt, policy, binding) {
  checkPolicyShape(policy);
  if (policy['delivery-validation'] !== true ||
      (binding.protectedBranch && Object.values(policy).includes(false))) {
    throw new Error('Unexpected skip in the validation plan');
  }
  if (!Array.isArray(receipt.jobs) || receipt.total_count !== receipt.jobs.length || receipt.jobs.length >= 100) {
    throw new Error('GitHub job inventory is incomplete');
  }
  const { runId, workflowSha, shards } = binding;
  const browsers = 'member-browser-validation';
  const skippedBrowser = 'member-browser-validation (${{ matrix.shard }}/${{ inputs.browser_shards }})';
  const observed = new Map();
  for (const job of receipt.jobs) {
    const name = policy[browsers] === false && job.name === skippedBrowser && job.conclusion === 'skipped'
      ? browsers : job.name;
    if (String(job.run_id) !== runId || job.head_sha !== workflowSha ||
        job.run_attempt !== 1 || observed.has(name)) {
      throw new Error('GitHub job identity is invalid or duplicated');
    }
    observed.set(name, job);
  }
  const expected = { ...policy, 'validation-gate': true };
  const conclusions = {};
  const allowed = new Set([...Object.keys(expected), 'publish-gitlab-status']);
  if (expected[browsers]) {
    allowed.delete(browsers);
    for (let shard = 1; shard <= Number(shards); shard += 1) {
      allowed.add(`${browsers} (${shard}/${shards})`);
    }
  }
  if ([...observed.keys()].some(name => !allowed.has(name))) {
    throw new Error('Unexpected GitHub job in the validation inventory');
  }
  for (const name of Object.keys(expected)) {
    if (name !== browsers || !expected[name]) {
      const job = observed.get(name);
      if (job?.status !== 'completed') throw new Error(`GitHub job has not completed: ${name}`);
      conclusions[name] = job.conclusion;
      continue;
    }
    for (let shard = 1; shard <= Number(shards); shard += 1) {
      const job = observed.get(`${browsers} (${shard}/${shards})`);
      if (job?.status !== 'completed' || job.conclusion !== 'success') {
        throw new Error(`Required browser shard ${shard}/${shards} did not pass`);
      }
    }
    conclusions[name] = 'success';
  }
  checkJobPolicy(policy, conclusions);
  if (conclusions['validation-gate'] !== 'success') throw new Error('GitHub validation gate did not pass');
}

export async function api(url, headers, body) {
  const response = await fetch(url, {
    headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${url.origin}${url.pathname}: HTTP ${response.status}`);
  return response.json();
}

export function selectTargetPipelineId(mr, sourceSha) {
  const canonical = mr?.head_pipeline;
  return canonical?.source === 'merge_request_event' &&
    canonical.sha === sourceSha &&
    canonical.project_id === project &&
    canonical.status !== 'skipped'
    ? canonical.id
    : null;
}

export async function publishCommitStatus({ gitlab, binding, state, mr }) {
  const { sourceBranch, sourceSha, runId } = binding;
  const pipelineId = selectTargetPipelineId(mr, sourceSha);
  const posted = await gitlab(`statuses/${sourceSha}`, {
    state,
    name: 'Blacksmith / Gymtrack validation',
    target_url: `https://github.com/${repository}/actions/runs/${runId}`,
    description: state === 'success' ? 'Verified full validation' : 'Required validation failed',
    ...(pipelineId ? { pipeline_id: pipelineId } : { ref: sourceBranch }),
  });
  if (posted.sha !== sourceSha || posted.status !== state) throw new Error('Unexpected GitLab status');
  return posted;
}

async function publish(env) {
  const binding = statusBinding(env);
  if (!env.GH_TOKEN || !env.GITLAB_STATUS_TOKEN) throw new Error('Missing isolated publisher credentials');
  const { sourceBranch, sourceSha, runId, iid } = binding;
  const github = path => api(new URL(`https://api.github.com/repos/${repository}/actions/runs/${runId}${path}`),
    { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' });
  const gitlab = (path, body) => api(new URL(`https://gitlab.com/api/v4/projects/${project}/${path}`),
    { 'PRIVATE-TOKEN': env.GITLAB_STATUS_TOKEN }, body);
  checkRun(await github(''), binding);
  let state = 'failed';
  if (env.GATE_RESULT === 'success') {
    const policy = { plan: true, ...JSON.parse(env.PLAN) };
    for (let attempt = 0; ; attempt += 1) {
      try {
        checkPassingJobs(await github('/attempts/1/jobs?per_page=100'), policy, binding);
        break;
      } catch (error) {
        if (attempt === 5) throw error;
        await delay(3000);
      }
    }
    state = 'success';
  } else if (!['failure', 'skipped'].includes(env.GATE_RESULT)) {
    throw new Error('Validation gate did not finish');
  }
  const [branch, mr] = await Promise.all([
    gitlab(`repository/branches/${encodeURIComponent(sourceBranch)}`),
    iid ? gitlab(`merge_requests/${iid}`) : null,
  ]);
  checkLiveRevision(branch, mr, binding);
  await publishCommitStatus({ gitlab, binding, state, mr });
  console.log(`Published ${state} for GitLab revision ${sourceSha}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await publish(process.env);
}
