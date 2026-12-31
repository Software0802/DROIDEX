import { readFile } from 'node:fs/promises';
import type { DispatchSettings } from '@droidex/protocol';
import { dispatchSettingsSchema } from '@droidex/protocol/wire';
import { writeFileAtomically } from './atomicWrite.js';
import { STARTING_SETTINGS } from './dispatchRouting.js';

/** The work levels and the review step, one file for every Project. */
export class DispatchSettingsFile {
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  async read(): Promise<DispatchSettings> {
    let content;
    try {
      content = await readFile(this.path, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return STARTING_SETTINGS;
      throw error;
    }
    try {
      const saved = dispatchSettingsSchema.parse(JSON.parse(content));
      return saved.own ? saved : { ...saved, levels: STARTING_SETTINGS.levels };
    } catch (error) {
      // Falling back would hand work to models the user may have taken out.
      throw new Error(
        'The saved work levels could not be read. Reset them in Settings, under Configuration.',
        { cause: error },
      );
    }
  }

  save(change: {
    levels?: DispatchSettings['levels'] | null;
    review?: boolean;
  }): Promise<DispatchSettings> {
    const saved = this.saving.then(async () => {
      // A reset replaces a file that cannot be read.
      const current = await this.read().catch((error: unknown) => {
        if (change.levels !== null) throw error;
        return STARTING_SETTINGS;
      });
      const next: DispatchSettings = {
        own: change.levels === undefined ? current.own : change.levels !== null,
        review: change.review ?? current.review,
        levels:
          change.levels === undefined
            ? current.levels
            : (change.levels ?? STARTING_SETTINGS.levels),
      };
      await writeFileAtomically(this.path, `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
    this.saving = saved.catch(() => undefined);
    return saved;
  }
}
