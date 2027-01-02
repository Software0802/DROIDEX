import { createHash, randomUUID } from 'node:crypto';
import type {
  Autonomy,
  BotDecisionChoice,
  BotRosterEntry,
  BotServerEvent,
  BotToolRole,
  ServerEvent,
} from '@droidex/protocol';
import {
  acquireDedicatedRootLock,
  resolveDedicatedRoot,
  type DedicatedRootOptions,
} from '../dedicatedDir/index.js';
import { droidexUserDataDir } from '../droidexPaths.js';
import { errMsg } from '../errors.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import type { BotData } from './anotherBots.js';
import { BotDirectoryManager, botRecordPath } from './botDirectory.js';
import { automationGuidance } from './botGuidance.js';
import { migrateBotsToDedicatedRoot } from './botMigration.js';
import type { BotPlace, BotRuntime } from './BotRuntime.js';
import { skillsGuidance } from './botSkills.js';
import { BotMutationError, BotService, queueBotChange, type BotPeers } from './BotService.js';
import { botCreationKey, configureCreatedBot, type BotCreation } from './botCreation.js';
import {
  DELETION_DISABLED,
  hasWorkToKeep,
  TARGET_BUSY,
  type BotRemoval,
  type BotRemovalOutcome,
} from './botRemoval.js';
import {
  closeAsk,
  closeHelp,
  openAsk,
  receiveHelp,
  SENDING_DISABLED,
  type BotDesk,
  type HelpOutcome,
} from './botHelp.js';
import { setTidySchedule } from './botTidy.js';
import { botName, newBotRecord, type BotDecision, type BotRecord } from './botStore.js';
import type { RemindersAhead } from './reminders.js';

const GONE = 'That Bot was removed.';

export interface BotsDependencies {
  historyDirectory: string;
  /** Profile directory for migrating legacy automations and homes. Defaults to `droidexUserDataDir()`. */
  userDataDirectory?: string;
  /** Optional dedicated root resolution overrides (used by tests and isolated launchers). */
  dedicatedRoot?: DedicatedRootOptions;
  /** Optional pre-migrated, pre-opened BotDirectoryManager (shared with startup ordering). */
  directoryManager?: BotDirectoryManager;
  publish: (event: BotServerEvent) => void;
  limits?: Parameters<typeof BotService.open>[2];
  createRuntime: (service: BotService, place: BotPlace) => BotRuntime;
  /** Turns off what a removed Bot scheduled, for the user to decide about. */
  disableAutomations: (botId: string) => Promise<void>;
  /** Called when a new Bot's dedicated directory is allocated so its automation shard registers. */
  onBotCreated?: (botId: string, dir: string) => Promise<void>;
  /** Called when a Bot's dedicated directory is renamed so its automation shard moves. */
  onBotMoved?: (botId: string, fromDir: string, toDir: string) => Promise<void>;
  /** Deletes a removed Bot's automations (preferred over `disableAutomations` when wired). */
  onBotRemoved?: (botId: string) => Promise<void>;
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
  private stopped = false;
  private readonly removalSettlements = new Map<
    string,
    { choice: BotDecisionChoice['kind']; result: Promise<BotDecision> }
  >();
  private readonly peers: BotPeers;
  private readonly awake = new Set<string>();

  private constructor(
    private readonly d: BotsDependencies,
    readonly directoryManager: BotDirectoryManager,
  ) {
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
    let directoryManager = dependencies.directoryManager;
    if (!directoryManager) {
      const userDataDir = dependencies.userDataDirectory ?? droidexUserDataDir();
      const rootOptions: DedicatedRootOptions = {
        ...dependencies.dedicatedRoot,
        profileDir: dependencies.dedicatedRoot?.profileDir ?? userDataDir,
      };
      const resolution = resolveDedicatedRoot(rootOptions);
      const lease = await acquireDedicatedRootLock(resolution);
      try {
        const migration = await migrateBotsToDedicatedRoot({
          ...rootOptions,
          historyDirectory: dependencies.historyDirectory,
          userDataDirectory: userDataDir,
          lease,
        });
        if (migration.status === 'rolled-back') {
          throw new Error(
            `Bot migration failed and rolled back to legacy storage: ${migration.error}`,
          );
        }
        directoryManager = await BotDirectoryManager.open({ ...rootOptions, lease });
      } catch (error) {
        await lease.release();
        throw error;
      }
    }

    const bots = new Bots(dependencies, directoryManager);
    const registered = directoryManager.entries();
    if (registered.length === 0) {
      const record = newBotRecord();
      const { botDir } = await directoryManager.allocateBotDirectory(
        record.botId,
        botName(record),
        true,
      );
      record.homeFolder = botDir;
      await bots.addAt({
        botId: record.botId,
        botDir,
        isFirst: true,
        create: () => record,
      });
      await dependencies.onBotCreated?.(record.botId, botDir);
      return bots;
    }

    const firstId = directoryManager.firstBotId || registered[0].botId;
    const ordered = [
      ...registered.filter((entry) => entry.botId === firstId),
      ...registered.filter((entry) => entry.botId !== firstId),
    ];
    for (const entry of ordered) {
      const botDir = directoryManager.botDirOf(entry.botId);
      if (!botDir) continue;
      await bots.addAt({
        botId: entry.botId,
        botDir,
        isFirst: entry.botId === firstId,
      });
    }
    return bots;
  }

  /** Starts each Bot, and finishes the removals a quit cut short. */
  async start(): Promise<void> {
    await this.recoverRemovals();
    await this.recoverHelps().catch((error: unknown) => {
      console.error('Bot could not settle what was asked between Bots:', error);
    });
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
    return this.find(botId);
  }

  async create({ name, role, appearance }: NewBot): Promise<string> {
    const record = this.newRecord(name, role, appearance);
    const { botDir } = await this.directoryManager.allocateBotDirectory(
      record.botId,
      botName(record),
      false,
    );
    record.homeFolder = botDir;
    const entry = await this.addAt({
      botId: record.botId,
      botDir,
      isFirst: false,
      create: () => record,
    });
    if ('error' in entry) {
      await this.directoryManager.deleteBotDirectory(record.botId).catch(() => undefined);
      throw new BotMutationError('refused', entry.error);
    }
    await this.d.onBotCreated?.(record.botId, botDir);
    this.publishRoster();
    await entry.runtime.start();
    return record.botId;
  }

  private async createFromHome(
    creator: BotService,
    input: BotCreation,
    turn: string,
    requireHome: () => void,
  ) {
    const allowCreation = creator.creationGuard();
    const requireCreation = () => {
      requireHome();
      allowCreation();
    };
    const key = botCreationKey(turn, input);
    const { intent } = await creator.reserveEffect(key, randomUUID(), requireCreation);
    const botId = intent.destination;
    if (typeof botId !== 'string') throw new Error('The saved Bot creation has no Bot ID.');
    const entry = await queueBotChange(this.peers.queue, async () => {
      requireCreation();
      if (intent.state === 'delivered' || this.entries.has(botId)) return this.find(botId);
      const record = this.newRecord(input.name, input.role, '');
      record.botId = botId;
      configureCreatedBot(
        record,
        creator.peek((bot) => bot),
      );
      const { botDir } = await this.directoryManager.allocateBotDirectory(
        botId,
        botName(record),
        false,
      );
      record.homeFolder = botDir;
      try {
        const added = await this.addAt({
          botId,
          botDir,
          isFirst: false,
          create: () => record,
          requireCreation,
        });
        if ('error' in added) throw new BotMutationError('refused', added.error);
        await this.d.onBotCreated?.(botId, botDir);
        this.publishRoster();
        return added;
      } catch (error) {
        await this.directoryManager.deleteBotDirectory(botId).catch(() => undefined);
        throw error;
      }
    });
    await creator.recordEffect(key, 'queued', 'delivered', botId);
    const saved = entry.service.peek(
      ({ profile, instructions, createsBots, deletesBots, asksBots }) => ({
        botId,
        name: profile.name,
        role: instructions.text,
        appearance: profile.appearance,
        createsBots: createsBots !== false,
        deletesBots: deletesBots !== false,
        asksBots: asksBots === true,
      }),
    );
    try {
      await entry.runtime.start();
      return { ...saved, status: 'created' };
    } catch (error) {
      return { ...saved, status: 'saved', startError: errMsg(error) };
    }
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

  private async requestRemoval(
    creator: BotService,
    name: string,
    turn: string,
    requireHome: () => void,
  ) {
    const live = this.live();
    const byId = live.find(({ service }) => service.peek(({ botId }) => botId === name));
    const matches = byId ? [byId] : live.filter(({ service }) => service.peek(botName) === name);
    if (matches.length > 1)
      throw new BotMutationError(
        'refused',
        `More than one Bot has that name. Choose its botId: ${matches.map(({ service }) => service.peek(({ botId }) => botId)).join(', ')}`,
      );
    if (matches.length !== 1)
      throw new BotMutationError('refused', 'Name one available Bot by its botId.');
    const subject: BotRemoval = matches[0].service.peek((record) => ({
      kind: 'delete-bot',
      botId: record.botId,
      name: botName(record),
      revision: record.removalRevision ?? 0,
    }));
    const id = `d_${createHash('sha256').update(`${turn}:${subject.botId}`).digest('hex')}`;
    const requireCurrent = () => {
      requireHome();
      this.requireRemoval(creator, subject);
    };
    return creator.openDecision({ id, subject, gate: 'delete' }, requireCurrent);
  }

  private removalProblem(creator: BotService, subject: BotRemoval): string | undefined {
    const source = creator.peek(({ botId, deletesBots, removing }) => ({
      botId,
      deletesBots,
      removing,
    }));
    if (source.removing) return 'The Bot that asked was removed.';
    if (source.deletesBots === false) return DELETION_DISABLED;
    if (source.botId === subject.botId) return 'A Bot cannot delete itself.';
    if (subject.botId === this.firstId) return 'DROIDEX’s own Bot cannot be removed.';
    const target = this.entries.get(subject.botId);
    if (!target || 'error' in target || target.service.peek(({ removing }) => removing))
      return GONE;
    if (target.service.peek(hasWorkToKeep)) return TARGET_BUSY;
    if (target.service.peek(({ removalRevision }) => (removalRevision ?? 0) !== subject.revision))
      return 'That Bot changed or started work since the request was made.';
    return undefined;
  }

  private requireRemoval(creator: BotService, subject: BotRemoval): void {
    const reason = this.removalProblem(creator, subject);
    if (reason) throw new BotMutationError('refused', reason);
    if (this.stopped) throw new BotMutationError('refused', 'DROIDEX is shutting down.');
    if (this.find(subject.botId).runtime.isWorking())
      throw new BotMutationError('refused', TARGET_BUSY);
  }

  private async settleRemoval(
    creator: BotService,
    id: string,
    revision: number,
    choice: BotDecisionChoice,
    eventId: string,
  ) {
    const key = `${creator.peek(({ botId }) => botId)}:${id}`;
    const active = this.removalSettlements.get(key);
    if (active) {
      if (active.choice === choice.kind) return active.result;
      throw new BotMutationError('refused', 'That deletion request is already being answered.');
    }
    const result = this.applyRemoval(creator, id, revision, choice, eventId).finally(() => {
      this.removalSettlements.delete(key);
    });
    this.removalSettlements.set(key, { choice: choice.kind, result });
    return result;
  }

  private async applyRemoval(
    creator: BotService,
    id: string,
    revision: number,
    choice: BotDecisionChoice,
    eventId: string,
  ) {
    const { decision, started } = await creator.beginDecisionSettlement(
      id,
      revision,
      { by: 'user', eventId },
      choice,
    );
    const { subject } = decision;
    if (subject.kind !== 'delete-bot' || !started || decision.state !== 'settling') return decision;
    if (choice.kind === 'deny')
      return creator.finishDecisionSettlement(id, decision.revision, eventId, { denied: true });

    let target: OpenBot;
    try {
      target = this.find(subject.botId);
      await target.service.markRemoving({
        decisionId: id,
        requireCurrent: () => {
          this.requireRemoval(creator, subject);
          const current = creator.peek(({ decisions }) => decisions.find((item) => item.id === id));
          if (current?.unavailableReason)
            throw new BotMutationError('refused', current.unavailableReason);
          if (
            current?.state !== 'settling' ||
            current.settlement?.by !== 'user' ||
            current.settlement.choice.kind !== 'approve' ||
            current.settlement.eventId !== eventId
          )
            throw new BotMutationError('stale', 'The user’s approval is no longer current.');
        },
      });
    } catch (error) {
      if (!(error instanceof BotMutationError)) throw error;
      return creator.finishDecisionSettlement(id, decision.revision, eventId, {
        invalidated: error.message,
      });
    }
    this.publishRoster();
    // Keep the marker until the requester has a durable result, so recovery knows which approval won.
    const finished = await creator.finishDecisionSettlement(id, decision.revision, eventId, {
      deleted: true,
    });
    await this.finishRemoval(subject.botId, target);
    return finished;
  }

  private async recoverRemovals(): Promise<void> {
    for (const { service } of this.live()) {
      const saved = service.peek(({ decisions }) => decisions);
      for (const { id, revision, subject, settlement, state, unavailableReason } of saved) {
        if (subject.kind !== 'delete-bot' || state !== 'settling' || !settlement) continue;
        const target = this.entries.get(subject.botId);
        const marked =
          settlement.by === 'user' &&
          settlement.choice.kind === 'approve' &&
          target &&
          !('error' in target) &&
          target.service.peek(({ removing }) => removing === id);
        const outcome: BotRemovalOutcome =
          settlement.choice.kind === 'deny'
            ? { denied: true }
            : marked
              ? { deleted: true }
              : {
                  invalidated:
                    unavailableReason ??
                    'DROIDEX closed before deletion began. Ask again to delete this Bot.',
                };
        await service.finishDecisionSettlement(id, revision, settlement.eventId, outcome);
      }
      if (saved.some(({ subject, state }) => subject.kind === 'delete-bot' && state === 'open'))
        await service.invalidateBotRemovals((subject) => this.removalProblem(service, subject));
    }
  }

  private invalidateRemovalCards(botId: string, busy = false): void {
    const targets = (decision: BotDecision) =>
      decision.state === 'open' &&
      decision.subject.kind === 'delete-bot' &&
      decision.subject.botId === botId;
    for (const { service } of this.live()) {
      if (!service.peek(({ decisions }) => decisions.some(targets))) continue;
      void service
        .invalidateBotRemovals((subject) => {
          if (subject.botId !== botId) return undefined;
          return busy ? TARGET_BUSY : this.removalProblem(service, subject);
        })
        .catch((error: unknown) => {
          console.error('Bot could not invalidate its deletion request:', error);
        });
    }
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

  /** Ends a question on both sides, whatever ended it. Safe to repeat. */
  async settle(id: string, outcome: HelpOutcome): Promise<void> {
    const asker = this.askerOf(id);
    if (!asker) return;
    // The asker picks the only terminal result. If DROIDEX quits between writes,
    // the other side has no request left to run.
    if (!(await asker.service.saveHelp((draft) => closeAsk(draft, id, outcome, Date.now()))))
      return;
    asker.runtime.helpChanged();
    await this.closeReceived(id, outcome);
  }

  private askerOf(id: string): OpenBot | undefined {
    return this.open().find(({ service }) =>
      service.peek(({ asks }) => asks?.some((ask) => ask.id === id)),
    );
  }

  private isWaiting(id: string): boolean {
    return (
      this.askerOf(id)?.service.peek(({ asksBots, removing }) => asksBots === true && !removing) ===
      true
    );
  }

  private async closeReceived(id: string, outcome: HelpOutcome): Promise<void> {
    const helper = this.open().find(({ service }) =>
      service.peek(({ helps }) => helps?.some((help) => help.id === id)),
    );
    if (!helper) return;
    try {
      await helper.service.saveHelp((draft) => {
        closeHelp(draft, id, outcome);
      });
    } finally {
      helper.runtime.help.drop(id);
      helper.runtime.helpChanged();
    }
  }

  /** The user ends a question from the chat of either Bot. */
  async cancelHelp(botId: string, id: string): Promise<void> {
    const { service } = this.find(botId);
    const asked = service.peek(({ asks }) => asks?.some((ask) => ask.id === id));
    if (!asked && !service.peek(({ helps }) => helps?.some((help) => help.id === id)))
      throw new BotMutationError('not-found', 'That question is already closed.');
    await this.settle(id, { state: 'cancelled', answer: 'The user cancelled it.', quiet: asked });
  }

  /** Ends what a Bot was asked, what it asked, or both. */
  private async endHelps(
    botId: string,
    { asked, received }: { asked?: string; received?: string },
  ): Promise<void> {
    const entry = this.entries.get(botId);
    if (!entry || 'error' in entry) return;
    const { asks = [], helps = [] } = entry.service.peek((record) => record);
    if (asked !== undefined)
      for (const { id } of asks)
        await this.settle(id, { state: 'cancelled', answer: asked, quiet: true });
    if (received !== undefined)
      for (const { id } of helps) await this.settle(id, { state: 'failed', answer: received });
  }

  /** What one Bot sees of the others, and does with them. */
  private deskOf(botId: string, creator: BotService): BotDesk {
    return {
      others: () =>
        this.live()
          .map(({ service }) => service.peek((record) => record))
          .filter((record) => record.botId !== botId)
          .map((record) => ({
            botId: record.botId,
            name: botName(record),
            paused: record.paused,
          })),
      create: (input, turn, requireCurrent) =>
        this.createFromHome(creator, input, turn, requireCurrent),
      requestRemoval: (target, turn, requireCurrent) =>
        this.requestRemoval(creator, target, turn, requireCurrent),
      settleRemoval: (id, revision, choice, eventId) =>
        this.settleRemoval(creator, id, revision, choice, eventId),
      ask: (target, question, autonomy, turn, requireCurrent) =>
        this.ask(botId, target, question, autonomy, turn, requireCurrent),
      isWaiting: (id) => this.isWaiting(id),
      settle: (id, outcome) => this.settle(id, outcome),
      cancelSent: async (ids) => {
        await Promise.all(ids.map((id) => this.closeReceived(id, SENDING_DISABLED)));
      },
      end: (which) => this.endHelps(botId, which),
    };
  }

  private async ask(
    botId: string,
    target: string,
    question: string,
    autonomy: Autonomy,
    turn: string,
    requireCurrent: () => void,
  ) {
    if (target === botId) throw new BotMutationError('refused', 'You cannot ask yourself.');
    const asker = this.find(botId);
    const helper = this.find(target);
    const id = `h_${randomUUID()}`;
    const [name, asking] = [helper, asker].map(({ service }) => service.peek(botName));
    const repeat = await asker.service.saveHelp((draft) => {
      requireCurrent();
      return openAsk(draft, { id, target, name, question, turn });
    }, requireCurrent);
    if (repeat) return repeat;
    try {
      await helper.service.saveHelp((draft) => {
        requireCurrent();
        if (!this.isWaiting(id)) throw new Error('That message was cancelled before delivery.');
        receiveHelp(draft, { id, name: asking, question, autonomy });
      }, requireCurrent);
    } catch (error) {
      await asker.service.saveHelp((draft) =>
        closeAsk(draft, id, { state: 'failed', answer: errMsg(error), quiet: true }, Date.now()),
      );
      throw error;
    }
    helper.runtime.helpChanged();
    return { requestId: id, status: 'waiting' as const };
  }

  /** What a quit left on one side only, or in the middle of an answer. */
  private async recoverHelps(): Promise<void> {
    const records = () => this.open().map(({ service }) => service.peek((record) => record));
    const saved = records();
    for (const { asksBots, asks = [] } of saved)
      if (!asksBots) for (const { id } of asks) await this.settle(id, SENDING_DISABLED);
    const asked = new Set(records().flatMap(({ asks = [] }) => asks.map(({ id }) => id)));
    const ended = new Map<string, HelpOutcome>();
    for (const { conversation } of saved)
      for (const item of conversation)
        if (item.kind === 'help' && item.direction === 'asked' && item.state !== 'waiting')
          ended.set(item.id, { state: item.state, answer: item.answer });
    for (const { helps = [] } of saved)
      for (const { id, session } of helps) {
        // One that was begun is not sent again.
        if (!asked.has(id)) await this.closeReceived(id, ended.get(id) ?? { state: 'cancelled' });
        else if (session !== undefined)
          await this.settle(id, { state: 'failed', answer: 'DROIDEX closed while it answered.' });
      }
    const held = new Set(records().flatMap(({ helps = [] }) => helps.map(({ id }) => id)));
    for (const { asks = [] } of records())
      for (const { id } of asks)
        if (!held.has(id))
          await this.settle(id, { state: 'failed', answer: 'It never reached them.' });
  }

  // Each runtime answers only for what its own record holds, so all of them hear these.
  observe(event: ServerEvent): void {
    for (const { runtime } of this.live()) runtime.observe(event);
    if (event.type === 'session.updated' && event.session.streaming) {
      const botId = this.ownerOf(event.session.appSessionId);
      if (botId) this.invalidateRemovalCards(botId, true);
    }
  }

  chatTurnEnded(chat: string, reply: string, error?: string): void {
    for (const { runtime } of this.live()) runtime.chatTurnEnded(chat, reply, error);
  }

  allowStep(chat: string, approval: ProviderApprovalRequest): boolean {
    return this.live().some(({ runtime }) => runtime.allowStep(chat, approval));
  }

  /** What the Bot this session belongs to saved and works in. */
  dataOf(chat: string): BotData | undefined {
    return this.live()
      .find(({ runtime }) => runtime.owns(chat))
      ?.runtime.dataOf(chat);
  }

  /** Role, memory and pinned skills for an automation owned by one Bot. */
  automationGuidance(botId: string): string {
    const owner = this.live().find(({ service }) => service.peek((bot) => bot.botId === botId));
    if (!owner) throw new Error('The Bot that owns this automation is no longer available.');
    const bot = owner.service.readRecord();
    return automationGuidance(bot, skillsGuidance(bot.skills, bot.homeFolder));
  }

  /** Sandbox data for an automation owned by one Bot: its folder and run attachments, never its record. */
  automationData(botId: string, files?: readonly string[]): BotData | undefined {
    const owner = this.live().find(({ service }) => service.peek((bot) => bot.botId === botId));
    const folder = owner?.service.ownData().folder;
    if (!folder && !files?.length) return undefined;
    return {
      ...(folder ? { folder } : {}),
      ...(files?.length ? { files } : {}),
    };
  }

  /** The Bot's own working folder, for path boundary checks. */
  ownFolderOf(botId: string): string | undefined {
    return this.live()
      .find(({ service }) => service.peek((bot) => bot.botId === botId))
      ?.service.ownData().folder;
  }

  autonomyOf(chat: string) {
    return this.live()
      .find(({ runtime }) => runtime.owns(chat))
      ?.runtime.permissionLevel(chat);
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
    this.stopped = true;
    for (const { runtime } of this.open()) runtime.stop();
  }

  async settled(): Promise<void> {
    await Promise.all(this.open().map(({ runtime }) => runtime.settled()));
  }

  async idle(): Promise<void> {
    await Promise.all(this.open().map(({ service }) => service.idle()));
    if (this.stopped) await this.directoryManager.close();
  }

  /** Stops all Bots, drains writes, and releases the dedicated root write lock. */
  async close(): Promise<void> {
    this.stop();
    await this.settled();
    await this.idle();
    await this.directoryManager.close();
  }

  /** Registered dedicated directory for `botId`, if any. */
  botDirOf(botId: string): string | undefined {
    return this.directoryManager.botDirOf(botId);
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

  private async addAt({
    botId: expectedId,
    botDir,
    isFirst,
    create,
    requireCreation,
  }: {
    botId: string;
    botDir: string;
    isFirst: boolean;
    create?: () => BotRecord;
    requireCreation?: () => void;
  }): Promise<Entry> {
    let entry: Entry;
    let botId = expectedId;
    try {
      await this.directoryManager.verifyBotDirectory(expectedId, botDir);
      const storePath = botRecordPath(botDir);
      // It exists only once its service does, whose first batches it need not hear.
      let runtime: BotRuntime | undefined = undefined;
      let removalRevision: number | undefined;
      let wasRemoving: BotRecord['removing'];
      const service = await BotService.open(
        this.d.historyDirectory,
        (batch) => {
          this.d.publish(batch);
          if (!runtime) return;
          const { removing, removalRevision: revision } = service.peek((record) => record);
          if (typeof removing === 'string' && removing !== wasRemoving) runtime.stop();
          runtime.committed();
          if (removing === wasRemoving && revision === removalRevision) return;
          wasRemoving = removing;
          removalRevision = revision;
          this.invalidateRemovalCards(botId);
        },
        this.d.limits,
        { storePath, isFirst, peers: this.peers, create, requireCreation },
      );
      botId = service.peek((record) => record.botId);
      ({ removing: wasRemoving, removalRevision } = service.peek((record) => record));
      // A copy of another Bot's file would otherwise answer for it.
      if (botId !== expectedId)
        throw new Error(
          `${storePath} holds another Bot (${botId}) than its folder owns (${expectedId}).`,
        );
      runtime = this.d.createRuntime(service, this.placeOf(botId, isFirst));
      runtime.desk = this.deskOf(botId, service);
      entry = { service, runtime };
    } catch (error) {
      if (requireCreation) throw error;
      console.error(`Bot could not load ${botDir}:`, error);
      entry = { error: errMsg(error) };
    }
    if (isFirst) this.firstId = botId;
    this.entries.set(botId, entry);
    return entry;
  }

  private placeOf(botId: string, isFirst: boolean): BotPlace {
    const onBotMoved = this.d.onBotMoved;
    return {
      botId,
      isFirst,
      folderSuffix: isFirst ? '' : `--${botId.slice(0, 8)}`,
      directoryManager: this.directoryManager,
      onFolderMoved: onBotMoved ? (fromDir, toDir) => onBotMoved(botId, fromDir, toDir) : undefined,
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
    await this.endHelps(botId, {
      asked: 'The Bot that asked was removed.',
      received: 'That Bot was removed.',
    });
    await runtime.endAll();
    if (this.d.onBotRemoved) await this.d.onBotRemoved(botId);
    else await this.d.disableAutomations(botId);
    await service.remove();
    await this.directoryManager.deleteBotDirectory(botId);
    this.entries.delete(botId);
  }

  private publishRoster(): void {
    this.d.publish({ type: 'bot.rosterChanged', bots: this.roster() });
  }
}
