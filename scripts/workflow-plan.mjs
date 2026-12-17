import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import {
  databaseRunnerFor, jobPolicy, managedRunnerFor, sourceBranchPattern, validationPlan,
} from './validation-plan.mjs';

const {
  SOURCE_REF, SOURCE_SHA, VALIDATION_PROFILE, BROWSER_SHARDS, RUN_BROWSER = 'false',
  REPORT_STATUS, RUNNER_PROVIDER = 'avrea', GITHUB_OUTPUT, PLAN_POLICY_FILE,
} = process.env;
const git = (...args) => execFileSync('git', args, {
  cwd: 'app-source', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
});
if (!SOURCE_REF?.startsWith('refs/heads/') || !/^[0-9a-f]{40}$/.test(SOURCE_SHA) ||
    git('rev-parse', 'HEAD').toString().trim() !== SOURCE_SHA) throw new Error('GitLab revision mismatch');
if (!['full', 'shared'].includes(VALIDATION_PROFILE) || !['2', '4'].includes(BROWSER_SHARDS) ||
    !['true', 'false'].includes(RUN_BROWSER)) {
  throw new Error('Unsupported validation profile, shard count, or browser opt-in');
}
const sourceBranch = SOURCE_REF.slice('refs/heads/'.length);
if (!sourceBranchPattern.test(sourceBranch)) throw new Error('Unsupported source branch');
if (sourceBranch.startsWith('ops/delivery-')) throw new Error('Delivery control branch is reserved');
if (VALIDATION_PROFILE === 'shared' && (sourceBranch !== 'develop' || BROWSER_SHARDS !== '4' || REPORT_STATUS !== 'false')) {
  throw new Error('The legacy shared profile is a four-shard, report-free develop profile');
}
let baseShas = [];
let rawDiff;
try {
  baseShas = git('merge-base', '--all', 'refs/remotes/origin/develop', SOURCE_SHA).toString().trim().split('\n');
  if (baseShas.length === 1) {
    rawDiff = git('diff', '--raw', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', baseShas[0], SOURCE_SHA);
  }
} catch {
  console.log('Diff unavailable; select all required checks.');
}
const plan = validationPlan({ sourceBranch, baseShas, rawDiff });
const protectedBranch = sourceBranch === 'develop' || sourceBranch === 'main';
const existingRunBrowser = plan.browser;
const runBrowser = protectedBranch || (existingRunBrowser && RUN_BROWSER === 'true');
const managedRunner = managedRunnerFor(RUNNER_PROVIDER);
const databaseRunner = databaseRunnerFor(RUNNER_PROVIDER);
const full = VALIDATION_PROFILE === 'full';
const policy = jobPolicy({
  ...plan, browser: existingRunBrowser && runBrowser, delivery: full, catalog: full && plan.catalog,
});
const output = {
  policy: JSON.stringify(policy),
  shards: JSON.stringify(Array.from({ length: Number(BROWSER_SHARDS) }, (_, index) => index + 1)),
  managed_runner: managedRunner,
  database_runner: databaseRunner,
  runner_provider: RUNNER_PROVIDER,
  develop_cache_write: String(sourceBranch === 'develop'),
  web_validation: String(plan.web),
  api_unit_validation: String(plan.api),
  api_e2e_validation: String(full && plan.apiE2e),
  candidate_catalog: String(full && plan.catalog),
  base_sha: plan.baseSha ?? '',
  diff_sha256: plan.diffSha256 ?? '',
  eligibility_class: plan.eligibilityClass,
  ...Object.fromEntries(Object.entries(policy).map(([job, run]) => [job.replaceAll('-', '_'), run])),
};
appendFileSync(GITHUB_OUTPUT, Object.entries(output).map(([name, value]) => `${name}=${value}\n`).join(''));
if (PLAN_POLICY_FILE) {
  writeFileSync(PLAN_POLICY_FILE, `${JSON.stringify({
    source_ref: SOURCE_REF,
    source_sha: SOURCE_SHA,
    validation_profile: VALIDATION_PROFILE,
    browser_shards: BROWSER_SHARDS,
    policy: { plan: true, ...policy },
  }, null, 2)}\n`);
}
