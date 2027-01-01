// An unseen stand-in for the board: it watches a canvas and mounts only the
// frames a capture asks for, at their own size, until the capture is answered.

import { useEffect, useState } from 'react';
import type { CanvasSnapshot } from '@droidex/protocol';
import { useBoardOnScreen } from './boardOnScreen';
import { canvasClient, reportPreview } from './canvasClient';
import { DesignPreview } from './DesignPreview';
import { useDemandedPreviews } from './previewDemand';

const readArtifact = canvasClient.readArtifact.bind(canvasClient);

export default function DesignCaptureHost({ canvasId }: { canvasId: string }) {
  const [snapshot, setSnapshot] = useState<CanvasSnapshot | null>(null);
  useEffect(() => canvasClient.subscribeCanvas(canvasId, setSnapshot), [canvasId]);
  const demanded = useDemandedPreviews(canvasId);
  // The board, when it is up, answers its own captures.
  const board = useBoardOnScreen(canvasId);
  if (board) return null;
  return (
    <div aria-hidden inert className="pointer-events-none fixed left-0 top-0 -z-10">
      {snapshot?.frames
        .filter((frame) => demanded.includes(frame.designId) && frame.revisionId)
        .map((frame) => (
          <div
            key={frame.designId}
            className="absolute left-0 top-0"
            style={{ width: frame.rect.width, height: frame.rect.height }}
          >
            <DesignPreview
              canvasId={canvasId}
              frame={frame}
              revisionId={frame.revisionId ?? ''}
              readArtifact={readArtifact}
              reportPreview={reportPreview}
            />
          </div>
        ))}
    </div>
  );
}
