interface Origin {
  projectId: string;
  taskId: string;
  canvasId: string;
  sessionId: string;
}
interface Destination {
  projectId: string;
  taskId?: string;
  triggerId?: string;
}

export class TaskCanvasReturn {
  private origin: Origin | null = null;
  private destination: Destination | null = null;

  open(origin: Origin): void {
    this.origin = origin;
    this.destination = null;
  }

  has(sessionId: string, canvasId: string): boolean {
    return this.origin?.sessionId === sessionId && this.origin.canvasId === canvasId;
  }

  projectId(sessionId: string, canvasId: string): string | null {
    return this.has(sessionId, canvasId) ? (this.origin?.projectId ?? null) : null;
  }

  leave(sessionId: string | null, canvasId: string | null): void {
    if (!sessionId || !canvasId || !this.has(sessionId, canvasId)) this.origin = null;
  }

  take(sessionId: string, canvasId: string, tasks: readonly string[]): Destination | null {
    const origin = this.origin;
    if (!origin || !this.has(sessionId, canvasId)) return null;
    this.origin = null;
    const { projectId, taskId } = origin;
    this.destination = tasks.includes(taskId)
      ? { projectId, taskId, triggerId: `basis:canvas:${canvasId}` }
      : { projectId };
    return this.destination;
  }

  arrive(projectId: string): Destination | null {
    const destination = this.destination;
    this.destination = null;
    return destination?.projectId === projectId ? destination : null;
  }

  pending(projectId: string): Destination | null {
    return this.destination?.projectId === projectId ? this.destination : null;
  }
}

export const taskCanvasReturn = new TaskCanvasReturn();
