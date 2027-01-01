import { errMsg } from '../errors.js';
import type { LiveSession } from '../liveSession.js';
import type { PrimaryTurnRequest } from '../providers/primaryTurn.js';
import { privateState, withoutLeadRecovery, withoutProjectState } from './projectMessages.js';
import type { LeadTurnBoundary, ProjectSessionTools } from './projectSessionTools.js';

export async function runProjectLeadTurn(
  project: ProjectSessionTools,
  boundary: LeadTurnBoundary,
  live: LiveSession,
  request: PrimaryTurnRequest,
  run: (request: PrimaryTurnRequest) => Promise<void>,
): Promise<void> {
  const recover = async (emergency = false) => {
    if (!project.beforeLeadTurn || !boundary.current()) return;
    return project.beforeLeadTurn(boundary, emergency).catch((error: unknown) => {
      if (boundary.current())
        console.warn('Could not prepare Project lead continuity:', errMsg(error));
      return undefined;
    });
  };
  const continuity = await recover();
  if (!boundary.current()) {
    const owner = live.turn.typedTurn;
    if (owner) owner.refused = true;
    request.delivery?.declined('stale');
    return;
  }
  const onCompaction = (id: string) => project.onSessionCompacted?.(live.summary.appSessionId, id);
  const onSucceeded = async () => {
    await (continuity?.onSucceeded ?? request.onSucceeded)?.();
    await project.leadTurnSucceeded?.(live.summary, boundary.current);
  };
  let checkpoint: Awaited<ReturnType<typeof recover>>;
  await run({
    ...request,
    ...(continuity?.packetText && {
      prompt: `${privateState(continuity.packetText)}\n\n${withoutLeadRecovery(request.prompt)}`,
    }),
    ...(continuity && {
      onDispatch: continuity.onDispatch ?? request.onDispatch,
      onAccepted: async () => {
        await (continuity.onAccepted ?? request.onAccepted)?.();
        await continuity.confirmDelivery?.();
      },
    }),
    onCompaction,
    onSucceeded,
    recoverContext: async () => {
      checkpoint = await recover(true);
      return Boolean(checkpoint?.packetText);
    },
  });
  if (checkpoint?.packetText && boundary.current()) {
    await run({
      ...request,
      appStarted: {},
      delivery: undefined,
      deliveryId: undefined,
      onTurnStart: undefined,
      onDispatch: undefined,
      onAccepted: checkpoint.confirmDelivery,
      onCompaction,
      onSucceeded,
      prompt: privateState(
        [
          checkpoint.packetText,
          '## Continue the interrupted turn',
          'Read the original input below as the interrupted turn. Check saved results and approvals. Do not repeat actions that may already have run.',
          withoutProjectState(request.prompt),
        ].join('\n\n'),
      ),
    });
  }
}
