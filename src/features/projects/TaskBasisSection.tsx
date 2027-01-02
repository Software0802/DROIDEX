import { useEffect, useMemo, useRef, useState } from 'react';
import { DesignCanvas, FileText } from '@droidex/icons';
import type {
  ArtifactRecord,
  CanvasSummary,
  ProjectTaskView,
  ProjectView,
} from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Row } from '../../components/ui/Row';
import { useStoreApi } from '../../hooks/useStore';
import { bridge } from '../../lib/bridge';
import { canvasClient } from '../canvas/canvasClient';
import { canvasMessage } from '../canvas/client';
import { useCanvases, type Canvases } from '../canvas/useCanvases';
import { useOpenCanvas } from '../canvas/useOpenCanvas';
import { readLibraryArtifact } from '../library/libraryClient';
import { ARTIFACT_KIND_META } from '../library/libraryFormat';
import { PanelSection } from './PanelSection';
import { resolveTaskBasis, type ResolvedTaskBasis } from './taskBasis';
import { taskCanvasReturn } from './taskCanvasReturn';

type ArtifactLookup =
  | { status: 'checking' }
  | { status: 'found'; artifact: ArtifactRecord }
  | { status: 'deleted' }
  | { status: 'error'; message: string };

const MISSING_SPEC_MESSAGE = 'This spec was deleted or is no longer available.';
const MISSING_DESIGN_MESSAGE = 'This design canvas was deleted or is no longer available.';

function isArtifactMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not found|deleted/i.test(message);
}

/**
 * Links from a task back to the explicit spec document(s) or design canvas(es)
 * it was started from. Renders nothing when no explicit basis was recorded.
 */
export function TaskBasisSection({
  project,
  task,
  projectArtifacts,
  outputsLoading = false,
  outputsError = null,
  onRetryOutputs,
  onOpenArtifact,
  canvasesOverride,
  artifactChecksOverride,
}: {
  project: ProjectView;
  task: ProjectTaskView;
  projectArtifacts: readonly ArtifactRecord[];
  outputsLoading?: boolean;
  outputsError?: string | null;
  onRetryOutputs?: () => void;
  onOpenArtifact: (artifact: ArtifactRecord, triggerId: string) => void;
  /** Test seam for deterministic SSR verification without touching the bridge. */
  canvasesOverride?: Canvases;
  artifactChecksOverride?: Partial<Readonly<Record<string, ArtifactLookup>>>;
}) {
  const store = useStoreApi();
  const { openCanvas, showCanvasInChat } = useOpenCanvas();
  const items = useMemo(
    () =>
      resolveTaskBasis(project, task, projectArtifacts, {
        outputsLoaded: !outputsLoading,
        outputsError,
      }),
    [project, task, projectArtifacts, outputsLoading, outputsError],
  );

  const hasCanvas = items.some((entry) => entry.kind === 'canvas');
  const liveCanvases = useCanvases(hasCanvas && canvasesOverride === undefined);
  const canvases = canvasesOverride ?? liveCanvases.canvases;

  const missingArtifactIds = useMemo(
    () =>
      outputsLoading || outputsError || artifactChecksOverride !== undefined
        ? []
        : items.flatMap((entry) =>
            entry.kind === 'artifact' && entry.artifact === undefined ? [entry.artifactId] : [],
          ),
    [items, outputsLoading, outputsError, artifactChecksOverride],
  );

  const [artifactChecks, setArtifactChecks] = useState<Partial<Record<string, ArtifactLookup>>>({});
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [canvasErrors, setCanvasErrors] = useState<Partial<Record<string, string>>>({});
  const [deletedCanvasIds, setDeletedCanvasIds] = useState<Partial<Record<string, true>>>({});
  const mountedRef = useRef(true);
  const taskIdRef = useRef(task.id);
  taskIdRef.current = task.id;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (missingArtifactIds.length === 0) return;
    return bridge.subscribe((event) => {
      if (event.type === 'library.changed') setLibraryRevision((count) => count + 1);
    });
  }, [missingArtifactIds.length]);

  const missingKey = missingArtifactIds.join(',');
  useEffect(() => {
    if (!missingKey) return;
    let active = true;
    const ids = missingKey.split(',');
    setArtifactChecks((previous) => {
      const next = { ...previous };
      for (const id of ids) next[id] ??= { status: 'checking' };
      return next;
    });
    for (const id of ids) {
      readLibraryArtifact(id).then(
        (response) => {
          if (!active) return;
          setArtifactChecks((previous) => ({
            ...previous,
            [id]: { status: 'found', artifact: response.artifact },
          }));
        },
        (cause: unknown) => {
          if (!active) return;
          setArtifactChecks((previous) => ({
            ...previous,
            [id]: isArtifactMissingError(cause)
              ? { status: 'deleted' }
              : {
                  status: 'error',
                  message: cause instanceof Error ? cause.message : String(cause),
                },
          }));
        },
      );
    }
    return () => {
      active = false;
    };
  }, [missingKey, libraryRevision]);

  if (items.length === 0) return null;

  const effectiveChecks = artifactChecksOverride ?? artifactChecks;
  const openSummary = (
    summary: CanvasSummary,
    preferredSessionId: string | undefined,
    capturedTaskId: string,
  ) => {
    const sessions = store.getState().sessions;
    const remember = (sessionId: string) => {
      taskCanvasReturn.open({
        projectId: project.id,
        taskId: capturedTaskId,
        canvasId: summary.canvasId,
        sessionId,
      });
    };
    if (preferredSessionId && preferredSessionId in sessions) {
      remember(preferredSessionId);
      showCanvasInChat(preferredSessionId, summary.canvasId);
      return;
    }
    const targetSummary: CanvasSummary =
      preferredSessionId && !summary.attachedAppSessionIds.includes(preferredSessionId)
        ? {
            ...summary,
            attachedAppSessionIds: [preferredSessionId, ...summary.attachedAppSessionIds],
          }
        : summary;
    void openCanvas(
      targetSummary,
      () => mountedRef.current && taskIdRef.current === capturedTaskId,
      remember,
    );
  };

  const handleOpenCanvas = async (
    item: Extract<ResolvedTaskBasis, { kind: 'canvas' }>,
    knownSummary: CanvasSummary | undefined,
  ) => {
    const capturedTaskId = task.id;
    setCanvasErrors((previous) =>
      previous[item.canvasId] === undefined
        ? previous
        : { ...previous, [item.canvasId]: undefined },
    );
    if (knownSummary) {
      openSummary(knownSummary, item.appSessionId, capturedTaskId);
      return;
    }
    try {
      const summaries = await canvasClient.listCanvases();
      if (!mountedRef.current || taskIdRef.current !== capturedTaskId) return;
      const found = summaries.find((entry) => entry.canvasId === item.canvasId);
      if (!found) {
        setDeletedCanvasIds((previous) => ({ ...previous, [item.canvasId]: true }));
        return;
      }
      openSummary(found, item.appSessionId, capturedTaskId);
    } catch (cause) {
      if (!mountedRef.current || taskIdRef.current !== capturedTaskId) return;
      setCanvasErrors((previous) => ({ ...previous, [item.canvasId]: canvasMessage(cause) }));
    }
  };

  const retryArtifact = (artifactId: string) => {
    setArtifactChecks((previous) => ({ ...previous, [artifactId]: { status: 'checking' } }));
    setLibraryRevision((count) => count + 1);
  };

  return (
    <PanelSection title="Based on" count={items.length > 1 ? items.length : undefined}>
      <div data-testid="project-task-basis" className="flex flex-col">
        {items.map((item) => {
          if (item.kind === 'missing') {
            const MissingIcon = item.sourceKind === 'canvas' ? DesignCanvas : FileText;
            return (
              <MissingBasisRow
                key={item.key}
                icon={<MissingIcon aria-hidden="true" className="size-icon-sm" />}
                title={item.title}
                status="Deleted"
                message={item.reason}
              />
            );
          }
          if (item.kind === 'artifact') {
            return (
              <ArtifactBasisRow
                key={item.key}
                item={item}
                lookup={effectiveChecks[item.artifactId]}
                outputsLoading={outputsLoading}
                outputsError={outputsError}
                onRetryOutputs={onRetryOutputs}
                onRetryArtifact={retryArtifact}
                onOpenArtifact={onOpenArtifact}
              />
            );
          }
          return (
            <CanvasBasisRow
              key={item.key}
              item={item}
              canvases={canvases}
              deleted={deletedCanvasIds[item.canvasId] === true}
              openError={canvasErrors[item.canvasId]}
              onRetryCanvases={liveCanvases.retry}
              onOpenCanvas={handleOpenCanvas}
            />
          );
        })}
      </div>
    </PanelSection>
  );
}

function ArtifactBasisRow({
  item,
  lookup,
  outputsLoading,
  outputsError,
  onRetryOutputs,
  onRetryArtifact,
  onOpenArtifact,
}: {
  item: Extract<ResolvedTaskBasis, { kind: 'artifact' }>;
  lookup: ArtifactLookup | undefined;
  outputsLoading: boolean;
  outputsError: string | null;
  onRetryOutputs?: () => void;
  onRetryArtifact: (artifactId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord, triggerId: string) => void;
}) {
  const triggerId = `basis:artifact:${item.artifactId}`;
  if (item.artifact) {
    const artifact = item.artifact;
    const KindIcon = ARTIFACT_KIND_META[artifact.kind].icon;
    return (
      <Row
        data-panel-trigger={triggerId}
        icon={<KindIcon aria-hidden="true" className="size-icon-sm" />}
        label={item.title}
        title={item.title}
        meta="Spec"
        aria-label={`Open spec ${item.title}`}
        onClick={() => {
          onOpenArtifact(artifact, triggerId);
        }}
      />
    );
  }
  if (outputsError) {
    return (
      <BasisErrorRow
        icon={<FileText aria-hidden="true" className="size-icon-sm" />}
        title={item.title}
        message={`Couldn't check ${item.title}: ${outputsError}`}
        onRetry={onRetryOutputs}
      />
    );
  }
  if (outputsLoading || !lookup || lookup.status === 'checking') {
    return (
      <Row
        icon={<FileText aria-hidden="true" className="size-icon-sm" />}
        label={item.title}
        title={item.title}
        meta="Checking…"
      />
    );
  }
  if (lookup.status === 'found') {
    const KindIcon = ARTIFACT_KIND_META[lookup.artifact.kind].icon;
    const displayTitle = lookup.artifact.title || item.title;
    return (
      <Row
        data-panel-trigger={triggerId}
        icon={<KindIcon aria-hidden="true" className="size-icon-sm" />}
        label={displayTitle}
        title={displayTitle}
        meta={lookup.artifact.archived ? 'Archived' : 'Spec'}
        aria-label={`Open spec ${displayTitle}`}
        onClick={() => {
          onOpenArtifact(lookup.artifact, triggerId);
        }}
      />
    );
  }
  if (lookup.status === 'error') {
    return (
      <BasisErrorRow
        icon={<FileText aria-hidden="true" className="size-icon-sm" />}
        title={item.title}
        message={`Couldn't open ${item.title}: ${lookup.message}`}
        onRetry={() => {
          onRetryArtifact(item.artifactId);
        }}
      />
    );
  }
  return (
    <MissingBasisRow
      icon={<FileText aria-hidden="true" className="size-icon-sm" />}
      title={item.title}
      status="Deleted"
      message={MISSING_SPEC_MESSAGE}
    />
  );
}

function CanvasBasisRow({
  item,
  canvases,
  deleted,
  openError,
  onRetryCanvases,
  onOpenCanvas,
}: {
  item: Extract<ResolvedTaskBasis, { kind: 'canvas' }>;
  canvases: Canvases;
  deleted: boolean;
  openError: string | undefined;
  onRetryCanvases: () => void;
  onOpenCanvas: (
    item: Extract<ResolvedTaskBasis, { kind: 'canvas' }>,
    knownSummary: CanvasSummary | undefined,
  ) => Promise<void>;
}) {
  const knownSummary =
    canvases.status === 'listed'
      ? canvases.summaries.find((entry) => entry.canvasId === item.canvasId)
      : undefined;
  if (deleted || (canvases.status === 'listed' && knownSummary === undefined)) {
    return (
      <MissingBasisRow
        icon={<DesignCanvas aria-hidden="true" className="size-icon-sm" />}
        title={item.title}
        status="Deleted"
        message={MISSING_DESIGN_MESSAGE}
      />
    );
  }
  if (canvases.status === 'failed') {
    return (
      <BasisErrorRow
        icon={<DesignCanvas aria-hidden="true" className="size-icon-sm" />}
        title={item.title}
        message={`Couldn't check ${item.title}: ${canvases.message}`}
        onRetry={onRetryCanvases}
      />
    );
  }
  const displayTitle = knownSummary?.name ?? item.title;
  return (
    <div className="flex flex-col">
      <Row
        data-panel-trigger={`basis:canvas:${item.canvasId}`}
        icon={<DesignCanvas aria-hidden="true" className="size-icon-sm" />}
        label={displayTitle}
        title={displayTitle}
        meta={canvases.status === 'loading' ? 'Checking…' : 'Design'}
        aria-label={`Open design ${displayTitle}`}
        onClick={() => {
          void onOpenCanvas(item, knownSummary);
        }}
      />
      {openError && (
        <p role="alert" className="break-words px-3 pb-1 text-caption text-danger">
          {openError}
        </p>
      )}
    </div>
  );
}

function MissingBasisRow({
  icon,
  title,
  status,
  message,
}: {
  icon: React.ReactNode;
  title: string;
  status: string;
  message: string;
}) {
  return (
    <div data-testid="task-basis-missing" className="flex flex-col">
      <Row icon={icon} label={title} title={title} labelClassName="text-muted" meta={status} />
      <p role="alert" className="break-words px-3 pb-1 text-caption text-danger">
        {message}
      </p>
    </div>
  );
}

function BasisErrorRow({
  icon,
  title,
  message,
  onRetry,
}: {
  icon: React.ReactNode;
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-col">
      <Row icon={icon} label={title} title={title} labelClassName="text-muted" meta="Unavailable" />
      <div role="alert" className="flex items-center gap-2 px-3 pb-1 text-caption text-danger">
        <span className="min-w-0 flex-1 break-words">{message}</span>
        {onRetry && (
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}
