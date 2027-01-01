import { useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Menu } from '../ui/Menu';
import { createPullRequest } from '../../lib/github';
import { baseDescriptor, gitPush, stripRemotePrefix } from '../../lib/git';
import { openExternal } from '../../lib/onboarding';
import { toast } from '../../lib/toast';
import { useBusyAction } from '../../hooks/useBusyAction';
import { PickedMark } from '../ui/PickedMark';
import {
  clearCreatePrDraft,
  getCreatePrDraft,
  gitDraftBranch,
  gitDraftKey,
  setCreatePrDraft,
  subscribeGitDrafts,
} from './gitDrafts';
import type { GitBranchList, GitEnvironment } from '../../types/vcs';
import { useGitDraftEnvironment } from './useGitDraftEnvironment';

// Inline "open pull request" form. Pushes the branch (setting upstream when
// needed) before asking gh to create the PR.
export function CreatePrSheet({
  cwd,
  env,
  branches,
  onDone,
  onCreated,
}: {
  cwd: string;
  env: GitEnvironment | null;
  branches: GitBranchList | null;
  onDone: () => void;
  // Fired after a PR is successfully opened so the parent can re-detect it
  // immediately instead of waiting for the next poll (which would keep the
  // "Open PR" affordance visible and allow a duplicate attempt).
  onCreated?: () => void;
}) {
  const current = useGitDraftEnvironment(cwd, gitDraftBranch(env));
  if (!current) return <p role="status">Loading repository…</p>;
  if (!current.isRepo) return <p role="alert">Could not load the repository.</p>;
  return (
    <CreatePrDraftForm
      cwd={cwd}
      env={current}
      branches={branches}
      onDone={onDone}
      onCreated={onCreated}
    />
  );
}

function CreatePrDraftForm({
  cwd,
  env,
  branches,
  onDone,
  onCreated,
}: {
  cwd: string;
  env: GitEnvironment;
  branches: GitBranchList | null;
  onDone: () => void;
  onCreated?: () => void;
}) {
  // Default the PR base to the branch's recorded base (e.g. a branch cut from
  // `develop` targets develop), falling back to the repo's default branch.
  const recordedBase = baseDescriptor(env)?.shortName;
  const key = gitDraftKey(cwd, gitDraftBranch(env));
  const currentKeyRef = useRef(key);
  currentKeyRef.current = key;
  const stored = useSyncExternalStore(subscribeGitDrafts, () => getCreatePrDraft(key));
  const title = stored.title ?? env.branch ?? '';
  const body = stored.body;
  const base = stored.base ?? recordedBase ?? env.defaultBranch ?? 'main';
  const draft = stored.draft;
  const [pickingBase, setPickingBase] = useState(false);
  const baseRef = useRef<HTMLButtonElement>(null);
  // The picker list is at least as wide as its trigger, like any select.
  const [baseMinWidth, setBaseMinWidth] = useState<number>();
  // run() guards re-entry synchronously so a second Cmd+Enter fired in the
  // same tick can't push/create twice.
  const { busy, run } = useBusyAction();

  // The PR's own head branch can never be its base, so keep it out of the list.
  const baseOptions = [
    recordedBase,
    env.defaultBranch ?? 'main',
    ...(branches?.remote ?? []).map((b) => stripRemotePrefix(b.name, env.remotes)),
  ].filter(
    (value, index, all): value is string =>
      !!value && value !== env.branch && all.indexOf(value) === index,
  );
  // The base state can initialize to the head branch (single-branch repo, or
  // a branch whose recorded base is itself); gh would reject that with "no
  // commits between X and X". Fall back to the first valid option, and when
  // none exists disable submit instead of dead-ending on the error.
  let effectiveBase: string | undefined;
  if (baseOptions.includes(base)) {
    effectiveBase = base;
  } else if (baseOptions.length > 0) {
    effectiveBase = baseOptions[0];
  }

  const doCreate = () =>
    run(async () => {
      const submitKey = key;
      if (!title.trim() || !effectiveBase) return;
      try {
        // Push when there is no upstream yet, or when the local branch is ahead, so
        // gh opens the PR from the latest commits instead of a stale remote tip.
        if (!env.upstream || (env.ahead ?? 0) > 0) {
          const pushed = await gitPush(cwd, { setUpstream: !env.upstream });
          if (!pushed.ok) {
            toast.error(pushed.message?.length ? pushed.message : 'Could not push branch');
            return;
          }
        }
        const res = await createPullRequest(cwd, {
          title: title.trim(),
          body,
          base: effectiveBase,
          draft,
        });
        if (res.ok) {
          clearCreatePrDraft(submitKey, stored);
          toast.success(`Opened PR #${res.number == null ? '' : String(res.number)}`.trim());
          if (res.url) void openExternal(res.url);
          if (currentKeyRef.current === submitKey) {
            onCreated?.();
            onDone();
          }
        } else if (res.reason === 'gh_unavailable') {
          toast.error('GitHub CLI not available');
        } else {
          toast.error(res.message?.length ? res.message : 'Could not open PR');
        }
      } catch {
        toast.error('Could not open PR');
      }
    });

  const submitOnMetaEnter = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void doCreate();
    }
  };

  return (
    <div className="space-y-2 p-3">
      <Input
        variant="compact"
        autoFocus
        value={title}
        onChange={(e) => {
          setCreatePrDraft(key, { title: e.target.value });
        }}
        onKeyDown={submitOnMetaEnter}
        placeholder="Pull request title"
        aria-label="Pull request title"
      />
      <textarea
        value={body}
        onChange={(e) => {
          setCreatePrDraft(key, { body: e.target.value });
        }}
        onKeyDown={submitOnMetaEnter}
        rows={3}
        placeholder="Description (optional)"
        className="block w-full resize-none rounded-md bg-field px-2.5 py-2 text-body text-primary placeholder:text-muted"
      />
      <div>
        <button
          ref={baseRef}
          onClick={() => {
            setBaseMinWidth(baseRef.current?.offsetWidth);
            setPickingBase((v) => !v);
          }}
          className="flex h-control-md w-full items-center gap-2 rounded-md bg-field px-2.5 text-label text-secondary hover:bg-active"
        >
          <span className="text-muted">Base</span>
          <span className="flex-1 truncate text-left text-primary">
            {effectiveBase ?? 'No base branch available'}
          </span>
          <ChevronDown
            className={`size-icon-sm transition-transform ${pickingBase ? 'rotate-180' : ''}`}
          />
        </button>
        <Menu
          open={pickingBase}
          onClose={() => {
            setPickingBase(false);
          }}
          anchorRef={baseRef}
          label="Base branch"
          placement="bottom-start"
          style={{ minWidth: baseMinWidth }}
          className="max-h-40"
        >
          {baseOptions.map((option) => (
            <Menu.Item
              key={option}
              onSelect={() => {
                setCreatePrDraft(key, { base: option });
              }}
            >
              <span className="flex-1 truncate">{option}</span>
              {option === effectiveBase && <PickedMark />}
            </Menu.Item>
          ))}
        </Menu>
      </div>
      <div className="flex items-center justify-between">
        <label className="flex cursor-pointer items-center gap-2 text-label text-secondary">
          <input
            type="checkbox"
            checked={draft}
            onChange={(e) => {
              setCreatePrDraft(key, { draft: e.target.checked });
            }}
            className="accent-accent"
          />
          Draft
        </label>
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={!title.trim() || !effectiveBase || busy}
          onClick={() => void doCreate()}
        >
          Open PR
        </Button>
      </div>
    </div>
  );
}
