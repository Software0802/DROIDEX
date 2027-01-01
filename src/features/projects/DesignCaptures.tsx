import { lazy, Suspense } from 'react';
import { isDesktop, isRemoteClient } from '../../lib/desktop';
import { useProjects } from './client';

const Host = lazy(() => import('../canvas/DesignCaptureHost'));

/* A canvas can only be pictured by a window showing it. While a Project's
   design waits for approval, this window renders it out of sight, so its worker
   can look at what it drew and the approval can save the pictures. */
export function DesignCaptures() {
  const { projects } = useProjects();
  if (!isDesktop() || isRemoteClient()) return null;
  const waiting = projects.flatMap((project) =>
    project.archivedAt === undefined
      ? project.tasks.flatMap(({ design, cancelled }) =>
          !cancelled && design?.canvasId && design.approvedAt === undefined
            ? [design.canvasId]
            : [],
        )
      : [],
  );
  if (!waiting.length) return null;
  return (
    <Suspense fallback={null}>
      {[...new Set(waiting)].map((canvasId) => (
        <Host key={canvasId} canvasId={canvasId} />
      ))}
    </Suspense>
  );
}
