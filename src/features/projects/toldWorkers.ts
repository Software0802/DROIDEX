import type { ProjectView, ProjectWorkerView, TranscriptEvent } from '@droidex/protocol';

// How the sidecar keeps what the user told every worker in the lead's chat
// (tellWorkers.ts); the two must stay in step.
const TOLD = /^Told every worker: ([^\n]+)\n([\s\S]+)$/;

/** Who got it and the user's words, when an event is the lead's chat keeping one. */
export function toldRow({ kind, text }: TranscriptEvent): { reach: string; words: string } | null {
  const match = kind === 'status' && text ? TOLD.exec(text) : null;
  return match ? { reach: match[1], words: match[2] } : null;
}

/** The workers a message to everyone at work would go to (leadTools.ts `canMessage`). */
export function atWork(project: ProjectView): ProjectWorkerView[] {
  return project.tasks
    .flatMap((task) => task.workers)
    .filter(
      (worker) =>
        worker.appSessionId !== undefined &&
        (worker.state === 'working' || worker.state === 'waiting on you'),
    );
}
