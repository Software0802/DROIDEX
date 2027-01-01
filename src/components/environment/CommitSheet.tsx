import { useRef, useSyncExternalStore } from 'react';
import { Button } from '../ui/Button';
import { gitCommit } from '../../lib/git';
import { toast } from '../../lib/toast';
import { useBusyAction } from '../../hooks/useBusyAction';
import {
  clearCommitDraft,
  getCommitDraft,
  gitDraftBranch,
  gitDraftKey,
  setCommitDraft,
  subscribeGitDrafts,
} from './gitDrafts';
import { useGitDraftEnvironment } from './useGitDraftEnvironment';

// Inline commit form shown beneath the git actions row.
export function CommitSheet({
  cwd,
  branch,
  onDone,
}: {
  cwd: string;
  branch: string | null;
  onDone: () => void;
}) {
  const env = useGitDraftEnvironment(cwd, branch);
  if (!env) return <p role="status">Loading repository…</p>;
  if (!env.isRepo) return <p role="alert">Could not load the repository.</p>;
  return <CommitDraftForm cwd={cwd} branch={gitDraftBranch(env)} onDone={onDone} />;
}

function CommitDraftForm({
  cwd,
  branch,
  onDone,
}: {
  cwd: string;
  branch: string | null;
  onDone: () => void;
}) {
  const key = gitDraftKey(cwd, branch);
  const currentKeyRef = useRef(key);
  currentKeyRef.current = key;
  const draft = useSyncExternalStore(subscribeGitDrafts, () => getCommitDraft(key));
  const { message, stageAll } = draft;
  // run() guards against a second Cmd/Ctrl+Enter (the button is disabled,
  // but the keyboard shortcut isn't) firing a duplicate in-flight commit.
  const { busy, run } = useBusyAction();

  const doCommit = () =>
    run(async () => {
      const submitKey = key;
      const submittedMessage = message;
      const text = submittedMessage.trim();
      if (!text) return;
      try {
        const res = await gitCommit(cwd, { message: text, all: stageAll });
        if (res.ok) {
          toast.success(`Committed ${res.head ?? ''}`.trim());
          // Keep any edits typed while the commit was in flight.
          clearCommitDraft(submitKey, submittedMessage);
          if (currentKeyRef.current === submitKey) onDone();
        } else if (res.reason === 'nothing_to_commit') {
          toast.info('Nothing to commit');
        } else {
          toast.error(res.message?.length ? res.message : 'Commit failed');
        }
      } catch {
        // A rejected IPC call (transport failure, no bridge) would otherwise leave
        // the user with only a cleared spinner and no feedback.
        toast.error('Commit failed');
      }
    });

  return (
    <div className="space-y-2 p-3">
      <textarea
        autoFocus
        value={message}
        onChange={(e) => {
          setCommitDraft(key, { message: e.target.value });
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
            void doCommit();
          }
        }}
        rows={3}
        placeholder="Commit message"
        className="block w-full resize-none rounded-md bg-field px-2.5 py-2 text-body text-primary placeholder:text-muted"
      />
      <div className="flex items-center justify-between">
        <label className="flex cursor-pointer items-center gap-2 text-label text-secondary">
          <input
            type="checkbox"
            checked={stageAll}
            onChange={(e) => {
              setCommitDraft(key, { stageAll: e.target.checked });
            }}
            className="accent-accent"
          />
          Stage all changes
        </label>
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={!message.trim() || busy}
          onClick={() => void doCommit()}
        >
          Commit
        </Button>
      </div>
    </div>
  );
}
