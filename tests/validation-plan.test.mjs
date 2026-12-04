import assert from 'node:assert/strict';
import test from 'node:test';
import { validationPlan } from '../scripts/validation-plan.mjs';

const regularEdit = ':100644 100644 abcd012 9876fed M';
const classify = (paths, options = {}) => validationPlan({
  sourceBranch: 'feature/sample',
  baseShas: ['1'.repeat(40)],
  rawDiff: Buffer.from(paths.map(path => regularEdit + '\0' + path + '\0').join('')),
  ...options,
});
const keys = ['web', 'api', 'db', 'catalog', 'browser'];
const assertFlags = (result, expected, eligibilityClass = 'feature-diff') => {
  assert.equal(result.eligibilityClass, eligibilityClass);
  for (const key of keys) assert.equal(result[key], Boolean(expected[key]), key);
};

test('all-docs MRs skip all five Blacksmith stages', () => {
  const result = classify([
    'AGENTS.md',
    'REVIEW.md',
    '.gitlab/issue_templates/Agent Task.md',
    '.gitlab/merge_request_templates/Default.md',
    'tests/e2e/README.md',
    'docs/UI-UX.md',
    'docs/database-migrations.md',
  ]);
  assertFlags(result, {});
});

test('offline delivery and observability scripts skip all five Blacksmith stages', () => {
  assertFlags(classify(['scripts/delivery/state-store.mjs', 'scripts/observability/grafana-probes.mjs']), {});
});

test('test-only scopes run only their targeted validators', () => {
  assertFlags(classify(['apps/web/src/lib/ui/auth.test.mjs']), { web: true });
  assertFlags(classify(['apps/api/src/members/register-and-collect.service.spec.ts']), { api: true });
  assertFlags(classify(['apps/api/test/app.e2e-spec.ts']), { api: true });
  assertFlags(classify(['apps/api/test/database-security.integration.test.ts']), { api: true, db: true });
  assertFlags(classify(['docs/customer-domain-api-contract.yaml']), { api: true });
});

test('runtime and schema scopes trigger their required stages', () => {
  assertFlags(classify(['apps/web/src/app/page.tsx', 'AGENTS.md']), { web: true, api: true, browser: true });
  assertFlags(classify(['apps/api/src/members/members.controller.ts']), {
    web: true, api: true, db: true, browser: true,
  });
  assertFlags(classify(['supabase/migrations/20261204000000_example.sql']), {
    web: true, api: true, db: true, catalog: true, browser: true,
  });
});

test('unknown paths, traversal, invalid modes, and uncertain merge bases fail closed', () => {
  const cases = [
    classify(['scripts/dev/check-diff-standards.mjs']),
    classify(['scripts/ci/github-run.mjs']),
    classify(['package.json']),
    classify(['pnpm-lock.yaml']),
    classify(['docs/../AGENTS.md']),
    classify([], { rawDiff: Buffer.from(':100644 100755 abcd012 9876fed M\0docs/ci-cd.md\0') }),
    classify([]),
    classify(['docs/ci-cd.md'], { baseShas: [] }),
  ];
  for (const result of cases) {
    assertFlags(result, { web: true, api: true, db: true, catalog: true, browser: true }, 'fail-closed-shared');
  }
});

test('protected branches always run all validation stages', () => {
  for (const sourceBranch of ['develop', 'main']) {
    assertFlags(
      classify(['docs/ci-cd.md'], { sourceBranch }),
      { web: true, api: true, db: true, catalog: true, browser: true },
      'protected-branch',
    );
  }
});
