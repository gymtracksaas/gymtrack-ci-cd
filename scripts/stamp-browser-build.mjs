import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = resolve('app-source');
const { prepareBuild } = await import(pathToFileURL(resolve(root, 'scripts/qa/build-provenance.mjs')));
const { journeyEnvironment } = await import(pathToFileURL(resolve(root, 'scripts/qa/journey-environment.mjs')));
const buildEnv = {
  ...journeyEnvironment(process.env),
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5599',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'local-fixture-publishable-key',
  NEXT_PUBLIC_API_URL: 'http://127.0.0.1:5601',
};
await prepareBuild(root, buildEnv, 'rebuild', async () => {});
