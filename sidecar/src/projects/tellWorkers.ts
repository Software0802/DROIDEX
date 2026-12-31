import type { ProjectTold } from '@droidex/protocol';

import { canMessage } from './leadTools.js';
import type { ProjectRuntime } from './ProjectRuntime.js';
import type { ProjectService } from './ProjectService.js';
import { errorMessage } from './projectTools.js';

export type TellRuntime = Pick<
  ProjectRuntime,
  'messageWorker' | 'currentAssignment' | 'keepInLeadChat'
>;

interface Message {
  projectId: string;
  messageId: string;
  text: string;
  /** Only the workers the first send failed to reach. */
  retry?: boolean | undefined;
}

/**
 * Sends the user's words to everyone at work in one Project. Calls with the
 * same message id run one after another and only retry those not reached, so a
 * repeated command does not reach a worker twice.
 */
export function createTeller() {
  const sends = new Map<string, Promise<ProjectTold[] | undefined>>();
  return (
    projects: ProjectService,
    runtime: TellRuntime,
    message: Message,
  ): Promise<ProjectTold[]> => {
    const key = JSON.stringify([message.projectId, message.messageId]);
    const earlier = sends.get(key) ?? Promise.resolve(undefined);
    const told = earlier.then((before) => deliver(projects, runtime, message, before));
    sends.set(
      key,
      told.catch(() => earlier),
    );
    return told;
  };
}

async function deliver(
  projects: ProjectService,
  runtime: TellRuntime,
  { projectId, messageId, text, retry }: Message,
  before: ProjectTold[] | undefined,
): Promise<ProjectTold[]> {
  // A restart forgets who already has it, and sending to everyone could repeat it.
  if (retry && !before)
    throw new Error('DROIDEX restarted since this was sent. Check the worker chats first.');
  const record = projects.find(projectId);
  if (!record) throw new Error('This project no longer exists.');
  if (record.archivedAt !== undefined) throw new Error('This project is archived.');
  const workers = record.tasks.flatMap((task) =>
    task.workers.map((worker) => ({ worker, title: worker.title ?? task.title ?? task.id })),
  );
  const targets: { workerId: string; title: string }[] = before
    ? before.filter((entry) => entry.outcome === 'failed')
    : workers
        .filter(({ worker }) => canMessage(worker))
        .map(({ worker, title }) => ({ workerId: worker.id, title }));
  if (!before && !targets.length) throw new Error('No one is working in this project right now.');
  if (!targets.length) return before ?? [];

  const words = `Forwarded from project chat (user message ${messageId}):\n\n${text}`;
  const tried = await Promise.all(
    targets.map(async ({ workerId, title }): Promise<ProjectTold> => {
      const worker = workers.find((entry) => entry.worker.id === workerId)?.worker;
      const { appSessionId, assignmentId } = worker ?? {};
      try {
        if (!worker || !canMessage(worker) || !appSessionId || !assignmentId)
          throw new Error('No longer working.');
        const delivered = await runtime.messageWorker(
          appSessionId,
          words,
          () => runtime.currentAssignment(appSessionId, assignmentId),
          'words',
        );
        return { workerId, title, outcome: delivered === 'unknown' ? 'maybe' : 'sent' };
      } catch (error) {
        return { workerId, title, outcome: 'failed', error: errorMessage(error) };
      }
    }),
  );
  runtime.keepInLeadChat(projectId, toldRow(tried, text, before !== undefined));
  return before
    ? before.map((entry) => tried.find((retry) => retry.workerId === entry.workerId) ?? entry)
    : tried;
}

// The Project chat reads this back (toldWorkers.ts); the two must stay in step.
function toldRow(tried: ProjectTold[], text: string, again: boolean): string {
  const count = (entries: ProjectTold[]) =>
    `${String(entries.length)} ${entries.length === 1 ? 'worker' : 'workers'}`;
  const sent = tried.filter((entry) => entry.outcome === 'sent');
  const titles = (outcome: ProjectTold['outcome']) =>
    tried
      .filter((entry) => entry.outcome === outcome)
      .map((entry) => entry.title.replace(/\s+/g, ' '))
      .join(', ');
  const parts = [`Sent ${again ? 'again ' : ''}to ${count(sent)}`];
  if (titles('maybe')) parts.push(`not confirmed: ${titles('maybe')}`);
  if (titles('failed')) parts.push(`not received: ${titles('failed')}`);
  return `Told every worker: ${parts.join(' · ')}\n${text}`;
}
