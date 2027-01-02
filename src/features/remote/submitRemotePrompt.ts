import type { Action } from '../../hooks/useStore';
import { resetComposerAfterSubmit } from '../../lib/composerReset';
import { desktopApi } from '../../lib/desktop';
import { ipcErrorMessage } from '../../lib/ipcError';
import { withPastedTexts, type PastedText } from '../../lib/pastedText';
import { toast } from '../../lib/toast';
import {
  promptAsDraft,
  type ComposerDraft,
  type ComposerDraftPastedText,
  type ComposerDraftPatch,
  type ComposerDrafts,
  type RemoteSend,
} from '../composer-drafts/composerDrafts';
import { flushComposerDrafts } from '../composer-drafts/composerDraftWriter';
import type { RemoteSessionMeta } from './remoteSessions';

function composeRemoteText(input: string, pastedTexts: readonly PastedText[]): string {
  const trimmed = input.trim();
  const pastedWords = pastedTexts.filter((pasted) => !pasted.quoted).map((pasted) => pasted.text);
  const quotes = pastedTexts.filter((pasted) => pasted.quoted);
  const combined = [trimmed, ...pastedWords].filter(Boolean).join('\n\n');
  return withPastedTexts(combined, quotes).trim();
}

// Ahead of anything typed since.
function withTextBack(draft: ComposerDraft, text: string): ComposerDraftPatch {
  const back = promptAsDraft(text);
  return {
    text: [back.text, draft.text].filter(Boolean).join('\n\n'),
    pastedTexts: [...back.pastedTexts, ...draft.pastedTexts],
  };
}

function settleRemoteSend(
  dispatch: (action: Action) => void,
  appSessionId: string,
  clientMessageId: string,
  result: 'received' | 'rejected' | 'dismissed' | RemoteSend['state'],
): void {
  dispatch({
    type: 'COMPOSER_EDIT',
    key: `chat:${appSessionId}`,
    update(draft) {
      const sends = draft.remoteSends ?? [];
      const send = sends.find((item) => item.clientMessageId === clientMessageId);
      if (!send || send.state === result) return {};
      const others = sends.filter((item) => item !== send);
      switch (result) {
        case 'received':
        case 'dismissed':
          return { remoteSends: others };
        case 'rejected':
          return {
            remoteSends: others,
            ...withTextBack(draft, send.text),
            ...(send.attachments ? {
              attachedFiles: [...send.attachments.attachedFiles, ...draft.attachedFiles],
              images: [...send.attachments.images, ...draft.images],
              pastedFiles: [...send.attachments.pastedFiles, ...draft.pastedFiles],
            } : {}),
          };
        default:
          // An unconfirmed one may have arrived, so Enter must not be able to send it again.
          return {
            remoteSends: sends.map((item) => (item === send ? { ...send, state: result } : item)),
          };
      }
    },
  });
}

export async function submitRemoteSessionPrompt(params: {
  appSessionId: string;
  remoteSession: RemoteSessionMeta;
  input: string;
  pastedTexts: readonly ComposerDraftPastedText[];
  readDrafts: () => ComposerDrafts;
  dispatch: (action: Action) => void;
}): Promise<void> {
  const { appSessionId, dispatch, remoteSession } = params;
  const api = desktopApi();
  if (!api) {
    toast.error('Desktop remote connection is unavailable.');
    return;
  }
  const draft = params.readDrafts()[`chat:${appSessionId}`];
  const attachments = {
    attachedFiles: [...(draft?.attachedFiles ?? [])],
    images: [...(draft?.images ?? [])],
    pastedFiles: [...(draft?.pastedFiles ?? [])],
  };
  const files = [...attachments.attachedFiles, ...attachments.images, ...attachments.pastedFiles]
    .sort((left, right) => left.sequence - right.sequence);
  const text = composeRemoteText(params.input, params.pastedTexts);
  if (!text && files.length === 0) return;
  const clientMessageId = crypto.randomUUID();
  dispatch({
    type: 'COMPOSER_EDIT',
    key: `chat:${appSessionId}`,
    update: ({ remoteSends = [] }) => ({
      text: '',
      pastedTexts: [],
      attachedFiles: [],
      images: [],
      pastedFiles: [],
      remoteSends: [...remoteSends, { clientMessageId, text, state: 'sending', ...(files.length ? { attachments } : {}) }],
    }),
  });
  // On disk before it leaves, so a restart can ask what became of it.
  flushComposerDrafts(params.readDrafts());
  const attachmentIds: string[] = [];
  try {
    for (const file of files) {
      const uploaded = await api.uploadComputerRemoteLocalAttachment(
        remoteSession.hostPin,
        remoteSession.remoteAppSessionId,
        file.path,
        'name' in file && typeof file.name === 'string' ? file.name : undefined,
      );
      attachmentIds.push(uploaded.attachmentId);
    }
  } catch {
    settleRemoteSend(dispatch, appSessionId, clientMessageId, 'rejected');
    toast.error('Attachments could not be sent. Your message and attachments are still in the composer.');
    return;
  }
  try {
    const result = await api.sendComputerRemoteMessage(
      remoteSession.hostPin,
      remoteSession.remoteAppSessionId,
      text,
      clientMessageId,
      attachmentIds.length ? attachmentIds : undefined,
    );
    if (result.outcome === 'confirmed') {
      settleRemoteSend(dispatch, appSessionId, clientMessageId, 'received');
    } else if (result.outcome === 'rejected') {
      settleRemoteSend(dispatch, appSessionId, clientMessageId, 'rejected');
      toast.error(result.message);
    } else if (result.reason === 'host_unconfirmed') {
      settleRemoteSend(dispatch, appSessionId, clientMessageId, 'unconfirmed');
    } else {
      const state = result.reason === 'queued' ? 'queued' : 'dropped';
      settleRemoteSend(dispatch, appSessionId, clientMessageId, state);
    }
  } catch {
    settleRemoteSend(dispatch, appSessionId, clientMessageId, 'dropped');
  }
}

/** Deletes a message nobody can vouch for, and with it the only copy of its text. */
export function dismissRemoteSend(
  dispatch: (action: Action) => void,
  appSessionId: string,
  clientMessageId: string,
): void {
  settleRemoteSend(dispatch, appSessionId, clientMessageId, 'dismissed');
}

/** Asks the other computer what became of a message. Safe to repeat. */
export async function checkRemoteDelivery(
  dispatch: (action: Action) => void,
  appSessionId: string,
  message: Pick<RemoteSessionMeta, 'hostPin' | 'hostName' | 'remoteAppSessionId'> &
    Pick<RemoteSend, 'clientMessageId'>,
): Promise<void> {
  const { clientMessageId, hostName, hostPin, remoteAppSessionId } = message;
  const settle = (result: Parameters<typeof settleRemoteSend>[3]) => {
    settleRemoteSend(dispatch, appSessionId, clientMessageId, result);
  };
  try {
    const receipt = await desktopApi()?.queryComputerRemoteMessageStatus(
      hostPin,
      remoteAppSessionId,
      clientMessageId,
    );
    switch (receipt?.status) {
      case 'completed':
        settle('received');
        break;
      case 'failed':
        settle('rejected');
        toast.error(receipt.error ?? `${hostName} didn’t take the message.`);
        break;
      case 'queued':
      case 'running':
        settle('queued');
        break;
      case 'unconfirmed':
      case 'unknown':
        settle('unconfirmed');
        break;
      case undefined:
        break;
    }
  } catch {
    // Asked while connected and still no answer, so the chat must not wait on it.
    settle('unconfirmed');
  }
}

const QUEUE_NOTICE_DELAY_MS = 500;

/**
 * Sends from the computer a shared chat runs on, behind any message another
 * computer sent first. Returns false when none is waiting, for the chat's own send.
 */
export async function submitSharedHostPrompt(params: {
  appSessionId: string;
  input: string;
  pastedTexts: readonly ComposerDraftPastedText[];
  draft: {
    revision: () => number;
    clearSentPastedTexts: (sent: readonly ComposerDraftPastedText[]) => void;
    resetSubmittedDraft: () => void;
  };
}): Promise<boolean> {
  const api = desktopApi();
  const sentPastedTexts = params.pastedTexts;
  const text = composeRemoteText(params.input, sentPastedTexts);
  if (!api || !text) return false;
  const startRevision = params.draft.revision();
  const notice = setTimeout(() => {
    toast.info('This sends after the message from your other computer.');
  }, QUEUE_NOTICE_DELAY_MS);
  try {
    const { status } = await api.sendComputerRemoteHostMessage(params.appSessionId, text);
    if (status === 'direct') return false;
    if (status === 'completed') {
      resetComposerAfterSubmit({
        draftUntouched: params.draft.revision() === startRevision,
        clearImages: () => {
          params.draft.clearSentPastedTexts(sentPastedTexts);
        },
        resetDraft: params.draft.resetSubmittedDraft,
      });
    } else {
      toast.error(
        status === 'failed'
          ? 'The message wasn’t sent. It’s still in the composer.'
          : 'Couldn’t confirm the message was sent. Check the chat before sending it again.',
      );
    }
  } catch (cause) {
    toast.error(ipcErrorMessage(cause));
  } finally {
    clearTimeout(notice);
  }
  return true;
}
