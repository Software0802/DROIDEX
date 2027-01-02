import { hashComputerMessageContent } from '../../../packages/remote/src/computer';
import type { Action } from '../../hooks/useStore';
import { resetComposerAfterSubmit } from '../../lib/composerReset';
import { desktopApi } from '../../lib/desktop';
import { ipcErrorMessage } from '../../lib/ipcError';
import { withPastedTexts, type PastedText } from '../../lib/pastedText';
import { toast } from '../../lib/toast';
import type { ComposerDraftPastedText } from '../composer-drafts/composerDrafts';
import type { RemoteSessionMeta } from './remoteSessions';

function composeRemoteText(input: string, pastedTexts: readonly PastedText[]): string {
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
  revision: () => number;
  clearSentPastedTexts: (sent: readonly ComposerDraftPastedText[]) => void;
  resetSubmittedDraft: () => void;
  setRecalled: () => void;
  startTurnStarting: () => void;
  stopTurnStarting: () => void;
  armTurnStartingTimeout: () => void;
  dispatch: (action: Action) => void;
}): Promise<void> {
  let clientMessageId = '';
  let contentHash = '';
  let textToSend = '';
  let startRevision = 0;
  const sentPastedTexts = params.pastedTexts;
  let sentToWire = false;

  const clearDraft = () => {
    resetComposerAfterSubmit({
      draftUntouched: params.revision() === startRevision,
      clearImages: () => {
        params.clearSentPastedTexts(sentPastedTexts);
      },
      resetDraft: params.resetSubmittedDraft,
    });
  };

  try {
    if (!params.remoteSession) {
      toast.error('This remote session is no longer available.');
      return;
    }
    if (params.remoteHostOffline) return;
    const api = desktopApi();
    if (!api) {
      toast.error('Desktop remote connection is unavailable.');
      return;
    }
    textToSend = composeRemoteText(params.input, sentPastedTexts);
    if (!textToSend) return;
    startRevision = params.revision();
    clientMessageId = crypto.randomUUID();
    contentHash = await hashComputerMessageContent(textToSend);
    params.setRecalled();
    params.startTurnStarting();
    sentToWire = true;
    const result = await api.sendComputerRemoteMessage(
      params.remoteSession.hostPin,
      params.remoteSession.remoteAppSessionId,
      textToSend,
      clientMessageId,
      contentHash,
    );
    if (result.outcome === 'confirmed') {
      clearDraft();
      params.armTurnStartingTimeout();
    } else if (result.outcome === 'unconfirmed') {
      params.stopTurnStarting();
      clearDraft();
      if (params.appSessionId) {
        params.dispatch({
          type: 'REMOTE_UNCONFIRMED_ADD',
          scopedId: params.appSessionId,
          item: {
            clientMessageId: result.clientMessageId,
            contentHash: result.contentHash,
            text: textToSend,
            sentAt: Date.now(),
            state: 'unconfirmed',
            reason: result.reason,
            message: result.message,
          },
        });
      }
    } else {
      params.stopTurnStarting();
      toast.error(result.message);
    }
  } catch (cause) {
    params.stopTurnStarting();
    if (sentToWire && params.appSessionId && clientMessageId && textToSend) {
      clearDraft();
      params.dispatch({
        type: 'REMOTE_UNCONFIRMED_ADD',
        scopedId: params.appSessionId,
        item: {
          clientMessageId,
          contentHash,
          text: textToSend,
          sentAt: Date.now(),
          state: 'unconfirmed',
          reason: 'disconnected',
          message: ipcErrorMessage(cause),
        },
      });
    } else {
      toast.error(ipcErrorMessage(cause));
    }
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
