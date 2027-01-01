// A task that draws screens for the user to approve before anyone builds them.
// The worker draws on a canvas, as a Design chat does. Only the user's Approve
// writes the approval, any later change to the frames removes it, and every task
// that builds on the screens waits until there is one.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SourceFiles } from '@droidex/protocol';
import type { LibraryService } from '../library/LibraryService.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectRecord, ProjectTask, TaskDesign } from './types.js';

interface DesignFrame {
  designId: string;
  name: string;
  width: number;
  height: number;
  revisionId: string;
  /** Its revision built and can be pictured. */
  ready: boolean;
}

/** What a Project reads of a canvas. */
export interface DesignStudio {
  canvasOf(appSessionId: string): Promise<string | null>;
  /** The frames on show; null when the canvas was deleted. */
  frames(canvasId: string): Promise<DesignFrame[] | null>;
  source(canvasId: string, designId: string, revisionId: string): Promise<SourceFiles>;
  /** A PNG of exactly that revision, from a window that is showing the canvas. */
  picture(canvasId: string, designId: string, revisionId: string): Promise<Buffer>;
  /** Calls after each change to any canvas. */
  watch(listener: (canvasId: string) => void): void;
}

/** The design tasks these depend on, directly or through other tasks. */
export function designsUnder(
  tasks: readonly ProjectTask[],
  dependsOn: readonly string[] = [],
): (ProjectTask & { design: TaskDesign })[] {
  const seen = new Set<string>();
  const found: (ProjectTask & { design: TaskDesign })[] = [];
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const task = tasks.find((entry) => entry.id === id);
    if (!task) return;
    if (task.design) found.push({ ...task, design: task.design });
    task.dependsOn?.forEach(visit);
  };
  dependsOn.forEach(visit);
  return found;
}

/**
 * Refuses a plan change by which a task stops waiting for screens the user has
 * not approved, so that only an approval opens the way to building.
 */
export function keepDesignWaits(
  tasks: readonly ProjectTask[],
  changes: readonly { id: string; depends_on?: string[] }[],
) {
  for (const { id, depends_on: needs } of changes) {
    const task = tasks.find((entry) => entry.id === id);
    if (!task || !needs) continue;
    const kept = new Set(designsUnder(tasks, needs).map((design) => design.id));
    const dropped = designsUnder(tasks, task.dependsOn).find(
      (design) => !design.design.approval && !kept.has(design.id),
    );
    if (dropped)
      throw new Error(
        `Nothing was changed. ${id} builds on ${dropped.id}, whose screens the user has not approved, so it keeps that dependency.`,
      );
  }
}

const names = (task: ProjectTask) => (task.title ? `${task.id} "${task.title}"` : task.id);

/** Whether the Project's folder is DROIDEX's own repository, whose screens use its kit. */
const isDroidex = (cwd: string) =>
  existsSync(join(cwd, 'sidecar/src/canvas/presets/droidexKit.ts'));

/** What a worker drawing screens is told besides its task and the Design brief. */
export function drawingBrief(cwd: string): string {
  return [
    'Draw the screens on your canvas for the user to approve. Nothing is built until they do, and you write no product code.',
    'One frame per screen and state the task needs, named for what it shows. Where light and dark both matter, draw each as its own frame: wrap the dark one in <div data-mode="dark"> and the light one in <div data-mode="light">.',
    'Before you report, look at every frame with canvas_view, fix what looks wrong, and look again. If it cannot capture yet, say so in your report.',
    'When the frames are ready, report needs input, never done, and say in one or two sentences what to look at. The user opens the design from the task, changes it with you and approves it there. Only they can.',
    isDroidex(cwd) &&
      'These are DROIDEX\u2019s own screens: use the built-in design system on every frame (designSystem {"id":"droidex","version":1,"mode":"light"}), and copy the real components from src/components/ui into the frame rather than inventing new ones.',
  ]
    .filter(Boolean)
    .join('\n');
}

/** What a worker building on approved screens is told as it starts. */
export function buildingNote(record: Pick<ProjectRecord, 'tasks'>, taskId: string) {
  const task = record.tasks.find((entry) => entry.id === taskId);
  const approved = designsUnder(record.tasks, task?.dependsOn).filter(
    ({ design }) => design.approval,
  );
  if (!approved.length) return undefined;
  return [
    'The user approved these screens. Build them as they are; ask before you depart from them.',
    ...approved.flatMap((design) => [
      `${names(design)}:`,
      ...(design.design.approval?.files ?? []).map((file) => `- ${file.title}: ${file.path}`),
    ]),
    'When it is built, compare screen by screen: run the app in isolation, capture each approved screen at the same size and in the same light or dark mode, put the capture beside the approved picture in one image per screen, save each with library_add as an image, and list every difference in your report. Fix what should not differ first.',
  ].join('\n');
}

type Projects = Pick<ProjectService, 'find' | 'list' | 'changeStops'>;
type Library = Pick<LibraryService, 'saveArtifact' | 'resolveObjectFile'>;
type SaveInput = Parameters<Library['saveArtifact']>[0];
type Author = Pick<
  SaveInput,
  'authorKind' | 'appSessionId' | 'projectId' | 'projectTitle' | 'threadTitle'
>;

export class ProjectDesigns {
  private readonly approving = new Set<string>();

  constructor(
    private readonly projects: Projects,
    private readonly studio: DesignStudio | undefined,
    private readonly library: Library | undefined,
  ) {
    studio?.watch((canvasId) => {
      for (const { id } of projects.list()) {
        for (const task of projects.find(id)?.tasks ?? []) {
          const design = task.design;
          if (!design) continue;
          const drawer = task.workers.find((w) => w.id === design.workerId);
          let work: Promise<void> | undefined;
          // A chat's canvas is made as its first turn starts, so it is read from
          // the first change it makes.
          if (!design.canvasId && drawer?.appSessionId)
            work = this.bind(id, task.id, drawer.appSessionId);
          else if (design.canvasId === canvasId && design.approval) work = this.revalidate(id);
          void work?.catch((error: unknown) => {
            console.error(`Could not recheck the design of ${task.id} in Project ${id}:`, error);
          });
        }
      }
    });
  }

  private async update(
    projectId: string,
    taskId: string,
    change: (design: TaskDesign | undefined, task: ProjectTask) => TaskDesign | undefined,
    tell?: string,
  ): Promise<boolean> {
    return this.projects.changeStops(projectId, (record) => {
      const task = record.tasks.find((entry) => entry.id === taskId);
      if (!task) return undefined;
      const design = change(task.design, task);
      if (design === task.design) return undefined;
      const tasks = record.tasks.map((entry) => (entry === task ? { ...task, design } : entry));
      return { record: { ...record, tasks }, ...(tell && { tell }) };
    });
  }

  /** Marks the task as drawn by this worker; the returned call takes the mark back. */
  async mark(projectId: string, taskId: string, workerId: string): Promise<() => Promise<void>> {
    const before = this.projects.find(projectId)?.tasks.find(({ id }) => id === taskId)?.design;
    // A deleted canvas cannot be reopened, so the new worker starts a fresh one.
    const gone = before?.canvasId && (await this.studio?.frames(before.canvasId)) === null;
    await this.update(projectId, taskId, (design) =>
      design?.workerId === workerId
        ? design
        : { workerId, ...(design?.canvasId && !gone && { canvasId: design.canvasId }) },
    );
    return async () => {
      await this.update(projectId, taskId, () => before);
    };
  }

  /** Records which canvas the drawing chat got, so a later run reopens it. */
  async bind(projectId: string, taskId: string, appSessionId: string): Promise<void> {
    const canvasId = await this.studio?.canvasOf(appSessionId);
    if (!canvasId) return;
    await this.update(projectId, taskId, (design) =>
      !design || design.canvasId === canvasId ? design : { ...design, canvasId },
    );
  }

  /** Removes approvals the frames have moved on from. */
  async revalidate(projectId: string): Promise<void> {
    for (const task of this.projects.find(projectId)?.tasks ?? []) {
      const { canvasId, approval } = task.design ?? {};
      if (!this.studio || !canvasId || !approval) continue;
      if (sameRevisions(approval.revisions, (await this.studio.frames(canvasId)) ?? [])) continue;
      await this.update(
        projectId,
        task.id,
        (design) =>
          design?.approval === approval
            ? { workerId: design.workerId, canvasId: design.canvasId }
            : design,
        `The design of ${names(task)} changed after the user approved it, so the approval no longer holds. Tasks that build on it do not start until the user approves it again.`,
      );
    }
  }

  /** The user's yes. Nothing else writes an approval. */
  async approve(projectId: string, taskId: string): Promise<void> {
    const key = `${projectId}/${taskId}`;
    if (this.approving.has(key)) throw new Error('This design is already being approved.');
    this.approving.add(key);
    try {
      await this.approveFrames(projectId, taskId);
    } finally {
      this.approving.delete(key);
    }
  }

  private async approveFrames(projectId: string, taskId: string): Promise<void> {
    const record = this.projects.find(projectId);
    if (!record || record.archivedAt !== undefined)
      throw new Error('This Project is no longer active.');
    const task = record.tasks.find((entry) => entry.id === taskId);
    if (task?.cancelled) throw new Error('This design task was cancelled.');
    const drawer = task?.design && task.workers.find((w) => w.id === task.design?.workerId);
    if (!task?.design || !drawer) throw new Error('This task has no design to approve.');
    const { studio, library } = this;
    if (!studio || !library) throw new Error('Canvas or the Library is unavailable.');
    const canvasId =
      task.design.canvasId ?? (drawer.appSessionId && (await studio.canvasOf(drawer.appSessionId)));
    const frames = (canvasId ? await studio.frames(canvasId) : null) ?? [];
    if (!canvasId || !frames.length) throw new Error('Nothing is drawn yet.');
    const unready = frames.find((frame) => !frame.ready);
    if (unready)
      throw new Error(`${unready.name} is still building or failed to build. Open the design.`);

    const files = await saveScreens(studio, library, canvasId, frames, {
      heading: task.title ?? 'Design',
      author: {
        authorKind: 'agent',
        appSessionId: drawer.appSessionId,
        projectId,
        projectTitle: record.name,
        threadTitle: task.title,
      },
    });

    const revisions = Object.fromEntries(frames.map((f) => [f.designId, f.revisionId]));
    if (!sameRevisions(revisions, (await studio.frames(canvasId)) ?? []))
      throw new Error('The design changed while it was being saved. Look again, then approve.');
    const saved = await this.update(
      projectId,
      taskId,
      (design, current) => {
        if (current.cancelled) throw new Error('This design task was cancelled.');
        if (design?.workerId !== drawer.id || (design.canvasId && design.canvasId !== canvasId))
          throw new Error('The design task changed. Look again, then approve.');
        return {
          workerId: design.workerId,
          canvasId,
          approval: { at: Date.now(), revisions, files },
        };
      },
      `The user approved the screens of ${names(task)}. The approved pictures and source are in the Library, and each worker building on them gets the paths. Tasks that depend on ${taskId} start now. If ${drawer.id} is still open, end it with interrupt_agent, then resolve ${taskId}.`,
    );
    if (!saved) throw new Error('This design task is no longer available.');
  }
}

/** Keeps a picture of each frame and one document of their sizes and source. */
async function saveScreens(
  studio: DesignStudio,
  library: Library,
  canvasId: string,
  frames: readonly DesignFrame[],
  { heading, author }: { heading: string; author: Author },
) {
  const saved = (input: Pick<SaveInput, 'title' | 'kind' | 'content' | 'mimeType' | 'ext'>) => {
    const artifact = library.saveArtifact({ ...input, ...author });
    const file = library.resolveObjectFile(artifact.id);
    if (!file) throw new Error(`The Library did not keep ${artifact.title}.`);
    return { title: artifact.title, path: file.path };
  };
  const files: { title: string; path: string }[] = [];
  const screens: string[] = [];
  for (const frame of frames) {
    const source = await studio.source(canvasId, frame.designId, frame.revisionId);
    const png = await studio.picture(canvasId, frame.designId, frame.revisionId);
    files.push(
      saved({
        title: frame.name,
        kind: 'image',
        content: png,
        mimeType: 'image/png',
        ext: '.png',
      }),
    );
    screens.push(
      `## ${frame.name}\n\n${String(frame.width)} × ${String(frame.height)}\n\n${Object.entries(
        source,
      )
        .map(([path, text]) => `### ${path}\n\n~~~~tsx\n${text}\n~~~~`)
        .join('\n\n')}`,
    );
  }
  files.unshift(
    saved({
      title: `${heading} — approved design`,
      kind: 'doc',
      content: `# ${heading}\n\nThe screens the user approved: their sizes and their source.\n\n${screens.join('\n\n')}\n`,
      ext: '.md',
    }),
  );
  return files;
}

function sameRevisions(approved: Record<string, string>, frames: readonly DesignFrame[]) {
  return (
    frames.length === Object.keys(approved).length &&
    frames.every((frame) => approved[frame.designId] === frame.revisionId)
  );
}

/** The canvas a design worker's chat opens on; nothing for any other worker. */
export function drawingCanvas(
  record: Pick<ProjectRecord, 'id' | 'tasks'>,
  { taskId, workerId }: { taskId: string; workerId: string },
) {
  const task = record.tasks.find((entry) => entry.id === taskId);
  if (task?.design?.workerId !== workerId) return undefined;
  return {
    canvas: {
      canvasId: task.design.canvasId ?? null,
      mutationId: `design-${workerId}-${record.id}`,
      name: (task.title ?? task.id).slice(0, 80),
    },
  };
}
