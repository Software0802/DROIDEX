import { lazy, Suspense, useEffect, useState } from 'react';
import { isRemoteSessionId } from '../../packages/remote/src/computer';
import { useStoreSelector } from '../hooks/useStore';
import type { QuestionSurface } from './AskUserInline';
import { RemoteInteractionCards } from '../features/remote/RemoteInteractionCards';
import {
  getRemoteInteractions,
  subscribeRemoteInteractions,
} from '../features/remote/remoteInteractions';
import { useSyncExternalStore } from 'react';

const PlanApprovalInline = lazy(() => import('./PlanApprovalInline'));
const PermissionInline = lazy(() => import('./PermissionInline'));
const AskUserInline = lazy(() => import('./AskUserInline'));
const SecretInline = lazy(() => import('./secrets/SecretInline'));
const RemoteConnectionBand = lazy(() => import('../features/remote/RemoteConnectionBand'));

/**
 * The cards a chat shows while it is blocked on the user: a plan to approve, an
 * approval to answer, a question to answer, a secret to paste or a command
 * to run with one. They load on the chat's first
 * pending request rather than with the composer, and stay mounted afterwards so
 * a card that settles still plays its way out.
 *
 * The flags say which cards this place owns: the composer keeps the plan bar and
 * shows a question in its own field, or docked above it when the agent asked
 * while working, and whichever of the composer and the voice surface is on
 * screen shows the approvals and the secret cards.
 */
export default function InlineInteractions({
  appSessionId,
  plans = false,
  permissions = false,
  questions = false,
  questionsWhileWorking = false,
  questionSurface = 'card',
}: {
  appSessionId: string | null;
  plans?: boolean;
  permissions?: boolean;
  questions?: boolean;
  questionsWhileWorking?: boolean;
  questionSurface?: QuestionSurface;
}) {
  const remoteSession = isRemoteSessionId(appSessionId);
  const remoteItems = useSyncExternalStore(
    subscribeRemoteInteractions,
    () => getRemoteInteractions(appSessionId ?? ''),
    () => getRemoteInteractions(appSessionId ?? ''),
  );
  const remoteOnline = useStoreSelector((current) => {
    const meta = appSessionId ? current.remoteSessions[appSessionId] : undefined;
    return !!meta && current.remoteHosts[meta.hostPin]?.status === 'connected';
  });
  const remoteHostName = useStoreSelector((current) =>
    appSessionId ? current.remoteSessions[appSessionId]?.hostName : undefined,
  );
  const pending = useStoreSelector((current) => {
    if (!appSessionId) return false;
    if (remoteSession) {
      const remote = current.remoteSessions[appSessionId];
      const hostLink = remote ? current.remoteHosts[remote.hostPin] : undefined;
      return Boolean(hostLink && hostLink.status !== 'connected');
    }
    return (
      Boolean(current.pendingPermissions[appSessionId]?.length) ||
      Boolean(current.pendingQuestions[appSessionId]?.length) ||
      Boolean(current.pendingSecrets[appSessionId]?.length)
    );
  });
  const [askedSessionId, setAskedSessionId] = useState<string | null>(null);

  useEffect(() => {
    if (pending) setAskedSessionId(appSessionId);
  }, [pending, appSessionId]);

  if (!appSessionId || (!pending && askedSessionId !== appSessionId && remoteItems.length === 0))
    return null;
  if (remoteSession) {
    if (!permissions) return null;
    return (
      <Suspense fallback={null}>
        <RemoteConnectionBand appSessionId={appSessionId} />
        <RemoteInteractionCards
          scopedId={appSessionId}
          online={remoteOnline}
          hostName={remoteHostName}
        />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={null}>
      {plans && <PlanApprovalInline appSessionId={appSessionId} />}
      {permissions && <PermissionInline appSessionId={appSessionId} />}
      {permissions && <SecretInline appSessionId={appSessionId} />}
      {questionsWhileWorking && (
        <AskUserInline appSessionId={appSessionId} className="mb-2.5" whileWorking />
      )}
      {questions && <AskUserInline appSessionId={appSessionId} surface={questionSurface} />}
    </Suspense>
  );
}
