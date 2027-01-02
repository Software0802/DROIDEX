import {
  PROJECT_HARNESSES,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderStatus,
} from '@droidex/protocol';
import { droidHome, enabledDroidProfiles } from '../droidProfiles.js';
import { hasDroidLogin } from '../providers/droid/droidLogin.js';
import type { HarnessLimits, HarnessLimitRow } from '../providers/harnessLimits.js';
import { readAllowance } from './dispatchQuota.js';
import { roomFor, routeWork, type Offering } from './dispatchRouting.js';
import { answerStop, endStops, waitingStops, wouldRoute } from './dispatchStops.js';
import { modelLabel } from './failureOffers.js';
import { modelChoice } from './leadModel.js';
import type { ProjectService } from './ProjectService.js';
import { errorMessage } from './projectTools.js';
import type { StoppedStart } from './types.js';

type Catalog = Pick<ProviderStatus, 'models' | 'defaultModelId'>;

interface Host {
  projects: ProjectService;
  limits: () => Pick<HarnessLimits, 'read'>;
  catalog: () => Promise<ProviderStatus[]>;
  /** Resolves once this harness has answered, or its check has ended. */
  whenChecked: (harness: ProviderKind) => Promise<void>;
  altCatalog: (profile: DroidProfile) => Promise<Catalog>;
  failed: (projectId: string, message: string) => void;
}

const READING_CHECK_MS = 5 * 60_000;
/** The longest delay a timer takes. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/** Reads what can run now for Project work, and restarts what a spent allowance stopped once it is back. */
export class DispatchDesk {
  private timer?: { at: number; handle: NodeJS.Timeout };
  private checking = false;
  private closed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly host: Host) {
    host.projects.dispatch.offered = () => this.offerings();
    this.unsubscribe = host.projects.onChange(() => {
      this.arm();
    });
  }

  start(): void {
    void this.check();
  }

  close(): void {
    this.closed = true;
    this.unsubscribe();
    clearTimeout(this.timer?.handle);
  }

  /** Every model a signed-in account can run now. A login that cannot be read offers none. */
  async offerings(immediate = false): Promise<Offering[]> {
    // Just after a launch some harnesses have not answered, and their work must not go elsewhere.
    const known = await this.host.catalog();
    const unanswered = PROJECT_HARNESSES.filter((kind) => !known.some((s) => s.provider === kind));
    await Promise.all(unanswered.map((kind) => this.host.whenChecked(kind)));
    const { harnesses } = await this.host.limits().read(undefined, { immediate });
    const catalog = await this.host.catalog();
    const now = Date.now();
    const lists = await Promise.all(
      harnesses.map(async (row) => {
        const status = catalog.find(({ provider }) => provider === row.harness);
        if (status?.readiness !== 'ready' || !takesWork(row)) return [];
        const profile = row.profile && row.profile !== 'main' ? row.profile : undefined;
        const list = profile ? await this.host.altCatalog(profile).catch(() => undefined) : status;
        return list ? offered(row, list, profile, now) : [];
      }),
    );
    return lists.flat();
  }

  /** The user's tap on a stopped start's card. False when that card is not one of these. */
  answer(projectId: string, stopId: string, answer: string): Promise<boolean> {
    return this.host.projects.changeStops(projectId, (record) =>
      answerStop(record, stopId, answer),
    );
  }

  /** A model for a rescue: reading a transcript and writing it up is looking something up. */
  async rescue(runs: (harness: ProviderKind) => boolean): Promise<Offering | undefined> {
    const offerings = await this.offerings();
    const settings = await this.host.projects.dispatch.read(offerings);
    return routeWork({
      shape: { kind: 'retrieval' },
      settings,
      offerings: offerings.filter(({ harness }) => runs(harness)),
      lastUsed: this.host.projects.modelsLastUsed(),
    }).chosen;
  }

  /** One model per harness a stopped lead can go on with. A lead has no Droid profile of its own. */
  async leads() {
    const offerings = await this.offerings();
    const settings = await this.host.projects.dispatch.read(offerings);
    const room = roomFor(
      'high',
      settings.levels,
      offerings.filter(({ profile }) => !profile),
    );
    return PROJECT_HARNESSES.flatMap((kind) => room.find(({ harness }) => harness === kind) ?? [])
      .sort((a, b) => room.indexOf(a) - room.indexOf(b))
      .map((offering) => ({
        label: modelLabel(offering),
        choice: {
          kind: 'restart-lead' as const,
          harness: offering.harness,
          model: offering.model.id,
        },
      }));
  }

  private stops(): { projectId: string; stop: StoppedStart }[] {
    return this.host.projects.list().flatMap(({ id: projectId }) => {
      const record = this.host.projects.find(projectId);
      if (!record || record.archivedAt !== undefined) return [];
      return waitingStops(record).map((stop) => ({ projectId, stop }));
    });
  }

  /** One timer: the earliest reset, or the next look for a reading that shows room sooner. */
  private arm(): void {
    const stops = this.stops();
    const now = Date.now();
    const next = stops.length
      ? Math.min(now + READING_CHECK_MS, ...stops.flatMap(({ stop }) => stop.resetsAt ?? []))
      : undefined;
    // A save meanwhile must not push the next look back.
    if (this.timer && next !== undefined && this.timer.at <= next) return;
    clearTimeout(this.timer?.handle);
    this.timer = undefined;
    if (next === undefined || this.closed) return;
    const handle = setTimeout(
      () => {
        this.timer = undefined;
        void this.check();
      },
      Math.min(Math.max(next - now, 1_000), MAX_DELAY_MS),
    );
    handle.unref();
    this.timer = { at: next, handle };
  }

  private async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    const stops = this.stops();
    try {
      if (!stops.length) return;
      // Only a fresh reading can end a wait whose reset nobody knows.
      const offerings = await this.offerings(stops.some(({ stop }) => stop.resetsAt === undefined));
      const settings = await this.host.projects.dispatch.read(offerings);
      if (this.closed) return;
      const now = Date.now();
      for (const projectId of new Set(stops.map((entry) => entry.projectId)))
        await this.host.projects.changeStops(projectId, (record) =>
          endStops(
            record,
            (stop) =>
              (stop.resetsAt !== undefined && stop.resetsAt <= now) ||
              wouldRoute(stop, record.lead, { settings, offerings }),
          ),
        );
    } catch (error) {
      for (const projectId of new Set(stops.map((entry) => entry.projectId)))
        this.host.failed(
          projectId,
          `Could not check the starts a spent allowance stopped: ${errorMessage(error)}`,
        );
    } finally {
      this.checking = false;
      this.arm();
    }
  }
}

function takesWork({ harness, profile, signed_in: signedIn }: HarnessLimitRow): boolean {
  if (!PROJECT_HARNESSES.some((kind) => kind === harness)) return false;
  if (signedIn) return true;
  // Droid renews an expired CLI login as it launches, even when usage is unreadable.
  if (!profile) return false;
  if (profile === 'main') return hasDroidLogin(droidHome());
  return enabledDroidProfiles().includes(profile) && hasDroidLogin(droidHome(profile));
}

function offered(
  row: HarnessLimitRow,
  list: Catalog,
  profile: DroidProfile | undefined,
  now: number,
): Offering[] {
  const { defaultModel } = modelChoice(list);
  // Some harnesses name only their default.
  const models: ModelInfo[] =
    list.models.length || !defaultModel
      ? list.models
      : [{ id: defaultModel, displayName: defaultModel, isCustom: false }];
  return models
    .filter(({ unavailableReason }) => !unavailableReason)
    .map((model) => ({
      harness: row.harness,
      ...(profile && { profile }),
      model,
      isDefault: model.id === defaultModel,
      allowance: readAllowance(row, model, now),
    }));
}
