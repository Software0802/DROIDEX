import { useEffect, useState } from 'react';
import {
  microphoneProblem,
  microphoneStatus,
  trackMicrophoneRelease,
  type MicrophoneProblem,
} from '../dictation/microphone';

type Capture = { attempt: symbol } & (
  | { stream: MediaStream; problem?: never; waiting?: never }
  | { stream?: never; problem: MicrophoneProblem; waiting?: never }
  | { stream?: never; problem?: never; waiting: true }
);

/** A pending permission prompt can outlive the call that opened it. */
export function useMicStream(attempt: symbol | null): Capture | undefined {
  const [capture, setCapture] = useState<Capture>();
  useEffect(() => {
    if (!attempt) return;
    let cancelled = false;
    let acquired: MediaStream | undefined;
    const release = () => {
      for (const track of acquired?.getTracks() ?? []) track.stop();
    };
    const fail = (problem: MicrophoneProblem) => {
      if (!cancelled) setCapture({ attempt, problem });
    };
    const open = async () => {
      const devices = navigator.mediaDevices;
      if (!devices) return fail('unavailable');
      const status = await microphoneStatus();
      if (cancelled) return;
      if (status === 'denied' || status === 'restricted') return fail(status);
      if (status === 'not-determined') setCapture({ attempt, waiting: true });
      acquired = await devices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (cancelled) return release();
      for (const track of acquired.getAudioTracks()) {
        track.addEventListener('ended', () => fail('unavailable'));
      }
      setCapture({ attempt, stream: acquired });
    };
    const pending = open().catch(async (error: unknown) => {
      if (!cancelled) fail(await microphoneProblem(error));
    });
    return () => {
      cancelled = true;
      release();
      if (!acquired) trackMicrophoneRelease(pending);
    };
  }, [attempt]);

  return capture?.attempt === attempt ? capture : undefined;
}
