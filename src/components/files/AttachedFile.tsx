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
import { revealWorkspaceFile, workspaceDocument } from '../../lib/workspaceFileActions';
import { FilePreviewBody } from './FilePreviewPane';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';

type Loaded = { payload: FilePreviewPayload } | { error: string };

/** A read-only file preview. Key its owner by the opening. */
export function useAttachedFile({ path, workspaceRoot }: Extract<OpenedFiles, { kind: 'file' }>) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        let payload: FilePreviewPayload;
        const file = await workspaceDocument(path, workspaceRoot);
        signal.throwIfAborted();
        if (file) {
          const token = await authorizeFilesRoot(file.root);
          signal.throwIfAborted();
          payload = await readFilePreview(token, relativeWorkspaceFilePath(file.path, file.root));
        } else {
          payload = await readAttachmentPreview(path);
        }
        if (!signal.aborted) setLoaded({ payload });
      } catch (error) {
        if (!signal.aborted) setLoaded({ error: ipcErrorMessage(error) });
      }
    }
    void load();
    return () => {
      controller.abort();
    };
  }, [path, workspaceRoot]);
  const reveal = () => {
    void workspaceDocument(path, workspaceRoot)
      .then((file) => (file ? revealWorkspaceFile(file.root, file.path) : revealAttachment(path)))
      .catch((error: unknown) => toast.error(ipcErrorMessage(error)));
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
