import { randomUUID } from 'node:crypto';
import type { ProjectPlan } from '@droidex/protocol';

import { buildLeadStatePacket, type LeadStatePacket } from './projectMessages.js';
import type {
  LeadDeliveryConfirmationKey,
  LeadDeliveryInvalidationReason,
  LeadDeliverySignalReliability,
  LeadDeliveryState,
  LeadStateEvent,
  ProjectRecord,
  ProjectRestriction,
  UserDecision,
} from './types.js';

const RECENT_STATE_EVENT_LIMIT = 100;

export class LeadStateUnconfirmedError extends Error {
  readonly code = 'LEAD_STATE_UNCONFIRMED';

  constructor(
    readonly projectId: string,
    readonly reason: string,
    readonly compactionSeq: number,
    readonly leadGeneration: number,
    readonly ruleRevision: number,
    message: string,
  ) {
    super(message);
    this.name = 'LeadStateUnconfirmedError';
  }
}

export interface LeadDeliveryConfirmationResult {
  accepted: boolean;
  reason?: string;
  confirmed?: LeadDeliveryConfirmationKey;
}

export interface PrepareLeadPacketOptions {
  recipientAppSessionId?: string;
  messageId?: string;
  pendingUserMessages?: readonly { id: string; text: string; at: number }[];
  excludeInboxWakes?: boolean;
  deliveredWakeIds?: readonly string[];
  maxBytes?: number;
  continuity?: boolean;
  signalReliability?: LeadDeliverySignalReliability;
}

export function baseLeadDeliveryState(
  record: Readonly<ProjectRecord>,
  overlay: LeadDeliveryState | undefined,
  now: number,
): LeadDeliveryState {
  const existing = overlay ?? record.leadDelivery;
  if (existing) return existing;
  return {
    leadGeneration: record.earlierLeads?.length ?? 0,
    compactionSeq: 0,
    eventSeqHighWater: 0,
    taskRevision: 0,
    signalReliability: record.lead.provider === 'droid' ? 'reliable' : 'unreliable',
    deliveredUserMessageIds: [],
    recentEvents: [],
    updatedAt: now,
  };
}

export function appendDeliveryEventToRecord(
  record: ProjectRecord,
  kind: LeadStateEvent['kind'],
  summary: string,
  ruleRevision: number,
  now: number,
  messageId?: string,
  bumpTaskRevision = false,
): ProjectRecord {
  const state = record.leadDelivery;
  if (!state) return record;
  const seq = state.eventSeqHighWater + 1;
  const event: LeadStateEvent = {
    seq,
    kind,
    summary,
    ...(messageId ? { messageId } : {}),
    ruleRevision,
    at: now,
  };
  return {
    ...record,
    leadDelivery: {
      ...state,
      eventSeqHighWater: seq,
      taskRevision: state.taskRevision + (bumpTaskRevision ? 1 : 0),
      recentEvents: [...(state.recentEvents ?? []), event].slice(-RECENT_STATE_EVENT_LIMIT),
      updatedAt: now,
    },
  };
}

export function buildLeadReplacedDeliveryState(
  record: Readonly<ProjectRecord>,
  overlay: LeadDeliveryState | undefined,
  summary: string,
  nextProvider: ProjectRecord['lead']['provider'],
  ruleRevision: number,
  now: number,
): LeadDeliveryState {
  const base = baseLeadDeliveryState(record, overlay, now);
  const seq = base.eventSeqHighWater + 1;
  return {
    leadGeneration: base.leadGeneration + 1,
    compactionSeq: base.compactionSeq,
    eventSeqHighWater: seq,
    taskRevision: base.taskRevision,
    invalidatedReason: 'lead-replaced',
    ...(base.confirmed ? { confirmed: base.confirmed } : {}),
    deliveredUserMessageIds: [],
    signalReliability: nextProvider === 'droid' ? 'reliable' : 'unreliable',
    recentEvents: [
      ...(base.recentEvents ?? []),
      { seq, kind: 'lead-replaced' as const, summary, ruleRevision, at: now },
    ].slice(-RECENT_STATE_EVENT_LIMIT),
    updatedAt: now,
  };
}

/** Owns synchronous lead-delivery overlays, invalidation, packet assembly, and 6-tuple confirmation. */
export class ProjectRecoveryCoordinator {
  private readonly overlays = new Map<string, LeadDeliveryState>();
  private readonly pendingUserMessageIds = new Map<string, string[]>();

  stateOf(record: Readonly<ProjectRecord> | undefined): LeadDeliveryState | undefined {
    if (!record) return undefined;
    return this.overlays.get(record.id) ?? record.leadDelivery;
  }

  setOverlay(projectId: string, state: LeadDeliveryState): void {
    this.overlays.set(projectId, state);
  }

  clearOverlay(projectId: string, expected?: LeadDeliveryState): void {
    if (!expected || this.overlays.get(projectId) === expected) this.overlays.delete(projectId);
  }

  isConfirmed(
    record: Readonly<ProjectRecord> | undefined,
    recipientAppSessionId?: string,
  ): { confirmed: boolean; reason?: string; state?: LeadDeliveryState } {
    if (!record) return { confirmed: true };
    const state = this.stateOf(record);
    if (!state) return { confirmed: true };
    if (state.pendingFitHardRestrictions === false)
      return { confirmed: false, reason: 'budget-exceeded', state };
    if (state.invalidatedReason !== undefined)
      return { confirmed: false, reason: state.invalidatedReason, state };
    const confirmed = state.confirmed;
    if (!confirmed) return { confirmed: false, reason: 'unconfirmed', state };
    const expectedRecipient = recipientAppSessionId ?? record.lead.appSessionId;
    if (expectedRecipient && confirmed.recipientAppSessionId !== expectedRecipient)
      return { confirmed: false, reason: 'recipient-mismatch', state };
    if (confirmed.leadGeneration !== state.leadGeneration)
      return { confirmed: false, reason: 'stale-lead-generation', state };
    if (confirmed.compactionSeq !== state.compactionSeq)
      return { confirmed: false, reason: 'stale-compaction-seq', state };
    return { confirmed: true, state };
  }

  stageInvalidation(
    record: Readonly<ProjectRecord>,
    reason: LeadDeliveryInvalidationReason,
    ruleRevision: number,
    now: number,
    options: {
      bumpCompactionSeq?: boolean;
      bumpLeadGeneration?: boolean;
      signalReliability?: LeadDeliverySignalReliability;
    } = {},
  ): LeadDeliveryState {
    const base = baseLeadDeliveryState(record, this.overlays.get(record.id), now);
    const bumpCompaction =
      options.bumpCompactionSeq ??
      (reason === 'compaction' || reason === 'session-file-lost' || reason === 'lost-notification');
    const bumpGeneration = options.bumpLeadGeneration ?? reason === 'lead-replaced';
    const seq = base.eventSeqHighWater + 1;
    const event: LeadStateEvent = {
      seq,
      kind: reason === 'lead-replaced' ? 'lead-replaced' : 'compaction',
      summary: `Lead delivery cursor invalidated (${reason})`,
      ruleRevision,
      at: now,
    };
    const nextState: LeadDeliveryState = {
      leadGeneration: base.leadGeneration + (bumpGeneration ? 1 : 0),
      compactionSeq: base.compactionSeq + (bumpCompaction ? 1 : 0),
      eventSeqHighWater: seq,
      taskRevision: base.taskRevision,
      invalidatedReason: reason,
      ...(base.confirmed ? { confirmed: base.confirmed } : {}),
      deliveredUserMessageIds: [],
      signalReliability: options.signalReliability ?? base.signalReliability,
      recentEvents: [...(base.recentEvents ?? []), event].slice(-RECENT_STATE_EVENT_LIMIT),
      updatedAt: now,
    };
    this.overlays.set(record.id, nextState);
    this.pendingUserMessageIds.delete(record.id);
    return nextState;
  }

  preparePacket(input: {
    record: Readonly<ProjectRecord>;
    rules: {
      ruleRevision: number;
      restrictions: ProjectRestriction[];
      decisions: UserDecision[];
      unsavedHoldError?: string;
    };
    plan?: ProjectPlan;
    planVersion?: string;
    now: number;
    options: PrepareLeadPacketOptions;
  }): { packet: LeadStatePacket; nextState: LeadDeliveryState } {
    const { record, rules, plan, planVersion, now, options } = input;
    const base = baseLeadDeliveryState(record, this.overlays.get(record.id), now);
    const recipientAppSessionId =
      options.recipientAppSessionId ?? record.lead.appSessionId ?? 'pending-lead';
    const signalReliability =
      options.signalReliability ??
      base.signalReliability ??
      (record.lead.provider === 'droid' ? 'reliable' : 'unreliable');
    const deliveredIds = new Set(base.deliveredUserMessageIds ?? []);

    const userMessagesById = new Map<string, { id: string; text: string; at: number }>();
    for (const decision of rules.decisions) {
      if (!deliveredIds.has(decision.messageId)) {
        userMessagesById.set(decision.messageId, {
          id: decision.messageId,
          text: decision.verbatim,
          at: decision.createdAt,
        });
      }
    }
    const inboxMessageIds: string[] = [];
    for (const wake of record.inbox) {
      if (wake.kind === 'message' && !wake.dispatch) {
        if (options.deliveredWakeIds?.includes(wake.id) ?? true) inboxMessageIds.push(wake.id);
        if (!options.excludeInboxWakes && !deliveredIds.has(wake.id)) {
          userMessagesById.set(wake.id, { id: wake.id, text: wake.text, at: wake.at });
        }
      }
    }
    for (const msg of options.pendingUserMessages ?? []) {
      if (!deliveredIds.has(msg.id)) userMessagesById.set(msg.id, msg);
    }
    const orderedUserMessages = [...userMessagesById.values()].sort(
      (a, b) => a.at - b.at || a.id.localeCompare(b.id),
    );

    const confirmed = base.confirmed;
    const needsFull =
      signalReliability === 'unreliable' ||
      base.invalidatedReason !== undefined ||
      !confirmed ||
      confirmed.recipientAppSessionId !== recipientAppSessionId ||
      confirmed.leadGeneration !== base.leadGeneration ||
      confirmed.compactionSeq !== base.compactionSeq;
    const mode: 'full' | 'incremental' = needsFull || options.continuity ? 'full' : 'incremental';

    const eventSeqHighWater = Math.max(
      base.eventSeqHighWater,
      orderedUserMessages.length > 0 ? base.eventSeqHighWater + 1 : base.eventSeqHighWater,
    );
    const confirmationKey: LeadDeliveryConfirmationKey = {
      recipientAppSessionId,
      leadGeneration: base.leadGeneration,
      compactionSeq: base.compactionSeq,
      deliveredMessageId: options.messageId ?? randomUUID(),
      ruleRevision: rules.ruleRevision,
      eventSeqHighWater,
    };
    const deltaEvents =
      mode === 'incremental' && confirmed
        ? (base.recentEvents ?? []).filter((ev) => ev.seq > confirmed.eventSeqHighWater)
        : [];

    const packet = buildLeadStatePacket({
      record,
      restrictions: rules.restrictions,
      decisions: rules.decisions,
      plan,
      planVersion,
      taskRevision: base.taskRevision,
      mode,
      confirmationKey,
      pendingUserMessages: orderedUserMessages,
      deltaEvents,
      unsavedRestrictionHold: rules.unsavedHoldError,
      maxBytes: options.maxBytes,
      continuity: options.continuity,
    });

    const fitsRequired = packet.fitsHardRestrictions && packet.fitsRequiredState;
    const nextState: LeadDeliveryState = {
      ...base,
      eventSeqHighWater,
      signalReliability,
      pendingKey: confirmationKey,
      pendingFitHardRestrictions: fitsRequired,
      ...(!fitsRequired ? { invalidatedReason: 'budget-exceeded' as const } : {}),
      updatedAt: now,
    };
    this.overlays.set(record.id, nextState);
    // Record ONLY message IDs actually delivered losslessly (plus inbox wakes only when rendered
    // separately by the caller via `excludeInboxWakes: true`).
    const deliveredIdsForTurn = fitsRequired
      ? [
          ...new Set([
            ...packet.includedUserMessageIds,
            ...(options.excludeInboxWakes ? inboxMessageIds : []),
          ]),
        ]
      : [];
    this.pendingUserMessageIds.set(record.id, deliveredIdsForTurn);
    return { packet, nextState };
  }

  validateAndBuildConfirmation(input: {
    record: Readonly<ProjectRecord>;
    key: LeadDeliveryConfirmationKey;
    effectiveRuleRevision: number;
    now: number;
  }):
    | { ok: false; result: LeadDeliveryConfirmationResult }
    | { ok: true; nextState: LeadDeliveryState } {
    const { record, key, effectiveRuleRevision, now } = input;
    const state = this.stateOf(record);
    if (!state) return { ok: false, result: { accepted: false, reason: 'no-delivery-state' } };
    if (!state.pendingKey)
      return { ok: false, result: { accepted: false, reason: 'no-pending-delivery' } };
    if (state.pendingFitHardRestrictions === false)
      return { ok: false, result: { accepted: false, reason: 'budget-exceeded' } };
    if (key.leadGeneration !== state.leadGeneration)
      return { ok: false, result: { accepted: false, reason: 'stale-lead-generation' } };
    if (key.compactionSeq !== state.compactionSeq)
      return { ok: false, result: { accepted: false, reason: 'stale-compaction-seq' } };
    const pendingRecipientMatches =
      key.recipientAppSessionId === state.pendingKey.recipientAppSessionId ||
      (state.pendingKey.recipientAppSessionId === 'pending-lead' &&
        record.lead.appSessionId === key.recipientAppSessionId);
    if (!pendingRecipientMatches)
      return { ok: false, result: { accepted: false, reason: 'recipient-mismatch' } };
    if (record.lead.appSessionId && key.recipientAppSessionId !== record.lead.appSessionId)
      return { ok: false, result: { accepted: false, reason: 'stale-recipient' } };
    if (key.deliveredMessageId !== state.pendingKey.deliveredMessageId)
      return { ok: false, result: { accepted: false, reason: 'message-id-mismatch' } };
    if (key.ruleRevision !== effectiveRuleRevision)
      return { ok: false, result: { accepted: false, reason: 'stale-rule-revision' } };
    if (key.eventSeqHighWater !== state.pendingKey.eventSeqHighWater)
      return { ok: false, result: { accepted: false, reason: 'stale-event-seq' } };

    const deliveredIds = [
      ...new Set([
        ...(state.deliveredUserMessageIds ?? []),
        ...(this.pendingUserMessageIds.get(record.id) ?? []),
      ]),
    ];
    const nextState: LeadDeliveryState = {
      leadGeneration: state.leadGeneration,
      compactionSeq: state.compactionSeq,
      eventSeqHighWater: Math.max(state.eventSeqHighWater, key.eventSeqHighWater),
      taskRevision: state.taskRevision,
      confirmed: { ...key },
      deliveredUserMessageIds: deliveredIds,
      ...(state.signalReliability ? { signalReliability: state.signalReliability } : {}),
      ...(state.recentEvents ? { recentEvents: state.recentEvents } : {}),
      updatedAt: now,
    };
    this.overlays.set(record.id, nextState);
    this.pendingUserMessageIds.delete(record.id);
    return { ok: true, nextState };
  }
}
