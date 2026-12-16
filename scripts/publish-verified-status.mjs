import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkPolicyShape } from './check-job-policy.mjs';
import {
  api, checkLiveRevision, checkPassingJobs, checkRun, publishCommitStatus, statusBinding,
} from './publish-gitlab-status.mjs';

const repository = 'EGA-BUILDS/gymtrack-ci-cd';
const project = 86933795;
const shaPattern = /^[a-f0-9]{40}$/;
const positiveInteger = /^[1-9][0-9]*$/;
const titlePattern = /^Gymtrack · (refs\/heads\/[^\s·]+) · ([a-f0-9]{40}) · full · browser ×([24])$/;

export function parseValidationRunTitle(displayTitle) {
  if (typeof displayTitle !== 'string') {
    throw new Error('Validation run title does not match the full validation format');
  }
  const match = titlePattern.exec(displayTitle);
  if (!match) {
    throw new Error('Validation run title does not match the full validation format');
  }
  return { sourceRef: match[1], sourceSha: match[2], shards: match[3] };
}

export function verifyMainAncestor(compareResult) {
  if (!compareResult || !['identical', 'ahead'].includes(compareResult.status)) {
    throw new Error('Target validation run workflow SHA is not on refs/heads/main');
  }
}

export function verifyArtifactInventory(receipt, targetRunId) {
  if (!receipt || !Array.isArray(receipt.artifacts) ||
      receipt.total_count !== receipt.artifacts.length || receipt.artifacts.length >= 100) {
    throw new Error('GitHub artifact inventory is incomplete');
  }
  const matches = receipt.artifacts.filter(item =>
    item && item.name === 'plan-policy-1' && item.expired === false &&
    String(item.workflow_run?.id) === String(targetRunId));
  if (matches.length !== 1) {
    throw new Error('Expected exactly one live plan-policy-1 artifact on the target run');
  }
  return matches[0];
}

export function verifyPlanArtifact(planDoc, binding) {
  if (!planDoc || typeof planDoc !== 'object' || Array.isArray(planDoc)) {
    throw new Error('Trusted validation plan artifact is invalid');
  }
  if (planDoc.source_ref !== binding.sourceRef ||
      planDoc.source_sha !== binding.sourceSha ||
      planDoc.validation_profile !== 'full' ||
      planDoc.browser_shards !== binding.shards) {
    throw new Error('Trusted validation plan artifact does not match the target run');
  }
  checkPolicyShape(planDoc.policy);
  return planDoc.policy;
}

export async function publishVerifiedStatus(env, {
  githubApi,
  gitlabApi,
  readPlan = path => JSON.parse(readFileSync(path, 'utf8')),
} = {}) {
  const {
    GITHUB_REPOSITORY: repo,
    GITHUB_REF: workflowRef,
    GITHUB_SHA: currentMainSha,
    GITHUB_RUN_ATTEMPT: attempt,
    TARGET_RUN_ID: targetRunId,
    MERGE_REQUEST_IID: iid,
    PLAN_POLICY_FILE: planPolicyFile,
    GH_TOKEN: ghToken,
    GITLAB_STATUS_TOKEN: gitlabToken,
  } = env;
  if (repo !== repository || workflowRef !== 'refs/heads/main' || attempt !== '1' ||
      !shaPattern.test(currentMainSha) || !positiveInteger.test(targetRunId) ||
      !positiveInteger.test(iid) || !planPolicyFile) {
    throw new Error('Invalid publisher invocation or target inputs');
  }
  if (!githubApi && !ghToken) throw new Error('Missing isolated GitHub token');
  if (!gitlabApi && !gitlabToken) throw new Error('Missing isolated GitLab status token');

  const github = githubApi ?? (path => api(new URL(`https://api.github.com/repos/${repository}${path}`),
    { Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json' }));
  const gitlab = gitlabApi ?? ((path, body) => api(new URL(`https://gitlab.com/api/v4/projects/${project}/${path}`),
    { 'PRIVATE-TOKEN': gitlabToken }, body));

  const run = await github(`/actions/runs/${targetRunId}`);
  if (run?.status !== 'completed' || run?.conclusion !== 'success') {
    throw new Error('Target validation run has not completed successfully');
  }
  const { sourceRef, sourceSha, shards } = parseValidationRunTitle(run.display_title);
  const binding = statusBinding({
    GITHUB_REPOSITORY: repo,
    GITHUB_REF: workflowRef,
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: targetRunId,
    GITHUB_SHA: run.head_sha,
    SOURCE_REF: sourceRef,
    SOURCE_SHA: sourceSha,
    MERGE_REQUEST_IID: iid,
    BROWSER_SHARDS: shards,
  });
  if (binding.protectedBranch) {
    throw new Error('Verified status republication requires a feature merge request');
  }
  checkRun(run, binding);

  if (run.head_sha !== currentMainSha) {
    const compare = await github(`/compare/${run.head_sha}...${currentMainSha}`);
    verifyMainAncestor(compare);
  }

  const [artifactsReceipt, jobsReceipt] = await Promise.all([
    github(`/actions/runs/${targetRunId}/artifacts?per_page=100`),
    github(`/actions/runs/${targetRunId}/attempts/1/jobs?per_page=100`),
  ]);
  verifyArtifactInventory(artifactsReceipt, targetRunId);
  const policy = verifyPlanArtifact(readPlan(planPolicyFile), binding);
  checkPassingJobs(jobsReceipt, policy, binding);

  const [branch, mr] = await Promise.all([
    gitlab(`repository/branches/${encodeURIComponent(binding.sourceBranch)}`),
    gitlab(`merge_requests/${binding.iid}`),
  ]);
  checkLiveRevision(branch, mr, binding);
  const posted = await publishCommitStatus({ gitlab, binding, state: 'success', mr });
  console.log(`Published verified status from run ${targetRunId} for GitLab revision ${binding.sourceSha}.`);
  return posted;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await publishVerifiedStatus(process.env);
}
