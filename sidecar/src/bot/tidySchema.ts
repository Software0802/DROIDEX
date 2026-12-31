import { BOT_TIDY_MAX_DAYS } from '@droidex/protocol';
import { z } from 'zod/v3';

// Apart from botTidy.ts, which reads the store that reads this.

const counter = z.number().int().nonnegative().safe();
const itemSchema = z
  .object({ id: z.string(), text: z.string(), at: counter, by: z.literal('user').optional() })
  .strict();

export const storedTidySchema = z
  .object({
    /** Absent, it tidies only when the user asks. */
    everyDays: z.number().int().min(1).max(BOT_TIDY_MAX_DAYS).optional(),
    /** When the next one starts. Absent while one is under way, and when none is coming. */
    dueAt: counter.optional(),
    lastAt: counter.optional(),
    /** The memory revision the last one left, so an unchanged memory costs nothing. */
    ranOnRevision: counter.optional(),
    failures: counter.optional(),
    /** The turn under way, and the notes as it has them so far. */
    run: z
      .object({ deliveryId: z.string(), userRevision: counter, items: z.array(itemSchema) })
      .strict()
      .optional(),
    /** The notes the last tidy-up rewrote or dropped, as they were. */
    undo: z.array(itemSchema).optional(),
  })
  .strict();
