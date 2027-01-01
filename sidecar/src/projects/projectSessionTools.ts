import { randomUUID } from 'node:crypto';
import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';
import type { ProjectToolSet, ServerEvent, SessionSummary } from '@droidex/protocol';

import { isSlashCommand } from '../providers/catalog.js';
import { DEFAULT_PROVIDER } from '../providers/providerKind.js';

import type { ProjectRole } from './projectMcpPolicy.js';
import { privateState } from './projectMessages.js';
import type { ProjectRecord } from './types.js';

const ROLES = ['lead', 'worker', 'rescue'] as const;
const TOOL_SETS: Record<ProjectRole['role'], ProjectToolSet> = {
  lead: 'lead-13',
  worker: 'worker-6',
  rescue: 'rescue-1',
};

export function projectToolSet(role: ProjectRole['role']): ProjectToolSet {
  return TOOL_SETS[role];
}

/** The role a session was given its Project tools for, read from its summary. */
export function projectToolRole(
  session: Pick<SessionSummary, 'projectTools'>,
): ProjectRole['role'] | undefined {
  const { projectTools } = session;
  if (!projectTools) return undefined;
  return ROLES.find((role) => projectTools.startsWith(`${role}-`));
}

/** The `droidex-project` server one session is served; a listener except on Codex. */
export type ProjectMcpServerResource = SdkMcpServer & {
  start(): Promise<McpServerConfig>;
  close(): Promise<void>;
};

export interface ProjectSessionRef {
  readonly id: string;
  readonly clientRef?: string;
  isCurrent(): boolean;
}

export interface WorkerPortUse {
  extraEnv: Readonly<Record<string, string>>;
  release: () => void;
}

interface LeadRecovery {
  packetText: string;
  confirmDelivery: () => Promise<void>;
}

export interface LeadChatInput {
  attachments?: { artifactId: string; version: number }[];
  mentions?: import('@droidex/protocol').ProviderMention[];
  fileBlock?: import('@droidex/protocol').PromptFileBlock;
  steerId?: string;
}

export interface LeadTurnInput {
  id: string;
  text: string;
  chatInput: LeadChatInput;
}

export function projectLeadInput(
  summary: SessionSummary | undefined,
  id: string,
  framed: { text: string; fileBlock?: LeadChatInput['fileBlock'] },
  command: Pick<LeadChatInput, 'mentions' | 'steerId'>,
  attachments?: readonly { artifactId: string; version: number }[],
): LeadTurnInput | undefined {
  if (!summary || projectToolRole(summary) !== 'lead') return;
  return {
    id,
    text: framed.text,
    chatInput: {
      attachments: attachments?.map(({ artifactId, version }) => ({ artifactId, version })),
      fileBlock: framed.fileBlock,
      mentions: command.mentions,
      steerId: command.steerId,
    },
  };
}

export interface LeadTurnBoundary {
  input?: LeadTurnInput;
  summary(): SessionSummary;
  current(): boolean;
  canRotate(): boolean;
  rotate(
    prepareCommit: (providerSessionId: string) => Promise<void>,
    ownsLead: () => boolean,
  ): Promise<boolean>;
}

export interface LeadContinuity {
  packetText?: string;
  onDispatch?: () => Promise<void>;
  onAccepted?: () => Promise<void>;
  onSucceeded?: () => Promise<void>;
  confirmDelivery?: () => Promise<void>;
}

/** How the session layer learns a session's Project role and gets the tools for it. */
export interface ProjectSessionTools {
  /**
   * The role comes from the chat's launch while it opens, and from Project
   * membership after. `session.id` is read when a tool runs, because a new
   * chat learns its id only after its servers start.
   */
  serve(session: ProjectSessionRef): Promise<
    | {
        caller: ProjectRole;
        server: ProjectMcpServerResource;
        retainWorkerPorts?: () => Promise<WorkerPortUse | undefined>;
      }
    | undefined
  >;
  /** Whether a turn the chat was running when DROIDEX stopped may continue on its own. */
  mayContinue(appSessionId: string, projectTools: ProjectToolSet): Promise<boolean>;
  /** Why the Project worker cannot take a manual turn. */
  refusedTurn(appSessionId: string, projectTools: ProjectToolSet): string | undefined;
  /**
   * The user submitted a message into an open chat; for a Project lead this
   * immediately freezes and persists any new restriction before delivery/wake.
   */
  onUserMessageSubmitted?(appSessionId: string, text: string, messageId?: string): void;
  /**
   * Prepares an optional required state recovery packet to attach to an open-chat user turn
   * when the Project lead is unconfirmed (e.g. after compaction/cold-start) or uses an
   * unreliable compaction signal, returning a confirmation callback invoked once delivered.
   */
  prepareLeadUserTurn?(
    appSessionId: string,
    text: string,
    messageId: string,
  ): Promise<LeadRecovery | undefined> | undefined;
  /** The lead's session compacted; invalidate its delivery cursor before any further controlled write. */
  onSessionCompacted?(appSessionId: string, completionId?: string): void;
  beforeLeadTurn?(
    boundary: LeadTurnBoundary,
    emergency?: boolean,
  ): Promise<LeadContinuity | undefined>;
  queueLeadInput?(
    appSessionId: string,
    id: string,
    text: string,
    input: LeadChatInput,
  ): Promise<boolean>;
  leadTurnSucceeded?(summary: SessionSummary, isCurrent: () => boolean): Promise<void>;
  /** The user typed into a chat; a lead may pass these words on as the user's. */
  heardUser(appSessionId: string, text: string, messageId?: string): void;
}

/**
 * What a typed turn owes its chat's Project: the words are noted before anything
 * waits, and a lead that needs its state again gets it ahead of them. `ready` is
 * absent for any other chat, whose message then goes without waiting. A command
 * takes nothing ahead of it.
 */
export function projectUserTurn(
  tools: ProjectSessionTools | undefined,
  appSessionId: string,
  text: string,
) {
  const messageId = randomUUID();
  tools?.onUserMessageSubmitted?.(appSessionId, text, messageId);
  let recovery: LeadRecovery | undefined;
  let confirmed: Promise<void> | undefined;
  const prepare = () =>
    isSlashCommand(text)
      ? undefined
      : tools?.prepareLeadUserTurn?.(appSessionId, text, messageId)?.then((found) => {
          recovery = found;
        });
  return {
    messageId,
    prepare,
    frame: (prompt: string) =>
      recovery ? `${privateState(recovery.packetText)}\n\n${prompt}` : prompt,
    delivered: (to: string) => {
      tools?.heardUser(to, text, messageId);
      confirmed = recovery?.confirmDelivery();
    },
    settled: async () => {
      await confirmed;
    },
  };
}

/** Droid reports compaction itself; other agents only show it in their timeline. */
export function noteTimelineCompaction(
  tools: ProjectSessionTools | undefined,
  event: ServerEvent,
  summaryOf: (appSessionId: string) => SessionSummary | undefined,
) {
  if (event.type !== 'event.appended' || event.event.kind !== 'compaction') return;
  const summary = summaryOf(event.event.appSessionId);
  const row = event.event;
  if (!summary || row.role !== 'primary' || row.sourceSessionId !== row.appSessionId) return;
  if (summary.provider !== DEFAULT_PROVIDER) tools?.onSessionCompacted?.(row.appSessionId);
  else if (row.id.startsWith(`compaction-${row.appSessionId}-`))
    tools?.onSessionCompacted?.(row.appSessionId, row.id);
}

/** Archived Projects grant no tools. Their worker chats remain history-only. */
export function roleByMembership(
  records: readonly Readonly<ProjectRecord>[],
  appSessionId: string,
): ProjectRole | undefined {
  if (!appSessionId) return undefined;
  for (const record of records) {
    if (record.archivedAt !== undefined) continue;
    if (record.lead.appSessionId === appSessionId) return { projectId: record.id, role: 'lead' };
    for (const task of record.tasks) {
      if (task.rescue?.appSessionId === appSessionId)
        return { projectId: record.id, role: 'rescue', taskId: task.id };
      const worker = task.workers.find((entry) => entry.appSessionId === appSessionId);
      if (worker)
        return { projectId: record.id, role: 'worker', taskId: task.id, workerId: worker.id };
    }
  }
  return undefined;
}
