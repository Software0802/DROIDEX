import { readFile } from 'node:fs/promises';
import type { DispatchSettings } from '@droidex/protocol';
import { dispatchSettingsSchema } from '@droidex/protocol/wire';
import { z } from 'zod';
import { writeFileAtomically } from './atomicWrite.js';
import { currentLevels, offeringKey, STARTING_SETTINGS, type Offering } from './dispatchRouting.js';

const savedSchema = dispatchSettingsSchema.extend({
  /** Every model the user could have placed when they last set the levels. */
  seen: z.array(z.string()).optional(),
});
type Saved = z.infer<typeof savedSchema>;

/** The work levels and the review step, one file for every Project. */
export class DispatchSettingsFile {
  /** Every model a signed-in account can run now. The dispatch desk sets it. */
  offered: () => Promise<readonly Offering[]> = () => Promise.resolve([]);
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  /** Pass the offerings the work is routed over, when they are already read. */
  async read(offerings?: readonly Offering[]): Promise<DispatchSettings> {
    const saved = await this.load();
    return withCurrentLevels(saved, offerings ?? (await this.offered()));
  }

  private async load(): Promise<Saved> {
    let content;
    try {
      content = await readFile(this.path, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return STARTING_SETTINGS;
      throw error;
    }
    try {
      const saved = savedSchema.parse(JSON.parse(content));
      return saved.own ? saved : { ...saved, levels: STARTING_SETTINGS.levels };
    } catch (error) {
      // Falling back would hand work to models the user may have taken out.
      throw new Error(`The saved work levels could not be read. Fix or remove ${this.path}.`, {
        cause: error,
      });
    }
  }

  save({
    levels,
    review,
  }: {
    levels?: DispatchSettings['levels'] | null;
    review?: boolean;
  }): Promise<DispatchSettings> {
    const saved = this.saving.then(async () => {
      // A reset replaces a file that cannot be read.
      const current: Saved = await this.load().catch((error: unknown) => {
        if (levels !== null) throw error;
        return STARTING_SETTINGS;
      });
      const offerings = await this.offered();
      let next: Saved = { ...current, review: review ?? current.review };
      if (levels === null) next = { ...STARTING_SETTINGS, review: next.review };
      else if (levels) {
        const shown = [current.levels, levels].flatMap((each) => Object.values(each).flat());
        const seen = [...(current.seen ?? []), ...shown, ...offerings.map(offeringKey)];
        next = { ...next, own: true, levels, seen: [...new Set(seen)] };
      }
      await writeFileAtomically(this.path, `${JSON.stringify(next, null, 2)}\n`);
      return withCurrentLevels(next, offerings);
    });
    this.saving = saved.catch(() => undefined);
    return saved;
  }
}

const withCurrentLevels = (saved: Saved, offerings: readonly Offering[]): DispatchSettings => ({
  own: saved.own,
  review: saved.review,
  levels: currentLevels(saved, offerings),
});
