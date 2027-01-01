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
 * A short spoken phrase must not disappear just because a long clip also
 * contains silence. Check short windows instead of averaging the whole clip.
 */
export function isAudioSilent(samples: Float32Array, threshold = 0.006): boolean {
  if (samples.length === 0) return true;
  const windowSamples = VOICE_SAMPLE_RATE / 10;
  for (let start = 0; start < samples.length; start += windowSamples) {
    const end = Math.min(start + windowSamples, samples.length);
    let sumSquares = 0;
    for (let i = start; i < end; i++) {
      const sample = samples[i] ?? 0;
      sumSquares += sample * sample;
    }
    if (Math.sqrt(sumSquares / (end - start)) >= threshold) return false;
  }
  return true;
}
