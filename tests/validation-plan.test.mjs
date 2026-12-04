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

test('feature docs-only diffs skip runner-heavy stages', () => {
  const result = classify(['docs/ci-cd.md']);
  for (const key of ['web', 'api', 'db', 'catalog', 'browser']) assert.equal(result[key], false);
  assert.equal(result.eligibilityClass, 'feature-diff');
});

test('browser validation keeps both artifact producers enabled', () => {
  const result = classify(['apps/web/src/feature.ts', 'docs/ci-cd.md']);
  assert.equal(result.browser, true);
  assert.equal(result.web, true);
  assert.equal(result.api, true);
  assert.equal(result.catalog, false);
});

test('unknown paths, invalid modes, and uncertain merge bases require all stages', () => {
  const unknown = classify(['docs/ci-cd.md', 'scripts/qa/smoke.mjs']);
  const modes = classify([], { rawDiff: Buffer.from(':100644 100755 abcd012 9876fed M\0docs/ci-cd.md\0') });
  for (const result of [unknown, modes, classify([]), classify(['docs/ci-cd.md'], { baseShas: [] })]) {
    assert.equal(result.eligibilityClass, 'fail-closed-shared');
    for (const key of ['web', 'api', 'db', 'catalog', 'browser']) assert.equal(result[key], true);
  }
});

test('protected branches always run the applicable validation', () => {
  for (const sourceBranch of ['develop', 'main']) {
    const result = classify(['docs/ci-cd.md'], { sourceBranch });
    for (const key of ['web', 'api', 'db', 'browser']) assert.equal(result[key], true);
    assert.equal(result.catalog, sourceBranch === 'develop');
  }
});
