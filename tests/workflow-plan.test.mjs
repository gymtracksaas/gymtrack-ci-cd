import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/workflow-plan.mjs', import.meta.url));
const managedJobs = [
  'app-validation',
  'delivery-validation',
  'database-validation',
  'member-browser-validation',
];
const managedRunners = {
  avrea: 'avrea-ubuntu-24.04-2-vcpu',
  blacksmith: 'blacksmith-2vcpu-ubuntu-2604',
};
const databaseRunners = {
  avrea: 'avrea-ubuntu-24.04-1-vcpu',
  blacksmith: 'blacksmith-2vcpu-ubuntu-2604',
};
const git = (cwd, ...args) => execFileSync('git', args,
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function repository(paths, { develop = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'workflow-plan-'));
  const source = join(root, 'app-source');
  mkdirSync(source);
  git(source, 'init', '--quiet');
  git(source, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(source, 'config', 'user.email', 'validation@example.test');
  git(source, 'config', 'user.name', 'Validation');
  git(source, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(source, 'README.md'), 'base\n');
  git(source, 'add', 'README.md');
  git(source, 'commit', '--quiet', '-m', 'base');
  const base = git(source, 'rev-parse', 'HEAD');
  for (const path of paths) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), `${path}\n`);
  }
  git(source, 'add', '--all');
  git(source, 'commit', '--quiet', '-m', 'change');
  const sha = git(source, 'rev-parse', 'HEAD');
  if (develop) git(source, 'update-ref', 'refs/remotes/origin/develop', base);
  return { root, base, sha, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function run(repo, env) {
  const output = join(repo.root, 'github-output');
  writeFileSync(output, '');
  const { status, stderr } = spawnSync(process.execPath, [script], {
    cwd: repo.root,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_OUTPUT: output, ...env },
  });
  const outputs = Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean)
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  return { status, stderr, outputs };
}

const feature = (repo, overrides = {}) => run(repo, {
  SOURCE_REF: 'refs/heads/feature/sample',
  SOURCE_SHA: repo.sha,
  VALIDATION_PROFILE: 'full',
  BROWSER_SHARDS: '4',
  RUN_BROWSER: 'false',
  REPORT_STATUS: 'false',
  ...overrides,
});

const withRepository = (paths, options, body) => {
  const repo = repository(paths, options);
  try {
    body(repo);
  } finally {
    repo.cleanup();
  }
};

const assertFullContract = (outputs, { base }) => {
  const policy = JSON.parse(outputs.policy);
  assert.deepEqual(Object.keys(policy).sort(), [...managedJobs].sort());
  for (const job of managedJobs) {
    assert.equal(typeof policy[job], 'boolean', job);
    assert.equal(outputs[job.replaceAll('-', '_')], String(policy[job]), job);
  }
  assert.equal(outputs.base_sha, base);
  assert.match(outputs.diff_sha256, /^[0-9a-f]{64}$/);
  return policy;
};

test('the default avrea provider resolves to the 2-vCPU managed label and 1-vCPU database label', () => {
  withRepository(['apps/web/src/app/page.tsx'], {}, (repo) => {
    const { status, stderr, outputs } = feature(repo);
    assert.equal(status, 0, stderr);
    assert.equal(outputs.runner_provider, 'avrea');
    assert.equal(outputs.managed_runner, managedRunners.avrea);
    assert.equal(outputs.database_runner, databaseRunners.avrea);
    assert.equal(outputs.develop_cache_write, 'false');
    assert.match(outputs.eligibility_class, /^feature-diff$/);
    assertFullContract(outputs, { base: repo.base });
  });
});

test('blacksmith is the only alternative managed provider', () => {
  withRepository(['apps/web/src/app/page.tsx'], {}, (repo) => {
    const { status, stderr, outputs } = feature(repo, { RUNNER_PROVIDER: 'blacksmith' });
    assert.equal(status, 0, stderr);
    assert.equal(outputs.runner_provider, 'blacksmith');
    assert.equal(outputs.managed_runner, managedRunners.blacksmith);
    assert.equal(outputs.database_runner, databaseRunners.blacksmith);
  });
});

test('an unlisted provider fails closed before any output is written', () => {
  withRepository(['apps/web/src/app/page.tsx'], {}, (repo) => {
    for (const provider of ['ubicloud', 'Avrea', ' avrea', 'avrea ', 'toString', '__proto__',
      'constructor', 'hasOwnProperty', '']) {
      const { status, stderr, outputs } = feature(repo, { RUNNER_PROVIDER: provider });
      assert.notEqual(status, 0, provider);
      assert.match(stderr, /Unsupported runner provider/, provider);
      assert.deepEqual(outputs, {}, provider);
    }
  });
});

test('the full profile derives the API HTTP, delivery, and catalog flags from the diff', () => {
  withRepository(['apps/api/src/members/members.controller.ts'], {}, (repo) => {
    const { status, stderr, outputs } = feature(repo);
    assert.equal(status, 0, stderr);
    const policy = assertFullContract(outputs, { base: repo.base });
    assert.equal(policy['delivery-validation'], true);
    assert.equal(policy['database-validation'], true);
    assert.equal(outputs.api_e2e_validation, 'true');
    assert.equal(outputs.api_unit_validation, 'true');
    assert.equal(outputs.candidate_catalog, 'false');
    assert.deepEqual(JSON.parse(outputs.shards), [1, 2, 3, 4]);
  });
});

test('a docs-only feature diff skips every managed job but keeps the API HTTP decision explicit', () => {
  withRepository(['.agents/skills/triage/SKILL.md', 'docs/ci-cd.md'], {}, (repo) => {
    const { status, stderr, outputs } = feature(repo);
    assert.equal(status, 0, stderr);
    const policy = assertFullContract(outputs, { base: repo.base });
    for (const job of managedJobs) assert.equal(policy[job], job === 'delivery-validation', job);
    assert.equal(outputs.api_e2e_validation, 'false');
    assert.deepEqual(JSON.parse(outputs.shards), [1, 2, 3, 4]);
  });
});

test('a catalog-scoped diff adds the candidate catalog to the full profile', () => {
  withRepository(['supabase/migrations/20261213000000_example.sql'], {}, (repo) => {
    const { status, stderr, outputs } = feature(repo, { RUN_BROWSER: 'true' });
    assert.equal(status, 0, stderr);
    const policy = assertFullContract(outputs, { base: repo.base });
    for (const job of managedJobs) assert.equal(policy[job], true, job);
    assert.equal(outputs.api_e2e_validation, 'true');
    assert.equal(outputs.candidate_catalog, 'true');
  });
});

test('feature branches skip browser shards by default and only run them when requested and required by the diff', () => {
  withRepository(['apps/api/src/members/members.controller.ts'], {}, (repo) => {
    const defaultRun = feature(repo);
    assert.equal(defaultRun.status, 0, defaultRun.stderr);
    const defaultPolicy = assertFullContract(defaultRun.outputs, { base: repo.base });
    assert.equal(defaultPolicy['app-validation'], true);
    assert.equal(defaultPolicy['member-browser-validation'], false);
    assert.equal(defaultRun.outputs.member_browser_validation, 'false');

    const optedIn = feature(repo, { RUN_BROWSER: 'true' });
    assert.equal(optedIn.status, 0, optedIn.stderr);
    const optedInPolicy = assertFullContract(optedIn.outputs, { base: repo.base });
    assert.equal(optedInPolicy['member-browser-validation'], true);
    assert.equal(optedIn.outputs.member_browser_validation, 'true');
  });

  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    const { status, stderr, outputs } = feature(repo, { RUN_BROWSER: 'true' });
    assert.equal(status, 0, stderr);
    const policy = assertFullContract(outputs, { base: repo.base });
    assert.equal(policy['member-browser-validation'], false);
  });
});

test('the shared develop profile is four shards, report-free, and never runs delivery or catalog', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    const { status, stderr, outputs } = run(repo, {
      SOURCE_REF: 'refs/heads/develop',
      SOURCE_SHA: repo.sha,
      VALIDATION_PROFILE: 'shared',
      BROWSER_SHARDS: '4',
      REPORT_STATUS: 'false',
    });
    assert.equal(status, 0, stderr);
    const policy = assertFullContract(outputs, { base: repo.base });
    assert.equal(outputs.develop_cache_write, 'true');
    assert.equal(outputs.eligibility_class, 'protected-branch');
    assert.deepEqual(policy, {
      'app-validation': true,
      'delivery-validation': false,
      'database-validation': true,
      'member-browser-validation': true,
    });
    assert.equal(outputs.api_e2e_validation, 'false');
    assert.equal(outputs.web_validation, 'true');
    assert.equal(outputs.api_unit_validation, 'true');
    assert.equal(outputs.delivery_validation, 'false');
    assert.equal(outputs.candidate_catalog, 'false');
  });
});

test('the full protected profile requires delivery, catalog, and API HTTP evidence', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    const { status, stderr, outputs } = run(repo, {
      SOURCE_REF: 'refs/heads/develop',
      SOURCE_SHA: repo.sha,
      VALIDATION_PROFILE: 'full',
      BROWSER_SHARDS: '2',
      REPORT_STATUS: 'false',
    });
    assert.equal(status, 0, stderr);
    const policy = assertFullContract(outputs, { base: repo.base });
    for (const job of managedJobs) assert.equal(policy[job], true, job);
    assert.equal(outputs.develop_cache_write, 'true');
    assert.equal(outputs.api_e2e_validation, 'true');
    assert.deepEqual(JSON.parse(outputs.shards), [1, 2]);
  });
});

test('main writes the develop Next cache namespace only for develop', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    const { status, stderr, outputs } = run(repo, {
      SOURCE_REF: 'refs/heads/main',
      SOURCE_SHA: repo.sha,
      VALIDATION_PROFILE: 'full',
      BROWSER_SHARDS: '4',
      REPORT_STATUS: 'false',
    });
    assert.equal(status, 0, stderr);
    assert.equal(outputs.develop_cache_write, 'false');
    assert.equal(outputs.eligibility_class, 'protected-branch');
  });
});

test('unsupported profiles, shard counts, report settings, and reserved branches are rejected', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    const cases = [
      [{ VALIDATION_PROFILE: 'partial' }, /Unsupported validation profile/],
      [{ BROWSER_SHARDS: '3' }, /Unsupported validation profile/],
      [{ BROWSER_SHARDS: '0' }, /Unsupported validation profile/],
      [{ BROWSER_SHARDS: undefined }, /Unsupported validation profile/],
      [{ RUN_BROWSER: 'yes' }, /Unsupported validation profile/],
      [{ RUN_BROWSER: '' }, /Unsupported validation profile/],
      [{ SOURCE_REF: 'refs/heads/develop', VALIDATION_PROFILE: 'shared', REPORT_STATUS: 'true' },
        /legacy shared profile/],
      [{ SOURCE_REF: 'refs/heads/develop', VALIDATION_PROFILE: 'shared', BROWSER_SHARDS: '2' },
        /legacy shared profile/],
      [{ SOURCE_REF: 'refs/heads/feature/sample', VALIDATION_PROFILE: 'shared' },
        /legacy shared profile/],
      [{ SOURCE_REF: 'refs/heads/ops/delivery-probe' }, /reserved/],
    ];
    for (const [overrides, pattern] of cases) {
      const { status, stderr, outputs } = feature(repo, overrides);
      assert.notEqual(status, 0, JSON.stringify(overrides));
      assert.match(stderr, pattern, JSON.stringify(overrides));
      assert.deepEqual(outputs, {}, JSON.stringify(overrides));
    }
  });
});

test('a mismatched checkout or non-branch ref cannot plan', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    for (const overrides of [
      { SOURCE_SHA: 'c'.repeat(40) },
      { SOURCE_SHA: repo.sha.toUpperCase() },
      { SOURCE_SHA: repo.sha.slice(0, 12) },
      { SOURCE_REF: 'refs/tags/v1.0.0' },
      { SOURCE_REF: undefined },
    ]) {
      const { status, stderr, outputs } = feature(repo, overrides);
      assert.notEqual(status, 0, JSON.stringify(overrides));
      assert.match(stderr, /GitLab revision mismatch/, JSON.stringify(overrides));
      assert.deepEqual(outputs, {}, JSON.stringify(overrides));
    }
  });
});

test('an empty or unrepresentable branch name is refused instead of planned', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    for (const ref of ['refs/heads/', 'refs/heads/.hidden', 'refs/heads/a..b', 'refs/heads/a b',
      'refs/heads/a@{1}', 'refs/heads/a$b', 'refs/heads/é', 'refs/heads/a.lock',
      'refs/heads/../heads/main', 'refs/heads/a//b', 'refs/heads/a/', 'refs/heads/-a',
      'refs/heads/a.lock/b']) {
      const { status, stderr, outputs } = feature(repo, { SOURCE_REF: ref });
      assert.notEqual(status, 0, ref);
      assert.match(stderr, /Unsupported source branch/, ref);
      assert.deepEqual(outputs, {}, ref);
    }
  });
});

test('ordinary dotted and underscored branch names still plan as feature work', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    for (const sourceRef of ['refs/heads/release/1.2.0', 'refs/heads/fix/member.import_v2',
      'refs/heads/feat/41-safe_migration']) {
      const { status, stderr, outputs } = feature(repo, { SOURCE_REF: sourceRef });
      assert.equal(status, 0, `${sourceRef}: ${stderr}`);
      assert.equal(outputs.eligibility_class, 'feature-diff', sourceRef);
      assert.equal(outputs.develop_cache_write, 'false', sourceRef);
    }
  });
});

test('an unavailable merge base selects every managed job and reports no base evidence', () => {
  withRepository(['docs/ci-cd.md'], { develop: false }, (repo) => {
    const { status, stderr, outputs } = feature(repo, { RUN_BROWSER: 'true' });
    assert.equal(status, 0, stderr);
    const policy = JSON.parse(outputs.policy);
    for (const job of managedJobs) assert.equal(policy[job], true, job);
    assert.equal(outputs.eligibility_class, 'fail-closed-shared');
    assert.equal(outputs.base_sha, '');
    assert.equal(outputs.diff_sha256, '');
    assert.equal(outputs.api_e2e_validation, 'true');
    assert.equal(outputs.develop_cache_write, 'false');
  });
});

test('the output file carries one line per declared workflow output', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    const { status, stderr } = feature(repo);
    assert.equal(status, 0, stderr);
    const declared = readFileSync(new URL('../.github/workflows/gymtrack-validation.yml', import.meta.url),
      'utf8');
    const block = declared.slice(declared.indexOf('    outputs:\n'),
      declared.indexOf('    steps:\n', declared.indexOf('    outputs:\n')));
    const names = [...block.matchAll(/^ {6}(\w+): /gmu)].map((match) => match[1]);
    const written = readFileSync(join(repo.root, 'github-output'), 'utf8').split('\n')
      .filter(Boolean).map((line) => line.slice(0, line.indexOf('=')));
    assert.deepEqual([...written].sort(), [...names].sort());
    assert.equal(new Set(written).size, written.length);
  });
});

test('PLAN_POLICY_FILE records the trusted full-MR plan artifact payload', () => {
  withRepository(['docs/ci-cd.md'], {}, (repo) => {
    const planFile = join(repo.root, 'plan-policy.json');
    const { status, stderr } = feature(repo, { PLAN_POLICY_FILE: planFile });
    assert.equal(status, 0, stderr);
    const saved = JSON.parse(readFileSync(planFile, 'utf8'));
    assert.deepEqual(saved, {
      source_ref: 'refs/heads/feature/sample',
      source_sha: repo.sha,
      validation_profile: 'full',
      browser_shards: '4',
      policy: {
        plan: true,
        'app-validation': false,
        'delivery-validation': true,
        'database-validation': false,
        'member-browser-validation': false,
      },
    });
  });
});
