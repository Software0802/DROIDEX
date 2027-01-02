import { randomUUID } from 'node:crypto';

import { isUnattendedAutomationSession } from './automations/automationSessionLookup.js';
import {
  blockedDuringAutoFix,
  classifyApproval,
  gatePrompts,
  requestsSandboxAccess,
  subsessionGateContext,
  worktreeGateContext,
  type MemberGate,
  type GateApproval,
} from './projects/gateApproval.js';
import {
  evaluateSubsessionBlock,
  isGuardedSession,
  isSpawnedSubsession,
  isSubsession,
  subsessionSandboxPaths,
} from './subsessionGuard.js';
import type { PrimaryTurnState } from './PrimaryTurnState.js';
import { shouldAutoApproveAutomationTool } from './automations/permissionPolicy.js';
import { shouldAutoApproveBrowserTool } from './browser/browserMcpName.js';
import { shouldAutoApproveCanvasTool } from './canvas/canvasMcpNames.js';
import {
  COMPUTER_USE_CONFIRMATION,
  shouldAutoApproveComputerUse,
} from './computerUse/computerUsePolicy.js';
import { shouldAutoApproveLoadTools } from './deferredTools.js';
import { SIMULATOR_CONFIRMATION, shouldAutoApproveSimulator } from './simulator/simulatorPolicy.js';
import { shouldAutoApproveLibraryTool } from './library/libraryMcpPolicy.js';
import { shouldAutoApproveSessionsTool } from './sessionsMcpPolicy.js';
import {
  PROJECT_LIBRARY_TOOL_NAMES,
  shouldAutoApproveProjectTool,
} from './projects/projectMcpPolicy.js';
import { projectToolRole } from './projects/projectSessionTools.js';
import {
  botStepRunsUnreviewed,
  botToolRole,
  shouldAutoApproveBotTool,
} from './bot/botMcpServer.js';
import { botSandboxPaths, reachesAnotherBot, type BotData } from './bot/anotherBots.js';
import { evaluateFirstMateMemoryBlock } from './projects/firstMateGuard.js';
import { allowedMerges } from './bot/childSteps.js';
import {
  isAlwaysOutcome,
  isApprovalOutcome,
  normalizePermissionOutcome,
  planApprovalAutonomy,
} from './permissionOutcomes.js';
import type {
  Autonomy,
  BridgeRuntimeSnapshot,
  ClientCommand,
  NeedsYouAsk,
  PermissionKind,
  PermissionOutcome,
  QuestionAnswer,
  PermissionRequest,
  SecretCardEvent,
  ServerEvent,
  SessionQuestion,
  SessionSummary,
} from '@droidex/protocol';
import {
  nextInteractionRequestId,
  type AskedWhileWorking,
  type QuestionOutcome,
  type ProviderApprovalRequest,
  type ProviderInteractions,
  type ProviderQuestionAnswers,
} from './providers/interactions.js';
import { errMsg } from './errors.js';
import type { ProviderSession } from './providers/session.js';

interface PendingPermission {
  resolve: (outcome: PermissionOutcome) => void;
  responding?: boolean;
  approval: ProviderApprovalRequest;
}

// A secret request or run card. It outlives the tool call that opened it: a
// call stops waiting after a while and the next identical call takes it up
// again by its key. Aborting it stops whatever is waiting or running on it.
interface PendingSecret {
  key: string;
  live: InteractionLiveSession;
  controller: AbortController;
  running: boolean;
  /** Set once the card is on screen. */
  shown?: SecretCardEvent;
}

/** One open secret card, as the tool that opened or took it up holds it. */
export interface SecretCard {
  readonly requestId: string;
  readonly signal: AbortSignal;
  /** Still open, in the same live session that opened it. */
  isCurrent(): boolean;
  /** Approved and running: no longer waiting on the user. */
  setRunning(): void;
  /** Settles the card and takes it off the screen. Idempotent. */
  close(): void;
}

interface InteractionScope {
  generation: number;
  pendingPermissions: Map<string, PendingPermission>;
  /** Lead reviews hold the worker's turn, but are never requests to a window. */
  reviewing: Map<string, AbortController>;
  reviewed: Set<string>;
  pendingQuestions: Map<
    string,
    {
      questions: SessionQuestion['questions'];
      resolve: (answers: ProviderQuestionAnswers) => void;
      validateTyped?: (index: number, answer: string) => void;
      /** Set on a question the agent did not stop for. */
      whileWorking?: AskedWhileWorking;
    }
  >;
  pendingSecrets: Map<string, PendingSecret>;
  permissionGrants: Set<string>;
}

export interface InteractionLiveSession {
  turn?: Pick<PrimaryTurnState, 'typedTurn' | 'interrupting'>;
  summary: SessionSummary;
  session: Pick<ProviderSession, 'autonomy' | 'isClosed'>;
  closePromise?: Promise<void>;
}

export type ProjectReview = (signal: AbortSignal) => Promise<'proceed_once' | 'refuse' | 'user'>;

type InteractionError = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

export interface SessionInteractionsDependencies {
  onSessionAvailable?: ((appSessionId: string) => void) | undefined;
  getLiveSession: (id: string) => InteractionLiveSession | undefined;
  updateSummary: (id: string, patch: Partial<SessionSummary>) => void;
  // Moves the provider in and out of planning. The summary that goes with it is
  // this layer's own, which is why the provider call is all this does.
  setProviderSpecMode: (appSessionId: string, spec: boolean) => Promise<void>;
  setAutonomy: (appSessionId: string, autonomy: Autonomy) => Promise<boolean>;
  emit: (event: ServerEvent) => void;
  emitError: (error: InteractionError) => void;
  /** An approval or question starts waiting for an answer. */
  requestOpened?: (appSessionId: string, requestId: string, ask: NeedsYouAsk) => void;
  /** It stopped waiting: answered, cancelled, or its chat closed. */
  requestClosed?: (appSessionId: string, requestId: string) => void;
  /** The user answers it in its chat; throws to refuse the answer before it goes. */
  requestAnswered?: (appSessionId: string, requestId: string) => void;
  /** Settles the transcript row of a question the agent did not stop for. */
  recordOutcome: (appSessionId: string, toolUseId: string, outcome: QuestionOutcome) => void;
  /** Sends the answer to a question the agent did not stop for as the chat's next message. */
  sendAnswer: (
    appSessionId: string,
    message: string,
    fromUser: boolean,
    /** Stop took the answer back before the agent read it. */
    onUnsent: () => void,
  ) => void;
}

function sessionQuestion(
  appSessionId: string,
  requestId: string,
  {
    questions,
    whileWorking,
  }: { questions: SessionQuestion['questions']; whileWorking?: AskedWhileWorking },
): SessionQuestion {
  return { appSessionId, requestId, questions, ...(whileWorking ? { whileWorking: true } : {}) };
}

type InteractionCommand = Extract<ClientCommand, { type: 'approval.respond' | 'question.respond' }>;

export class SessionInteractions {
  private readonly scopes = new Map<string, InteractionScope>();
  consumeProjectGrant?: (
    appSessionId: string,
    approval: ProviderApprovalRequest,
  ) => Promise<boolean> | undefined;
  /** What the Bot a session belongs to saved and works in. */
  botData?: (appSessionId: string) => BotData | undefined;
  /** True for an automation run session owned by a Bot. */
  isBotAutomation?: (appSessionId: string) => boolean;
  botAutonomy?: (appSessionId: string) => Autonomy | undefined;
  /** Whether a step of Bot Home, a writer child or a chat the user handed to Bot runs without them. */
  allowBotStep?: (appSessionId: string, approval: ProviderApprovalRequest) => boolean;
  /** A one-shot grant of Home or a Bot child for this exact step, which the user approved. */
  consumeBotGrant?: (
    appSessionId: string,
    approval: ProviderApprovalRequest,
  ) => Promise<boolean> | undefined;
  projectGate?: {
    unattended(appSessionId: string): boolean;
    /** Whether something the user forbade has to be caught in a worker's steps. */
    restricted(appSessionId: string): boolean;
    delegates(appSessionId: string): boolean;
    route(
      appSessionId: string,
      approval: ProviderApprovalRequest,
    ): MemberGate | ProjectReview | { kind: 'refuse'; detail: string } | undefined;
    /** Whether a gate or a restriction of the user's holds a worker's step. Undefined for other chats. */
    holds(appSessionId: string, approval: GateApproval): boolean | undefined;
  };
  /** The user's answer to a request, from a window, as it settles. */
  onPermissionAnswered?: (request: PermissionRequest, outcome: PermissionOutcome) => void;

  constructor(private readonly dependencies: SessionInteractionsDependencies) {}

  async handle(cmd: InteractionCommand): Promise<'applied' | 'unavailable' | 'rejected'> {
    switch (cmd.type) {
      case 'approval.respond': {
        const pending = this.pendingPermission(cmd.appSessionId, cmd.requestId);
        // A card for a request nothing waits on any more comes off the screen unanswered.
        if (!pending) {
          this.dependencies.emit({
            type: 'interaction.cancelled',
            appSessionId: cmd.appSessionId,
            requestId: cmd.requestId,
          });
          return 'unavailable';
        }
        if (pending.responding) return 'unavailable';
        const { request } = pending.approval;
        if (!this.recordAnswer(cmd, { type: 'approval.requested', request })) return 'rejected';
        const applied = await this.respondToApproval(
          cmd.appSessionId,
          cmd.requestId,
          cmd.outcome,
          true,
          (outcome) => this.onPermissionAnswered?.(request, outcome),
        );
        return applied ? 'applied' : 'rejected';
      }
      case 'question.respond': {
        const pending = this.pendingQuestionFor(cmd.appSessionId, cmd.requestId);
        if (!pending) return 'unavailable';
        const question = sessionQuestion(cmd.appSessionId, cmd.requestId, pending);
        if (!this.recordAnswer(cmd, { type: 'question.requested', question })) return 'rejected';
        return this.respondToQuestion(
          cmd.appSessionId,
          cmd.requestId,
          cmd.cancelled,
          cmd.answers,
          true,
        )
          ? 'applied'
          : 'unavailable';
      }
    }
    cmd satisfies never;
  }

  /* Needs You records the user's answer before it goes. When it refuses, the
     request still waits, so its card, which the window cleared on click, comes
     back with the reason. The chat itself is fine, hence recoverable. */
  private recordAnswer(cmd: InteractionCommand, card: ServerEvent): boolean {
    try {
      this.dependencies.requestAnswered?.(cmd.appSessionId, cmd.requestId);
      return true;
    } catch (error) {
      this.dependencies.emit(card);
      this.dependencies.emitError({
        appSessionId: cmd.appSessionId,
        code: 'interaction.answer_unrecorded',
        message: errMsg(error),
        recoverable: true,
      });
      return false;
    }
  }

  interactionsFor(ref: { id: string }): ProviderInteractions {
    const isBlockedDuringAutoFix = (kind: PermissionKind, raw: unknown) => {
      const live = this.dependencies.getLiveSession(ref.id);
      return (
        !!live?.turn?.typedTurn?.autoFix &&
        blockedDuringAutoFix({ request: { kind, raw }, confirmationType: kind }, live.summary.cwd)
      );
    };
    const subsessionBlockReason = (kind: PermissionKind, raw: unknown): string | undefined => {
      const live = this.dependencies.getLiveSession(ref.id);
      if (!live) return undefined;
      if (isGuardedSession(live.summary)) {
        const block = evaluateSubsessionBlock(
          { request: { kind, raw }, confirmationType: kind },
          { cwd: live.summary.cwd, own: this.botData?.(ref.id) },
        );
        if (block) return block.reason;
      }
      return evaluateFirstMateMemoryBlock(
        { request: { kind, raw }, confirmationType: kind },
        { cwd: live.summary.cwd },
      )?.reason;
    };
    return {
      botSandboxPaths: () => {
        const own = this.botData?.(ref.id);
        if (!own) return undefined;
        const live = this.dependencies.getLiveSession(ref.id);
        return live ? subsessionSandboxPaths(live.summary.cwd, own) : botSandboxPaths(own);
      },
      subsessionSandboxPaths: () => {
        const live = this.dependencies.getLiveSession(ref.id);
        const own = this.botData?.(ref.id);
        if (live && isGuardedSession(live.summary)) {
          return subsessionSandboxPaths(live.summary.cwd, own);
        }
        return own ? botSandboxPaths(own) : undefined;
      },
      subsessionBlockReason,
      projectAsksFirst: () =>
        this.projectGate?.unattended(ref.id) === true ||
        this.projectGate?.restricted(ref.id) === true,
      isBlockedDuringAutoFix,
      runsUnasked: ({ serverName, toolName }) => {
        const role = botToolRole(this.dependencies.getLiveSession(ref.id)?.summary.botTools);
        return (
          role !== undefined &&
          shouldAutoApproveBotTool(
            serverName,
            toolName,
            role,
            this.botAutonomy ? (this.botAutonomy(ref.id) ?? 'off') : 'high',
          )
        );
      },
      requiresApprovalReview: (kind, raw, source) => {
        const live = this.dependencies.getLiveSession(ref.id);
        const unattended =
          !!live && this.projectGate?.unattended(live.summary.appSessionId) === true;
        // Hard-blocked subsession categories (running app, forbidden dir, non-noreply push)
        // and Project private FirstMateMemory.md must always be intercepted across all sessions.
        if (subsessionBlockReason(kind, raw)) return true;
        // An interrupting gated agent must still reach decideApproval's Stop gate.
        if (live && (unattended || isGatedAgent(live.summary)) && live.turn?.interrupting)
          return true;
        // A Bot session's unreviewed steps are a fixed list, not what a classifier lets by.
        if (live?.summary.botTools)
          return (
            !botStepRunsUnreviewed(kind, raw) ||
            this.reachesAnotherBots(live.summary, {
              request: { kind, raw },
              confirmationType: kind,
            })
          );
        if (live && this.isBotAutomation?.(live.summary.appSessionId)) {
          if (
            this.reachesAnotherBots(live.summary, {
              request: { kind, raw },
              confirmationType: kind,
            })
          )
            return true;
        }
        if (requestsSandboxAccess(kind, raw) || isBlockedDuringAutoFix(kind, raw)) return true;
        if (!live || (!unattended && !isGatedAgent(live.summary))) return false;
        // PreToolUse observes every step. Only an actual request needs the lead's decision.
        if (source !== 'observation' && this.projectGate?.delegates(live.summary.appSessionId))
          return true;
        const step = { request: { kind, raw }, confirmationType: kind };
        if (isSpawnedSubsession(live.summary)) {
          return (
            classifyApproval(step, {
              ...subsessionGateContext(live.summary.cwd),
              unattended,
            }) !== 'none'
          );
        }
        return (
          this.projectGate?.holds(live.summary.appSessionId, step) ??
          classifyApproval(step, {
            ...(isSubsession(live.summary)
              ? subsessionGateContext(live.summary.cwd)
              : worktreeGateContext(live.summary.cwd)),
            unattended,
          }) !== 'none'
        );
      },
      sessionFolder: () => {
        const session = this.dependencies.getLiveSession(ref.id)?.summary;
        return session?.workspaceKind === 'none' ? undefined : session?.cwd;
      },
      requestApproval: (approval) => this.decideApproval(ref.id, approval),
      requestQuestion: (questions, validateTyped, signal) =>
        this.askQuestion(ref.id, questions, { validateTyped, signal }),
      askWhileWorking: (questions, whileWorking) => {
        void this.askQuestion(ref.id, questions, { whileWorking });
      },
      isActive: () => {
        const live = this.dependencies.getLiveSession(ref.id);
        return live !== undefined && live.closePromise === undefined;
      },
      cancelPending: () => {
        this.cancelPending(ref.id);
      },
    };
  }

  // A turn settles whatever it was waiting on. Without this the provider's own
  // callback gives up on an interrupt while the resolver and its card stay
  // behind, so the next turn starts under a prompt nobody can answer.
  cancelPending(sessionId: string): void {
    const liveSession = this.dependencies.getLiveSession(sessionId);
    const scope = liveSession ? this.scopes.get(liveSession.summary.appSessionId) : undefined;
    if (!scope) return;
    scope.generation++;
    for (const review of scope.reviewing.values()) review.abort();
    scope.reviewing.clear();
    const appSessionId = liveSession?.summary.appSessionId ?? sessionId;
    for (const [requestId, pending] of [...scope.pendingPermissions]) {
      scope.pendingPermissions.delete(requestId);
      this.dependencies.requestClosed?.(appSessionId, requestId);
      pending.resolve('cancel');
      this.dependencies.emit({ type: 'interaction.cancelled', appSessionId, requestId });
    }
    for (const [requestId, { resolve }] of [...scope.pendingQuestions]) {
      scope.pendingQuestions.delete(requestId);
      this.dependencies.requestClosed?.(appSessionId, requestId);
      resolve({ cancelled: true, answers: [] });
      this.dependencies.emit({ type: 'interaction.cancelled', appSessionId, requestId });
    }
    this.cancelSecrets(appSessionId);
  }

  /**
   * Ends every secret card of this conversation: a stopped turn, a closed chat.
   * Settled here, before anything awaits, so a decision or a run result that
   * arrives later finds its card gone.
   */
  cancelSecrets(appSessionId: string, announce = true): void {
    const scope = this.scopes.get(appSessionId);
    if (!scope) return;
    for (const [requestId, pending] of [...scope.pendingSecrets]) {
      scope.pendingSecrets.delete(requestId);
      pending.controller.abort(new Error('The turn was stopped before this finished.'));
      if (announce && !pending.running)
        this.dependencies.emit({ type: 'interaction.cancelled', appSessionId, requestId });
    }
  }

  openSecretCard(appSessionId: string, key: string): SecretCard {
    const live = this.dependencies.getLiveSession(appSessionId);
    if (!live || live.closePromise) throw new Error('This DROIDEX chat is no longer open.');
    const requestId = randomUUID();
    const pending: PendingSecret = { key, live, controller: new AbortController(), running: false };
    this.scope(live.summary.appSessionId).pendingSecrets.set(requestId, pending);
    return this.secretCard(live.summary.appSessionId, requestId, pending);
  }

  /** Puts an open card on screen, now and in any window that opens later. */
  showSecretCard(appSessionId: string, requestId: string, event: SecretCardEvent): void {
    const live = this.dependencies.getLiveSession(appSessionId);
    const scope = live ? this.scopes.get(live.summary.appSessionId) : undefined;
    const pending = scope?.pendingSecrets.get(requestId);
    if (!pending) return;
    pending.shown = event;
    this.dependencies.emit(event);
  }

  /** The open card asking for exactly this, so a repeated call waits on it again. */
  findSecretCard(appSessionId: string, key: string): SecretCard | undefined {
    const live = this.dependencies.getLiveSession(appSessionId);
    const scope = live ? this.scopes.get(live.summary.appSessionId) : undefined;
    for (const [requestId, pending] of scope?.pendingSecrets ?? []) {
      if (pending.key === key && !pending.running && pending.live === live)
        return this.secretCard(live.summary.appSessionId, requestId, pending);
    }
    return undefined;
  }

  private secretCard(appSessionId: string, requestId: string, pending: PendingSecret): SecretCard {
    const isCurrent = () =>
      this.scopes.get(appSessionId)?.pendingSecrets.get(requestId) === pending &&
      this.dependencies.getLiveSession(appSessionId) === pending.live &&
      !pending.live.closePromise;
    return {
      requestId,
      signal: pending.controller.signal,
      isCurrent,
      // The card retires once the run starts, so the chat reads as working again;
      // the run stays here until close, so a Stop still aborts it.
      setRunning: () => {
        if (!isCurrent() || pending.running) return;
        pending.running = true;
        this.dependencies.emit({ type: 'interaction.cancelled', appSessionId, requestId });
      },
      close: () => {
        const scope = this.scopes.get(appSessionId);
        if (scope?.pendingSecrets.get(requestId) !== pending) return;
        scope.pendingSecrets.delete(requestId);
        if (!pending.running)
          this.dependencies.emit({ type: 'interaction.cancelled', appSessionId, requestId });
        if (!this.hasPending(appSessionId)) this.dependencies.onSessionAvailable?.(appSessionId);
      },
    };
  }

  private async decideApproval(
    sessionId: string,
    approval: ProviderApprovalRequest,
  ): Promise<PermissionOutcome> {
    const liveSession = this.dependencies.getLiveSession(sessionId);
    if (!liveSession) return 'cancel';
    const { appSessionId } = liveSession.summary;
    const unattended = this.projectGate?.unattended(appSessionId) === true;
    // A Stop ends a gated agent's authority at once: a step it asks for while
    // the provider unwinds is cancelled, not allowed or shown to the user.
    if ((unattended || isGatedAgent(liveSession.summary)) && liveSession.turn?.interrupting)
      return 'cancel';
    // Hard-blocked subsession rules (running app & live data, held-out dirs, non-noreply pushes)
    // are refused before any autonomy level, grant, or approval card could let them run.
    const subsessionBlock = isGuardedSession(liveSession.summary)
      ? evaluateSubsessionBlock(approval, {
          cwd: liveSession.summary.cwd,
          own: this.botData?.(appSessionId),
        })
      : undefined;
    if (subsessionBlock) {
      this.dependencies.emitError({ appSessionId, message: subsessionBlock.reason });
      return 'refuse';
    }
    const firstMateBlock = evaluateFirstMateMemoryBlock(approval, { cwd: liveSession.summary.cwd });
    if (firstMateBlock) {
      this.dependencies.emitError({ appSessionId, message: firstMateBlock.reason });
      return 'refuse';
    }
    // Refused before any level, grant or card could let it run.
    const isBotAutomation = this.isBotAutomation?.(appSessionId) === true;
    if (
      (liveSession.summary.botTools || isBotAutomation) &&
      this.reachesAnotherBots(liveSession.summary, approval)
    )
      return 'refuse';
    const projectRole = projectToolRole(liveSession.summary);
    const botRole = botToolRole(liveSession.summary.botTools);
    const providerSession = liveSession.session;
    if (
      liveSession.turn?.typedTurn?.autoFix &&
      blockedDuringAutoFix(approval, liveSession.summary.cwd)
    ) {
      this.dependencies.emitError({
        appSessionId: liveSession.summary.appSessionId,
        message: approval.request.connector
          ? `Auto-fix cannot change anything in ${approval.request.connector}. Ask for it in a message of your own.`
          : 'Auto-fix cannot expand sandbox access, merge PRs, force-push, run destructive resets, or start its own CI watch.',
      });
      return 'refuse';
    }
    // Only Project workers can delegate. Auto-fix still has its own checks above.
    const requestId = approval.request.requestId;
    const scope = this.scope(appSessionId);
    const generation = scope.generation;
    if (
      projectRole === 'worker' &&
      (scope.reviewed.has(requestId) || scope.pendingPermissions.has(requestId))
    )
      return 'cancel';
    const gate =
      projectRole === 'worker' ? this.projectGate?.route(appSessionId, approval) : undefined;
    const tools = approval.mcpTools ?? [];
    if (
      unattended &&
      projectRole &&
      tools.length &&
      tools.every(({ serverName, toolName }) =>
        shouldAutoApproveProjectTool(serverName, toolName, projectRole),
      )
    )
      return 'proceed_once';
    if (typeof gate === 'object' && gate.kind === 'refuse') {
      this.dependencies.emitError({ appSessionId, message: gate.detail });
      return 'refuse';
    }
    const spawnedSubsession = isSpawnedSubsession(liveSession.summary);
    const spawnedGate = spawnedSubsession
      ? classifyApproval(approval, {
          ...subsessionGateContext(liveSession.summary.cwd),
          unattended,
        })
      : undefined;
    const held =
      unattended &&
      (projectRole === 'worker'
        ? gate !== 'none'
        : classifyApproval(approval, {
            ...worktreeGateContext(liveSession.summary.cwd),
            unattended,
          }) !== 'none');
    const isOrdinarySpawnedStep = () => {
      if (!spawnedSubsession || spawnedGate !== 'none') return false;
      if (
        tools.length > 0 ||
        approval.confirmationType === COMPUTER_USE_CONFIRMATION ||
        approval.confirmationType === SIMULATOR_CONFIRMATION ||
        approval.request.kind === 'spec'
      )
        return false;
      const prompts = gatePrompts(approval);
      if (prompts.length > 0 && prompts.every((prompt) => prompt.toolKind === 'read')) return true;
      const level = providerSession.autonomy;
      if (level === 'high' || level === 'bypass' || level === 'medium') return true;
      return (
        level === 'low' &&
        (approval.request.kind === 'edit' ||
          approval.request.kind === 'create' ||
          approval.request.kind === 'apply_patch')
      );
    };
    const runs =
      projectRole === 'worker'
        ? gate === 'none'
        : isOrdinarySpawnedStep() ||
          (!botRole &&
            liveSession.turn?.typedTurn?.autoFix &&
            (providerSession.autonomy === 'high' || providerSession.autonomy === 'bypass') &&
            approval.confirmationType !== COMPUTER_USE_CONFIRMATION &&
            approval.confirmationType !== SIMULATOR_CONFIRMATION &&
            approval.request.kind !== 'spec');
    if (runs && !held)
      return liveSession.closePromise || approval.signal?.aborted ? 'cancel' : 'proceed_once';
    const sameSession = () =>
      this.dependencies.getLiveSession(sessionId) === liveSession &&
      liveSession.session === providerSession;
    const isCurrent = () => !approval.signal?.aborted && sameSession();
    const autoApproved = (unattended: boolean) => {
      if (held || !isCurrent() || liveSession.closePromise) return false;
      const autonomy = liveSession.session.autonomy;
      // A Bot session runs its own role's tools, the browser and computer use without a card, nothing else.
      const allowed = (tool: (typeof tools)[number]) =>
        botRole
          ? shouldAutoApproveBotTool(
              tool.serverName,
              tool.toolName,
              botRole,
              this.botAutonomy ? (this.botAutonomy(sessionId) ?? 'off') : 'high',
            )
          : shouldAutoApproveAutomationTool(
              tool.serverName,
              tool.toolName,
              autonomy,
              unattended,
              tool.input,
            ) ||
            shouldAutoApproveSessionsTool(
              tool.serverName,
              tool.toolName,
              autonomy,
              unattended,
              tool.input,
              sessionId,
            ) ||
            shouldAutoApproveCanvasTool(tool.serverName, tool.toolName) ||
            (liveSession.summary.interactionMode !== 'spec' &&
              (shouldAutoApproveBrowserTool(tool.serverName, tool.toolName, autonomy) ||
                shouldAutoApproveComputerUse(tool.serverName, tool.toolName))) ||
            shouldAutoApproveSimulator(tool.serverName, tool.toolName) ||
            shouldAutoApproveLoadTools(tool.serverName, tool.toolName) ||
            (projectRole
              ? shouldAutoApproveProjectTool(tool.serverName, tool.toolName, projectRole) ||
                (projectRole !== 'rescue' &&
                  PROJECT_LIBRARY_TOOL_NAMES.some((name) => name === tool.toolName) &&
                  shouldAutoApproveLibraryTool(tool.serverName, tool.toolName))
              : shouldAutoApproveLibraryTool(tool.serverName, tool.toolName));
      return tools.length > 0 && tools.every(allowed);
    };
    const safeForUnattended = autoApproved(true);
    const safeForInteractive = autoApproved(false);
    if (
      safeForUnattended ||
      (safeForInteractive &&
        !(await isUnattendedAutomationSession(liveSession.summary.appSessionId)) &&
        autoApproved(false))
    ) {
      return 'proceed_once';
    }
    if (!isCurrent()) return 'cancel';
    // Only the user lets a Bot chat use an app: no rule, level or grant of Bot's answers that card.
    const isBotAppCard =
      botRole !== undefined && approval.confirmationType === COMPUTER_USE_CONFIRMATION;
    if (botRole && liveSession.closePromise) return 'cancel';
    if (botRole && !isBotAppCard) {
      if (botStepRunsUnreviewed(approval.request.kind, approval.request.raw)) return 'proceed_once';
      // A Bot reader has nothing else to ask for; a step of Home or a writer can become a decision.
      if (botRole === 'reader') return 'refuse';
      const botLevel = this.botAutonomy ? (this.botAutonomy(appSessionId) ?? 'off') : 'high';
      if (
        (tools.length === 0 || botLevel === 'high' || botLevel === 'bypass') &&
        this.allowBotStep?.(appSessionId, approval)
      )
        return 'proceed_once';
    }
    if (!botRole && isBotAutomation) {
      if (liveSession.closePromise || liveSession.turn?.interrupting) return 'cancel';
      const merges = allowedMerges(
        approval,
        {
          cwd: liveSession.summary.cwd,
          botHome: this.botData?.(appSessionId)?.folder,
        },
        liveSession.session.autonomy,
      );
      if (merges && merges.length === 0) return 'proceed_once';
    }
    // A chat of the user's own that they handed to Bot. A Stop holds there too.
    const isOwnChat = !botRole && !projectRole;
    if (
      isOwnChat &&
      !liveSession.closePromise &&
      !liveSession.turn?.interrupting &&
      this.allowBotStep?.(appSessionId, approval)
    )
      return 'proceed_once';
    const ownsScope = () =>
      sameSession() &&
      !liveSession.closePromise &&
      scope.generation === generation &&
      this.scopes.get(appSessionId) === scope;
    const scopeCurrent = () => ownsScope() && !approval.signal?.aborted;
    const grantCurrent = () => scopeCurrent() && isGatedAgent(liveSession.summary);
    if (!held && !isBotAppCard && grantCurrent()) {
      const consume = botRole ? this.consumeBotGrant : this.consumeProjectGrant;
      const consuming = consume?.(appSessionId, approval);
      if (consuming) {
        let spent: boolean;
        try {
          spent = await consuming;
        } catch (error) {
          if (!grantCurrent()) return 'cancel';
          this.dependencies.emitError({
            code: 'permission.grant_failed',
            appSessionId,
            message: errMsg(error),
          });
          return 'cancel';
        }
        if (!grantCurrent()) return 'cancel';
        if (spent) return 'proceed_once';
      }
    }
    if (typeof gate === 'function') {
      if (!scopeCurrent() || scope.reviewed.has(requestId)) return 'cancel';
      // Retain only the identity. No decision applies to another callback.
      scope.reviewed.add(requestId);
      const stop = new AbortController();
      scope.reviewing.set(requestId, stop);
      const signal = approval.signal
        ? AbortSignal.any([approval.signal, stop.signal])
        : stop.signal;
      const result = await gate(signal).finally(() => {
        scope.reviewing.delete(requestId);
      });
      if (!ownsScope() || providerSession.isClosed || liveSession.turn?.interrupting)
        return 'cancel';
      const outcome = signal.aborted ? 'cancel' : result;
      if (outcome !== 'user') {
        if (!this.hasPending(appSessionId)) this.dependencies.onSessionAvailable?.(appSessionId);
        return outcome;
      }
    }
    return await new Promise<PermissionOutcome>((resolve) => {
      const { request, signature } = approval;
      // What a gated agent still asks is decided every time, apart from a level for an app,
      // which only the user gives a Bot chat.
      const canAlwaysAllow =
        request.canAlwaysAllow &&
        Boolean(signature) &&
        ((!unattended && !isGatedAgent(liveSession.summary)) || isBotAppCard);
      if (canAlwaysAllow && signature && scope.permissionGrants.has(signature)) {
        resolve('proceed_always');
        return;
      }
      const asked = { ...request, canAlwaysAllow };
      const cancel = () => {
        if (!scope.pendingPermissions.delete(request.requestId)) return;
        this.dependencies.requestClosed?.(appSessionId, request.requestId);
        resolve('cancel');
        this.dismiss(appSessionId, request.requestId);
      };
      approval.signal?.addEventListener('abort', cancel, { once: true });
      scope.pendingPermissions.set(request.requestId, {
        resolve: (outcome) => {
          approval.signal?.removeEventListener('abort', cancel);
          resolve(outcome);
        },
        approval: { ...approval, request: asked },
      });
      this.dependencies.emit({ type: 'approval.requested', request: asked });
      this.dependencies.requestOpened?.(appSessionId, request.requestId, {
        kind: 'approval',
        title: request.title,
        detail: request.detail,
        ...(request.diff ? { diff: request.diff } : {}),
      });
    });
  }

  private reachesAnotherBots(
    { appSessionId, cwd }: SessionSummary,
    approval: GateApproval,
  ): boolean {
    // A Bot chat that no Bot answers for has nothing of its own.
    return reachesAnotherBot(approval, this.botData?.(appSessionId) ?? {}, cwd);
  }

  private dismiss(appSessionId: string, requestId: string): void {
    this.dependencies.emit({ type: 'interaction.cancelled', appSessionId, requestId });
    if (!this.hasPending(appSessionId)) this.dependencies.onSessionAvailable?.(appSessionId);
  }

  /** This review also had a reply for the user. A late tool or answer belongs to its own turn. */
  announceTurn(appSessionId: string, identity: symbol): void {
    const live = this.dependencies.getLiveSession(appSessionId);
    if (live?.summary.permissionReview && live.turn?.typedTurn?.identity === identity)
      this.dependencies.updateSummary(appSessionId, { permissionReview: undefined });
  }

  private askQuestion(
    sessionId: string,
    questions: SessionQuestion['questions'],
    {
      validateTyped,
      signal,
      whileWorking,
    }: {
      validateTyped?: ((index: number, answer: string) => void) | undefined;
      signal?: AbortSignal | undefined;
      whileWorking?: AskedWhileWorking;
    },
  ): Promise<ProviderQuestionAnswers> {
    return new Promise<ProviderQuestionAnswers>((resolve) => {
      const liveSession = this.dependencies.getLiveSession(sessionId);
      if (!liveSession || signal?.aborted) {
        resolve({ cancelled: true, answers: [] });
        return;
      }
      const { appSessionId } = liveSession.summary;
      const { pendingQuestions } = this.scope(appSessionId);
      const requestId = nextInteractionRequestId();
      const cancel = () => {
        if (!pendingQuestions.delete(requestId)) return;
        this.dependencies.requestClosed?.(appSessionId, requestId);
        resolve({ cancelled: true, answers: [] });
        this.dismiss(appSessionId, requestId);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const review = liveSession.summary.permissionReview && liveSession.turn?.typedTurn?.identity;
      const pending = {
        questions,
        resolve: (result: ProviderQuestionAnswers) => {
          signal?.removeEventListener('abort', cancel);
          resolve(result);
          if (review && !result.cancelled) this.announceTurn(appSessionId, review);
        },
        validateTyped,
        ...(whileWorking ? { whileWorking } : {}),
      };
      pendingQuestions.set(requestId, pending);
      this.dependencies.emit({
        type: 'question.requested',
        question: sessionQuestion(sessionId, requestId, pending),
      });
      this.dependencies.requestOpened?.(appSessionId, requestId, { kind: 'question', questions });
    });
  }

  async respondToApproval(
    appSessionId: string,
    requestId: string,
    outcome: string,
    answeredByUser = false,
    /** Sees the request settle, before anything that waited on it is retired. */
    onSettled?: (outcome: PermissionOutcome) => void,
  ): Promise<boolean> {
    const liveSession = this.dependencies.getLiveSession(appSessionId);
    if (!liveSession) return false;
    const scope = this.scopes.get(liveSession.summary.appSessionId);
    const pending = scope?.pendingPermissions.get(requestId);
    // Answering is asynchronous: a second click must not resolve the same
    // request twice, nor resolve it into a session that has since been replaced.
    if (!scope || !pending || pending.responding) return false;
    pending.responding = true;
    const providerSession = liveSession.session;
    const isPending = () =>
      this.scopes.get(liveSession.summary.appSessionId) === scope &&
      scope.pendingPermissions.get(requestId) === pending;
    const sameSession = () =>
      this.dependencies.getLiveSession(appSessionId) === liveSession &&
      liveSession.session === providerSession;
    const isApprovalCurrent = () =>
      isPending() &&
      sameSession() &&
      !providerSession.isClosed &&
      !liveSession.closePromise &&
      !pending.approval.signal?.aborted;
    const settle = (result: PermissionOutcome): boolean => {
      if (!isPending()) return false;
      const current = isApprovalCurrent();
      scope.pendingPermissions.delete(requestId);
      this.dependencies.requestClosed?.(liveSession.summary.appSessionId, requestId);
      if (!current) {
        pending.resolve('cancel');
        if (sameSession()) this.dismiss(appSessionId, requestId);
        return false;
      }
      if (isAlwaysOutcome(result) && pending.approval.signature)
        scope.permissionGrants.add(pending.approval.signature);
      pending.resolve(result);
      onSettled?.(result);
      this.dependencies.emit({
        type: 'interaction.cancelled',
        appSessionId,
        requestId,
        ...(answeredByUser ? { answeredByUser: true } : {}),
      });
      if (!this.hasPending(liveSession.summary.appSessionId))
        this.dependencies.onSessionAvailable?.(liveSession.summary.appSessionId);
      return true;
    };
    let normalized: PermissionOutcome;
    try {
      normalized = normalizePermissionOutcome(outcome);
    } catch (error) {
      this.dependencies.emitError({
        code: 'permission.invalid_outcome',
        appSessionId,
        message: errMsg(error),
      });
      normalized = 'cancel';
    }
    if (isAlwaysOutcome(normalized) && !pending.approval.request.canAlwaysAllow)
      normalized = 'proceed_once';
    // An approved plan runs in Auto, so the provider has to leave planning
    // first. If it refuses, the plan is declined instead of approved into a
    // session that is still planning.
    if (pending.approval.request.kind === 'spec' && isApprovalOutcome(normalized)) {
      // A gated agent's plan runs at the autonomy its owner set.
      if (isGatedAgent(liveSession.summary)) normalized = 'proceed_once';
      const sessionId = liveSession.summary.appSessionId;
      if (
        !(await this.leaveSpecForRun(
          liveSession,
          planApprovalAutonomy(normalized),
          isApprovalCurrent,
        ))
      ) {
        settle('cancel');
        return false;
      }
      // From here to the settlement nothing awaits, so a Stop, close or
      // replacement lands either before Auto is published, and the plan is
      // declined with the session put back into Spec, or after it is settled.
      if (!isApprovalCurrent()) {
        const stillOpen =
          this.dependencies.getLiveSession(sessionId) === liveSession &&
          !liveSession.session.isClosed &&
          !liveSession.closePromise;
        if (stillOpen) await this.restoreProviderSpecMode(sessionId);
        settle('cancel');
        return false;
      }
      try {
        this.dependencies.updateSummary(sessionId, { interactionMode: 'auto', phase: 'running' });
      } catch (error) {
        // The provider already left planning; without a record of it the chat
        // and its session disagree, so the provider is put back where the chat is.
        await this.restoreProviderSpecMode(sessionId);
        this.reportSpecExitFailure(sessionId, error);
        settle('cancel');
        return false;
      }
    }
    return settle(normalized);
  }

  private pendingPermission(appSessionId: string, requestId: string) {
    const liveSession = this.dependencies.getLiveSession(appSessionId);
    const scope = liveSession ? this.scopes.get(liveSession.summary.appSessionId) : undefined;
    return scope?.pendingPermissions.get(requestId);
  }

  /** False when nothing was waiting on this request, so no answer was taken. */
  respondToQuestion(
    appSessionId: string,
    requestId: string,
    cancelled: boolean,
    answers: ProviderQuestionAnswers['answers'],
    fromUser = false,
  ): boolean {
    const liveSession = this.dependencies.getLiveSession(appSessionId);
    if (!liveSession) return false;
    const scope = this.scopes.get(liveSession.summary.appSessionId);
    const pending = scope?.pendingQuestions.get(requestId);
    if (!scope || !pending) return false;
    if (!cancelled && !fromUser) {
      for (const { index, custom } of answers)
        if (custom !== undefined) pending.validateTyped?.(index, custom);
    }
    scope.pendingQuestions.delete(requestId);
    this.dependencies.requestClosed?.(liveSession.summary.appSessionId, requestId);
    pending.resolve({ cancelled, answers });
    if (pending.whileWorking)
      this.settleWhileWorking(
        liveSession.summary.appSessionId,
        pending.whileWorking,
        cancelled ? undefined : answers,
        fromUser,
      );
    if (!this.hasPending(liveSession.summary.appSessionId))
      this.dependencies.onSessionAvailable?.(liveSession.summary.appSessionId);
    // Other windows, and one whose reconnect snapshot was taken before this
    // answer, still show the card. For a worker it also retires the lead's wake.
    if (fromUser)
      this.dependencies.emit({
        type: 'interaction.cancelled',
        appSessionId: liveSession.summary.appSessionId,
        requestId,
        ...(cancelled ? {} : { answeredByUser: true }),
      });
    return true;
  }

  /** The question's row keeps the outcome; only an answer goes on to the agent. */
  private settleWhileWorking(
    appSessionId: string,
    { toolUseId, answerMessage }: AskedWhileWorking,
    answers: QuestionAnswer[] | undefined,
    fromUser: boolean,
  ): void {
    this.dependencies.recordOutcome(appSessionId, toolUseId, answers ?? 'dismissed');
    if (!answers) return;
    this.dependencies.sendAnswer(appSessionId, answerMessage(answers), fromUser, () => {
      this.dependencies.recordOutcome(appSessionId, toolUseId, 'unsent');
    });
  }

  /** Whether this exact question is still waiting for an answer. */
  isQuestionPending(appSessionId: string, requestId: string): boolean {
    return this.pendingQuestionFor(appSessionId, requestId) !== undefined;
  }

  private pendingQuestionFor(appSessionId: string, requestId: string) {
    const liveSession = this.dependencies.getLiveSession(appSessionId);
    const scope = liveSession ? this.scopes.get(liveSession.summary.appSessionId) : undefined;
    return scope?.pendingQuestions.get(requestId);
  }

  /** The question to answer first: one the agent stopped for, then one it asked while working. */
  pendingQuestion(appSessionId: string): SessionQuestion | undefined {
    const liveSession = this.dependencies.getLiveSession(appSessionId);
    const scope = liveSession ? this.scopes.get(liveSession.summary.appSessionId) : undefined;
    const waiting = [...(scope?.pendingQuestions ?? [])];
    const first = waiting.find(([, asked]) => !asked.whileWorking) ?? waiting.at(0);
    return first && sessionQuestion(appSessionId, ...first);
  }

  /**
   * A permission request raised under this conversation. Child agents raise
   * theirs under their parent too, so a parent still working while a child
   * waits reads as waiting; the delivery cap can then run one more turn.
   */
  hasPendingApproval(appSessionId: string): boolean {
    const liveSession = this.dependencies.getLiveSession(appSessionId);
    const scope = liveSession ? this.scopes.get(liveSession.summary.appSessionId) : undefined;
    // One the user has answered is resuming the turn, not waiting on them.
    return [...(scope?.pendingPermissions.values() ?? [])].some((pending) => !pending.responding);
  }

  /**
   * Stopped on an approval no one has answered yet, or on a question. One the
   * agent asked while working counts once its turn is over.
   */
  isAwaitingAnswer(appSessionId: string): boolean {
    if (this.hasPendingApproval(appSessionId)) return true;
    const liveSession = this.dependencies.getLiveSession(appSessionId);
    const scope = liveSession ? this.scopes.get(liveSession.summary.appSessionId) : undefined;
    const working = liveSession?.summary.streaming === true;
    if (
      [...(scope?.pendingQuestions.values() ?? [])].some(
        (asked) => !(asked.whileWorking && working),
      )
    )
      return true;
    return [...(scope?.pendingSecrets.values() ?? [])].some((pending) => !pending.running);
  }

  pendingApproval(appSessionId: string, requestId?: string): PermissionRequest | undefined {
    const live = this.dependencies.getLiveSession(appSessionId);
    const scope = live ? this.scopes.get(live.summary.appSessionId) : undefined;
    const pending = requestId
      ? scope?.pendingPermissions.get(requestId)
      : [...(scope?.pendingPermissions.values() ?? [])].find((item) => !item.responding);
    return pending && !pending.responding ? pending.approval.request : undefined;
  }

  pendingApprovals(appSessionId: string): ProviderApprovalRequest[] {
    const live = this.dependencies.getLiveSession(appSessionId);
    if (!live || live.closePromise) return [];
    const scope = this.scopes.get(live.summary.appSessionId);
    return [...(scope?.pendingPermissions.values() ?? [])]
      .filter((pending) => !pending.responding && !pending.approval.signal?.aborted)
      .map((pending) => pending.approval);
  }

  wasReviewed(appSessionId: string, requestId: string): boolean {
    return this.scopes.get(appSessionId)?.reviewed.has(requestId) === true;
  }

  /** Every approval, question and secret card the user has not answered yet, in the chats `shows` lets through. */
  waiting(
    shows: (appSessionId: string) => boolean,
  ): Pick<BridgeRuntimeSnapshot, 'approvals' | 'questions' | 'secrets'> {
    const approvals: PermissionRequest[] = [];
    const questions: SessionQuestion[] = [];
    const secrets: SecretCardEvent[] = [];
    for (const [appSessionId, scope] of this.scopes) {
      if (!shows(appSessionId)) continue;
      for (const { approval, responding } of scope.pendingPermissions.values())
        if (!responding) approvals.push(approval.request);
      for (const [requestId, asked] of scope.pendingQuestions)
        questions.push(sessionQuestion(appSessionId, requestId, asked));
      for (const { shown, running } of scope.pendingSecrets.values())
        if (shown && !running) secrets.push(shown);
    }
    return { approvals, questions, secrets };
  }

  /** Any question still open, including one asked while working. */
  hasOpenQuestion(appSessionId: string): boolean {
    return (this.scopes.get(appSessionId)?.pendingQuestions.size ?? 0) > 0;
  }

  /**
   * Something the agent stopped for, which holds the chat until it settles. A Bot
   * chat goes on under a question about an app: they can take hours, and its turn
   * does not wait.
   */
  hasPending(appSessionId: string): boolean {
    const scope = this.scopes.get(appSessionId);
    if (!scope) return false;
    const isBots = this.dependencies.getLiveSession(appSessionId)?.summary.botTools !== undefined;
    return (
      scope.reviewing.size > 0 ||
      [...scope.pendingQuestions.values()].some((asked) => !asked.whileWorking) ||
      scope.pendingSecrets.size > 0 ||
      [...scope.pendingPermissions.values()].some(
        ({ approval }) => !isBots || approval.confirmationType !== COMPUTER_USE_CONFIRMATION,
      )
    );
  }

  forgetSession(appSessionId: string): void {
    // The chat is already gone, so nothing is announced.
    this.cancelSecrets(appSessionId, false);
    const scope = this.scopes.get(appSessionId);
    this.scopes.delete(appSessionId);
    for (const review of scope?.reviewing.values() ?? []) review.abort();
    for (const requestId of [
      ...(scope?.pendingPermissions.keys() ?? []),
      ...(scope?.pendingQuestions.keys() ?? []),
    ])
      this.dependencies.requestClosed?.(appSessionId, requestId);
  }

  private scope(appSessionId: string): InteractionScope {
    const existing = this.scopes.get(appSessionId);
    if (existing) return existing;
    const created: InteractionScope = {
      generation: 0,
      pendingPermissions: new Map(),
      reviewing: new Map(),
      reviewed: new Set(),
      pendingQuestions: new Map(),
      pendingSecrets: new Map(),
      permissionGrants: new Set(),
    };
    this.scopes.set(appSessionId, created);
    return created;
  }

  // The provider leaves planning first and the summary follows it: a chat that
  // reads as Auto while its session is still planning is the state this whole
  // path exists to avoid. True once the provider has left planning; the caller
  // publishes Auto, or puts the provider back, in step with the settlement.
  private async leaveSpecForRun(
    liveSession: InteractionLiveSession,
    autonomy: Autonomy | undefined,
    isApprovalCurrent: () => boolean,
  ): Promise<boolean> {
    const appSessionId = liveSession.summary.appSessionId;
    if (!isApprovalCurrent()) return false;
    try {
      if (autonomy !== undefined) {
        if (!(await this.dependencies.setAutonomy(appSessionId, autonomy))) return false;
        if (!isApprovalCurrent()) return false;
      }
      await this.dependencies.setProviderSpecMode(appSessionId, false);
      return true;
    } catch (error) {
      this.reportSpecExitFailure(appSessionId, error);
      return false;
    }
  }

  // If this fails too, the chat still reads as Spec while the session is not,
  // and the user has to hear it.
  private async restoreProviderSpecMode(appSessionId: string): Promise<void> {
    try {
      await this.dependencies.setProviderSpecMode(appSessionId, true);
    } catch (error) {
      this.dependencies.emitError({
        code: 'spec.restore_failed',
        appSessionId,
        message: `The session left plan mode but could not be put back: ${errMsg(error)}. Toggle Spec off and on to resync.`,
      });
    }
  }

  private reportSpecExitFailure(appSessionId: string, error: unknown): void {
    this.dependencies.emitError({
      code: 'spec.exit_failed',
      appSessionId,
      message: `Could not switch spec session to Auto before run: ${errMsg(error)}`,
    });
  }
}

/** What a Project or the Bot reads and settles of the requests its agents raise. */
export type OwnerInteractions = Pick<
  SessionInteractions,
  | 'pendingApprovals'
  | 'wasReviewed'
  | 'respondToApproval'
  | 'isQuestionPending'
  | 'allowBotStep'
  | 'consumeProjectGrant'
  | 'consumeBotGrant'
  | 'botData'
  | 'isBotAutomation'
  | 'botAutonomy'
  | 'projectGate'
  | 'onPermissionAnswered'
>;

/**
 * A Project worker/rescue, Bot session, or spawned subsession: an agent running
 * under delegated safety rules. Its gated steps are reviewed, a Stop ends its
 * authority, and dangerous gates cannot earn always-allow grants.
 */
function isGatedAgent(
  summary: Pick<SessionSummary, 'projectTools' | 'botTools' | 'startedBy'>,
): boolean {
  return isSubsession(summary) || summary.botTools !== undefined;
}
