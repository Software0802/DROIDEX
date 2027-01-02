import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const grantSchema = z.object({ deviceId: z.string().min(1), appSessionId: z.string().min(1) }).strict();
const stateSchema = z.object({
  version: z.literal(1),
  state: z.enum(['clean', 'dirty']),
  grants: z.array(grantSchema),
}).strict();
type Grant = z.infer<typeof grantSchema>;

/** Experimental recovery state. Pairing records remain separate. */
export function createApprovalRecovery(filePath: string, write = writeFileAtomically) {
  let epoch: string | undefined;
  let grants: Grant[] = [];

  function disable(): void {
    epoch = undefined;
    grants = [];
  }

  async function begin(): Promise<boolean> {
    disable();
    let saved: z.infer<typeof stateSchema>;
    try {
      saved = stateSchema.parse(JSON.parse(await readFile(filePath, 'utf8')));
      if (saved.state !== 'clean') return false;
      await write(filePath, JSON.stringify({ ...saved, state: 'dirty' }));
    } catch {
      return false;
    }
    grants = saved.grants;
    epoch = randomUUID();
    return true;
  }

  async function recoverOne(grant: Grant): Promise<string> {
    disable();
    const checked = grantSchema.parse(grant);
    await write(filePath, JSON.stringify({ version: 1, state: 'dirty', grants: [checked] }));
    grants = [checked];
    epoch = randomUUID();
    return epoch;
  }

  function revokeDevice(deviceId: string): void {
    grants = grants.filter((grant) => grant.deviceId !== deviceId);
  }

  function revokeSession(appSessionId: string): void {
    grants = grants.filter((grant) => grant.appSessionId !== appSessionId);
  }

  async function closeCleanly(): Promise<void> {
    if (!epoch) throw new Error('Approval recovery is not active.');
    const latest = grants;
    disable();
    await write(filePath, JSON.stringify({ version: 1, state: 'clean', grants: latest }));
  }

  return {
    begin,
    recoverOne,
    revokeDevice,
    revokeSession,
    closeCleanly,
    epoch: () => epoch,
    canDecide(deviceId: string, appSessionId: string, generation: string): boolean {
      return epoch !== undefined && generation === epoch &&
        grants.some((grant) => grant.deviceId === deviceId && grant.appSessionId === appSessionId);
    },
  };
}
