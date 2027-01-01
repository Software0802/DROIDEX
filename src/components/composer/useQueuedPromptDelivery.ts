import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { browserTranscriptReferencesFromDesignReferences } from '@droidex/protocol';
import { useStoreApi, useStoreDispatch } from '../../hooks/storeContext';
import type { AppState } from '../../hooks/useStore';
import { promptWithCanvasPins } from '../../features/canvas/framePins';
import { toLibraryAttachmentRefs } from '../../features/library/stagedLibraryArtifacts';
import { isAppUpdateInstalling } from '../../lib/appUpdate';
import { bridge } from '../../lib/bridge';
import { composePrompt, responseFormatForPrompt } from '../../lib/composePrompt';
import { markGitTurnStart } from '../../lib/git';
import { sessionIsLive } from '../../lib/sessions';
import { promptWithSideChatReplies } from '../../lib/sideChats';
import { toast } from '../../lib/toast';
import {
  createLocalDesignTranscriptEvent,
  createPromptQueueDeliveryGuard,
  promptChips,
  type QueuedPrompt,
} from '../../lib/promptQueue';

export function useQueuedPromptDelivery({
  appSessionId,
  cwd,
  ready,
}: {
  appSessionId: string;
  cwd: string | null;
  ready: boolean;
}): void {
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  // Send now must not wait behind a cancelled file check.
  const guard = useMemo(() => (ready ? createPromptQueueDeliveryGuard() : null), [ready]);
  const active = useRef<ReturnType<typeof store.preparations.start> | null>(null);
  useLayoutEffect(
    () => () => {
      active.current?.finish();
      active.current = null;
    },
    [ready],
  );

  const deliverPrompt = useCallback(async () => {
    if (!guard || isAppUpdateInstalling()) return;
    // A chat that is gone from the store has nothing left to deliver to.
    const isSessionIdle = () => {
      const sessions: Partial<AppState['sessions']> = store.getState().sessions;
      const session = sessions[appSessionId];
      return session !== undefined && !sessionIsLive(session);
    };
    const queueHead = () => {
      const { heldQueues, promptQueue } = store.getState();
      return heldQueues[appSessionId] ? undefined : promptQueue[appSessionId]?.at(0);
    };
    if (!queueHead()) return;
    if (!isSessionIdle()) return;
    const preparation = store.preparations.start(store.getState().sessions[appSessionId]);
    active.current = preparation;
    const cancelled = () => preparation.signal.aborted || active.current !== preparation;
    // A cancellation can leave readiness unchanged (for example a runtime
    // restart). Hold this head now so the user can explicitly retry it.
    preparation.signal.addEventListener('abort', () => {
      if (active.current === preparation) dispatch({ type: 'HOLD_QUEUE', appSessionId });
    });
    try {
      await guard.run(async () => {
        if (cancelled()) return;
        if (cwd) await markGitTurnStart(cwd, appSessionId);
        if (cancelled()) return;
        // Edits and reorders may land while the baseline is captured or the
        // files are checked. Only the current head can be sent, and one that
        // cannot go, or fails to, stays in the queue.
        let head = queueHead();
        let checked: QueuedPrompt | undefined;
        let problem: string | null = null;
        while (head && head !== checked) {
          checked = head;
          problem = await queuedLibraryProblem(head);
          if (cancelled()) return;
          head = queueHead();
        }
        // The guard serialises queued deliveries, not interactive sends: the
        // user can start a turn while the git baseline is captured, and this
        // prompt must wait for that turn instead of joining it.
        if (isAppUpdateInstalling() || !isSessionIdle()) return;
        if (!head) return;
        if (problem !== null) {
          dispatch({ type: 'HOLD_QUEUE', appSessionId });
          toast.error(`Your queued prompt was not sent. ${problem}`);
          return;
        }
        const { text, options } = queuedSend(head);
        // A design prompt goes with its own snapshots of its marks, which hold
        // all it needs even once the browser they were picked in has closed.
        // The persisted queue owns this head until it goes on the wire.
        const promptId = `local-${head.id}`;
        const sent = bridge.sendIfConnected(
          head.design
            ? {
                type: 'design.sendPrompt',
                appSessionId,
                instruction: text,
                references: head.design.references,
                ...options,
              }
            : { type: 'session.send', appSessionId, text, requestId: promptId, ...options },
        );
        if (!sent) {
          dispatch({ type: 'HOLD_QUEUE', appSessionId });
          return;
        }
        if (head.design) {
          dispatch({
            type: 'SESSION_TRANSCRIPT',
            event: createLocalDesignTranscriptEvent(
              appSessionId,
              head.text,
              browserTranscriptReferencesFromDesignReferences(head.design.references),
              { skills: head.skills, files: head.files, ...promptChips(head) },
            ),
          });
        } else {
          dispatch({
            type: 'SESSION_TRANSCRIPT',
            event: {
              id: promptId,
              appSessionId,
              sourceSessionId: 'user',
              role: 'primary',
              ts: Date.now(),
              kind: 'text',
              text: head.text,
              author: 'user',
              skills: head.skills,
              files: head.files,
              ...promptChips(head),
            },
          });
        }
        dispatch({ type: 'REMOVE_QUEUED_PROMPT', appSessionId, id: head.id });
      });
    } catch (error) {
      if (!cancelled()) {
        dispatch({ type: 'HOLD_QUEUE', appSessionId });
        console.error('[QueuedPrompts] delivery failed:', error);
      }
    } finally {
      preparation.finish();
    }
  }, [appSessionId, cwd, dispatch, guard, store]);

  useEffect(() => {
    // Removing a sent head must not send the next one before its turn starts.
    if (ready && !active.current) void deliverPrompt();
  }, [deliverPrompt, ready]);
}

/** Why a queued prompt's Library files cannot go with it now, or null when they can. */
async function queuedLibraryProblem(prompt: QueuedPrompt): Promise<string | null> {
  const attachments = toLibraryAttachmentRefs(prompt.libraryArtifacts ?? []);
  if (attachments.length === 0) return null;
  try {
    const { verifyLibraryAttachmentsForSubmit } =
      await import('../../features/library/libraryClient');
    const verification = await verifyLibraryAttachmentsForSubmit(attachments);
    return verification.ok ? null : verification.message;
  } catch (cause) {
    return cause instanceof Error ? cause.message : 'Its Library files could not be checked.';
  }
}

/** What a queued prompt is sent with: everything as it was when it was queued. */
export function queuedSend(head: QueuedPrompt) {
  // Rows queued as mentions kept their place in the chip list for the
  // preview; the text they are sent with must still leave them out.
  const mentioned = new Set(head.mentions?.map((mention) => mention.name));
  const body = composePrompt(
    head.text,
    head.skills.filter((name) => !mentioned.has(name)),
    head.files,
  );
  const text = promptWithCanvasPins(
    promptWithSideChatReplies(body, head.sideChatReplies ?? []),
    head.framePins,
    head.elementPins,
    head.componentPins,
  );
  return {
    text,
    options: {
      typed: head.design ? undefined : head.typed,
      responseFormat: responseFormatForPrompt(head.text),
      mentions: head.mentions?.length ? head.mentions : undefined,
      ...(head.files.length && {
        fileBlock: { paths: head.files, after: text.length - body.length },
      }),
      canvasContext: head.canvasContext,
      libraryAttachments: head.libraryArtifacts?.length
        ? toLibraryAttachmentRefs(head.libraryArtifacts)
        : undefined,
      withoutSimulator: head.withoutSimulator,
    },
  };
}
