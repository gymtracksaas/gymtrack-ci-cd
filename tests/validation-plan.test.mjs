import assert from 'node:assert/strict';
import test from 'node:test';
import { databaseRunnerFor, jobPolicy, managedRunnerFor, validationPlan } from '../scripts/validation-plan.mjs';

const regularEdit = ':100644 100644 abcd012 9876fed M';
const classify = (paths, options = {}) => validationPlan({
  sourceBranch: 'feature/sample',
  baseShas: ['1'.repeat(40)],
  rawDiff: Buffer.from(paths.map(path => regularEdit + '\0' + path + '\0').join('')),
  ...options,
});
const keys = ['web', 'api', 'apiE2e', 'db', 'catalog', 'browser'];
const allTrue = { web: true, api: true, apiE2e: true, db: true, catalog: true, browser: true };
const assertFlags = (result, expected, eligibilityClass = 'feature-diff') => {
  assert.equal(result.eligibilityClass, eligibilityClass);
  for (const key of keys) assert.equal(result[key], Boolean(expected[key]), key);
};

test('all-docs MRs including agent skill markdown skip all managed and api-e2e stages', () => {
  const result = classify([
    'AGENTS.md',
    'REVIEW.md',
    '.agents/skills/triage/SKILL.md',
    '.agent/skills/impeccable/SKILL.md',
    '.gitlab/issue_templates/Agent Task.md',
    '.gitlab/merge_request_templates/Default.md',
    'tests/e2e/README.md',
    'docs/UI-UX.md',
    'docs/database-migrations.md',
  ]);
  assertFlags(result, {});
});

test('offline delivery, observability, CI, and load-test paths skip all managed and api-e2e stages', () => {
  assertFlags(classify([
    'scripts/delivery/state-store.mjs',
    'scripts/observability/grafana-probes.mjs',
    'scripts/ci/github-run.mjs',
    'scripts/ci/github-shared-validation.mjs',
    'scripts/tests/ci-config.test.mjs',
    'scripts/perf/load-test.mjs',
    'tests/performance/auth.load.mjs',
    '.env.loadtest.example',
  ]), {});
});

test('test-only scopes run only their targeted validators', () => {
  assertFlags(classify(['apps/web/src/lib/ui/auth.test.mjs']), { web: true });
  assertFlags(classify(['apps/api/src/members/register-and-collect.service.spec.ts']), { api: true });
  assertFlags(classify(['apps/api/test/app.e2e-spec.ts']), { api: true, apiE2e: true });
  assertFlags(classify(['apps/api/test/database-security.integration.test.ts']), { api: true, apiE2e: true, db: true });
  assertFlags(classify(['docs/customer-domain-api-contract.yaml']), { api: true, apiE2e: true });
});

test('runtime and schema scopes trigger their required stages and decouple apiE2e from web/e2e-only changes', () => {
  assertFlags(classify(['apps/web/src/app/page.tsx', 'AGENTS.md']), { web: true, api: true, browser: true });
  assertFlags(classify(['tests/e2e/member-permissions/owner.spec.ts']), { web: true, api: true, browser: true });
  assertFlags(classify(['apps/api/src/members/members.controller.ts']), {
    web: true, api: true, apiE2e: true, db: true, browser: true,
  });
  assertFlags(classify(['supabase/migrations/20261204000000_example.sql']), allTrue);
});

test('unknown paths, journey-runner tests, traversal, invalid modes, and uncertain merge bases fail closed', () => {
  const cases = [
    classify(['scripts/dev/check-diff-standards.mjs']),
    classify(['.agents/skills/triage/run.sh']),
    classify(['scripts/qa/run-journeys.mjs']),
    classify(['scripts/tests/run-journeys.test.mjs']),
    classify(['package.json']),
    classify(['pnpm-lock.yaml']),
    classify(['docs/../AGENTS.md']),
    classify([], { rawDiff: Buffer.from(':100644 100755 abcd012 9876fed M\0docs/ci-cd.md\0') }),
    classify([]),
    classify(['docs/ci-cd.md'], { baseShas: [] }),
  ];
  for (const result of cases) {
    assertFlags(result, allTrue, 'fail-closed-shared');
  }
});

test('protected branches always run all validation stages', () => {
  for (const sourceBranch of ['develop', 'main']) {
    assertFlags(classify(['docs/ci-cd.md'], { sourceBranch }), allTrue, 'protected-branch');
  }
});

test('managedRunnerFor and databaseRunnerFor map only allowlisted providers and fail closed on unknown values', () => {
  assert.equal(managedRunnerFor(), 'avrea-ubuntu-24.04-2-vcpu');
  assert.equal(managedRunnerFor('avrea'), 'avrea-ubuntu-24.04-2-vcpu');
  assert.equal(managedRunnerFor('blacksmith'), 'blacksmith-2vcpu-ubuntu-2604');
  assert.equal(databaseRunnerFor(), 'avrea-ubuntu-24.04-1-vcpu');
  assert.equal(databaseRunnerFor('avrea'), 'avrea-ubuntu-24.04-1-vcpu');
  assert.equal(databaseRunnerFor('blacksmith'), 'blacksmith-2vcpu-ubuntu-2604');
  for (const runner of [managedRunnerFor, databaseRunnerFor]) {
    assert.throws(() => runner('ubicloud'), /Unsupported runner provider/);
    assert.throws(() => runner(''), /Unsupported runner provider/);
  }
  assert.deepEqual(Object.keys(jobPolicy({})), [
    'app-validation',
    'delivery-validation',
    'database-validation',
    'member-browser-validation',
  ]);
  assert.deepEqual(jobPolicy({ web: true, db: true, browser: false, delivery: false }), {
    'app-validation': true,
    'delivery-validation': false,
    'database-validation': true,
    'member-browser-validation': false,
  });
  assert.equal(jobPolicy({ catalog: true })['database-validation'], true);
});
