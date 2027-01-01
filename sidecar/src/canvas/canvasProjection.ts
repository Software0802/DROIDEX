// The wire values a canvas's manifest projects: its frames, with the build state
// `CanvasBuilds` owns, the snapshot and summary a pane reads, and the change a
// commit publishes.

import type { CanvasManifest, PersistedDesign } from './canvasManifest.js';
import type {
  CanvasBuildState,
  CanvasChange,
  CanvasFrame,
  CanvasSnapshot,
  CanvasSummary,
  ChangedFrame,
} from '@droidex/protocol';

/** Where a frame's build state comes from: `CanvasBuilds` is its one owner. */
export interface BuildStates {
  stateOf(canvasId: string, designId: string): CanvasBuildState;
}

export function toFrame(
  canvasId: string,
  design: PersistedDesign,
  builds: BuildStates,
): CanvasFrame & { build: CanvasBuildState } {
  return { ...changedFrame(design), build: builds.stateOf(canvasId, design.designId) };
}

function buildSummary(build: CanvasBuildState): CanvasFrame['build'] {
  if (build.status !== 'ready') return build;
  const { status, revisionId, artifactId, diagnostics, generation } = build;
  return { status, revisionId, artifactId, diagnostics, generation };
}

/** A frame without its build, as a change reports it. */
function changedFrame(design: PersistedDesign): ChangedFrame {
  return {
    designId: design.designId,
    name: design.name,
    rect: { ...design.rect },
    layoutVersion: design.layoutVersion,
    manifestVersion: design.manifestVersion,
    revisionId: design.revisionId,
    designSystem: { ...design.designSystem },
    variantOf: design.variantOf ?? null,
    seededRevisionId: design.seededRevisionId ?? null,
    hidden: design.hidden === true,
  };
}

export function canvasSnapshot(manifest: CanvasManifest, builds: BuildStates) {
  return {
    canvasId: manifest.canvasId,
    sequence: manifest.sequence,
    frames: manifest.designs.map((design) => toFrame(manifest.canvasId, design, builds)),
    annotationsVersion: manifest.annotationsVersion,
    annotations: [...manifest.annotations],
  };
}

export function canvasSnapshotForPane(snapshot: CanvasSnapshot): CanvasSnapshot {
  return {
    ...snapshot,
    frames: snapshot.frames.map(({ build, ...frame }) => ({
      ...frame,
      build: 'elements' in build ? buildSummary(build) : build,
    })),
  };
}

export function canvasSummary(manifest: CanvasManifest): CanvasSummary {
  return {
    canvasId: manifest.canvasId,
    name: manifest.name,
    updatedAt: manifest.updatedAt,
    designCount: manifest.designs.length,
    attachedAppSessionIds: [...manifest.attachedAppSessionIds],
    designSystemAdherence: manifest.designSystemAdherence,
  };
}

/** A change to `designs` and their builds: a create, a write, a restore, or a build that moved. */
export function canvasChange(
  manifest: CanvasManifest,
  designs: readonly PersistedDesign[],
  builds: BuildStates,
): CanvasChange {
  return {
    ...frameChange(manifest, designs),
    builds: designs.map(({ designId }) => ({
      designId,
      build: buildSummary(builds.stateOf(manifest.canvasId, designId)),
    })),
  };
}

/**
 * A change to `designs` that leaves their builds alone, such as a move, a
 * rename or a hide, so the builds, which can be large, are not sent again.
 */
export function frameChange(
  manifest: CanvasManifest,
  designs: readonly PersistedDesign[],
): CanvasChange {
  return {
    canvasId: manifest.canvasId,
    sequence: manifest.sequence,
    frames: designs.map(changedFrame),
    builds: [],
    removedDesignIds: [],
  };
}
