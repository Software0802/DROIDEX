// What a Project reads of a canvas: which revisions its frames are on, their
// source, and a picture of each. Projects never write to a canvas.

import type { DesignStudio } from '../projects/designTasks.js';
import type { CanvasCapture } from './canvasCaptures.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';

export function createDesignStudio(
  workspace: () => Promise<CanvasWorkspace>,
  capture: CanvasCapture,
): DesignStudio {
  return {
    async canvasOf(appSessionId) {
      return (await workspace()).attachedCanvasId(appSessionId);
    },
    async frames(canvasId) {
      const opened = await workspace();
      if (!opened.listCanvases().some((canvas) => canvas.canvasId === canvasId)) return null;
      return opened.snapshot(canvasId).frames.flatMap((frame) => {
        if (frame.hidden) return [];
        const { designId, name, revisionId, build } = frame;
        const { width, height } = frame.rect;
        const ready = build.status === 'ready' && build.revisionId === revisionId;
        return [{ designId, name, width, height, revisionId: revisionId ?? '', ready }];
      });
    },
    async source(canvasId, designId, revisionId) {
      return (await workspace()).readFiles(canvasId, { designId, revisionId });
    },
    async picture(canvasId, designId, revisionId) {
      const png = await capture(canvasId, { designId, revisionId }, new AbortController().signal, {
        format: 'png',
        scale: null,
      });
      return Buffer.from(png, 'base64');
    },
    watch(listener) {
      void workspace()
        .then((opened) => {
          opened.changes.subscribe((change) => {
            listener(change.canvasId);
          });
        })
        // A canvas that cannot open changes nothing; approval fails saying so.
        .catch(() => undefined);
    },
  };
}
