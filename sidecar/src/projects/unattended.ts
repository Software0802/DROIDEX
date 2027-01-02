import { randomUUID } from 'node:crypto';
import type { HarnessFailure } from './harnessFailures.js';
import type { ProjectRecord, ProjectWaiting, ProjectWake } from './types.js';

const MINUTE = 60_000;
const MAX_WAIT = 24 * 60 * MINUTE;

export function isUnattended(record?: Readonly<ProjectRecord>): boolean {
  return (
    !!record?.unattended &&
    record.unattended.endedAt === undefined &&
    record.archivedAt === undefined
  );
}

export function unattendedWorking(
  record: Readonly<ProjectRecord> | undefined,
  active: (id: string | undefined) => boolean,
): boolean {
  return (
    record !== undefined &&
    isUnattended(record) &&
    (active(record.lead.appSessionId) ||
      record.wakes.some((wake) => wake.kind === 'time' && !!wake.resumes) ||
      record.tasks.some(
        ({ workers, rescue }) =>
          active(rescue?.appSessionId) || workers.some(({ appSessionId }) => active(appSessionId)),
      ))
  );
}

export function unattendedReset(
  record: Readonly<ProjectRecord> | undefined,
  failure: Pick<HarnessFailure, 'resetsAt' | 'wakeAt'>,
) {
  const at = failure.resetsAt;
  return (
    failure.wakeAt ??
    (isUnattended(record) && at !== undefined && at <= Date.now() + MAX_WAIT
      ? Math.min(at + MINUTE, Date.now() + MAX_WAIT)
      : undefined)
  );
}

export function changeUnattended(record: ProjectRecord, enabled: boolean, now: number) {
  if (enabled === isUnattended(record) || record.archivedAt !== undefined) return { record };
  if (!enabled && record.unattended) {
    return {
      record: { ...record, unattended: { ...record.unattended, endedAt: now } },
      tell: 'The user turned off Unattended mode. Give them one short summary with notify_user: what got done, what the lead chose and how to undo it, what it approved and what still needs the user.',
    };
  }
  const wakes = [...record.wakes];
  const waiting = record.waiting.filter((item) => {
    if (item.kind !== 'failure') return true;
    const wake = waitForReset(record, item, now);
    if (!wake) return true;
    wakes.push(wake);
    return false;
  });
  return {
    record: {
      ...record,
      wakes,
      waiting,
      unattended: { startedAt: now, approved: [], approvalCount: 0 },
    },
    tell: 'The user turned on Unattended mode. Keep independent work moving. Make routine choices within the goal, favor reversible choices, and record them. Ask once for anything only the user can give, then continue other work.',
  };
}

export function waitForReset(
  record: Readonly<ProjectRecord>,
  item: Extract<ProjectWaiting, { kind: 'failure' }>,
  now: number,
): Extract<ProjectWake, { kind: 'time' }> | undefined {
  if (item.requiresChoice) return;
  const wait = item.choices?.find((choice) => choice.kind === 'wait');
  const resumes = item.workerId ? item.workerAppSessionId : record.heldLead;
  if (!wait || !resumes || wait.at > now + MAX_WAIT + MINUTE) return;
  return {
    kind: 'time',
    id: randomUUID(),
    at: Math.min(wait.at, now + MAX_WAIT),
    note: `Unattended mode will continue after the usage limit resets. ${item.text}`,
    resumes,
  };
}
