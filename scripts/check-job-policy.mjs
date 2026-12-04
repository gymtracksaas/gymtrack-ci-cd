import { jobPolicy } from './validation-plan.mjs';

const validationJobs = Object.keys(jobPolicy({}));
export const gateJobs = ['plan', ...validationJobs];

export function checkPolicyShape(policy) {
  if (!policy || Object.keys(policy).length !== gateJobs.length ||
      policy.plan !== true || !gateJobs.every(job => typeof policy[job] === 'boolean')) {
    throw new Error('Incomplete validation job policy');
  }
}

export function checkJobPolicy(policy, conclusions) {
  checkPolicyShape(policy);
  for (const [job, required] of Object.entries(policy)) {
    const expected = required ? 'success' : 'skipped';
    if (conclusions[job] !== expected) {
      throw new Error(`Expected ${job} to be ${expected}, got ${conclusions[job] ?? 'missing'}`);
    }
  }
}
