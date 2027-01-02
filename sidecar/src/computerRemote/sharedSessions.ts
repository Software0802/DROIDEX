import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { z } from 'zod';
import type { ServerEvent, SessionSummary, TranscriptEvent } from '@droidex/protocol';
import type { SharedChat, SharedText } from '../../../packages/remote/src/computers.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const aclSchema = z.object({ enabled: z.boolean(), ids: z.array(z.string()) });

const requestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('catalog') }),
  z.object({ type: z.literal('enable'), enabled: z.boolean() }),
  z.object({ type: z.literal('share'), id: z.string(), shared: z.boolean() }),
  z.object({ type: z.literal('history'), id: z.string(), cursor: z.string().optional() }),
]);
export type SessionRequest = z.infer<typeof requestSchema>;

const parentRequest = z.object({
  type: z.literal('computerRemote.request'),
  id: z.string(),
  command: requestSchema,
});

export function connectSharedSessions(sessions: SharedSessions): void {
  process.on('message', (message: unknown) => {
    if (typeof message !== 'object' || !message || !('type' in message)) return;
    if (message.type !== 'computerRemote.request') return;
    const request = parentRequest.safeParse(message);
    if (!request.success) return;
    const { id, command } = request.data;
    void sessions.request(command).then(
      (reply) => process.send?.({ type: 'computerRemote.reply', id, reply }),
      () => process.send?.({ type: 'computerRemote.reply', id }),
    );
  });
}

export type SessionPush =
  | { type: 'access'; enabled: boolean; sharedIds: string[]; chats: SharedChat[] }
  | { type: 'chat'; chat: SharedChat }
  | { type: 'text'; id: string; text: SharedTranscriptPiece };

export interface SharedTranscriptPiece extends SharedText {
  eventId: string;
}

export type SharedHistory = { messages: SharedTranscriptPiece[]; olderCursor?: string };

interface Options {
  file: string;
  ready: () => Promise<void>;
  summary: (id: string) => SessionSummary | undefined;
  waiting: (id: string) => boolean;
  history: (id: string, cursor?: string) => Promise<{
    events: TranscriptEvent[];
    olderCursor?: string;
  }>;
  publish: (update: SessionPush) => void;
}

function projectText(
  event: TranscriptEvent,
  appSessionId: string,
): SharedTranscriptPiece | undefined {
  if (
    event.appSessionId !== appSessionId ||
    event.role !== 'primary' ||
    event.kind !== 'text' ||
    event.transient ||
    event.unsent ||
    !event.text
  )
    return undefined;
  return {
    eventId: event.id,
    id: event.textUpdate?.messageId ?? event.id,
    author: event.author === 'user' || event.sourceSessionId === 'user' ? 'user' : 'assistant',
    text: event.text,
    update: event.textUpdate?.kind,
  };
}

export class SharedSessions {
  private enabled = false;
  private ids = new Set<string>();
  private revision = 0;
  private writes = Promise.resolve();
  private opening: Promise<void> | undefined;
  private watching = false;

  constructor(private readonly options: Options) {}

  private open(): Promise<void> {
    return (this.opening ??= readFile(this.options.file, 'utf8').then(
      (contents) => {
        const acl = aclSchema.parse(JSON.parse(contents));
        this.enabled = acl.enabled;
        this.ids = new Set(acl.ids);
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    ));
  }

  private summary(id: string): SessionSummary | undefined {
    const summary = this.options.summary(id);
    if (
      summary?.appSessionId === id &&
      summary.sessionPurpose === 'chat' &&
      !summary.botTools &&
      (!summary.projectTools || summary.projectTools.startsWith('lead-'))
    )
      return summary;
    return undefined;
  }

  private chat(id: string): SharedChat | undefined {
    if (!this.enabled || !this.ids.has(id)) return undefined;
    const summary = this.summary(id);
    if (!summary) return undefined;
    const workspacePath = summary.workspaceKind === 'none' ? '' : summary.cwd;
    const workspace =
      (process.platform === 'win32' ? win32 : posix).basename(workspacePath) || 'No workspace';
    return {
      appSessionId: id,
      title: summary.title.slice(0, 240) || 'New chat',
      workspace: workspace.slice(0, 160),
      workspaceId: createHash('sha256').update(workspacePath).digest('base64url'),
      updatedAt: summary.updatedAt,
      waitingForWindows: this.options.waiting(id),
    };
  }

  private catalog(): Extract<SessionPush, { type: 'access' }> {
    const sharedIds = [...this.ids];
    const chats = this.enabled
      ? sharedIds.flatMap((id) => {
          const chat = this.chat(id);
          return chat ? [chat] : [];
        })
      : [];
    return { type: 'access', enabled: this.enabled, sharedIds, chats };
  }

  private publishCatalog() {
    if (this.watching) this.options.publish(this.catalog());
  }

  private change(enabled: boolean, id?: string, shared?: boolean): Promise<void> {
    const operation = this.writes.then(async () => {
      await this.open();
      const nextIds = new Set(this.ids);
      if (id !== undefined) {
        if (!this.enabled || !this.summary(id)) return;
        if (shared) nextIds.add(id);
        else nextIds.delete(id);
        enabled = this.enabled;
      }
      if (!enabled || shared === false) {
        this.revision++;
        this.enabled = enabled;
        this.ids = nextIds;
        this.publishCatalog();
      }
      await writeFileAtomically(this.options.file, JSON.stringify({ enabled, ids: [...nextIds] }));
      if (enabled && shared !== false) {
        this.revision++;
        this.enabled = true;
        this.ids = nextIds;
        this.publishCatalog();
      }
    });
    this.writes = operation.catch(() => undefined);
    return operation;
  }

  async request(command: SessionRequest): Promise<SessionPush | SharedHistory> {
    await this.open();
    switch (command.type) {
      case 'catalog':
        await this.options.ready();
        this.watching = true;
        return this.catalog();
      case 'enable':
        await this.change(command.enabled);
        return this.catalog();
      case 'share':
        await this.options.ready();
        await this.change(this.enabled, command.id, command.shared);
        return this.catalog();
      case 'history': {
        const revision = this.revision;
        if (!this.chat(command.id)) throw new Error('Chat is unavailable.');
        const { events, olderCursor } = await this.options.history(command.id, command.cursor);
        if (revision !== this.revision || !this.chat(command.id))
          throw new Error('Chat is unavailable.');
        return {
          messages: events.flatMap((event) => {
            const text = projectText(event, command.id);
            return text ? [text] : [];
          }),
          olderCursor,
        };
      }
    }
  }

  created(summary: SessionSummary): void {
    if (summary.sessionPurpose !== 'chat') return;
    void this.change(false, summary.appSessionId, true).catch(() => {
      console.error('Could not save the Remote setting for a new chat.');
    });
  }

  observe(event: ServerEvent): void {
    if (!this.watching || !this.enabled) return;
    if (event.type === 'event.appended') {
      const id = event.event.appSessionId;
      if (this.chat(id)) {
        const text = projectText(event.event, id);
        if (text) this.options.publish({ type: 'text', id, text });
      }
      return;
    }
    const id =
      event.type === 'session.updated'
        ? event.session.appSessionId
        : event.type === 'approval.requested'
          ? event.request.appSessionId
          : event.type === 'question.requested'
            ? event.question.appSessionId
            : event.type === 'interaction.cancelled' ||
                event.type === 'question.answered' ||
                event.type === 'session.closed'
              ? event.appSessionId
              : undefined;
    if (!id || !this.ids.has(id)) return;
    const chat = this.chat(id);
    if (chat) this.options.publish({ type: 'chat', chat });
    else this.publishCatalog();
  }
}
