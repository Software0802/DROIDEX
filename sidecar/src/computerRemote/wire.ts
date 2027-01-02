import type { RawData } from 'ws';
import WebSocket from 'ws';
import type { SecureChannel } from '../../../packages/remote/src/crypto.js';
import type { SharedTranscriptPiece } from './sharedSessions.js';

export const PROTOCOL = 'droidex-computers-v1';
export const SOCKET_PATH = '/droidex-computers';
const MAX_PENDING = 256;

export function socketMessages(
  socket: WebSocket,
  receive: (value: unknown) => Promise<void>,
): void {
  let incoming = Promise.resolve();
  let pending = 0;
  socket.on('error', () => socket.terminate());
  socket.on('message', (data: RawData, binary) => {
    if (binary || pending >= MAX_PENDING) {
      socket.terminate();
      return;
    }
    pending++;
    incoming = incoming
      .then(async () => {
        if (socket.readyState === WebSocket.OPEN) {
          const value: unknown = JSON.parse(String(data));
          await receive(value);
        }
      })
      .catch(() => socket.terminate())
      .finally(() => pending--);
  });
}

export function secureSender(socket: WebSocket, channel: SecureChannel) {
  let outgoing = Promise.resolve();
  let pending = 0;
  return (message: unknown, permitted = () => true): Promise<void> => {
    if (pending >= MAX_PENDING) socket.terminate();
    if (socket.readyState !== WebSocket.OPEN) return Promise.resolve();
    pending++;
    outgoing = outgoing
      .then(async () => {
        if (!permitted() || socket.readyState !== WebSocket.OPEN) return;
        const frame = await channel.encrypt(message);
        // An encrypted frame already spent its counter. A revoked frame can
        // only be discarded by closing this channel.
        if (!permitted() || socket.bufferedAmount > 512_000) socket.terminate();
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
      })
      .catch(() => socket.terminate())
      .finally(() => pending--);
    return outgoing;
  };
}

export function handleFor(pin: string): string {
  return `${PROTOCOL}|${pin}`;
}

export function* textFrames(text: SharedTranscriptPiece): Iterable<SharedTranscriptPiece> {
  for (let offset = 0; offset < text.text.length;) {
    let end = Math.min(offset + 5000, text.text.length);
    const last = text.text.charCodeAt(end - 1);
    if (end < text.text.length && last >= 0xd800 && last <= 0xdbff) end--;
    yield {
      ...text,
      eventId: `${String(offset)}:${text.eventId}`,
      text: text.text.slice(offset, end),
      update: offset ? 'delta' : text.update,
    };
    offset = end;
  }
}
