export const VOICE_SAMPLE_RATE = 16000;

export function resampleLinear(
  input: Float32Array,
  inputRate: number,
  outputRate: number,
): Float32Array {
  if (inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const outLength = Math.round(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[idx + 1] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function mergeFloat32(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function framesToMono16k(frames: Float32Array[], inputRate: number): Float32Array {
  return resampleLinear(mergeFloat32(frames), inputRate, VOICE_SAMPLE_RATE);
}

/**
 * Whether a clip is effectively silent (RMS below `threshold`) - used to
 * skip transcribing an accidental tap or empty room, which Whisper would
 * otherwise "hear" as a stock phrase.
 */
export function isAudioSilent(samples: Float32Array, threshold = 0.006): boolean {
  if (samples.length === 0) return true;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i] ?? 0;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / samples.length) < threshold;
}
