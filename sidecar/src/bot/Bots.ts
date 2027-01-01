import { readdir } from 'node:fs/promises';
import type { BotRosterEntry, BotServerEvent, BotToolRole, ServerEvent } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import type { BotPlace, BotRuntime } from './BotRuntime.js';
import { BotMutationError, BotService, type BotPeers } from './BotService.js';
import { setTidySchedule } from './botTidy.js';
import { botStoreDirectory, FIRST_BOT_FILE, newBotRecord, type BotRecord } from './botStore.js';
import type { RemindersAhead } from './reminders.js';

/** A later Bot's file is named after it. */
const BOT_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/;
const GONE = 'That Bot was removed.';

export interface BotsDependencies {
  historyDirectory: string;
  publish: (event: BotServerEvent) => void;
  limits?: Parameters<typeof BotService.open>[2];
  createRuntime: (service: BotService, place: BotPlace) => BotRuntime;
  /** Turns off what a removed Bot scheduled, for the user to decide about. */
  disableAutomations: (botId: string) => Promise<void>;
  keepAwake: (isOn: boolean) => void;
}

export interface OpenBot {
  runtime: BotRuntime;
  service: BotService;
}

type Entry = OpenBot | { error: string };

export interface NewBot {
  name: string;
  role: string;
  appearance: string;
}

/**
 * Every Bot of this DROIDEX, each with its own store, service and runtime, so
 * that one Bot's code never holds what another saved. It only finds the Bot a
 * command or a session belongs to; nothing falls back to another Bot.
 */
export class Bots {
  private readonly entries = new Map<string, Entry>();
  private firstId = '';
  private readonly peers: BotPeers;
  private readonly awake = new Set<string>();

  private constructor(private readonly d: BotsDependencies) {
    this.peers = {
      queue: { tail: Promise.resolve() },
      others: (service) =>
        this.open()
          .filter((bot) => bot.service !== service)
          .map((bot) => bot.service.peek((record) => record)),
    };
  }

  /** One saved file that cannot be read leaves only its own Bot out. */
  static async load(dependencies: BotsDependencies): Promise<Bots> {
    const bots = new Bots(dependencies);
    await bots.add(FIRST_BOT_FILE);
    const names = await readdir(botStoreDirectory(dependencies.historyDirectory));
    for (const name of names.filter((name) => BOT_FILE.test(name)).sort()) await bots.add(name);
    return bots;
  }

  /** Starts each Bot, and finishes the removals a quit cut short. */
  async start(): Promise<void> {
    await Promise.all(
      [...this.entries].map(async ([botId, entry]) => {
        if ('error' in entry) return;
        try {
          if (entry.service.peek(({ removing }) => removing))
            await this.finishRemoval(botId, entry);
          else await entry.runtime.start();
        } catch (error) {
          console.error(`Bot ${botId} did not start:`, error);
        }
      }),
    );
  }

  roster(): BotRosterEntry[] {
    const rows: BotRosterEntry[] = [];
    for (const [botId, entry] of this.entries) {
      const isFirst = botId === this.firstId;
      if ('error' in entry) {
        rows.push({
          botId,
          isFirst,
          pinnedAt: null,
          notifies: true,
          createdAt: 0,
          error: entry.error,
        });
        continue;
      }
      const record = entry.service.peek((record) => record);
      if (record.removing) continue;
      rows.push({
        botId,
        isFirst,
        pinnedAt: record.pinnedAt === undefined ? (isFirst ? 0 : null) : record.pinnedAt,
        notifies: record.notifies ?? true,
        createdAt: record.createdAt ?? 0,
      });
    }
    return rows.sort(
      (left, right) =>
        Number(right.isFirst) - Number(left.isFirst) || left.createdAt - right.createdAt,
    );
  }

  /** DROIDEX's own Bot, unless its file could not be read. */
  get first(): string | undefined {
    const entry = this.entries.get(this.firstId);
    return entry && !('error' in entry) ? this.firstId : undefined;
  }

  /** The Bot a command names. One that did not start gets another try. */
  async get(botId: string): Promise<OpenBot> {
    const entry = this.find(botId);
    await entry.runtime.start();
    return entry;
  }

  async create({ name, role, appearance }: NewBot): Promise<string> {
    const record = this.newRecord(name, role, appearance);
    const entry = await this.add(`${record.botId}.json`, () => record);
    if ('error' in entry) throw new BotMutationError('refused', entry.error);
    this.publishRoster();
    await entry.runtime.start();
    return record.botId;
  }

  async place(botId: string, place: { pinned?: boolean; notifies?: boolean }): Promise<void> {
    await this.find(botId).service.setPlace(place);
    this.publishRoster();
  }

  async remove(botId: string): Promise<void> {
    if (botId === this.firstId)
      throw new BotMutationError('refused', 'DROIDEX’s own Bot cannot be removed.');
    const entry = this.find(botId);
    await entry.service.markRemoving();
    this.publishRoster();
    await this.finishRemoval(botId, entry);
  }

  /** The Bot a chat is or was part of. */
  ownerOf(appSessionId: string): string | undefined {
    return this.open()
      .find(({ runtime }) => runtime.owns(appSessionId))
      ?.service.peek(({ botId }) => botId);
  }

  /** What a Bot session opens with, from the Bot it belongs to. */
  serve(appSessionId: string, role: BotToolRole) {
    const owner = this.live().find(({ runtime }) => runtime.owns(appSessionId));
    if (!owner) throw new Error('No Bot owns this chat, so it was not opened.');
    return owner.runtime.serve(appSessionId, role);
  }

  // Each runtime answers only for what its own record holds, so all of them hear these.
  observe(event: ServerEvent): void {
    for (const { runtime } of this.live()) runtime.observe(event);
  }

  chatTurnEnded(chat: string, reply: string, error?: string): void {
    for (const { runtime } of this.live()) runtime.chatTurnEnded(chat, reply, error);
  }

  allowStep(chat: string, approval: ProviderApprovalRequest): boolean {
    return this.live().some(({ runtime }) => runtime.allowStep(chat, approval));
  }

  /** What the Bot this session belongs to saved and works in. */
  dataOf(chat: string) {
    return this.live()
      .find(({ runtime }) => runtime.owns(chat))
      ?.service.ownData();
  }

  autonomyOf(chat: string) {
    return this.live()
      .find(({ runtime }) => runtime.owns(chat))
      ?.runtime.permissionLevel();
  }

  consumeGrant(chat: string, approval: ProviderApprovalRequest): Promise<boolean> | undefined {
    return this.live()
      .find(({ runtime }) => runtime.owns(chat))
      ?.runtime.consumeGrant(chat, approval);
  }

  chatsSeen(chats: readonly string[]): void {
    for (const { runtime } of this.live()) runtime.news.seen(chats);
  }

  projectChanged(projectId: string): void {
    for (const { runtime } of this.live()) runtime.news.projectChanged(projectId);
  }

  wakesDue(): number {
    return this.live().reduce((sum, { runtime }) => sum + runtime.wakesDue(), 0);
  }

  /** What the user would miss with DROIDEX closed, over all Bots. */
  remindersAhead(): RemindersAhead | undefined {
    const ahead = this.live().flatMap(({ runtime }) => runtime.remindersAhead() ?? []);
    if (ahead.length < 2) return ahead.at(0);
    return {
      from: `${String(ahead.length)} Bots`,
      count: ahead.reduce((sum, { count }) => sum + count, 0),
      next: Math.min(...ahead.map(({ next }) => next)),
    };
  }

  stop(): void {
    for (const { runtime } of this.open()) runtime.stop();
  }

  async settled(): Promise<void> {
    await Promise.all(this.open().map(({ runtime }) => runtime.settled()));
  }

  async idle(): Promise<void> {
    await Promise.all(this.open().map(({ service }) => service.idle()));
  }

  private open(): OpenBot[] {
    return [...this.entries.values()].flatMap((entry) => ('error' in entry ? [] : entry));
  }

  /** The ones that are not being removed. */
  private live(): OpenBot[] {
    return this.open().filter(({ service }) => !service.peek(({ removing }) => removing));
  }

  private find(botId: string): OpenBot {
    const entry = this.entries.get(botId);
    if (!entry) throw new BotMutationError('not-found', GONE);
    if ('error' in entry) throw new BotMutationError('refused', entry.error);
    if (entry.service.peek(({ removing }) => removing))
      throw new BotMutationError('not-found', GONE);
    return entry;
  }

  private async add(file: string, create?: () => BotRecord): Promise<Entry> {
    const named = BOT_FILE.exec(file)?.[1];
    let entry: Entry;
    let botId = named ?? 'bot';
    try {
      // It exists only once its service does, whose first batches it need not hear.
      let runtime: BotRuntime | undefined = undefined;
      const service = await BotService.open(
        this.d.historyDirectory,
        (batch) => {
          this.d.publish(batch);
          runtime?.committed();
        },
        this.d.limits,
        { file, peers: this.peers, create },
      );
      botId = service.peek((record) => record.botId);
      // A copy of another Bot's file would otherwise answer for it.
      if (named !== undefined && botId !== named)
        throw new Error(`${file} holds another Bot than its name says.`);
      runtime = this.d.createRuntime(service, this.placeOf(botId, file === FIRST_BOT_FILE));
      entry = { service, runtime };
    } catch (error) {
      console.error(`Bot could not load ${file}:`, error);
      if (named !== undefined) botId = named;
      entry = { error: errMsg(error) };
    }
    if (file === FIRST_BOT_FILE) this.firstId = botId;
    this.entries.set(botId, entry);
    return entry;
  }

  private placeOf(botId: string, isFirst: boolean): BotPlace {
    return {
      botId,
      isFirst,
      folderSuffix: isFirst ? '' : `-${botId.slice(0, 8)}`,
      keepAwake: (isOn) => {
        const was = this.awake.size > 0;
        if (isOn) this.awake.add(botId);
        else this.awake.delete(botId);
        if (this.awake.size > 0 !== was) this.d.keepAwake(!was);
      },
    };
  }

  /** A new Bot starts with the accounts the first one may use, and none of what it saved. */
  private newRecord(name: string, role: string, appearance: string): BotRecord {
    const record = newBotRecord();
    record.delegation.autonomy = 'off';
    record.delegation.anyFolder = false;
    // A new Bot tidies its memory on its own; one that was there before does not until asked.
    setTidySchedule(record, 3, Date.now());
    const first = this.entries.get(this.firstId);
    if (first && !('error' in first)) {
      const { delegation } = first.service.peek((record) => record);
      record.delegation = {
        ...structuredClone(delegation),
        revision: 0,
        workspaces: [],
        anyFolder: false,
        autonomy: 'off',
        extraUsage: false,
      };
    }
    record.createdAt = Date.now();
    record.profile = { revision: 0, name, appearance };
    record.instructions.text = role;
    record.watchedChatsOnly = true;
    return record;
  }

  private async finishRemoval(botId: string, { runtime, service }: OpenBot): Promise<void> {
    await runtime.endAll();
    await this.d.disableAutomations(botId);
    await service.remove();
    this.entries.delete(botId);
  }

  private publishRoster(): void {
    this.d.publish({ type: 'bot.rosterChanged', bots: this.roster() });
  }
}
