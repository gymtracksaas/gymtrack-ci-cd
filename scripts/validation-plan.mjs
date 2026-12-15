import { createHash } from 'node:crypto';

const docsOnly = /^(?:(?:docs\/|\.agents\/|\.agent\/|\.claude\/|\.cursor\/|scripts\/delivery\/fixtures\/|apps\/(?:web|api)\/|supabase\/migrations\/|tests\/e2e\/|\.gitlab\/(?:issue|merge_request)_templates\/)[\w ./-]+\.md|(?:README|CONTEXT|PRODUCT|DESIGN|AGENTS|CLAUDE|CODE-STANDARDS|REVIEW)\.md)$/;
const offlineScripts = /^(?:scripts\/(?:(?:delivery|observability|ci|perf)\/[\w./-]+|tests\/(?!run-journeys\.test\.mjs$)[\w./-]+)|tests\/performance\/[\w./-]+|\.env\.loadtest\.example)$/;
const rules = [
  [docsOnly, {}],
  [offlineScripts, {}],
  [/^apps\/web\/src\/.+\.test\.mjs$/, { web: true }],
  [/^apps\/api\/src\/.+\.spec\.ts$/, { api: true }],
  [/^apps\/api\/test\/.+\.e2e-spec\.ts$/, { api: true, apiE2e: true }],
  [/^apps\/api\/test\/(?:.+\.integration\.test\.ts|(?:fixtures|support)\/.+)$/, { api: true, apiE2e: true, db: true }],
  [/^docs\/[^/]*-api[^/]*\.yaml$/, { api: true, apiE2e: true }],
  [/^apps\/web\//, { web: true, browser: true }],
  [/^apps\/api\//, { api: true, apiE2e: true, db: true, browser: true }],
  [/^tests\/e2e\//, { browser: true }],
  [/^(?:supabase\/migrations\/|scripts\/db\/)/, { api: true, apiE2e: true, db: true, catalog: true, browser: true }],
  [/^supabase\/config\.toml$/, { api: true, apiE2e: true, db: true, browser: true }],
];
const keys = ['web', 'api', 'apiE2e', 'db', 'catalog', 'browser'];

function diffRecords(rawDiff) {
  const fields = rawDiff.toString('utf8').split('\0');
  if (fields.pop() !== '' || fields.length === 0 || fields.length % 2 !== 0) return null;
  const records = [];
  for (let index = 0; index < fields.length; index += 2) {
    const header = fields[index];
    const path = fields[index + 1];
    const modes = /^:(000000|100644) (000000|100644) [a-f0-9]+ [a-f0-9]+ ([AMD])$/.exec(header);
    if (!modes || !path || path.includes('\uFFFD') || path.split('/').includes('..')) return null;
    if ((modes[1] === '000000') !== (modes[3] === 'A') ||
        (modes[2] === '000000') !== (modes[3] === 'D')) return null;
    records.push({ header, path });
  }
  return records;
}

export function validationPlan({ sourceBranch, baseShas, rawDiff }) {
  const all = Object.fromEntries(keys.map(key => [key, true]));
  const records = rawDiff ? diffRecords(rawDiff) : null;
  const diffSha256 = records ? createHash('sha256').update(records
    .map(({ header, path }) => header + '\0' + path + '\0').sort().join('')).digest('hex') : null;
  const baseSha = baseShas.length === 1 && /^[a-f0-9]{40}$/.test(baseShas[0]) ? baseShas[0] : null;
  const result = { baseSha, diffSha256 };
  if (sourceBranch === 'develop' || sourceBranch === 'main') {
    return { ...result, ...all, eligibilityClass: 'protected-branch' };
  }
  if (!baseSha || !records) {
    return { ...result, ...all, eligibilityClass: 'fail-closed-shared' };
  }
  const flags = Object.fromEntries(keys.map(key => [key, false]));
  for (const { path } of records) {
    const match = rules.find(([pattern]) => pattern.test(path));
    if (!match) return { ...result, ...all, eligibilityClass: 'fail-closed-shared' };
    for (const [key, value] of Object.entries(match[1])) {
      if (value) flags[key] = true;
    }
  }
  return {
    ...result,
    ...flags,
    web: flags.web || flags.browser,
    api: flags.api || flags.browser,
    eligibilityClass: 'feature-diff',
  };
}

const managedRunners = {
  avrea: 'avrea-ubuntu-24.04-2-vcpu',
  blacksmith: 'blacksmith-2vcpu-ubuntu-2604',
};

const databaseRunners = {
  avrea: 'avrea-ubuntu-24.04-1-vcpu',
  blacksmith: 'blacksmith-2vcpu-ubuntu-2604',
};

export const sourceBranchPattern = /^[a-zA-Z0-9](?!.*(?:\.\.|\/\/|@\{))(?!.*\.lock(?:$|\/))(?!.*[./]$)[a-zA-Z0-9._/-]*$/;

export function managedRunnerFor(provider = 'avrea') {
  if (!Object.hasOwn(managedRunners, provider)) {
    throw new Error(`Unsupported runner provider: ${provider}`);
  }
  return managedRunners[provider];
}

export function databaseRunnerFor(provider = 'avrea') {
  if (!Object.hasOwn(databaseRunners, provider)) {
    throw new Error(`Unsupported runner provider: ${provider}`);
  }
  return databaseRunners[provider];
}

export function jobPolicy(plan) {
  return {
    'app-validation': Boolean(plan.web || plan.api),
    'delivery-validation': Boolean(plan.delivery),
    'database-validation': Boolean(plan.db || plan.catalog),
    'member-browser-validation': Boolean(plan.browser),
  };
}
