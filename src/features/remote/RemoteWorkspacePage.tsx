import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Folder,
  FolderOpen,
  GitBranch,
  Monitor,
  SquarePen,
} from '@droidex/icons';
import {
  makeRemoteSessionId,
  type SharedSessionSummary,
} from '../../../packages/remote/src/computer';
import type {
  RemoteProjectEntry,
  RemoteProjectBranchesResult,
} from '../../../packages/remote/src/computerA4';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { Row } from '../../components/ui/Row';
import { useStoreDispatch, useStoreSelector, type AppState } from '../../hooks/useStore';
import { desktopApi } from '../../lib/desktop';
import { RemoteNewSession, newRemoteDraft, type RemoteNewDraft } from './RemoteNewSession';
import { deleteRemoteNewDraft, loadRemoteNewDraft, saveRemoteNewDraft } from './remoteNewDraftStorage';

const drafts = new Map<string, RemoteNewDraft>();

export function RemoteWorkspacePage({
  draft,
  focused,
}: {
  draft: NonNullable<AppState['draftChat']>;
  focused: boolean;
}) {
  const remote = draft.remote;
  if (!remote) return null;
  const key = JSON.stringify([remote.hostPin, draft.cwd]);
  return (
    <RemoteWorkspaceContent
      key={key}
      draft={draft}
      remote={remote}
      draftKey={key}
      focused={focused}
    />
  );
}

function RemoteWorkspaceContent({
  draft,
  remote,
  draftKey,
  focused,
}: {
  draft: NonNullable<AppState['draftChat']>;
  remote: NonNullable<NonNullable<AppState['draftChat']>['remote']>;
  draftKey: string;
  focused: boolean;
}) {
  const dispatch = useStoreDispatch();
  const api = desktopApi();
  const [form, setForm] = useState(() => drafts.get(draftKey) ?? newRemoteDraft());
  const [draftReady, setDraftReady] = useState(false);
  const [draftFailure, setDraftFailure] = useState(false);
  const [draftSaveFailure, setDraftSaveFailure] = useState(false);
  const [picker, setPicker] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(draft.cwd);
  const [projects, setProjects] = useState<RemoteProjectEntry[] | null>(null);
  const [branches, setBranches] = useState<RemoteProjectBranchesResult | null>(null);
  const [failure, setFailure] = useState(false);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const sessionOrder = useStoreSelector((state) => state.sessionOrder);
  const remoteSessions = useStoreSelector((state) => state.remoteSessions);
  const allSessions = useStoreSelector((state) => state.sessions);
  const sessions = sessionOrder.flatMap((id) => {
    const meta = remoteSessions[id];
    const session = allSessions[id];
    return meta?.hostPin === remote.hostPin && session?.cwd === draft.cwd ? [session] : [];
  });

  useEffect(() => {
    let live = true;
    void loadRemoteNewDraft(draftKey).then((stored) => {
      if (!live) return;
      const restored = drafts.get(draftKey) ?? stored;
      if (restored) {
        drafts.set(draftKey, restored);
        setForm(restored);
      }
      setDraftReady(true);
    }, () => { if (live) setDraftFailure(true); });
    return () => { live = false; };
  }, [draftKey]);

  useEffect(() => {
    if (!api || (!picker && remote.view !== 'project')) return;
    let live = true;
    setFailure(false);
    if (picker) {
      setProjects(null);
      void api.listComputerRemoteProjects(remote.hostPin).then(
        (result) => {
          if (live) setProjects(result.projects);
        },
        () => {
          if (live) setFailure(true);
        },
      );
    } else {
      setBranches(null);
      void api.getComputerRemoteProjectBranches(remote.hostPin, draft.cwd).then(
        (result) => {
          if (live) setBranches(result);
        },
        () => {
          if (live) setFailure(true);
        },
      );
    }
    return () => {
      live = false;
    };
  }, [api, draft.cwd, picker, remote.hostPin, remote.view]);

  function navigate(cwd: string, projectName: string, view: 'project' | 'new') {
    dispatch({
      type: 'START_CHAT',
      cwd,
      executionMode: 'worktree',
      remote: { ...remote, projectName, view },
    });
  }
  function update(next: RemoteNewDraft) {
    drafts.set(draftKey, next);
    setForm(next);
    void saveRemoteNewDraft(draftKey, next).then(() => setDraftSaveFailure(false), () => setDraftSaveFailure(true));
  }
  function created(summary: SharedSessionSummary) {
    dispatch({
      type: 'REMOTE_SESSION_UPDATED',
      hostPin: remote.hostPin,
      hostName: remote.hostName,
      summary,
    });
    drafts.delete(draftKey);
    void deleteRemoteNewDraft(draftKey).catch(() => setDraftSaveFailure(true));
    if (focusedRef.current)
      dispatch({
        type: 'SET_ACTIVE_SESSION',
        id: makeRemoteSessionId(remote.hostPin, summary.appSessionId),
      });
  }
  if (!api)
    return (
      <p role="alert" className="p-4 text-body text-muted">
        Remote computer is unavailable.
      </p>
    );
  if (remote.view === 'new' && (!draftReady || draftFailure))
    return <p role="alert" className="p-4 text-body text-muted">{draftFailure ? 'The draft could not be saved on this Mac.' : 'Loading draft…'}</p>;
  if (picker) {
    const matches =
      projects?.filter((project) => project.name.toLowerCase().includes(query.toLowerCase())) ?? [];
    return (
      <div className="mx-auto flex w-full max-w-page-reading flex-col gap-4 overflow-y-auto px-4 py-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-heading">Choose a folder on Windows</h1>
            <p className="text-body text-muted">{remote.hostName} · Shared folders</p>
          </div>
          <Button size="sm" icon={ArrowLeft} variant="ghost" onClick={() => setPicker(false)}>
            Back to new chat
          </Button>
        </div>
        <Input
          aria-label="Filter folders"
          placeholder="Filter shared folders…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {failure ? (
          <p role="alert" className="text-body text-danger">
            Folder unavailable. Check access on {remote.hostName}.
          </p>
        ) : projects === null ? (
          <p role="status" className="text-body text-muted">
            Loading shared folders…
          </p>
        ) : (
          <div className="rounded-lg bg-surface p-2">
            {matches.map((project) => (
              <Row
                key={project.path}
                icon={selected === project.path ? <FolderOpen /> : <Folder />}
                label={project.name}
                value={project.rootPath}
                meta={selected === project.path ? 'Selected' : undefined}
                active={selected === project.path}
                onClick={() => setSelected(project.path)}
              />
            ))}
            {matches.length === 0 && (
              <p className="px-3 py-2 text-body text-muted">No shared folders match.</p>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setPicker(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={ArrowRight}
            disabled={!projects?.some((project) => project.path === selected)}
            onClick={() => {
              const project = projects?.find((item) => item.path === selected);
              if (project) {
                setPicker(false);
                navigate(project.path, project.name, 'new');
              }
            }}
          >
            Choose folder
          </Button>
        </div>
      </div>
    );
  }
  if (remote.view === 'project')
    return (
      <div className="mx-auto flex w-full max-w-page-reading flex-col gap-4 overflow-y-auto px-4 py-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-heading">{remote.projectName}</h1>
            <p className="flex items-center gap-2 text-body text-muted">
              <Monitor className="size-icon-md" /> {remote.hostName} · Windows · {draft.cwd}
            </p>
          </div>
          <Button
            variant="primary"
            icon={SquarePen}
            onClick={() => navigate(draft.cwd, remote.projectName, 'new')}
          >
            New chat
          </Button>
        </div>
        {failure ? (
          <p role="alert" className="text-body text-danger">
            Workspace access is required. Check access on {remote.hostName}.
          </p>
        ) : branches ? (
          <div className="rounded-lg bg-surface p-2">
            <Row
              icon={<GitBranch />}
              label="Default branch"
              value={branches.currentBranch ?? '—'}
            />
            <Row icon={<GitBranch />} label="Worktree" value={draft.cwd} />
          </div>
        ) : (
          <p role="status" className="text-body text-muted">
            Loading project…
          </p>
        )}
        <p className="text-label text-muted">Sessions</p>
        <div className="rounded-lg bg-surface p-2">
          {sessions.map((session) => (
            <Row
              key={session.appSessionId}
              label={session.title}
              onClick={() => dispatch({ type: 'SET_ACTIVE_SESSION', id: session.appSessionId })}
            />
          ))}
          {sessions.length === 0 && (
            <p className="px-3 py-2 text-body text-muted">No shared sessions.</p>
          )}
        </div>
      </div>
    );
  return (<>
    {draftSaveFailure && <p role="alert" className="p-4 text-body text-muted">The draft could not be saved on this Mac. Keep this window open and try again.</p>}
    <RemoteNewSession
      api={api}
      hostPin={remote.hostPin}
      hostName={remote.hostName}
      cwd={draft.cwd}
      projectName={remote.projectName}
      draft={form}
      onDraftChange={update}
      persistDraft={(next) => saveRemoteNewDraft(draftKey, next)}
      onChangeFolder={() => setPicker(true)}
      onCreated={created}
    />
  </>);
}
