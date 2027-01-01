import { AlertTriangle, Trash } from '@droidex/icons';
import { Spinner } from './ui/Spinner';
import { useRef } from 'react';
import { worktreeName } from '../lib/git';
import type { GitWorktree } from '../types/vcs';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogTitle } from './ui/Dialog';
import { WorktreeLossList } from './WorktreeLossList';
import { hostNoun } from '../lib/hostComputer';

interface WorktreeRemovalDialogProps {
  worktree: GitWorktree;
  changedFileCount: number | null;
  /** What else goes with it: commits on no branch, files Git ignores. */
  losses: readonly string[];
  linkedSessionCount: number;
  isMerged: boolean;
  isChecking: boolean;
  isRemoving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

function removalTitle(isChecking: boolean, hasUnsavedChanges: boolean): string {
  if (isChecking || !hasUnsavedChanges) return 'Delete this worktree?';
  return 'Delete worktree and discard changes?';
}

function removalActionLabel(isChecking: boolean, losesWork: boolean): string {
  if (isChecking) return 'Checking…';
  if (losesWork) return 'Delete anyway';
  return 'Delete worktree';
}

function RemovalStatus({
  changedFileCount,
  losses,
  isChecking,
}: {
  changedFileCount: number | null;
  losses: readonly string[];
  isChecking: boolean;
}) {
  if (isChecking) {
    return (
      <div className="flex items-center gap-2.5 text-body text-secondary">
        <Spinner className="size-icon-sm shrink-0 text-muted motion-safe:animate-spin-slow" />
        Checking for work that would be lost…
      </div>
    );
  }
  const hasUnsavedChanges = (changedFileCount ?? 0) > 0;
  if (hasUnsavedChanges || losses.length > 0) {
    return (
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-icon-sm shrink-0 text-danger" />
        <div className="min-w-0 flex-1 space-y-1">
          {hasUnsavedChanges && (
            <p className="text-body-strong tabular-nums text-danger">
              {String(changedFileCount)} changed{' '}
              {changedFileCount === 1 ? 'file will' : 'files will'} be permanently discarded.
            </p>
          )}
          <WorktreeLossList losses={losses} />
          <p className="text-body text-secondary">
            {hasUnsavedChanges && 'This includes modified and untracked files. '}
            This action cannot be undone.
          </p>
        </div>
      </div>
    );
  }
  return (
    <p className="text-body text-secondary">
      The worktree directory will be removed from this {hostNoun()}.
    </p>
  );
}

export function WorktreeRemovalDialog({
  worktree,
  changedFileCount,
  losses,
  linkedSessionCount,
  isMerged,
  isChecking,
  isRemoving,
  onCancel,
  onConfirm,
}: WorktreeRemovalDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const hasUnsavedChanges = (changedFileCount ?? 0) > 0;
  const losesWork = hasUnsavedChanges || losses.length > 0;

  return (
    <Dialog
      role={losesWork ? 'alertdialog' : 'dialog'}
      onClose={onCancel}
      dismissible={!isRemoving}
      initialFocusRef={cancelRef}
      aria-describedby="worktree-removal-description"
      aria-busy={isChecking || isRemoving}
    >
      <DialogTitle>{removalTitle(isChecking, hasUnsavedChanges)}</DialogTitle>
      <p className="mt-1 text-body-strong text-secondary">{worktreeName(worktree)}</p>
      <p className="truncate text-caption text-muted" title={worktree.path ?? undefined}>
        {worktree.path}
      </p>

      <div
        id="worktree-removal-description"
        className={`mt-4 rounded-lg p-4 ${losesWork ? 'bg-danger-soft' : 'bg-elevated'}`}
      >
        <RemovalStatus
          changedFileCount={changedFileCount}
          losses={losses}
          isChecking={isChecking}
        />
      </div>

      <ul className="mt-4 space-y-2 text-body text-muted">
        {linkedSessionCount > 0 && (
          <li className="tabular-nums">
            {String(linkedSessionCount)} idle{' '}
            {linkedSessionCount === 1 ? 'conversation' : 'conversations'} will move to the main
            checkout.
          </li>
        )}
        {worktree.branch && (
          <li>
            {isMerged
              ? 'Git will also delete the merged local branch.'
              : 'The local branch will stay unless Git confirms it is merged.'}
          </li>
        )}
      </ul>

      <DialogActions>
        <Button ref={cancelRef} variant="ghost" onClick={onCancel} disabled={isRemoving}>
          Cancel
        </Button>
        <Button
          variant="danger"
          icon={Trash}
          loading={isChecking || isRemoving}
          onClick={onConfirm}
          disabled={isChecking || isRemoving}
        >
          {removalActionLabel(isChecking, losesWork)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
