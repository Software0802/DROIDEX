import type { ArtifactRecord, ProjectTaskView, ProjectView } from '@droidex/protocol';

export type ResolvedTaskBasis =
  | {
      key: string;
      kind: 'artifact';
      artifactId: string;
      title: string;
      taskId?: string;
      /** Present when the spec still exists in the Project's live Library outputs. */
      artifact?: ArtifactRecord;
    }
  | {
      key: string;
      kind: 'canvas';
      canvasId: string;
      title: string;
      taskId?: string;
      appSessionId?: string;
    }
  | {
      key: string;
      kind: 'missing';
      sourceKind: 'artifact' | 'canvas' | 'task';
      title: string;
      taskId: string;
      reason: string;
    };

/**
 * Resolves the spec documents or design canvases a task explicitly rests on.
 *
 * Only explicit basis records are consulted: `task.basis` first, then legacy
 * `worker.route.basis` on older tasks that predate `task.basis`. Ordinary
 * ordering dependencies (`task.dependsOn` / `task.waitsFor`) are never treated
 * as a basis.
 */
export function resolveTaskBasis(
  project: ProjectView,
  task: ProjectTaskView,
  projectArtifacts: readonly ArtifactRecord[],
  options?: { outputsLoaded?: boolean; outputsError?: string | null },
): ResolvedTaskBasis[] {
  const resolved: ResolvedTaskBasis[] = [];
  const seenKeys = new Set<string>();
  const coveredTaskIds = new Set<string>();
  const artifactsById = new Map(projectArtifacts.map((artifact) => [artifact.id, artifact]));

  const pushUnique = (entry: ResolvedTaskBasis) => {
    if (seenKeys.has(entry.key)) return;
    seenKeys.add(entry.key);
    resolved.push(entry);
  };

  for (const entry of task.basis ?? []) {
    if (entry.taskId) coveredTaskIds.add(entry.taskId);
    if (entry.kind === 'artifact') {
      const matched = artifactsById.get(entry.artifactId);
      pushUnique({
        key: `artifact:${entry.artifactId}`,
        kind: 'artifact',
        artifactId: entry.artifactId,
        title: matched?.title ?? entry.title,
        taskId: entry.taskId,
        artifact: matched,
      });
      continue;
    }
    const sourceTask = entry.taskId
      ? project.tasks.find((candidate) => candidate.id === entry.taskId)
      : undefined;
    const drawerSessionId =
      entry.appSessionId ??
      (sourceTask?.design
        ? sourceTask.workers.find((w) => w.id === sourceTask.design?.workerId)?.appSessionId
        : undefined);
    pushUnique({
      key: `canvas:${entry.canvasId}`,
      kind: 'canvas',
      canvasId: entry.canvasId,
      title: entry.title,
      taskId: entry.taskId,
      appSessionId: drawerSessionId,
    });
  }

  // Legacy compatibility: tasks recorded before `task.basis` only hold `worker.route.basis`.
  const legacyBasisTaskIds: string[] = [];
  for (const worker of task.workers) {
    const basisTaskId = worker.route?.basis;
    if (!basisTaskId || coveredTaskIds.has(basisTaskId) || legacyBasisTaskIds.includes(basisTaskId))
      continue;
    legacyBasisTaskIds.push(basisTaskId);
  }

  const outputsReady = (options?.outputsLoaded ?? true) && !options?.outputsError;
  for (const basisTaskId of legacyBasisTaskIds) {
    const basisTask = project.tasks.find((candidate) => candidate.id === basisTaskId);
    if (!basisTask) {
      pushUnique({
        key: `missing:task:${basisTaskId}`,
        kind: 'missing',
        sourceKind: 'task',
        taskId: basisTaskId,
        title: basisTaskId,
        reason: 'The source task is no longer in the plan.',
      });
      continue;
    }

    if (basisTask.design) {
      if (basisTask.design.canvasId) {
        const drawerSessionId = basisTask.workers.find(
          (w) => w.id === basisTask.design?.workerId,
        )?.appSessionId;
        pushUnique({
          key: `canvas:${basisTask.design.canvasId}`,
          kind: 'canvas',
          canvasId: basisTask.design.canvasId,
          title: basisTask.title,
          taskId: basisTask.id,
          appSessionId: drawerSessionId,
        });
      } else {
        pushUnique({
          key: `missing:design:${basisTask.id}`,
          kind: 'missing',
          sourceKind: 'canvas',
          taskId: basisTask.id,
          title: basisTask.title,
          reason: 'This design canvas was deleted or is no longer available.',
        });
      }
      continue;
    }

    const basisArtifacts = legacyTaskArtifacts(basisTask, projectArtifacts);
    if (basisArtifacts.length > 0) {
      for (const artifact of basisArtifacts) {
        if (artifact.kind === 'design' && artifact.designLink?.canvasId) {
          pushUnique({
            key: `canvas:${artifact.designLink.canvasId}`,
            kind: 'canvas',
            canvasId: artifact.designLink.canvasId,
            title: artifact.designLink.frameName || artifact.title,
            taskId: basisTask.id,
            appSessionId: artifact.appSessionId,
          });
        } else {
          pushUnique({
            key: `artifact:${artifact.id}`,
            kind: 'artifact',
            artifactId: artifact.id,
            title: artifact.title,
            taskId: basisTask.id,
            artifact,
          });
        }
      }
    } else if (outputsReady && basisTask.workers.some((worker) => worker.route?.kind === 'plan')) {
      pushUnique({
        key: `missing:spec:${basisTask.id}`,
        kind: 'missing',
        sourceKind: 'artifact',
        taskId: basisTask.id,
        title: basisTask.title,
        reason: 'This spec was deleted or is no longer available.',
      });
    }
  }

  return resolved;
}

function legacyTaskArtifacts(
  basisTask: ProjectTaskView,
  projectArtifacts: readonly ArtifactRecord[],
): ArtifactRecord[] {
  const primaryWorker = basisTask.workers.findLast((w) => w.state === 'done' || w.lastReport);
  const taskSessions = new Set(
    basisTask.workers.flatMap((w) => (w.appSessionId ? [w.appSessionId] : [])),
  );
  if (taskSessions.size === 0) return [];
  const all = projectArtifacts.filter(
    (artifact) =>
      !artifact.changeLink &&
      artifact.appSessionId !== undefined &&
      taskSessions.has(artifact.appSessionId),
  );
  const fromPrimary = primaryWorker?.appSessionId
    ? all.filter((artifact) => artifact.appSessionId === primaryWorker.appSessionId)
    : [];
  const candidates = fromPrimary.length > 0 ? fromPrimary : all;
  const docsAndDesigns = candidates.filter(
    (artifact) =>
      artifact.kind === 'doc' || (artifact.kind === 'design' && artifact.designLink?.canvasId),
  );
  if (docsAndDesigns.length > 0) return docsAndDesigns;
  return candidates.filter((artifact) => artifact.kind === 'file' || artifact.kind === 'table');
}
