import type { TestContext } from 'node:test';
import { KEEPS_MEMORY_APART } from './botRoles.js';

/**
 * Lets Bot run on Droid for one test. Bot refuses Droid until its real CLI is checked, and these
 * tests keep what only Droid has (accounts, quota pools, tracked delivery) covered until then.
 */
export function allowDroidBot(t: TestContext): void {
  KEEPS_MEMORY_APART.add('droid');
  t.after(() => {
    KEEPS_MEMORY_APART.delete('droid');
  });
}
