import { realpathSync } from 'node:fs';
import {
  PROVIDER_KINDS,
  type ProjectUsage,
  type ProviderKind,
  type SessionSummary,
} from '@droidex/protocol';

import { canonicalPath } from '../filesystemPaths.js';
import type { PersistedChildSession } from '../history.js';
import { droidUsageSessionId } from '../usage/DroidSettingsFile.js';
import type { UsageWorkerSessions } from '../usage/UsageWorkerProtocol.js';
import type { ProjectService } from './ProjectService.js';

export interface ProjectUsagePort {
  chats(): readonly SessionSummary[];
  subagents(appSessionId: string): readonly PersistedChildSession[];
  transcriptPath(providerSessionId: string): string | undefined;
  ledger(sessionIds: string[]): Promise<UsageWorkerSessions>;
}

/** Whose spending a chat's is: the lead's, a task's by id, or a chat no task can be named for. */
interface Chat {
  part: string;
  harness?: ProviderKind;
  recorded: boolean;
}

type ProjectChats = Pick<ProjectService, 'find' | 'formerChatsOf' | 'projectIdOfChat'>;

const ledgerName = (harness: ProviderKind) => (harness === 'claude' ? 'claude-code' : harness);

/** Every chat that ran for the Project, and no other Project's or Bot's. */
function chatsOf(
  projects: ProjectChats,
  projectId: string,
  summaries: ReadonlyMap<string, SessionSummary>,
) {
  const record = projects.find(projectId);
  if (!record) throw new Error('That Project no longer exists.');
  const chats = new Map<string, Chat>();
  const add = (appSessionId: string | undefined, part: string, harness?: ProviderKind) => {
    if (appSessionId && !chats.has(appSessionId))
      chats.set(appSessionId, { part, harness, recorded: false });
  };
  for (const lead of [record.lead, ...(record.earlierLeads ?? [])])
    add(lead.appSessionId, 'lead', lead.provider);
  // A restarted worker opens a new chat in the same worktree, which still names its task.
  const worktrees = new Map<string, string>();
  for (const task of record.tasks) {
    for (const worker of task.workers) {
      add(worker.appSessionId, task.id, worker.harness);
      if (worker.worktree) worktrees.set(canonicalPath(worker.worktree), task.id);
    }
    add(task.rescue?.appSessionId, task.id);
  }
  const former = new Set(projects.formerChatsOf(projectId));
  // Chats replaced before DROIDEX kept that list are still known by their worktree.
  for (const chat of summaries.values())
    if (chat.projectTools && worktrees.has(chat.cwd)) former.add(chat.appSessionId);
  for (const appSessionId of former) {
    if ((projects.projectIdOfChat(appSessionId) ?? projectId) !== projectId) continue;
    const chat = summaries.get(appSessionId);
    add(appSessionId, (chat && worktrees.get(chat.cwd)) ?? 'earlier', chat?.provider);
  }
  return chats;
}

/** The ledger files Droid's usage under its settings file, every other harness's under its own id. */
function ledgerSessionId(harness: ProviderKind | undefined, id: string, port: ProjectUsagePort) {
  if (harness !== 'droid') return id;
  const transcript = port.transcriptPath(id);
  if (!transcript) return undefined;
  try {
    return droidUsageSessionId(realpathSync(transcript.replace(/\.jsonl$/, '.settings.json')));
  } catch {
    // No settings file, so the chat has no record.
    return undefined;
  }
}

/** Each ledger session under the one chat it belongs to, so nothing is counted twice. */
function ledgerSessions(
  chats: Map<string, Chat>,
  summaries: ReadonlyMap<string, SessionSummary>,
  port: ProjectUsagePort,
) {
  const sessions = new Map<string, Chat>();
  for (const [appSessionId, chat] of chats) {
    const summary = summaries.get(appSessionId);
    chat.harness = summary?.provider ?? chat.harness;
    const ids = [
      // Codex logs under its thread id, which only the resume handle holds.
      summary?.resumeId,
      summary?.providerSessionId ?? appSessionId,
      ...(summary?.compactedFromProviderSessionIds ?? []),
      ...port
        .subagents(appSessionId)
        .flatMap((child) => [child.providerSessionId, ...(child.previousProviderSessionIds ?? [])]),
    ];
    for (const id of ids) {
      const key = id && ledgerSessionId(chat.harness, id, port);
      if (key && !sessions.has(key)) sessions.set(key, chat);
    }
  }
  return sessions;
}

const sum = (a: number | null, b: number | null) =>
  a === null && b === null ? null : (a ?? 0) + (b ?? 0);

export async function readProjectUsage(
  projects: ProjectChats,
  projectId: string,
  port: ProjectUsagePort,
): Promise<ProjectUsage> {
  // Read once: a Project can have hundreds of chats among thousands.
  const summaries = new Map(port.chats().map((chat) => [chat.appSessionId, chat]));
  const chats = chatsOf(projects, projectId, summaries);
  const sessions = ledgerSessions(chats, summaries, port);
  const { rows, sync } = await port.ledger([...sessions.keys()]);
  let total: number | null = null;
  let partial = false;
  const agents = new Map<ProviderKind, number | null>();
  const parts = new Map<string, number | null>();
  const models = new Map<string, ProjectUsage['models'][number]>();
  for (const row of rows) {
    const chat = sessions.get(row.sessionId);
    const harness = PROVIDER_KINDS.find((kind) => ledgerName(kind) === row.harnessId);
    if (!chat || !harness || (chat.harness && chat.harness !== harness)) continue;
    chat.recorded = true;
    // Input already holds the cache counts and output the reasoning count.
    const tokens = sum(row.inputTokens, row.outputTokens);
    partial ||= row.uncounted > 0;
    total = sum(total, tokens);
    agents.set(harness, sum(agents.get(harness) ?? null, tokens));
    parts.set(chat.part, sum(parts.get(chat.part) ?? null, tokens));
    const key = `${harness}\0${row.model ?? ''}`;
    models.set(key, {
      harness,
      model: row.model,
      tokens: sum(models.get(key)?.tokens ?? null, tokens),
    });
  }
  // A harness or a task that ran and left no record is named, never counted as zero.
  for (const { part, harness } of chats.values()) {
    if (!parts.has(part)) parts.set(part, null);
    if (harness && !agents.has(harness)) agents.set(harness, null);
  }
  return {
    sync,
    total,
    partial,
    unrecorded: [...chats.values()].filter((chat) => !chat.recorded).length,
    agents: [...agents].map(([harness, tokens]) => ({ harness, tokens })),
    models: [...models.values()],
    parts: [...parts].map(([part, tokens]) => ({ part, tokens })),
  };
}
