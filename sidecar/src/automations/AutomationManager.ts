import { AutomationDeliveries, type DeliverAutomationMessage } from './automationDeliveries.js';
import { automationCommandSchema } from '@droidex/protocol/wire';
import { errMsg } from '../errors.js';
import type {
  ServerEvent,
  Automation,
  AutomationBridgeCommand,
  AutomationBridgeEvent,
  AutomationInput,
  AutomationPatch,
  AutomationProposal,
  AutomationReasoningEffort,
  AutomationRun,
  AutomationSnapshot,
} from '@droidex/protocol';
import {
  AutomationCatalog,
  requireNotAnotherBots,
  isAnotherBots,
  type BotCaller,
} from './automationCatalog.js';
import { hasModelSelection, stoppedReason } from './automationInput.js';
import { AutomationProposals } from './automationProposals.js';
import { type SessionCreateCommand } from './automationRunRecord.js';
import { AutomationRuns } from './automationRuns.js';
import { AutomationScheduler, disableForMissingSelection } from './automationScheduler.js';
import {
  buildAutomationSnapshot,
  emptyAutomationStore,
  restoreAutomationStore,
  storeHasRunSession,
  trimAutomationStore,
} from './automationStore.js';
import { ShardedAutomationStore, type BotAutomationShard } from './shardedAutomationStore.js';
import {
  mergeSessionContext,
  SessionContextCache,
  type AutomationSessionContext,
} from './sessionContexts.js';
import type { AutomationStore } from './types.js';
import {
  createAutomationWorkspace,
  releaseAutomationWorkspace,
  resolveAutomationWorkspace,
  type AutomationWorkspaceCreator,
  type AutomationWorkspacePreparer,
  type AutomationWorkspaceReleaser,
} from './workspace.js';

interface AutomationManagerOptions {
  dataDir: string;
  /** Registered Bot dedicated directories for sharded `.state/automations.json` persistence. */
  botShards?: readonly BotAutomationShard[];
  emit: (event: AutomationBridgeEvent) => void;
  launchSession: (command: SessionCreateCommand, run: AutomationRun) => Promise<void>;
  deliverMessage?: DeliverAutomationMessage;
  closeSession?: (appSessionId: string) => Promise<void>;
  prepareWorkspace?: AutomationWorkspacePreparer;
  createWorkspace?: AutomationWorkspaceCreator;
  releaseWorkspace?: AutomationWorkspaceReleaser;
  resolveSessionContext?: (appSessionId: string) => Promise<AutomationSessionContext | null>;
  isProjectChat?: (appSessionId: string) => boolean;
  validateSelection?: (
    modelId: string,
    reasoningEffort: AutomationReasoningEffort,
  ) => Promise<void>;
  validateBot?: (botId: string) => void | Promise<void>;
  validateBotPaths?: (
    botId: string,
    input: {
      workspaceCwd: string | null;
      files: readonly string[];
      existingFiles?: readonly string[];
    },
  ) => void;
  now?: () => number;
  schedulerRecheckMs?: number;
  launchRetryMs?: number;
  turnSettleGraceMs?: number;
}

let configuredManager: AutomationManager | null = null;

export function configureAutomationManager(options: AutomationManagerOptions): AutomationManager {
  if (configuredManager) return configuredManager;
  configuredManager = new AutomationManager(options);
  return configuredManager;
}

export function getAutomationManager(): AutomationManager {
  if (!configuredManager) throw new Error('DROIDEX automations are not initialized.');
  return configuredManager;
}

/** Composes definition, schedule, launch, delivery, and proposal owners on one durable writer. */
export class AutomationManager {
  private readonly shards: ShardedAutomationStore;
  private readonly emit: (event: AutomationBridgeEvent) => void;
  private readonly resolveSessionContext: (
    appSessionId: string,
  ) => Promise<AutomationSessionContext | null>;
  private readonly isProjectChat: (appSessionId: string) => boolean;
  private readonly now: () => number;
  private store: AutomationStore = emptyAutomationStore();
  private readonly sessionContexts = new SessionContextCache();
  private readonly runs: AutomationRuns;
  private readonly deliveries: AutomationDeliveries;
  private readonly scheduler: AutomationScheduler;
  private readonly catalog: AutomationCatalog;
  private readonly proposals: AutomationProposals;
  private readonly ready: Promise<void>;
  private readonly startup: Promise<void>;
  private readonly inFlight = new Set<Promise<void>>();
  private mutationTail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: AutomationManagerOptions) {
    this.shards = new ShardedAutomationStore(options.dataDir, options.botShards);
    this.emit = options.emit;
    this.resolveSessionContext = options.resolveSessionContext ?? (() => Promise.resolve(null));
    this.isProjectChat = options.isProjectChat ?? (() => false);
    this.now = options.now ?? Date.now;
    const validateSelection = options.validateSelection ?? (() => Promise.resolve(undefined));
    const shared = {
      store: () => this.store,
      now: () => this.now(),
      commit: <T>(apply: () => T | Promise<T>) => this.commit(apply),
      validateSelection,
      attachments: this.shards.attachmentsFor(),
    };
    this.runs = new AutomationRuns({
      ...shared,
      isClosed: () => this.closed,
      persist: (apply) => this.persistMutation(apply),
      launchSession: options.launchSession,
      closeSession: options.closeSession ?? (() => Promise.resolve()),
      prepareWorkspace: options.prepareWorkspace ?? resolveAutomationWorkspace,
      createWorkspace:
        options.createWorkspace ??
        (options.prepareWorkspace ? () => Promise.resolve() : createAutomationWorkspace),
      releaseWorkspace: options.releaseWorkspace ?? releaseAutomationWorkspace,
      rearmScheduler: () => {
        this.scheduler.arm();
      },
      validateBot: options.validateBot,
      launchRetryMs: options.launchRetryMs,
      turnSettleGraceMs: options.turnSettleGraceMs,
    });
    this.deliveries = new AutomationDeliveries({
      ...shared,
      attachments: { retain: (files) => this.shards.retainAll(files) },
      collectAttachments: () => {
        void this.runExclusive(() => this.shards.collectAttachments(this.store)).catch(
          (error: unknown) => {
            console.error('Could not clean automation attachments', error);
          },
        );
      },
      isClosed: () => this.closed,
      persist: (apply) => this.persistMutation(apply),
      deliver:
        options.deliverMessage ??
        (() =>
          Promise.resolve({
            status: 'unavailable',
            error: 'Scheduled session delivery is not available.',
          })),
    });
    this.scheduler = new AutomationScheduler({
      store: shared.store,
      now: shared.now,
      isClosed: () => this.closed,
      runs: this.runs,
      flushDue: () => this.flushDue(),
      recheckMs: options.schedulerRecheckMs,
    });
    this.catalog = new AutomationCatalog({
      ...shared,
      attachmentsFor: (botId) => this.shards.attachmentsFor(botId),
      validateBotPaths: options.validateBotPaths,
      sessionContext: (appSessionId) => this.resolvedContext(appSessionId),
      runs: this.runs,
    });
    this.proposals = new AutomationProposals({
      ...shared,
      sessionContext: (appSessionId) => this.resolvedContext(appSessionId),
      automations: this.catalog,
    });
    this.ready = this.initialize();
    this.startup = this.ready.then(async () => {
      await this.runs.releaseRecovered();
      this.runs.startQueued();
      this.deliveries.startQueued();
    });
    void this.startup.catch((error: unknown) => {
      console.error('Could not initialize DROIDEX automations', error);
    });
  }

  /** For a Bot, without what other Bots made or ran. */
  async snapshot(bot?: BotCaller): Promise<AutomationSnapshot> {
    await this.ready;
    const all = this.snapshotNow();
    if (!bot) return all;
    const automations = all.automations.filter((made) => !isAnotherBots(made, bot));
    // A run does not say whose it was, so those of a deleted automation are left out too.
    const ids = new Set(automations.map(({ id }) => id));
    return { ...all, automations, runs: all.runs.filter((run) => ids.has(run.automationId)) };
  }

  /** Whether it writes in a Project's chat, which is the user's to schedule and no agent's. */
  writesInProject({ target }: Pick<AutomationInput, 'target'>): boolean {
    return target?.kind === 'existing-session' && this.isProjectChat(target.appSessionId);
  }

  /** For an agent's tools: one that writes in a Project's chat answers like one that is not there. */
  async requireForAgent(id: string): Promise<void> {
    await this.ready;
    if (this.writesInProject(this.catalog.require(id))) throw new Error('Automation not found.');
  }

  async waitUntilReady(): Promise<void> {
    await this.ready;
  }

  async observeSessionAvailability(appSessionId: string): Promise<void> {
    await this.ready;
    if (!this.closed) this.deliveries.sessionAvailable(appSessionId);
  }

  async observeSchedulingCapacity(): Promise<void> {
    await this.ready;
    if (!this.closed) this.deliveries.capacityChanged();
  }

  isRunSession(appSessionId: string): boolean {
    return storeHasRunSession(this.store, appSessionId);
  }

  /** Owning Bot of an automation run session, when that automation belongs to a Bot. */
  botIdOfRunSession(appSessionId: string): string | undefined {
    const origin = this.store.sessionOrigins[appSessionId];
    if (origin?.botId) return origin.botId;
    const run = this.store.runs.find((candidate) => candidate.appSessionId === appSessionId);
    if (run?.automation.botId) return run.automation.botId;
    const automationId = origin?.automationId ?? run?.automationId;
    return automationId ? this.catalog.find(automationId)?.botId : undefined;
  }

  /** Snapshotted attachments of an automation run session, so its sandbox allows reading only its own. */
  filesOfRunSession(appSessionId: string): readonly string[] {
    const origin = this.store.sessionOrigins[appSessionId];
    const run = origin
      ? this.store.runs.find((candidate) => candidate.id === origin.runId)
      : this.store.runs.find((candidate) => candidate.appSessionId === appSessionId);
    return run?.automation.files ?? [];
  }

  async publishSnapshot(): Promise<void> {
    this.emit({ type: 'automations.snapshot', snapshot: await this.snapshot() });
  }

  async create(input: AutomationInput): Promise<Automation> {
    await this.ready;
    return this.catalog.create(input);
  }

  async createFromSession(
    input: AutomationInput,
    sourceAppSessionId: string,
    bot?: BotCaller,
  ): Promise<Automation> {
    await this.ready;
    return this.catalog.createFromSession(input, sourceAppSessionId, bot);
  }

  async update(id: string, patch: AutomationPatch, bot?: BotCaller): Promise<Automation> {
    await this.ready;
    return this.catalog.update(id, patch, bot);
  }

  async setEnabled(id: string, enabled: boolean, bot?: BotCaller): Promise<Automation> {
    await this.ready;
    // Bot may pause one whatever it would run as.
    return this.catalog.update(id, { enabled }, bot, bot !== undefined && enabled);
  }

  /** Turns off what a removed Bot made. It stays in Automations for the user. */
  async disableOfBot(botId: string): Promise<void> {
    await this.ready;
    for (const automation of this.catalog.records.filter((one) => one.botId === botId))
      if (automation.enabled) await this.setEnabled(automation.id, false);
  }

  /** Registers a newly created Bot's dedicated directory as its automation shard. */
  async registerBotShard(botId: string, dir: string): Promise<void> {
    await this.ready;
    await this.runExclusive(() => {
      this.shards.registerShard(botId, dir);
      return Promise.resolve();
    });
  }

  /** Relocates a Bot's automation shard and path references when its folder is renamed. */
  async moveBotShard(botId: string, fromDir: string, toDir: string): Promise<void> {
    await this.ready;
    await this.commit(() => {
      this.shards.relocateShard(botId, fromDir, toDir, this.store);
    });
  }

  /** Deletes all automations, runs, proposals and origins owned by a deleted Bot. */
  async removeOfBot(botId: string): Promise<void> {
    await this.ready;
    await this.commit(() => {
      const ownedIds = new Set(
        this.store.automations
          .filter((automation) => automation.botId === botId)
          .map((automation) => automation.id),
      );
      this.store.automations = this.store.automations.filter(
        (automation) => automation.botId !== botId,
      );
      this.store.runs = this.store.runs.filter(
        (run) => run.automation.botId !== botId && !ownedIds.has(run.automationId),
      );
      for (const id of ownedIds) this.proposals.unlinkAutomation(id, this.now());
      this.store.sessionOrigins = Object.fromEntries(
        Object.entries(this.store.sessionOrigins).filter(
          ([, origin]) => origin && origin.botId !== botId && !ownedIds.has(origin.automationId),
        ),
      );
      this.shards.unregisterShard(botId);
    });
  }

  async moveFolder(from: string, to: string): Promise<void> {
    await this.ready;
    await this.catalog.moveFolder(from, to);
  }

  async remove(id: string, bot?: BotCaller): Promise<void> {
    await this.ready;
    await this.commit(() => {
      requireNotAnotherBots(this.catalog.require(id), bot);
      if (this.runs.hasActiveFor(id)) {
        throw new Error('Wait for the active automation run to finish before deleting it.');
      }
      if (this.runs.hasReviewWorkspaceFor(id)) {
        throw new Error('Close the automation review chat before deleting it.');
      }
      this.catalog.discard(id);
      this.proposals.unlinkAutomation(id, this.now());
    });
  }

  async runNow(id: string, bot?: BotCaller): Promise<AutomationRun> {
    await this.ready;
    if (bot) requireNotAnotherBots(this.catalog.require(id), bot);
    return this.runs.queueManual(id, bot !== undefined);
  }

  async propose(input: AutomationInput, sourceAppSessionId: string): Promise<AutomationProposal> {
    await this.ready;
    return this.proposals.propose(input, sourceAppSessionId);
  }

  async confirmProposal(id: string, input?: AutomationInput): Promise<Automation> {
    await this.ready;
    return this.proposals.confirm(id, input);
  }

  /** Transcript tokens from ordinary chats never enter the async observer. */
  observeSessionEvent(event: ServerEvent): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (event.type === 'session.created' && this.runs.hasStartingClientRef(event.clientRef)) {
      this.runs.rememberPendingAdopt(event.session.appSessionId);
    }
    if (
      event.type === 'event.appended' &&
      !this.store.sessionOrigins[event.event.appSessionId] &&
      !this.runs.isAdopting(event.event.appSessionId)
    ) {
      return Promise.resolve();
    }
    return this.track(this.handleSessionEvent(event));
  }

  async handleBridgeCommand(value: unknown): Promise<boolean> {
    if (
      !value ||
      typeof value !== 'object' ||
      !('type' in value) ||
      typeof value.type !== 'string' ||
      !value.type.startsWith('automations.') ||
      !('requestId' in value) ||
      typeof value.requestId !== 'string'
    )
      return false;
    const parsed = automationCommandSchema.safeParse(value);
    if (!parsed.success) {
      this.emit({
        type: 'automations.result',
        requestId: value.requestId,
        ok: false,
        error: parsed.error.issues.some(
          (issue) => issue.path.length === 1 && issue.path[0] === 'type',
        )
          ? `Unknown automations command: ${value.type}`
          : parsed.error.message,
      });
      return true;
    }
    const command = parsed.data;
    try {
      const runId = await this.runCommand(command);
      this.emit({
        type: 'automations.result',
        requestId: command.requestId,
        ok: true,
        ...(runId ? { runId } : {}),
      });
    } catch (error) {
      this.emit({
        type: 'automations.result',
        requestId: command.requestId,
        ok: false,
        error: errMsg(error),
      });
    }
    return true;
  }

  /** Stop scheduling and settle owned work; borrowed sessions are never closed here. */
  async shutdown(): Promise<void> {
    this.closed = true;
    await this.startup.catch(() => undefined);
    this.scheduler.stop();
    this.runs.stop();
    this.sessionContexts.clear();
    await this.settleInFlightWork();
    await this.shards.flush();
  }

  private async runCommand(command: AutomationBridgeCommand): Promise<string | undefined> {
    switch (command.type) {
      case 'automations.list':
        await this.publishSnapshot();
        return;
      case 'automations.create':
        await this.create(command.input);
        return;
      case 'automations.update':
        await this.update(command.id, command.patch);
        return;
      case 'automations.delete':
        await this.remove(command.id);
        return;
      case 'automations.setEnabled':
        await this.setEnabled(command.id, command.enabled);
        return;
      case 'automations.runNow':
        return (await this.runNow(command.id)).id;
      case 'automations.confirmProposal':
        await this.confirmProposal(command.id, command.input);
        return;
    }
  }

  private async handleSessionEvent(event: ServerEvent): Promise<void> {
    await this.ready;
    if (this.closed) return;
    if (event.type === 'session.created' || event.type === 'session.updated') {
      this.sessionContexts.observe(event.session);
    }
    await this.runs.applySessionEvent(event);
    this.deliveries.observe(event);
  }

  /** Repeat because settling work can enqueue another owned cleanup. */
  private async settleInFlightWork(): Promise<void> {
    for (let pass = 0; pass < 5; pass += 1) {
      await this.mutationTail;
      await this.deliveries.pending();
      const pending = [...this.inFlight];
      const drain = this.runs.pending();
      if (drain) pending.push(drain);
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  private track(work: Promise<void>): Promise<void> {
    const tracked = work.finally(() => {
      this.inFlight.delete(tracked);
    });
    this.inFlight.add(tracked);
    return tracked;
  }

  /** Recover interrupted launches and ambiguous deliveries before draining durable queues. */
  private async initialize(): Promise<void> {
    this.store = await this.shards.readAll(this.now());
    const now = this.now();
    // A stopped automation keeps its definition but has no next run, so it starts from its next
    // occurrence once it may run again and makes up for none it missed.
    this.store.runs = this.store.runs.filter(
      (run) => run.status !== 'queued' || !stoppedReason(run.automation),
    );
    for (const automation of this.store.automations) {
      if (stoppedReason(automation)) automation.nextRunAt = null;
      if (
        !automation.enabled ||
        automation.target.kind === 'existing-session' ||
        hasModelSelection(automation)
      )
        continue;
      disableForMissingSelection(automation, now);
    }
    this.runs.failInterrupted(now);
    if (!this.closed) this.scheduler.processDue();
    trimAutomationStore(this.store);
    await this.shards.writeAll(this.store);
    await this.shards.collectAttachments(this.store);
    if (this.closed) return;
    this.scheduler.arm();
  }

  private runExclusive<T>(work: () => Promise<T>): Promise<T> {
    const done = this.mutationTail.then(work, work);
    this.mutationTail = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  }

  /** Roll back the complete store, including schedule advances, if persistence fails. */
  private async withRollback<T>(work: () => Promise<T>): Promise<T> {
    const previous = structuredClone(this.store);
    try {
      return await work();
    } catch (error) {
      restoreAutomationStore(this.store, previous);
      this.emit({ type: 'automations.snapshot', snapshot: this.snapshotNow() });
      throw error;
    }
  }

  private async commit<T>(apply: () => T | Promise<T>): Promise<T> {
    try {
      const result = await this.runExclusive(async () => {
        try {
          return await this.withRollback(async () => {
            const applied = await apply();
            this.scheduler.processDue();
            trimAutomationStore(this.store);
            await this.persistAndPublish();
            return applied;
          });
        } finally {
          await this.shards.collectAttachments(this.store).catch((error: unknown) => {
            console.error('Could not clean automation attachments', error);
          });
        }
      });
      this.runs.startQueued();
      this.deliveries.startQueued();
      return result;
    } finally {
      if (!this.closed) this.scheduler.arm();
    }
  }

  private persistMutation(apply: () => void): Promise<void> {
    return this.runExclusive(() =>
      this.withRollback(async () => {
        apply();
        await this.persistAndPublish();
      }),
    );
  }

  private async flushDue(): Promise<void> {
    const queued = await this.runExclusive(async () => {
      if (this.closed) return false;
      return this.withRollback(async () => {
        if (!this.scheduler.processDue()) return false;
        trimAutomationStore(this.store);
        await this.persistAndPublish();
        return true;
      });
    });
    if (queued) {
      this.runs.startQueued();
      this.deliveries.startQueued();
    }
  }

  private async persistAndPublish(): Promise<void> {
    await this.shards.writeAll(this.store);
    this.emit({ type: 'automations.snapshot', snapshot: this.snapshotNow() });
  }

  private async resolvedContext(appSessionId: string): Promise<AutomationSessionContext | null> {
    return mergeSessionContext(
      this.sessionContexts.get(appSessionId),
      await this.resolveSessionContext(appSessionId),
    );
  }

  private snapshotNow(): AutomationSnapshot {
    return buildAutomationSnapshot(this.store, {
      ready: !this.closed,
      nextWakeAt: this.scheduler.nextWakeAt(),
      activeRunId: this.runs.activeRunId(),
    });
  }
}
