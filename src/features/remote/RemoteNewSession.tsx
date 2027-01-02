import { useEffect, useRef, useState } from 'react';
import { FolderOpen, GitBranch, Monitor, Paperclip, SquarePen, X } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { Row } from '../../components/ui/Row';
import { Select } from '../../components/ui/Select';
import { StatusText } from '../../components/ui/StatusText';
import type { DroidexApi } from '../../lib/desktopContract';
import type { SharedSessionSummary } from '../../../packages/remote/src/computer';

type RemoteApi = Pick<
  DroidexApi,
  | 'getComputerRemoteProjectBranches'
  | 'checkoutComputerRemoteBranch'
  | 'createComputerRemoteWorktree'
  | 'uploadComputerRemoteAttachment'
  | 'createComputerRemoteSession'
>;
type WorktreeChoice = 'new' | 'existing' | 'checkout';

export interface RemoteNewDraft {
  text: string;
  files: File[];
  base: string;
  branch: string;
  worktree: WorktreeChoice;
  existingPath?: string;
  requestId: string;
  preparedPath?: string;
  worktreeAttempted?: boolean;
  worktreeUnconfirmed?: boolean;
  submitted?: boolean;
}

export function newRemoteDraft(): RemoteNewDraft {
  return {
    text: '',
    files: [],
    base: '',
    branch: '',
    worktree: 'new',
    requestId: crypto.randomUUID(),
  };
}

async function base64(file: File): Promise<string> {
  if (file.size > 10 * 1024 * 1024) throw new Error('Attachment is too large.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

/** A draft is owned by its workspace, so leaving the page never discards it. */
export function RemoteNewSession({
  api,
  hostPin,
  hostName,
  cwd,
  projectName,
  draft,
  onDraftChange,
  persistDraft,
  onChangeFolder,
  onCreated,
  showUnconfirmedPreview = false,
}: {
  api: RemoteApi;
  hostPin: string;
  hostName: string;
  cwd: string;
  projectName: string;
  draft: RemoteNewDraft;
  onDraftChange: (draft: RemoteNewDraft) => void;
  persistDraft?: (draft: RemoteNewDraft) => Promise<void>;
  onChangeFolder: () => void;
  onCreated: (session: SharedSessionSummary) => void;
  showUnconfirmedPreview?: boolean;
}) {
  const [branches, setBranches] = useState<string[]>([]);
  const [worktrees, setWorktrees] = useState<{ path: string; branch: string | null }[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'folder' | 'attachment' | 'start' | null>(null);
  const inFlight = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const viewGeneration = useRef(0);
  const latestDraft = useRef(draft);
  const latestOnDraftChange = useRef(onDraftChange);
  latestDraft.current = draft;
  latestOnDraftChange.current = onDraftChange;

  useEffect(() => {
    viewGeneration.current += 1;
    let current = true;
    setLoading(true);
    setError(null);
    void api.getComputerRemoteProjectBranches(hostPin, cwd).then(
      (result) => {
        if (!current) return;
        const names = result.localBranches.map((item) => item.name);
        setBranches(names);
        setWorktrees(result.worktrees.filter((item) => !item.bare));
        if (!latestDraft.current.base && result.currentBranch) {
          latestOnDraftChange.current({ ...latestDraft.current, base: result.currentBranch });
        }
        setLoading(false);
      },
      () => {
        if (!current) return;
        setLoading(false);
        setError('folder');
      },
    );
    return () => {
      current = false;
      viewGeneration.current += 1;
    };
  }, [api, hostPin, cwd]);

  async function start() {
    if (
      inFlight.current ||
      !draft.text.trim() ||
      !draft.base ||
      draft.worktreeUnconfirmed ||
      (draft.worktree === 'new' && !draft.branch.trim()) ||
      (draft.worktree === 'existing' && !draft.existingPath)
    )
      return;
    inFlight.current = true;
    const view = viewGeneration.current;
    setBusy(true);
    setError(null);
    let current = draft;
    try {
      await persistDraft?.(current);
      const attachmentIds: string[] = [];
      try {
        for (const file of current.files) {
          const mimeType = file.type || 'application/octet-stream';
          const uploaded = await api.uploadComputerRemoteAttachment(hostPin, {
            kind: mimeType.startsWith('image/') ? 'image' : 'file',
            fileName: file.name,
            mimeType,
            dataBase64: await base64(file),
          });
          attachmentIds.push(uploaded.attachmentId);
        }
      } catch {
        if (viewGeneration.current === view) setError('attachment');
        return;
      }
      if (!current.preparedPath) {
        if (current.worktree === 'new') {
          current = { ...current, worktreeAttempted: true };
          onDraftChange(current);
          await persistDraft?.(current);
          const result = await api.createComputerRemoteWorktree(hostPin, cwd, {
            clientRequestId: current.requestId,
            branch: current.branch.trim(),
            base: current.base,
            newBranch: true,
          });
          if ('unconfirmed' in result) {
            onDraftChange({ ...current, worktreeUnconfirmed: true });
            return;
          }
          if ('rejected' in result) {
            onDraftChange({ ...current, worktreeAttempted: false });
            if (viewGeneration.current === view) setError('start');
            return;
          }
          current = { ...current, preparedPath: result.worktreePath, worktreeUnconfirmed: false };
        } else if (current.worktree === 'existing') {
          if (!current.existingPath) throw new Error('Choose a worktree.');
          current = { ...current, preparedPath: current.existingPath };
        } else {
          await api.checkoutComputerRemoteBranch(hostPin, cwd, { branch: current.base });
          current = { ...current, preparedPath: cwd };
        }
        onDraftChange(current);
      }
      const preparedPath = current.preparedPath;
      if (!preparedPath) throw new Error('The folder is unavailable.');
      current = { ...current, submitted: true };
      onDraftChange(current);
      await persistDraft?.(current);
      const created = await api.createComputerRemoteSession(hostPin, {
        clientRequestId: current.requestId,
        cwd: preparedPath,
        goal: current.text,
        provider: 'codex',
        ...(attachmentIds.length ? { attachmentIds } : {}),
      });
      if (viewGeneration.current === view) onCreated(created.session);
    } catch {
      if (viewGeneration.current === view) setError('start');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const locked = busy || draft.submitted === true;
  const worktreeLocked = locked || draft.worktreeAttempted === true;
  const displayError = !busy && draft.worktreeUnconfirmed
    ? (showUnconfirmedPreview ? 'worktree' : 'start') : error;
  return (
    <div className="mx-auto flex w-full max-w-page-reading flex-col gap-3 overflow-y-auto px-4 py-6">
      <h1 className="text-heading text-primary">New chat on Windows</h1>
      <p className="flex items-center gap-2 text-body text-muted">
        <Monitor className="size-icon-md" />
        {hostName} · {projectName}
      </p>
      <div className="rounded-lg bg-surface p-2">
        <Row
          icon={<FolderOpen />}
          label="Folder"
          value={cwd}
          onClick={onChangeFolder}
          disabled={worktreeLocked}
        />
      </div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <span className="text-label text-secondary">Base branch</span>
          <Select
            label="Base branch"
            value={draft.base}
            options={branches.map((name) => ({ value: name, label: name }))}
            disabled={loading || worktreeLocked}
            onChange={(base) =>
              onDraftChange({ ...draft, base, preparedPath: undefined, worktreeUnconfirmed: false })
            }
            className="w-full"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <span className="text-label text-secondary">Worktree</span>
          <Select
            label="Worktree"
            value={draft.worktree}
            options={[
              { value: 'new', label: 'New worktree' },
              { value: 'existing', label: 'Existing worktree' },
              { value: 'checkout', label: 'Workspace checkout' },
            ]}
            disabled={worktreeLocked}
            onChange={(worktree) =>
              onDraftChange({
                ...draft,
                worktree,
                preparedPath: undefined,
                worktreeUnconfirmed: false,
              })
            }
            className="w-full"
          />
        </div>
      </div>
      {draft.worktree === 'new' && (
        <Field label="New branch">
          <Input
            value={draft.branch}
            disabled={worktreeLocked}
            leading={<GitBranch className="size-icon-md" />}
            onChange={(event) =>
              onDraftChange({
                ...draft,
                branch: event.target.value,
                preparedPath: undefined,
                worktreeUnconfirmed: false,
              })
            }
          />
        </Field>
      )}
      {draft.worktree === 'existing' && (
        <Select
          label="Existing worktree"
          value={draft.existingPath ?? ''}
          options={worktrees.map((item) => ({
            value: item.path,
            label: item.branch ? `${item.path} · ${item.branch}` : item.path,
          }))}
          disabled={locked}
          onChange={(existingPath) =>
            onDraftChange({
              ...draft,
              existingPath,
              preparedPath: undefined,
              worktreeUnconfirmed: false,
            })
          }
          className="w-full"
        />
      )}
      <div className="rounded-lg bg-elevated p-3">
        <textarea
          aria-label="First message"
          rows={2}
          disabled={locked}
          className="block w-full resize-y bg-transparent px-1 text-prose text-primary placeholder:text-muted"
          placeholder="Message Codex…"
          value={draft.text}
          onChange={(event) => onDraftChange({ ...draft, text: event.target.value })}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            {draft.files.map((file, index) => (
              <span
                key={`${file.name}-${String(index)}`}
                className="flex items-center gap-2 rounded-md bg-active pl-2 text-caption"
              >
                <Paperclip className="size-icon-md" />
                {file.name}
                <Button
                  icon={X}
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${file.name}`}
                  disabled={locked}
                  onClick={() => {
                    onDraftChange({ ...draft, files: draft.files.filter((_, i) => i !== index) });
                    setError(null);
                  }}
                />
              </span>
            ))}
            {draft.files.length === 0 && (
              <Button
                size="sm"
                variant="ghost"
                icon={Paperclip}
                disabled={locked}
                onClick={() => fileInput.current?.click()}
              >
                Attach file
              </Button>
            )}
            <input
              ref={fileInput}
              aria-label="Choose attachment"
              type="file"
              multiple
              className="sr-only"
              disabled={locked}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                onDraftChange({ ...draft, files: [...draft.files, ...files] });
                event.target.value = '';
              }}
            />
          </div>
          <StatusText>Codex · Medium</StatusText>
        </div>
      </div>
      {displayError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface p-3"
        >
          <div>
            <StatusText tone="danger">
              {displayError === 'attachment'
                ? 'Attachment could not be sent'
                : displayError === 'folder'
                  ? 'Folder unavailable'
                  : displayError === 'worktree'
                    ? 'Worktree creation was not confirmed'
                    : 'Could not start the chat'}
            </StatusText>
            <p className="mt-1 text-caption text-muted">
              {displayError === 'attachment'
                ? 'The draft and file are still on this Mac. Retry or remove the attachment.'
                : displayError === 'worktree'
                  ? 'Check the worktree on Windows before choosing where to start.'
                  : 'The draft stays on this Mac. Check the connection and try again.'}
            </p>
          </div>
          {displayError === 'attachment' && (
            <Button size="sm" onClick={() => setError(null)}>
              Retry attachment
            </Button>
          )}
        </div>
      )}
      {!displayError && draft.files.length > 0 && (
        <p className="text-caption text-muted">
          {draft.files.length === 1 ? draft.files[0]?.name : 'Attachments'} will be copied to{' '}
          {hostName} when you start.
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={worktreeLocked} onClick={onChangeFolder}>
          Change folder
        </Button>
        <Button
          icon={SquarePen}
          variant="primary"
          loading={busy}
          disabled={
            loading ||
            busy ||
            error === 'attachment' ||
            error === 'folder' ||
            draft.worktreeUnconfirmed === true ||
            !draft.text.trim() ||
            !draft.base ||
            (draft.worktree === 'new' && !draft.branch.trim()) ||
            (draft.worktree === 'existing' && !draft.existingPath)
          }
          onClick={() => {
            void start();
          }}
        >
          {draft.submitted ? 'Try again' : 'Start on Windows'}
        </Button>
      </div>
    </div>
  );
}
