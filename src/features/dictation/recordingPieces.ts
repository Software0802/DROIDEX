/**
 * The longest piece of a recording, in seconds. A recording runs past it:
 * each piece is cut off and transcribed while the microphone stays open, so
 * a long talk waits after its stop only for its last piece (docs/composer.md,
 * "Talking for a long time").
 */
export const PIECE_SECONDS = 25;

/**
 * From this far into a piece, it ends at the first pause, so a cut falls
 * between words rather than through one; a piece with no pause ends at
 * PIECE_SECONDS.
 */
export const PAUSE_CUT_FROM_SECONDS = 20;

/** Audio retained across a forced cut, so speech straddling it is heard twice. */
export const OVERLAP_SECONDS = 2;

/**
 * A runaway guard for a recording left on by mistake, in seconds, never a
 * conversational limit. Twenty minutes of speech is about the main message's
 * 20,000 characters at 150 words a minute.
 */
export const RECORDING_LIMIT_SECONDS = 20 * 60;

/** A pause: this long with every frame below PAUSE_RMS. */
const PAUSE_MS = 150;
/** Frame loudness below which the microphone hears no speech, after the browser's gain control. */
const PAUSE_RMS = 0.01;

export type PieceVerdict = 'listen' | 'piece' | 'overlap' | 'limit';

/**
 * Counts the samples of one recording and says when a piece ends and when
 * the recording reaches its guard. Fed every captured frame in order, before
 * the frame is handed off (handing it off detaches its samples).
 */
export class RecordingPieces {
  private readonly pieceMax: number;
  private readonly pauseFrom: number;
  private readonly limit: number;
  private readonly pauseSamples: number;
  private readonly overlapSamples: number;
  private inPiece = 0;
  private inRecording = 0;
  private quietRun = 0;
  private ended = false;

  constructor(
    sampleRate: number,
    seconds = {
      piece: PIECE_SECONDS,
      pauseFrom: PAUSE_CUT_FROM_SECONDS,
      limit: RECORDING_LIMIT_SECONDS,
    },
  ) {
    this.pieceMax = Math.round(sampleRate * seconds.piece);
    this.pauseFrom = Math.round(sampleRate * seconds.pauseFrom);
    this.limit = Math.round(sampleRate * seconds.limit);
    this.pauseSamples = Math.round((sampleRate * PAUSE_MS) / 1000);
    this.overlapSamples = Math.round(sampleRate * OVERLAP_SECONDS);
  }

  /** Starts a recording whose first piece already holds the pre-roll. */
  begin(preRollSamples: number): void {
    this.inPiece = preRollSamples;
    this.inRecording = preRollSamples;
    this.quietRun = 0;
    this.ended = false;
  }

  /** Samples left before a forced cut, including any retained overlap. */
  remaining(): number {
    return Math.max(0, this.pieceMax - this.inPiece);
  }

  /** Counts one frame; after "limit" every later frame is "listen" until the next begin. */
  frame(samples: Float32Array): PieceVerdict {
    if (this.ended) return 'listen';
    this.inPiece += samples.length;
    this.inRecording += samples.length;
    if (this.inRecording >= this.limit) {
      this.ended = true;
      return 'limit';
    }
    this.quietRun = rms(samples) < PAUSE_RMS ? this.quietRun + samples.length : 0;
    const paused = this.inPiece >= this.pauseFrom && this.quietRun >= this.pauseSamples;
    if (!paused && this.inPiece < this.pieceMax) return 'listen';
    this.inPiece = paused ? 0 : this.overlapSamples;
    this.quietRun = 0;
    return paused ? 'piece' : 'overlap';
  }
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}
