import type { SessionSummary } from '@droidex/protocol';
import { currentLeadSegment, type LeadSegment } from './leadSegment.js';
import type { ProjectFolder } from './projectFolder.js';
import type { LeadWake, ProjectRecord } from './types.js';

interface LeadStorePort {
  change<T>(edit: () => Promise<T>): Promise<T>;
  find(id: string): Readonly<ProjectRecord> | undefined;
  leadRecord(id: string): Readonly<ProjectRecord>;
  replace(record: ProjectRecord, check?: () => void): Promise<ProjectRecord>;
  now(): number;
}

export class ProjectLeadStore {
  constructor(
    private readonly folder: ProjectFolder,
    private readonly port: LeadStorePort,
  ) {}

  async saveLeadHandoff(
    projectId: string,
    path: string,
    content?: string,
    checkCurrent?: () => void,
  ) {
    return this.port.change(async () => {
      this.port.leadRecord(projectId);
      const file = await this.folder.readIfPresent(projectId, path);
      if (file || content === undefined) return file;
      checkCurrent?.();
      await this.folder.write(projectId, path, content, undefined, checkCurrent);
      return this.folder.read(projectId, path);
    });
  }

  editLeadSegment(
    projectId: string,
    summary: SessionSummary,
    current: () => boolean,
    edit: (segment: LeadSegment, now: number) => LeadSegment,
    heldInput?: () => LeadWake | undefined,
  ): Promise<LeadSegment | undefined> {
    return this.port.change(async () => {
      const record = this.port.find(projectId);
      const ownsLead = () =>
        current() &&
        this.port.find(projectId)?.lead.appSessionId === summary.appSessionId &&
        this.port.find(projectId)?.archivedAt === undefined;
      if (!record || !ownsLead()) return;
      const next = edit(
        currentLeadSegment(record.leadSegment, summary, this.port.now()),
        this.port.now(),
      );
      const input = heldInput?.();
      if (next !== record.leadSegment || input) {
        const inbox =
          input && !record.inbox.some(({ id }) => input.id === id)
            ? [input, ...record.inbox]
            : record.inbox;
        await this.port.replace({ ...record, leadSegment: next, inbox }, () => {
          if (!ownsLead()) throw new Error('The Project lead changed.');
        });
      }
      if (ownsLead()) return next;
    });
  }

  queueLeadChatInput(projectId: string, appSessionId: string, wake: LeadWake): Promise<boolean> {
    return this.port.change(async () => {
      const record = this.port.find(projectId);
      if (!record || record.archivedAt !== undefined || record.lead.appSessionId !== appSessionId)
        return false;
      await this.port.replace({ ...record, inbox: [...record.inbox, wake] });
      return true;
    });
  }

  markLeadWakeDispatch(
    projectId: string,
    appSessionId: string,
    wakeIds: readonly string[],
    attempt: string,
    state: NonNullable<LeadWake['dispatch']>['state'] | 'complete',
    current: () => boolean,
  ) {
    return this.port.change(async () => {
      const record = this.port.find(projectId);
      if (!record || record.lead.appSessionId !== appSessionId || !current()) return;
      const matches = (wake: LeadWake) =>
        wakeIds.includes(wake.id) &&
        (state === 'started' ? !wake.dispatch : wake.dispatch?.id === attempt);
      if (!record.inbox.some(matches)) return;
      const inbox =
        state === 'complete'
          ? record.inbox.filter((wake) => !matches(wake))
          : record.inbox.map((wake) =>
              matches(wake) ? { ...wake, dispatch: { id: attempt, state } } : wake,
            );
      await this.port.replace({ ...record, inbox }, () => {
        if (!current()) throw new Error('The Project wake changed.');
      });
    });
  }
}
