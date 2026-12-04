import { createHash } from 'node:crypto';

const scope = {
  web: /^(?:apps\/web\/|docs\/UI-UX\.md$)/,
  api: /^(?:apps\/api\/|supabase\/|docs\/[^/]*-api[^/]*\.yaml$)/,
  db: /^(?:supabase\/|apps\/api\/|scripts\/db\/|docs\/database-migrations\.md$)/,
  catalog: /^(?:supabase\/migrations\/|scripts\/db\/)/,
  browser: /^(?:apps\/(?:web|api)\/|supabase\/|tests\/e2e\/)/,
};
const markdown = /^(?:docs\/[\w./-]+|README|CONTEXT|PRODUCT|DESIGN)\.md$/;

function diffRecords(rawDiff) {
  const fields = rawDiff.toString('utf8').split('\0');
  if (fields.pop() !== '' || fields.length === 0 || fields.length % 2 !== 0) return null;
  const records = [];
  for (let index = 0; index < fields.length; index += 2) {
    const header = fields[index];
    const path = fields[index + 1];
    const modes = /^:(000000|100644) (000000|100644) [a-f0-9]+ [a-f0-9]+ ([AMD])$/.exec(header);
    if (!modes || !path || path.includes('\uFFFD')) return null;
    if ((modes[1] === '000000') !== (modes[3] === 'A') ||
        (modes[2] === '000000') !== (modes[3] === 'D')) return null;
    records.push({ header, path });
  }
  return records;
}

export function validationPlan({ sourceBranch, baseShas, rawDiff }) {
  const all = Object.fromEntries(Object.keys(scope).map(key => [key, true]));
  const records = rawDiff ? diffRecords(rawDiff) : null;
  const diffSha256 = records ? createHash('sha256').update(records
    .map(({ header, path }) => header + '\0' + path + '\0').sort().join('')).digest('hex') : null;
  const baseSha = baseShas.length === 1 && /^[a-f0-9]{40}$/.test(baseShas[0]) ? baseShas[0] : null;
  const result = { baseSha, diffSha256 };
  if (sourceBranch === 'develop' || sourceBranch === 'main') {
    return { ...result, ...all, eligibilityClass: 'protected-branch' };
  }
  if (!baseSha || !records || records.some(({ path }) =>
    !markdown.test(path) && !Object.values(scope).some(pattern => pattern.test(path)))) {
    return { ...result, ...all, eligibilityClass: 'fail-closed-shared' };
  }
  const flags = Object.fromEntries(Object.entries(scope).map(([key, pattern]) =>
    [key, records.some(({ path }) => pattern.test(path))]));
  return {
    ...result,
    ...flags,
    web: flags.web || flags.browser,
    api: flags.api || flags.browser,
    eligibilityClass: 'feature-diff',
  };
}

export function jobPolicy(plan) {
  return {
    'web-validation': plan.web,
    'api-unit-validation': plan.api,
    'api-e2e-validation': plan.apiE2e,
    'delivery-validation': plan.delivery,
    'database-validation': plan.db,
    'candidate-catalog': plan.catalog,
    'member-browser-validation': plan.browser,
  };
}
