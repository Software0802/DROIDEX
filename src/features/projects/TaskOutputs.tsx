import type { ArtifactRecord, ProjectTaskView } from '@droidex/protocol';
import { Row, RowCaret } from '../../components/ui/Row';
import { formatRelativeTime } from '../../lib/time';
import { ARTIFACT_KIND_META } from '../library/libraryFormat';
import { PanelSection } from './PanelSection';

export function TaskOutputs({
  task,
  artifacts,
  screensOpen,
  onToggleScreens,
  onOpen,
}: {
  task: ProjectTaskView;
  artifacts: readonly ArtifactRecord[];
  screensOpen: boolean;
  onToggleScreens: () => void;
  onOpen: (artifact: ArtifactRecord) => void;
}) {
  if (artifacts.length === 0) return null;
  const designer = task.workers.find(({ id }) => id === task.design?.workerId)?.appSessionId;
  const isScreen = (artifact: ArtifactRecord) =>
    designer !== undefined && artifact.appSessionId === designer && artifact.kind === 'image';
  const screens = artifacts.filter(isScreen);
  const ImageIcon = ARTIFACT_KIND_META.image.icon;
  const row = (artifact: ArtifactRecord) => {
    const KindIcon = ARTIFACT_KIND_META[artifact.kind].icon;
    const { title } = artifact;
    return (
      <Row
        key={artifact.id}
        data-panel-trigger={`artifact:${artifact.id}`}
        icon={<KindIcon aria-hidden="true" className="size-icon-sm" />}
        label={title}
        title={title}
        meta={formatRelativeTime(artifact.updatedAt)}
        aria-label={`Open ${title}`}
        onClick={() => {
          onOpen(artifact);
        }}
      />
    );
  };

  return (
    <PanelSection title="What it made" count={artifacts.length}>
      {artifacts.filter((artifact) => !isScreen(artifact)).map(row)}
      {screens.length > 0 && (
        <>
          <Row
            icon={<ImageIcon aria-hidden="true" className="size-icon-sm" />}
            label="Design screens"
            meta={screens.length === 1 ? '1 image' : `${String(screens.length)} images`}
            aria-expanded={screensOpen}
            trailing={<RowCaret open={screensOpen} />}
            onClick={onToggleScreens}
          />
          {screensOpen && <div className="pl-4">{screens.map(row)}</div>}
        </>
      )}
    </PanelSection>
  );
}
