import { useState } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { ARTIFACT_KIND_META, cleanMarkdownExcerpt } from '../library/libraryFormat';
import { useLibraryObjectUrl } from '../library/useLibrary';

/** How many outputs the strip holds; the rest are on the Outputs page. */
const LATEST_OUTPUTS = 12;

/* What the Project has made so far, newest first, above its tasks. */
export function OutputStrip({
  artifacts,
  onOpenArtifact,
  onShowAll,
}: {
  artifacts: readonly ArtifactRecord[];
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onShowAll: () => void;
}) {
  return (
    <section aria-label="Outputs" className="flex flex-col">
      <SectionHeader
        inset
        title="Outputs"
        action={
          <Button
            variant="ghost"
            size="sm"
            data-panel-trigger="outputs"
            className="-my-1.5 -mr-2.5"
            onClick={onShowAll}
          >
            Show all {artifacts.length}
          </Button>
        }
      />
      <ul className="flex gap-2 overflow-x-auto px-3 py-1" style={{ scrollbarWidth: 'none' }}>
        {artifacts.slice(0, LATEST_OUTPUTS).map((artifact) => (
          <li key={artifact.id} className="shrink-0" style={{ width: 136 }}>
            <OutputCard artifact={artifact} onOpen={onOpenArtifact} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function OutputCard({
  artifact,
  onOpen,
}: {
  artifact: ArtifactRecord;
  onOpen: (artifact: ArtifactRecord) => void;
}) {
  const objectUrl = useLibraryObjectUrl();
  const [failed, setFailed] = useState(false);
  const { icon: KindIcon } = ARTIFACT_KIND_META[artifact.kind];
  const picture = artifact.kind === 'image' && !failed ? objectUrl(artifact.id) : null;
  const lines =
    artifact.kind === 'doc'
      ? cleanMarkdownExcerpt(artifact.previewText, 3).filter((line) => line !== artifact.title)
      : [];
  return (
    <button
      type="button"
      data-panel-trigger={`artifact:${artifact.id}`}
      aria-label={`Open ${artifact.title}`}
      onClick={() => {
        onOpen(artifact);
      }}
      className="flex w-full flex-col overflow-hidden rounded-md bg-elevated text-left hover:bg-raised-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      <span className="flex aspect-video items-center justify-center overflow-hidden text-muted">
        {picture ? (
          <img
            src={picture}
            alt=""
            loading="lazy"
            onError={() => {
              setFailed(true);
            }}
            className="h-full w-full object-cover object-top"
          />
        ) : lines.length ? (
          <span className="line-clamp-3 self-start break-words px-2.5 pt-2 text-caption">
            {lines.join(' ')}
          </span>
        ) : (
          <KindIcon aria-hidden="true" className="size-icon-md" />
        )}
      </span>
      <span className="flex items-baseline gap-2 px-2.5 py-1.5">
        <span className="min-w-0 flex-1 truncate text-label text-primary">{artifact.title}</span>
        <span className="shrink-0 text-caption tabular-nums text-muted">
          {formatRelativeTime(artifact.updatedAt)}
        </span>
      </span>
    </button>
  );
}
