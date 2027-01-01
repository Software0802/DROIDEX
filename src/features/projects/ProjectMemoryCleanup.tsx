import { useRef, useState } from 'react';
import {
  MEMORY_BUDGET,
  PROJECT_MEMORY_LAYERS,
  PROJECT_MEMORY_LAYER_KEYS,
  memoryBytes,
  type ProjectContext,
  type ProjectContextChange,
  type ProjectMemoryDraft,
} from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { useBusyAction } from '../../hooks/useBusyAction';
import { TEXTAREA } from './ContextDocView';
import { readProjectContext } from './projectCommands';

type Cleanup = NonNullable<ProjectContext['memoryCleanup']>;
type Preview = NonNullable<ProjectContext['memoryCleanupPreview']>;
type Save = (change: ProjectContextChange, saved?: () => void) => Promise<void>;

const ACTIONS = { keep: 'Keep', merge: 'Merge', archive: 'Archive', delete: 'Delete' } as const;

export function ProjectMemoryCleanup({
  projectId,
  context,
  cleanup,
  busy,
  save,
}: {
  projectId: string;
  context: ProjectContext;
  cleanup: Cleanup;
  busy: boolean;
  save: Save;
}) {
  const [draft, setDraft] = useState<ProjectMemoryDraft>();
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState<string>();
  const [base, setBase] = useState<
    Pick<Cleanup, 'version' | 'libraryVersion'> & { proposalId?: string }
  >();
  const trigger = useRef<HTMLButtonElement>(null);
  const review = useBusyAction();

  const close = () => {
    setDraft(undefined);
    setPreview(undefined);
    setError(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  if (cleanup.appliedAt !== undefined)
    return (
      <section aria-label="Memory history" className="space-y-2">
        <h3 className="text-body font-medium text-primary">Memory history</h3>
        <p className="text-caption text-muted">
          Cleanup applied on {new Date(cleanup.appliedAt).toLocaleDateString()}.
        </p>
        <details className="text-caption text-secondary">
          <summary className="cursor-pointer">Show historical originals</summary>
          <ul className="space-y-2 pt-2">
            {cleanup.entries.map(({ id, layer, text, original, source }) => (
              <li key={id} className="break-words">
                <p className="text-muted">
                  {PROJECT_MEMORY_LAYERS[layer].label} · {source}
                </p>
                <p className="whitespace-pre-wrap">{original ?? text}</p>
              </li>
            ))}
          </ul>
        </details>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            void save({ kind: 'memory-cleanup-undo', baseVersion: cleanup.version }, close);
          }}
        >
          Undo cleanup
        </Button>
      </section>
    );
  const proposal = cleanup.proposal;
  if (!cleanup.entries.length && !proposal) return null;

  return (
    <section aria-label="One-time memory cleanup" className="space-y-3">
      <h3 className="text-body font-medium text-primary">One-time cleanup</h3>
      {!draft ? (
        <>
          {proposal && (
            <p role="status" className="text-caption text-muted">
              {proposal.draft
                ? 'The lead submitted a cleanup draft.'
                : 'Memory changed after the lead submitted this draft. Ask for an updated draft.'}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              ref={trigger}
              size="sm"
              disabled={busy}
              onClick={() => {
                setBase({
                  version: cleanup.version,
                  libraryVersion: cleanup.libraryVersion,
                  proposalId: proposal?.draft ? proposal.id : undefined,
                });
                setPreview(proposal?.draft ? context.memoryCleanupPreview : undefined);
                setDraft(
                  proposal?.draft ?? {
                    rules: context.instructions,
                    leadRules: context.leadInstructions ?? '',
                    decisions: context.memory.join('\n'),
                    privateEntries: cleanup.entries.map(({ id }) => id),
                    discardEntries: [],
                  },
                );
              }}
            >
              Review cleanup
            </Button>
            {proposal && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  void save({ kind: 'memory-proposal', id: proposal.id, approve: false }, close);
                }}
              >
                Dismiss draft
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="text-caption text-muted">
            Edit what stays active, one title and summary per line. Open an original to share it
            with Project members as history or explicitly delete it. Pinned notes stay available in
            Context.
          </p>
          {PROJECT_MEMORY_LAYER_KEYS.map((layer) => (
            <label key={layer} className="block space-y-1 text-caption text-secondary">
              <span>{PROJECT_MEMORY_LAYERS[layer].label}</span>
              <textarea
                aria-label={`${PROJECT_MEMORY_LAYERS[layer].label} draft`}
                rows={3}
                className={TEXTAREA}
                value={draft[layer]}
                disabled={busy || review.busy}
                onChange={(event) => {
                  setPreview(undefined);
                  setDraft({ ...draft, [layer]: event.target.value });
                }}
              />
            </label>
          ))}
          {error && (
            <p role="alert" className="break-words text-caption text-danger">
              {error}
            </p>
          )}
          {preview && (
            <div className="space-y-1 rounded-lg bg-raised p-3 text-caption text-secondary">
              <p>
                Project memory would go from {context.memoryBudget?.project ?? 'unknown'} B to{' '}
                {preview.usage.project} / {MEMORY_BUDGET.project} B.
              </p>
              <p>
                {preview.usage.total} / {MEMORY_BUDGET.total} B total after cleanup.
              </p>
              {preview.problems.map((problem) => (
                <p key={problem} className="whitespace-pre-line break-words text-danger">
                  {problem}
                </p>
              ))}
            </div>
          )}
          <details className="text-caption text-secondary">
            <summary className="cursor-pointer">Review {cleanup.entries.length} originals</summary>
            <div className="space-y-1 pt-2">
              {(
                preview?.entries ??
                cleanup.entries.map((entry) => ({
                  ...entry,
                  action: undefined,
                  replacement: undefined,
                }))
              ).map((entry) => {
                const { id, layer, text, source, original } = entry;
                const keepPrivate = draft.privateEntries.includes(id);
                const discard = draft.discardEntries.includes(id);
                const { action, replacement } = entry;
                return (
                  <details key={id} className="rounded-md bg-raised px-3 py-1">
                    <summary className="cursor-pointer break-words">
                      {action && `${ACTIONS[action]} · `}
                      {text.slice(0, 72)}
                      {text.length > 72 && '…'}
                    </summary>
                    <div className="space-y-2 py-2">
                      <p className="text-muted">
                        {PROJECT_MEMORY_LAYERS[layer].label} · {source}
                      </p>
                      <p className="whitespace-pre-wrap break-words">{original ?? text}</p>
                      {replacement && <p className="break-words">Replaced by {replacement}</p>}
                      <p className="text-muted">{memoryBytes(text)} B in the original entry</p>
                      {layer !== 'leadRules' && context.teamVersion && (
                        <label className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={!keepPrivate && !discard}
                            disabled={discard || busy || review.busy}
                            onChange={() => {
                              setPreview(undefined);
                              setDraft({
                                ...draft,
                                privateEntries: keepPrivate
                                  ? draft.privateEntries.filter((entryId) => entryId !== id)
                                  : [...draft.privateEntries, id],
                              });
                            }}
                          />
                          Share the historical entry with Project members
                        </label>
                      )}
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={discard}
                          disabled={busy || review.busy}
                          onChange={() => {
                            setPreview(undefined);
                            setDraft({
                              ...draft,
                              discardEntries: discard
                                ? draft.discardEntries.filter((entryId) => entryId !== id)
                                : [...draft.discardEntries, id],
                            });
                          }}
                        />
                        Delete from working memory and shared history
                      </label>
                    </div>
                  </details>
                );
              })}
            </div>
          </details>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" disabled={busy || review.busy} onClick={close}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={busy || review.busy}
              onClick={() => {
                void review.run(async () => {
                  setError(undefined);
                  setPreview(undefined);
                  try {
                    const result = await readProjectContext(projectId, draft);
                    if (
                      result.memoryCleanup?.version !== base?.version ||
                      result.memoryCleanup?.libraryVersion !== base?.libraryVersion ||
                      (base?.proposalId !== undefined &&
                        result.memoryCleanup?.proposal?.id !== base.proposalId)
                    )
                      throw new Error(
                        'Memory changed. Reopen the review to include the latest entries.',
                      );
                    if (!result.memoryCleanupPreview)
                      throw new Error('The cleanup preview is unavailable.');
                    setPreview(result.memoryCleanupPreview);
                  } catch (failure) {
                    setError(failure instanceof Error ? failure.message : String(failure));
                  }
                });
              }}
            >
              {review.busy ? 'Checking…' : 'Preview changes'}
            </Button>
            {preview && !preview.problems.length && base && (
              <Button
                size="sm"
                variant="primary"
                disabled={busy || review.busy}
                onClick={() => {
                  void save(
                    {
                      kind: 'memory-cleanup',
                      baseVersion: base.version,
                      libraryVersion: base.libraryVersion,
                      draft,
                      proposalId: base.proposalId,
                    },
                    close,
                  );
                }}
              >
                Apply this cleanup
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
