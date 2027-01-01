import type { SessionSummary } from '@droidex/protocol';
import { errMsg } from './errors.js';
import type { LiveSession } from './liveSession.js';
import { ProviderTranscriptFile } from './providers/ProviderTranscriptFile.js';

interface OutsideTurnsPort {
  summary(appSessionId: string): SessionSummary | undefined;
  live(appSessionId: string): LiveSession | undefined;
  shuttingDown(): boolean;
  whenHistoryReady(): Promise<void>;
  append(appSessionId: string, current: () => boolean): Promise<boolean> | undefined;
  load(appSessionId: string): Promise<unknown>;
}

export class SessionOutsideTurns {
  private readonly outsideSyncs = new Map<string, Promise<void>>();

  constructor(private readonly port: OutsideTurnsPort) {}

  /**
   * Brings in the turns a Claude or Codex chat took outside DROIDEX since it was
   * last here. Never rejects, since a chat opens and takes prompts without them.
   * Undefined for a chat that cannot have any, so nothing waits for it.
   */
  sync(appSessionId: string): Promise<void> | undefined {
    const running = this.outsideSyncs.get(appSessionId);
    if (running) return running;
    const known = this.port.summary(appSessionId);
    if (known && !this.canSyncOutsideTurns(known)) return undefined;
    const sync = this.appendOutsideTurns(appSessionId)
      .catch((error: unknown) => {
        console.warn(`Could not sync ${appSessionId} with its session file: ${errMsg(error)}`);
      })
      .finally(() => this.outsideSyncs.delete(appSessionId));
    this.outsideSyncs.set(appSessionId, sync);
    return sync;
  }

  private canSyncOutsideTurns({ appSessionId, provider }: SessionSummary): boolean {
    const live = this.port.live(appSessionId);
    return (
      (provider === 'claude' || provider === 'codex') &&
      !this.port.shuttingDown() &&
      !live?.createAdmission &&
      !live?.turn.streaming &&
      !live?.turn.closeMode
    );
  }

  private async appendOutsideTurns(requestedId: string): Promise<void> {
    if (!this.port.live(requestedId)) await this.port.whenHistoryReady();
    const summary = this.port.summary(requestedId);
    if (!summary || !this.canSyncOutsideTurns(summary)) return;
    const { appSessionId } = summary;
    const isIdle = () =>
      this.canSyncOutsideTurns(summary) &&
      this.port.summary(appSessionId)?.providerSessionId === summary.providerSessionId;
    const hasNewTurns = await (this.port.append(appSessionId, isIdle) ??
      new ProviderTranscriptFile(appSessionId, () => summary).appendOutsideTurns(isIdle));
    if (!hasNewTurns || !isIdle()) return;
    const live = this.port.live(appSessionId);
    if (live) live.restartBeforeNextTurn = live.missesOutsideTurns = true;
    await this.port.load(appSessionId);
  }
}
