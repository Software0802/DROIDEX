import { hashComputerMessageContent } from '../../../packages/remote/src/computer';
import type { Action } from '../../hooks/useStore';
import { resetComposerAfterSubmit } from '../../lib/composerReset';
import { desktopApi } from '../../lib/desktop';
import { ipcErrorMessage } from '../../lib/ipcError';
import { withPastedTexts, type PastedText } from '../../lib/pastedText';
import { toast } from '../../lib/toast';
import { composerDraftKey, type ComposerDraftPastedText, type ComposerDrafts } from '../composer-drafts/composerDrafts';
import { flushComposerDrafts } from '../composer-drafts/composerDraftWriter';
import type { RemoteSessionMeta, RemoteUnconfirmedMessage } from './remoteSessions';

export function composeRemoteText(input: string, pastedTexts: readonly PastedText[]): string {
  const trimmed = input.trim();
  const pastedWords = pastedTexts.filter((pasted) => !pasted.quoted).map((pasted) => pasted.text);
  const quotes = pastedTexts.filter((pasted) => pasted.quoted);
  const combined = [trimmed, ...pastedWords].filter(Boolean).join('\n\n');
  return withPastedTexts(combined, quotes).trim();
}

export async function submitRemoteSessionPrompt(params: {
  appSessionId: string | null;
  remoteSession: RemoteSessionMeta | undefined;
  remoteHostOffline: boolean;
  input: string;
  pastedTexts: readonly ComposerDraftPastedText[];
  readDrafts: () => ComposerDrafts;
  revision: () => number;
  setRecalled: () => void;
  startTurnStarting: () => void;
  stopTurnStarting: () => void;
  dispatch: (action: Action) => void;
}): Promise<void> {
  const { appSessionId, dispatch, remoteSession } = params;
  const key = composerDraftKey(appSessionId, null);
  if (!remoteSession || !appSessionId || !key) {
    toast.error('This remote session is no longer available.');
    return;
  }
  if (params.remoteHostOffline) return;
  const api = desktopApi();
  if (!api) {
    toast.error('Desktop remote connection is unavailable.');
    return;
  }
  const text = composeRemoteText(params.input, params.pastedTexts);
  if (!text) return;
  const revision = params.revision();
  const contentHash = await hashComputerMessageContent(text);
  if (params.revision() !== revision) return;
  const previous = params.readDrafts()[key]?.remoteSend;
  const clientMessageId =
    previous?.contentHash === contentHash ? previous.clientMessageId : crypto.randomUUID();
  const item: RemoteUnconfirmedMessage = {
    clientMessageId,
    contentHash,
    text,
    sentAt: Date.now(),
    state: 'checking',
    reason: 'queued',
  };
  dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ remoteSend: { clientMessageId, contentHash } }) });
  flushComposerDrafts(params.readDrafts());
  dispatch({ type: 'REMOTE_UNCONFIRMED_ADD', scopedId: appSessionId, item });
  params.setRecalled();
  params.startTurnStarting();

  try {
    const result = await api.sendComputerRemoteMessage(
      remoteSession.hostPin,
      remoteSession.remoteAppSessionId,
      text,
      clientMessageId,
      contentHash,
    );
    if (result.outcome === 'confirmed') {
      settleRemoteDraft(dispatch, appSessionId, item, true);
    } else if (result.outcome === 'rejected') {
      settleRemoteDraft(dispatch, appSessionId, item, false);
      toast.error(result.message);
    } else {
      dispatch({
        type: 'REMOTE_UNCONFIRMED_UPDATE',
        scopedId: appSessionId,
        clientMessageId,
        patch: { state: 'unconfirmed', reason: result.reason, message: result.message },
      });
    }
  } catch (cause) {
    dispatch({
      type: 'REMOTE_UNCONFIRMED_UPDATE',
      scopedId: appSessionId,
      clientMessageId,
      patch: { state: 'unconfirmed', reason: 'disconnected', message: ipcErrorMessage(cause) },
    });
  } finally {
    params.stopTurnStarting();
  }
}

function settleRemoteDraft(
  dispatch: (action: Action) => void,
  scopedId: string,
  item: RemoteUnconfirmedMessage,
  accepted: boolean,
): void {
  const key = composerDraftKey(scopedId, null);
  if (!key) return;
  dispatch({
    type: 'COMPOSER_EDIT',
    key,
    update(draft) {
      if (draft.remoteSend?.clientMessageId !== item.clientMessageId) return {};
      return {
        remoteSend: undefined,
        ...(accepted && composeRemoteText(draft.text, draft.pastedTexts) === item.text
          ? { text: '', pastedTexts: [] }
          : {}),
      };
    },
  });
  dispatch({ type: 'REMOTE_UNCONFIRMED_REMOVE', scopedId, clientMessageId: item.clientMessageId });
}

export async function checkRemoteDelivery(
  dispatch: (action: Action) => void,
  scopedId: string,
  remote: RemoteSessionMeta,
  item: RemoteUnconfirmedMessage,
): Promise<void> {
  const api = desktopApi();
  if (!api || item.state === 'checking') return;
  const update = (patch: Partial<RemoteUnconfirmedMessage>) => dispatch({
    type: 'REMOTE_UNCONFIRMED_UPDATE', scopedId, clientMessageId: item.clientMessageId, patch,
  });
  update({ state: 'checking' });
  try {
    const receipt = await api.queryComputerRemoteMessageStatus(
      remote.hostPin,
      remote.remoteAppSessionId,
      item.clientMessageId,
      item.contentHash,
    );
    if (!receipt.conflict && receipt.status === 'completed') {
      settleRemoteDraft(dispatch, scopedId, item, true);
      return;
    }
    if (!receipt.conflict && receipt.status === 'failed') {
      settleRemoteDraft(dispatch, scopedId, item, false);
      toast.error(receipt.error ?? 'The message was rejected by the host.');
      return;
    }
    const reason = receipt.conflict
      ? 'conflict'
      : receipt.status === 'queued' || receipt.status === 'running'
        ? 'queued'
        : receipt.status === 'unknown'
          ? 'unknown'
          : 'host_unconfirmed';
    update({ state: 'unconfirmed', reason, message: receipt.error });
  } catch {
    update({ state: 'unconfirmed', reason: 'check_failed' });
  }
}

export async function submitSharedHostPrompt(params: {
  appSessionId: string;
  input: string;
  pastedTexts: readonly ComposerDraftPastedText[];
  revision: () => number;
  clearSentPastedTexts: (sent: readonly ComposerDraftPastedText[]) => void;
  resetSubmittedDraft: () => void;
  setRecalled: () => void;
  startTurnStarting: () => void;
  stopTurnStarting: () => void;
  armTurnStartingTimeout: () => void;
}): Promise<boolean> {
  const api = desktopApi();
  if (typeof api?.sendComputerRemoteHostMessage !== 'function') return false;
  const sentPastedTexts = params.pastedTexts;
  const textToSend = composeRemoteText(params.input, sentPastedTexts);
  if (!textToSend) return true;
  const startRevision = params.revision();
  try {
    params.setRecalled();
    params.startTurnStarting();
    await api.sendComputerRemoteHostMessage(params.appSessionId, textToSend, crypto.randomUUID());
    resetComposerAfterSubmit({
      draftUntouched: params.revision() === startRevision,
      clearImages: () => {
        params.clearSentPastedTexts(sentPastedTexts);
      },
      resetDraft: params.resetSubmittedDraft,
    });
    params.armTurnStartingTimeout();
  } catch (cause) {
    params.stopTurnStarting();
    toast.error(ipcErrorMessage(cause));
  }
  return true;
}
