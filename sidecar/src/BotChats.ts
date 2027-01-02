import { randomUUID } from 'node:crypto';
import type { ClientCommand, SessionSummary } from '@droidex/protocol';
import { isBotTranscriptFile } from './history.js';
import type { SessionCreateCommand } from './liveSession.js';
import { botRefusal, commandTarget, isBotSummary, isUserControl } from './ownedSession.js';
import type { LiveSession } from './SessionLifecycle.js';
import type { SessionRegistry } from './SessionRegistry.js';

/** Which chats are the Bot's: a Home segment or a child, live, restored or still launching. */
export class BotChats {
  /** Ids held before their session exists. */
  private readonly reserved = new Set<string>();
  /** Bot chats on screen: kept apart from ordinary chats so viewing one neither warms nor holds it open. */
  private onScreen: ReadonlySet<string> = new Set();
  /** Keeps Bot automation ownership available from session creation before adoptSession persists it. */
  private readonly pendingAutomations = new Map<
    string,
    { botId: string; files: readonly string[] }
  >();
  /** Wired once Automations and Bots load. */
  ownerOf?: (appSessionId: string) => string | undefined;
  ownFolder?: (botId: string) => string | undefined;
  serveAutomation?: (botId: string) => { guidance: string };
  automationOwner?: (appSessionId: string) => string | undefined;
  automationFiles?: (appSessionId: string) => readonly string[];

  constructor(private readonly registry: SessionRegistry<LiveSession>) {}

  /** Holds `id` as the Bot's before its session exists; the returned call lets it go. */
  reserve(id: string): () => void {
    this.reserved.add(id);
    return () => this.reserved.delete(id);
  }

  /** Tracks a Bot-owned automation session while it opens; dropped if the session never registers. */
  startChat(
    command: SessionCreateCommand,
    bot: { botId: string; files?: readonly string[] } | undefined,
    create: (cmd: SessionCreateCommand, id?: string) => Promise<void>,
  ): Promise<void> {
    if (!bot) return create(command);
    const id = randomUUID();
    const cmd = { ...command, automationBotId: bot.botId };
    return this.withTrackedAutomation(id, bot.botId, bot.files, () => create(cmd, id));
  }

  private async withTrackedAutomation(
    id: string,
    botId: string,
    files: readonly string[] | undefined,
    open: () => Promise<void>,
  ): Promise<void> {
    this.pendingAutomations.set(id, { botId, files: files ?? [] });
    try {
      await open();
    } finally {
      if (!this.registry.resolveSummary(id)) this.pendingAutomations.delete(id);
    }
  }

  /** Bot chats currently visible in the window. */
  get onScreenIds(): ReadonlySet<string> {
    return this.onScreen;
  }

  /** Separates Bot chats from ordinary visible/focused chats for background work accounting. */
  splitVisible(cmd: Extract<ClientCommand, { type: 'app.backgroundWork' }>) {
    const botChats = new Set(cmd.visibleAppSessionIds.filter((id) => this.has(id)));
    this.onScreen = botChats;
    return {
      focused: botChats.has(cmd.focusedAppSessionId ?? '') ? null : cmd.focusedAppSessionId,
      visible: cmd.visibleAppSessionIds.filter((id) => !botChats.has(id)),
    };
  }

  /** Throws when a command from a window or ordinary tool names a Bot chat. */
  refuseTarget(
    cmd: ClientCommand,
    whenBootReconciled: () => Promise<void>,
  ): Promise<void> | undefined {
    const target = commandTarget(cmd);
    if (target === undefined || isUserControl(cmd)) return;
    const refuse = () => {
      if (this.has(target)) throw new Error(botRefusal(cmd));
    };
    if (this.registry.resolveSummary(target) || cmd.type.startsWith('browser.')) refuse();
    else return whenBootReconciled().then(refuse);
  }

  /** Resolves the owning Bot of an automation run session, checking persisted origins if needed. */
  async resolveAutomationBotId(
    id: string,
    persisted: (appSessionId: string) => Promise<string | undefined>,
  ): Promise<string | undefined> {
    return this.automationBotIdOf(id) ?? (await persisted(id));
  }

  automationBotIdOf(id: string): string | undefined {
    return this.pendingAutomations.get(id)?.botId ?? this.automationOwner?.(id);
  }

  automationFilesOf(id: string): readonly string[] {
    return this.pendingAutomations.get(id)?.files ?? this.automationFiles?.(id) ?? [];
  }

  /** Whether `id` names a Bot chat, with or without a summary to show for it. */
  has(id: string): boolean {
    if (this.reserved.has(id)) return true;
    const summary = this.registry.resolveSummary(id);
    if (summary !== undefined) return this.owns(summary);
    return this.registry.isPersistedBotSession(id) || isBotTranscriptFile(id);
  }

  owns(summary: SessionSummary): boolean {
    return isBotSummary(summary) || this.reserved.has(summary.appSessionId);
  }

  /** Whether a Bot chat works in this folder, so the checkout is the Bot's to release or move. */
  worksIn(cwd: string): boolean {
    return this.registry.summariesWithin(cwd).some((chat) => this.owns(chat));
  }

  /** Every id a Bot chat answers to, so ordinary search and native listing skip them before limits. */
  aliases(): string[] {
    const ids = new Set<string>([...this.reserved, ...this.registry.persistedBotAliases()]);
    for (const chat of this.registry.listSummaries().sessions) {
      if (this.owns(chat)) addSummaryAliases(ids, chat);
    }
    return [...ids];
  }

  /** Every id of Bot chats and every summary outside `shown`, for search exclusion before limits. */
  hiddenFromSearch(shown: ReadonlySet<string>): string[] {
    const ids = new Set(this.aliases());
    for (const chat of this.registry.listSummaries().sessions) {
      if (!shown.has(chat.appSessionId)) addSummaryAliases(ids, chat);
    }
    return [...ids];
  }
}

function addSummaryAliases(ids: Set<string>, chat: SessionSummary): void {
  ids.add(chat.appSessionId);
  if (chat.providerSessionId) ids.add(chat.providerSessionId);
  if (chat.resumeId) ids.add(chat.resumeId);
  for (const oldId of chat.compactedFromProviderSessionIds ?? []) ids.add(oldId);
}
