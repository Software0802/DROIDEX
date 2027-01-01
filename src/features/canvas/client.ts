// Correlated Canvas requests and feature-local board projections.
// Canonical state stays in the sidecar.

import type {
  ClientCommand,
  ServerEvent,
  AnnotateCanvasInput,
  ArrangeFramesInput,
  CanvasAttachment,
  CanvasChange,
  CanvasCommand,
  CanvasErrorCode,
  CanvasFrame,
  FrameRect,
  CanvasSnapshot,
  CanvasSummary,
  CreateCanvasResult,
  CreateFramesInput,
  CreateFramesResult,
  DesignSystemAdherence,
  PreviewArtifact,
  RemoveFramesInput,
  RenameFrameInput,
  UndoRemovalInput,
} from '@droidex/protocol';

import { applyCanvasChange } from './applyCanvasChange';
import { reply, requestId, wrongReply, type ReplyEvent } from './canvasReply';
import { DesignSystemRequests } from './designSystemRequests';
import { LayerRequests } from './layerRequests';
import { LibraryRequests } from './libraryRequests';
import { RemovalRequests } from './removalRequests';
import { RevisionRequests } from './revisionRequests';
import { SourceRequests } from './sourceRequests';

const MAX_PENDING_REQUESTS = 32;
const REQUEST_TIMEOUT_MS = 30_000;
/** How many changes one board holds while a snapshot is in flight. */
const MAX_QUEUED_CHANGES = 256;
/** How many snapshots one resync may take before the board is hopeless. */
const MAX_SNAPSHOT_ATTEMPTS = 4;

/** The transport the client talks through, so a test can supply its own. */
export interface CanvasTransport {
  sendIfConnected(command: ClientCommand): boolean;
  subscribe(listener: (event: ServerEvent) => void): () => void;
  /** Fired after a reconnected socket is admitted, never for the first one. */
  onReconnected(listener: () => void): () => void;
}

/** The short recovery line a Canvas failure carries; never a stack trace. */
export function canvasMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Canvas could not finish that request.';
}

/** A failure the sidecar reported, with the stable code from spec §8. */
export class CanvasRequestError extends Error {
  constructor(
    readonly code: CanvasErrorCode,
    message: string,
    readonly currentRect?: FrameRect,
    readonly latestVersion?: number,
  ) {
    super(message);
    this.name = 'CanvasRequestError';
  }
}

interface Waiter {
  settle: (event: ReplyEvent) => void;
  fail: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

type SnapshotListener = (snapshot: CanvasSnapshot, details?: true) => void;

interface CanvasBoard {
  /** null until the first snapshot lands. */
  snapshot: CanvasSnapshot | null;
  /** The one snapshot request in flight. */
  loading: AbortController | null;
  // Changes arriving behind a snapshot wait for it. A gap in the bounded
  // queue requests another snapshot instead of silently losing changes.
  queued: CanvasChange[];
  // Dropping or reconnecting the board invalidates every request in flight.
  generation: number;
  listeners: Map<SnapshotListener, ((error: unknown) => void) | undefined>;
  details: Map<string, Promise<CanvasFrame | null>>;
}

export class CanvasClient {
  private readonly pending = new Map<string, Waiter>();
  private readonly boards = new Map<string, CanvasBoard>();
  private readonly summaryListeners = new Set<(summaries: CanvasSummary[]) => void>();
  private readonly designSystemListeners = new Set<(id: string) => void>();
  private listening = false;

  constructor(private readonly transport: CanvasTransport) {}

  readonly designSystems = new DesignSystemRequests((command) => this.request(command));
  readonly layers = new LayerRequests((command) => this.request(command));
  readonly library = new LibraryRequests((command) => this.request(command));
  readonly removal = new RemovalRequests((command) => this.request(command));
  readonly revisions = new RevisionRequests((command) => this.request(command));
  readonly source = new SourceRequests((command) => this.request(command));

  listCanvases(): Promise<CanvasSummary[]> {
    return this.request({ type: 'canvas.list', requestId: requestId() }).then(
      (event) => reply(event, 'summaries').summaries,
    );
  }

  /** This chat's canvas or null (spec §6), and one an earlier DROIDEX made that cannot open. */
  attachment(appSessionId: string): Promise<CanvasAttachment> {
    return this.request({ type: 'canvas.attachment', requestId: requestId(), appSessionId }).then(
      (event) => reply(event, 'attachment'),
    );
  }

  /** The Create receipt and this chat's attachment at the time it settled. */
  async createCanvas(
    appSessionId: string,
    mutationId: string,
    name: string | null = null,
  ): Promise<CreateCanvasResult> {
    const event = await this.request({
      type: 'canvas.createCanvas',
      requestId: requestId(),
      appSessionId,
      mutationId,
      ...(name === null ? {} : { name }),
    });
    return reply(event, 'canvasCreated');
  }

  async attachCanvas(appSessionId: string, canvasId: string): Promise<void> {
    const event = await this.request({
      type: 'canvas.attach',
      requestId: requestId(),
      appSessionId,
      canvasId,
    });
    reply(event, 'attachment');
  }

  /** The chat must be attached to the canvas; the sidecar rebuilds its frames under the new rule. */
  async setDesignSystemAdherence(
    appSessionId: string,
    canvasId: string,
    designSystemAdherence: DesignSystemAdherence,
  ): Promise<void> {
    const event = await this.request({
      type: 'canvas.setDesignSystemAdherence',
      requestId: requestId(),
      appSessionId,
      canvasId,
      designSystemAdherence,
    });
    reply(event, 'ok');
  }

  async createFrames(
    appSessionId: string,
    canvasId: string,
    input: CreateFramesInput,
  ): Promise<CreateFramesResult> {
    const event = await this.request({
      type: 'canvas.create',
      requestId: requestId(),
      appSessionId,
      canvasId,
      input,
    });
    return reply(event, 'created').created;
  }

  async arrangeFrames(
    appSessionId: string,
    canvasId: string,
    input: ArrangeFramesInput,
  ): Promise<CanvasChange> {
    const event = await this.request({
      type: 'canvas.arrange',
      requestId: requestId(),
      appSessionId,
      canvasId,
      input,
    });
    return reply(event, 'arranged').change;
  }

  async removeFrames(
    appSessionId: string,
    canvasId: string,
    input: RemoveFramesInput,
  ): Promise<string> {
    const event = await this.request({
      type: 'canvas.remove',
      requestId: requestId(),
      appSessionId,
      canvasId,
      input,
    });
    return reply(event, 'removed').undoId;
  }

  async undoRemoval(
    appSessionId: string,
    canvasId: string,
    input: UndoRemovalInput,
  ): Promise<CanvasChange> {
    const event = await this.request({
      type: 'canvas.undoRemoval',
      requestId: requestId(),
      appSessionId,
      canvasId,
      input,
    });
    return reply(event, 'undone').change;
  }

  async renameFrame(
    appSessionId: string,
    canvasId: string,
    input: RenameFrameInput,
  ): Promise<CanvasChange> {
    const event = await this.request({
      type: 'canvas.renameFrame',
      requestId: requestId(),
      appSessionId,
      canvasId,
      input,
    });
    return reply(event, 'renamed').change;
  }

  async annotate(
    appSessionId: string,
    canvasId: string,
    input: AnnotateCanvasInput,
  ): Promise<CanvasChange> {
    const event = await this.request({
      type: 'canvas.annotate',
      requestId: requestId(),
      appSessionId,
      canvasId,
      input,
    });
    return reply(event, 'annotated').change;
  }

  // Ready frames read their revision; failed frames read lastWorkingRevisionId.
  async readArtifact(
    canvasId: string,
    designId: string,
    revisionId: string,
  ): Promise<PreviewArtifact | null> {
    const event = await this.request({
      type: 'canvas.readArtifact',
      requestId: requestId(),
      canvasId,
      designId,
      revisionId,
    });
    return reply(event, 'artifact').artifact;
  }

  /** Replaces the picture the canvas's Design home card shows with a base64 PNG. */
  async saveCover(canvasId: string, png: string): Promise<void> {
    const event = await this.request({
      type: 'canvas.saveCover',
      requestId: requestId(),
      canvasId,
      png,
    });
    reply(event, 'ok');
  }

  /** The canvas's cover as a base64 PNG, or null before one was saved. */
  async readCover(canvasId: string): Promise<string | null> {
    const event = await this.request({
      type: 'canvas.readCover',
      requestId: requestId(),
      canvasId,
    });
    return reply(event, 'cover').png;
  }

  /** Watches summary broadcasts and re-reads the list after reconnecting. */
  subscribeSummaries(listener: (summaries: CanvasSummary[]) => void): () => void {
    this.listen();
    this.summaryListeners.add(listener);
    return () => {
      this.summaryListeners.delete(listener);
    };
  }

  /** Hears the ID of every kit saved, deleted or restored, by the user or an agent. */
  subscribeDesignSystems(listener: (id: string) => void): () => void {
    this.listen();
    this.designSystemListeners.add(listener);
    return () => {
      this.designSystemListeners.delete(listener);
    };
  }

  /** This client's projection of a canvas, once its snapshot has landed. */
  snapshotOf(canvasId: string): CanvasSnapshot | null {
    return this.boards.get(canvasId)?.snapshot ?? null;
  }

  // Delivers the first snapshot and subsequent changes. The last listener
  // leaving removes the sidecar watch.
  subscribeCanvas(
    canvasId: string,
    listener: SnapshotListener,
    onError?: (error: unknown) => void,
  ): () => void {
    let board = this.boards.get(canvasId);
    if (!board) {
      board = {
        snapshot: null,
        loading: null,
        queued: [],
        generation: 0,
        listeners: new Map(),
        details: new Map(),
      };
      this.boards.set(canvasId, board);
    }
    const watching = board;
    watching.listeners.set(listener, onError);
    this.load(watching, canvasId);
    return () => {
      if (!watching.listeners.delete(listener) || watching.listeners.size > 0) return;
      if (this.boards.get(canvasId) === watching) this.boards.delete(canvasId);
      // Late answers cannot reach a board installed by a later subscribe.
      watching.generation += 1;
      watching.loading?.abort();
      watching.loading = null;
      watching.queued = [];
      // A dropped unsubscribe only costs changes this client now ignores.
      void this.request({ type: 'canvas.unsubscribe', requestId: requestId(), canvasId }).catch(
        () => undefined,
      );
    };
  }

  /** Adds source inspection data only for a frame the user or the board is inspecting. */
  loadBuildDetails(
    canvasId: string,
    designId: string,
    revisionId: string,
  ): Promise<CanvasFrame | null> {
    const board = this.boards.get(canvasId);
    const frame = board?.snapshot?.frames.find((each) => each.designId === designId);
    const build = frame?.build;
    if (!board || !frame || build?.status !== 'ready' || build.revisionId !== revisionId)
      return Promise.resolve(null);
    if ('elements' in build) return Promise.resolve(frame);
    const { generation, artifactId } = build;
    const key = `${designId}:${revisionId}:${String(generation)}`;
    const requested = board.details.get(key);
    if (requested) return requested;
    const boardGeneration = board.generation;
    const task = this.request({
      type: 'canvas.readBuildDetails',
      requestId: requestId(),
      canvasId,
      designId,
      revisionId,
      generation,
    })
      .then((event) => {
        const snapshot = board.snapshot;
        if (!snapshot || board.generation !== boardGeneration) return null;
        const current = snapshot.frames.find((each) => each.designId === designId);
        const latest = current?.build;
        if (
          !current ||
          latest?.status !== 'ready' ||
          latest.revisionId !== revisionId ||
          latest.generation !== generation ||
          latest.artifactId !== artifactId
        )
          return null;
        const detailed = {
          ...current,
          build: { ...latest, ...reply(event, 'buildDetails').details },
        };
        this.project(
          board,
          {
            ...snapshot,
            frames: snapshot.frames.map((each) => (each === current ? detailed : each)),
          },
          true,
        );
        return detailed;
      })
      .finally(() => {
        if (board.details.get(key) === task) board.details.delete(key);
      });
    board.details.set(key, task);
    return task;
  }

  /** Seeds or resyncs one canvas, with a single snapshot request in flight. */
  private load(board: CanvasBoard, canvasId: string): void {
    if (board.loading) return;
    const generation = board.generation;
    const loading = new AbortController();
    board.loading = loading;
    void this.reload(board, canvasId, loading.signal)
      .catch((error: unknown) => {
        if (board.generation !== generation) return;
        const listeners = [...board.listeners.values()].filter(
          (listener) => listener !== undefined,
        );
        if (listeners.length === 0) console.error('Canvas could not reload a board:', error);
        for (const listener of listeners) listener(error);
      })
      .finally(() => {
        if (board.loading === loading) board.loading = null;
      });
  }

  // Apply queued changes to each snapshot; any remaining gap needs another read.
  private async reload(board: CanvasBoard, canvasId: string, signal: AbortSignal): Promise<void> {
    for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt += 1) {
      const event = await this.request(
        {
          type: 'canvas.subscribe',
          requestId: requestId(),
          canvasId,
        },
        signal,
      );
      if (event.type !== 'canvas.snapshot') throw wrongReply();
      // A replaced or reconnected board cannot receive this request's answer.
      if (signal.aborted) return;
      const current = board.snapshot;
      // An answer behind the projection would roll it back; ask again instead.
      if (!current || event.snapshot.sequence >= current.sequence) {
        const caught = this.drain(board, keepBuildDetails(current, event.snapshot));
        this.project(board, caught.snapshot);
        if (caught.current) return;
      }
    }
    throw new Error('Canvas could not catch up with the changes on this board.');
  }

  /** Applies the queued changes a snapshot does not already cover. */
  private drain(
    board: CanvasBoard,
    snapshot: CanvasSnapshot,
  ): { snapshot: CanvasSnapshot; current: boolean } {
    const queued = [...board.queued].sort((left, right) => left.sequence - right.sequence);
    board.queued = [];
    let projection = snapshot;
    for (const change of queued) {
      if (change.sequence <= projection.sequence) continue;
      const next =
        change.sequence === projection.sequence + 1 && applyCanvasChange(projection, change);
      if (!next) return { snapshot: projection, current: false };
      projection = next;
    }
    return { snapshot: projection, current: true };
  }

  private project(board: CanvasBoard, snapshot: CanvasSnapshot, details?: true): void {
    board.snapshot = snapshot;
    for (const listener of board.listeners.keys()) listener(snapshot, details);
  }

  // A replay resume emits no connection event, so the transport owns recovery.
  // Re-read boards and lists because the sidecar drops disconnected watches.
  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    this.transport.subscribe((event) => {
      this.receive(event);
    });
    this.transport.onReconnected(() => {
      this.resubscribe();
      this.relist();
    });
  }

  private request(command: CanvasCommand, signal?: AbortSignal): Promise<ReplyEvent> {
    this.listen();
    if (this.pending.size >= MAX_PENDING_REQUESTS)
      return Promise.reject(new Error('Wait for the current Canvas requests to finish.'));
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.answer(command.requestId)?.fail(new Error('This Canvas request was cancelled.'));
      };
      const settle = (event: ReplyEvent) => {
        signal?.removeEventListener('abort', abort);
        resolve(event);
      };
      const fail = (error: Error) => {
        signal?.removeEventListener('abort', abort);
        reject(error);
      };
      const timeout = setTimeout(() => {
        this.pending.delete(command.requestId);
        fail(
          new Error(
            command.type === 'canvas.subscribe'
              ? 'This canvas took too long to load.'
              : 'The runtime did not answer that Canvas request.',
          ),
        );
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(command.requestId, { settle, fail, timeout });
      signal?.addEventListener('abort', abort, { once: true });
      // Offline mutations may already be stale when a queue drains. Reject now.
      if (this.transport.sendIfConnected(command)) return;
      this.pending.delete(command.requestId);
      clearTimeout(timeout);
      fail(new Error('DROIDEX is not connected, so that Canvas request was not sent.'));
    });
  }

  private receive(event: ServerEvent): void {
    if (event.type === 'canvas.change') {
      this.absorb(event.change);
      return;
    }
    if (event.type === 'canvas.summaries') {
      this.publishSummaries(event.summaries);
      return;
    }
    if (event.type === 'canvas.snapshot') {
      this.answer(event.requestId)?.settle(event);
      return;
    }
    if (event.type === 'canvas.designSystemsChanged') {
      for (const listener of this.designSystemListeners) listener(event.id);
      return;
    }
    if (event.type !== 'canvas.result') return;
    const waiter = this.answer(event.requestId);
    if (!waiter) return;
    if (event.ok) waiter.settle(event);
    else {
      const { code, message, currentRect, latestVersion } = event.error;
      waiter.fail(new CanvasRequestError(code, message, currentRect, latestVersion));
    }
  }

  private answer(id: string): Waiter | null {
    const waiter = this.pending.get(id);
    if (!waiter) return null;
    this.pending.delete(id);
    clearTimeout(waiter.timeout);
    return waiter;
  }

  private absorb(change: CanvasChange): void {
    const board = this.boards.get(change.canvasId);
    if (!board) return;
    const current = board.snapshot;
    // A snapshot in flight was taken before this change committed, so it waits
    // for that answer rather than being dropped.
    if (board.loading || !current) {
      board.queued.push(change);
      if (board.queued.length > MAX_QUEUED_CHANGES) board.queued.shift();
      if (!board.loading) this.load(board, change.canvasId);
      return;
    }
    if (change.sequence <= current.sequence) return;
    const next = change.sequence === current.sequence + 1 && applyCanvasChange(current, change);
    if (next) {
      this.project(board, next);
      return;
    }
    // A gap means a change never arrived, and a frame the projection does not
    // hold yet, sent without its build, cannot be shown: only a fresh snapshot closes either.
    board.queued.push(change);
    this.load(board, change.canvasId);
  }

  /** Re-reads the list for whoever is showing it, after a reconnect. */
  private relist(): void {
    if (this.summaryListeners.size === 0) return;
    this.listCanvases().then(
      (summaries) => {
        this.publishSummaries(summaries);
      },
      // Keep the last list on failure; the next Canvas change broadcasts a fresh one.
      () => undefined,
    );
  }

  private publishSummaries(summaries: CanvasSummary[]): void {
    for (const listener of this.summaryListeners) listener(summaries);
  }

  /** Re-watches every board this client holds and catches each one up. */
  private resubscribe(): void {
    for (const [canvasId, board] of this.boards) {
      board.generation += 1;
      board.loading?.abort();
      board.loading = null;
      board.details.clear();
      this.load(board, canvasId);
    }
  }
}

function keepBuildDetails(current: CanvasSnapshot | null, next: CanvasSnapshot): CanvasSnapshot {
  if (!current) return next;
  const previous = new Map(current.frames.map(({ designId, build }) => [designId, build]));
  return {
    ...next,
    frames: next.frames.map((frame) => {
      const { build } = frame;
      const old = previous.get(frame.designId);
      if (
        build.status !== 'ready' ||
        old?.status !== 'ready' ||
        !('elements' in old) ||
        old.generation !== build.generation ||
        old.revisionId !== build.revisionId ||
        old.artifactId !== build.artifactId
      )
        return frame;
      const { elements, outline } = old;
      return { ...frame, build: { ...build, elements, outline } };
    }),
  };
}
