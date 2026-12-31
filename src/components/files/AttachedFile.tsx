import { useEffect, useState } from 'react';
import {
  authorizeFilesRoot,
  readAttachmentPreview,
  readFilePreview,
  revealAttachment,
} from '../../lib/desktop';
import type { FilePreviewPayload } from '../../lib/desktopContract';
import { attachmentDisplayName, fileSummary } from '../../lib/fileKind';
import { ipcErrorMessage } from '../../lib/ipcError';
import type { OpenedFiles } from '../../lib/openedFiles';
import { relativeWorkspaceFilePath } from '../../lib/pathDisplay';
import { toast } from '../../lib/toast';
import { revealWorkspaceFile } from '../../lib/workspaceFileActions';
import { FilePreviewBody } from './FilePreviewPane';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';

type Loaded = { payload: FilePreviewPayload } | { error: string };

/** A read-only file preview. Key its owner by the opening. */
export function useAttachedFile({ path, workspaceRoot }: Extract<OpenedFiles, { kind: 'file' }>) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        let payload: FilePreviewPayload;
        if (workspaceRoot) {
          const token = await authorizeFilesRoot(workspaceRoot);
          if (!active) return;
          payload = await readFilePreview(token, relativeWorkspaceFilePath(path, workspaceRoot));
        } else {
          payload = await readAttachmentPreview(path);
        }
        if (active) setLoaded({ payload });
      } catch (error) {
        if (active) setLoaded({ error: ipcErrorMessage(error) });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [path, workspaceRoot]);
  const reveal = () => {
    const revealed = workspaceRoot
      ? revealWorkspaceFile(workspaceRoot, path)
      : revealAttachment(path);
    revealed.catch((error: unknown) => toast.error(ipcErrorMessage(error)));
  };
  const size = loaded && 'payload' in loaded ? loaded.payload.totalSize : 0;
  return { loaded, reveal, meta: fileSummary(attachmentDisplayName(path), size) };
}

export function AttachedFileBody({
  loaded,
  path,
  name,
}: {
  loaded: Loaded | null;
  path: string;
  name: string;
}) {
  if (loaded === null) return <PreviewLoading label={`Loading ${name}`} />;
  if ('error' in loaded)
    return <PreviewProblem title="Couldn't open this file" detail={loaded.error} />;
  return <FilePreviewBody payload={loaded.payload} fileName={attachmentDisplayName(path)} />;
}
