import { framesToMono16k, isAudioSilent } from './voiceInput';
import { OVERLAP_SECONDS } from './recordingPieces';

export type PcmRequest =
  | { type: 'init'; sampleRate: number; maxPreRoll: number }
  | { type: 'frame'; frame: Float32Array }
  | { type: 'begin' }
  /** Posts the piece captured so far and goes on capturing the next one. */
  | { type: 'cut'; overlap: boolean }
  | { type: 'end' };
export interface PcmClip {
  samples: Float32Array;
  silent: boolean;
  overlapSeconds?: number;
}

const ctx = self as unknown as {
  onmessage: (event: MessageEvent<PcmRequest>) => void;
  postMessage(message: PcmClip, transfer: Transferable[]): void;
};
let sampleRate = 48000;
let maxPreRoll = 0;
let preRoll: Float32Array[] = [];
let preRollSamples = 0;
let capturing = false;
let captured: Float32Array[] = [];
let prefixSamples = 0;

ctx.onmessage = ({ data }) => {
  switch (data.type) {
    case 'init':
      sampleRate = data.sampleRate;
      maxPreRoll = data.maxPreRoll;
      break;
    case 'frame':
      if (capturing) {
        captured.push(data.frame);
      } else {
        preRoll.push(data.frame);
        preRollSamples += data.frame.length;
        while (preRollSamples > maxPreRoll && preRoll.length > 0) {
          preRollSamples -= preRoll.shift()?.length ?? 0;
        }
      }
      break;
    case 'begin':
      captured = [...preRoll];
      prefixSamples = 0;
      capturing = true;
      break;
    case 'cut':
      post(data.overlap);
      break;
    case 'end':
      capturing = false;
      post(false);
      preRoll = [];
      preRollSamples = 0;
      break;
  }
};

function post(retainOverlap: boolean): void {
  const samples = framesToMono16k(captured, sampleRate);
  const overlapSeconds = prefixSamples / sampleRate;
  let wanted = retainOverlap ? Math.round(OVERLAP_SECONDS * sampleRate) : 0;
  const tail: Float32Array[] = [];
  for (let index = captured.length - 1; index >= 0 && wanted > 0; index--) {
    const frame = captured.at(index);
    if (!frame) continue;
    const taken = Math.min(wanted, frame.length);
    tail.unshift(frame.subarray(frame.length - taken));
    wanted -= taken;
  }
  captured = tail;
  prefixSamples = tail.reduce((sum, frame) => sum + frame.length, 0);
  ctx.postMessage({ samples, silent: isAudioSilent(samples), overlapSeconds }, [samples.buffer]);
}
