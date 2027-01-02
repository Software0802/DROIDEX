import type { WorktreeRegistration } from './types.js';

/** One worker assignment's in-process startup confirmation. */
export class WorkerStart {
  status: 'starting' | 'accepted' | 'refused' = 'starting';
  private waiters: Set<(confirmed: boolean) => void> | undefined = new Set();

  constructor(
    readonly removeUnstartedWorktree?: () => Promise<void>,
    readonly worktreeRegistration?: WorktreeRegistration,
  ) {}

  wait(signal?: AbortSignal): Promise<boolean> | undefined {
    const waiters = this.waiters;
    if (!waiters) return;
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve(false);
        return;
      }
      const abort = () => {
        finish(false);
      };
      const finish = (confirmed: boolean) => {
        waiters.delete(finish);
        signal?.removeEventListener('abort', abort);
        resolve(confirmed);
      };
      waiters.add(finish);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  complete(confirmed: boolean) {
    const waiters = this.waiters;
    this.waiters = undefined;
    if (waiters) for (const waiter of waiters) waiter(confirmed);
  }
}
