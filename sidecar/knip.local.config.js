import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { LOCAL_CHECK_EXCLUDES, pathsRelativeTo } from '../tools/local-check-exclusions.mjs';

const configPath = fileURLToPath(new URL('./knip.json', import.meta.url));
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const exclusions = pathsRelativeTo('sidecar').map((pattern) => `!${pattern}`);

if (exclusions.length !== LOCAL_CHECK_EXCLUDES.length) {
  throw new Error('A local check exclusion is not covered by the sidecar Knip config.');
}

export default {
  ...config,
  entry: [...config.entry, ...exclusions],
  project: [...config.project, ...exclusions],
};
