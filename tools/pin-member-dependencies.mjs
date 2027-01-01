import { realpath } from 'node:fs/promises';
import { pinMemberDependencies } from '../sidecar/src/projects/memberDependencies.ts';

const [, , path] = process.argv;
if (!path) {
  console.error('Usage: node tools/pin-member-dependencies.mjs <seed-directory>');
  process.exitCode = 1;
} else {
  try {
    await pinMemberDependencies(await realpath(path));
    console.log('Pinned the local dependency seed.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
