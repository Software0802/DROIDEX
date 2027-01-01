import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  botReach,
  SEALED_PROJECT_ACCESS,
  type ProjectAccess,
  type ProjectAccessChange,
  type ProjectReach,
} from '@droidex/protocol';
import { z } from 'zod';

import type { LibraryReach } from '../library/libraryReach.js';
import { writeFileAtomically } from './atomicWrite.js';
import type { ProjectRecord } from './types.js';

/**
 * Whose tool is asking. The user's own window, phone and Library page are not
 * visitors: nothing is closed to them. A chat is every session that is neither
 * a Project's nor a Bot's Home, also one a Bot or an automation started.
 */
export type Visitor =
  | { by: 'project'; projectId: string }
  | { by: 'bot'; botId: string }
  | { by: 'chat' };

/** A Project a Bot started for the user: every Bot, also a later one, until the user shuts it out. */
export const OPEN_TO_BOTS: ProjectAccess = { ...SEALED_PROJECT_ACCESS, otherBots: 'message' };

export const accessOf = (record: Pick<ProjectRecord, 'access'>): ProjectAccess =>
  record.access ?? SEALED_PROJECT_ACCESS;

/** The one place that says what a visitor may do with a Project. */
export function reachOf(record: Readonly<ProjectRecord>, visitor: Visitor): ProjectReach {
  const access = accessOf(record);
  if (visitor.by === 'bot') return botReach(access, visitor.botId);
  if (visitor.by === 'chat') return 'none';
  return visitor.projectId === record.id
    ? 'message'
    : (access.projects[visitor.projectId] ?? 'none');
}

export function libraryReachOf(
  records: readonly Readonly<ProjectRecord>[],
  visitor: Visitor,
): LibraryReach {
  const reached = records.filter((record) => reachOf(record, visitor) !== 'none');
  const own =
    visitor.by === 'project' ? records.find(({ id }) => id === visitor.projectId) : undefined;
  const uses = own && accessOf(own);
  return {
    projectIds: reached.map(({ id }) => id),
    ...(own && { project: { id: own.id, title: own.name } }),
    ...(visitor.by === 'bot' && { botId: visitor.botId }),
    unowned: uses?.library ?? true,
    personalMemory: uses?.personalMemory ?? true,
    workspaceMemory: uses?.workspaceMemory ?? true,
  };
}

export function changedAccess(access: ProjectAccess, change: ProjectAccessChange): ProjectAccess {
  if (change.kind === 'use') return { ...access, [change.use]: change.enabled };
  const key = change.kind === 'project' ? 'projects' : 'bots';
  const id = change.kind === 'project' ? change.projectId : change.botId;
  const others = Object.fromEntries(Object.entries(access[key]).filter(([known]) => known !== id));
  const next = {
    ...access,
    [key]: change.reach === 'none' ? others : { ...others, [id]: change.reach },
  };
  if (change.kind !== 'bot') return next;
  const closed = (access.closedBots ?? []).filter((known) => known !== id);
  if (change.reach === 'none' && access.otherBots) closed.push(id);
  return { ...next, closedBots: closed.length ? closed : undefined };
}

const savedSchema = z.object({
  /** Whether the Projects from before grants were kept have theirs. */
  upgraded: z.boolean(),
  /** Whether Projects saved while "the rest of your Library" started off were switched on, once. */
  looseFilesOpened: z.boolean().optional(),
  /** The Project of each chat that no record names any more, as after its deletion. */
  formerChats: z.record(z.string(), z.string()),
});

/** `<profile>/projects/access.json`: what is known about access besides each Project's own grants. */
export class ProjectAccessFile {
  private constructor(
    private readonly path: string,
    private saved: z.infer<typeof savedSchema>,
  ) {}

  static async open(root: string): Promise<ProjectAccessFile> {
    const path = join(root, 'access.json');
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      return new ProjectAccessFile(path, { upgraded: false, formerChats: {} });
    }
    try {
      return new ProjectAccessFile(path, savedSchema.parse(JSON.parse(text)));
    } catch (error) {
      // Projects still open, and none is opened to anyone because this file was lost.
      console.error('Project access.json could not be read:', error);
      return new ProjectAccessFile(path, {
        upgraded: true,
        looseFilesOpened: true,
        formerChats: {},
      });
    }
  }

  get upgraded(): boolean {
    return this.saved.upgraded;
  }

  /**
   * The first time, lets every saved Project read the files of no Project: off
   * was how it started, never a choice. True when a record changed; `done`
   * keeps it from running again, so a switch the user turns off stays off.
   */
  openLooseFiles(records: ProjectRecord[]): boolean {
    if (this.saved.looseFilesOpened) return false;
    let changed = false;
    for (const record of records)
      if (record.access && !record.access.library) {
        record.access = { ...record.access, library: true };
        changed = true;
      }
    return changed;
  }

  async looseFilesDone(): Promise<void> {
    if (!this.saved.looseFilesOpened) await this.save({ ...this.saved, looseFilesOpened: true });
  }

  /** The Project a chat was part of, which may be deleted by now. */
  formerProjectOf(appSessionId: string): string | undefined {
    return this.saved.formerChats[appSessionId];
  }

  formerChatsOf(projectId: string): string[] {
    return Object.keys(this.saved.formerChats).filter(
      (chat) => this.saved.formerChats[chat] === projectId,
    );
  }

  async setUpgraded(): Promise<void> {
    await this.save({ ...this.saved, upgraded: true });
  }

  async addFormerChats(chats: ReadonlyMap<string, string>): Promise<void> {
    if (chats.size === 0) return;
    const formerChats = { ...this.saved.formerChats, ...Object.fromEntries(chats) };
    await this.save({ ...this.saved, formerChats });
  }

  private async save(saved: z.infer<typeof savedSchema>): Promise<void> {
    await writeFileAtomically(this.path, `${JSON.stringify(saved, null, 2)}\n`);
    this.saved = saved;
  }
}
