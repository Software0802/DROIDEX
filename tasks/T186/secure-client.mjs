import WebSocket from '../../sidecar/node_modules/ws/wrapper.mjs';
import { acceptHostHello, decodeBase64, encodeBase64 } from '../../packages/remote/src/crypto.ts';

export function createClient(url, pin, retry = false) {
  const origin = new URL(url.replace(/^ws:/, 'http:')).origin;
  const frames = [];
  const events = [];
  const outbox = new Map();
  let token = null;
  let seq = 0;
  let connects = 0;
  let active;
  let retryTimer;
  let stopped = false;
  let handshakeStatus;

  function connect() {
    clearTimeout(retryTimer);
    const previous = active;
    const socket = new WebSocket(url, { origin, handshakeTimeout: 6000, maxPayload: 64_000 });
    const link = { socket, channel: null };
    active = link;
    previous?.socket.terminate();
    socket.on('upgrade', ({ statusCode }) => {
      handshakeStatus = statusCode;
    });
    socket.on('error', (error) => {
      events.push({ type: 'transportError', code: error.code ?? error.message });
    });
    socket.on('close', (code) => {
      if (active !== link) return;
      events.push({ type: 'closed', code });
      if (retry && !stopped && ![4401, 4402, 4403].includes(code))
        retryTimer = setTimeout(connect, 2400);
    });
    let queue = Promise.resolve();
    socket.on('message', (raw) => {
      queue = queue
        .then(async () => {
          if (active !== link || stopped) return;
          const wire = String(raw);
          frames.push(wire);
          const frame = JSON.parse(wire);
          if (!link.channel) {
            let hello;
            try {
              hello = await acceptHostHello('droidex-cross-pc-probe-v1', pin, frame);
            } catch (error) {
              events.push({ type: 'pinRejected', message: error.message });
              socket.close(4401, 'host identity rejected');
              return;
            }
            if (active !== link || socket.readyState !== socket.OPEN) return;
            link.channel = hello.channel;
            connects++;
            socket.send(JSON.stringify(hello.clientHello));
            await send({ type: 'resume', token, after: seq });
            return;
          }
          const message = await link.channel.decrypt(frame);
          if (active !== link || stopped) return;
          if (message.type === 'paired') {
            token = message.token;
            events.push({ type: 'paired' });
            return;
          }
          if (message.type === 'ready' && message.authenticated)
            for (const request of outbox.values()) await send(request);
          if (message.type === 'accepted') outbox.delete(message.clientMessageId);
          if (message.type === 'revoked') outbox.clear();
          if (message.type === 'event') {
            if (message.seq !== seq + 1) throw Error('Probe event gap or duplicate');
            seq = message.seq;
          }
          events.push(message);
        })
        .catch(() => socket.close(4402, 'secure frame rejected'));
    });
  }

  async function send(payload, invalidFixture = false) {
    const link = active;
    if (!link?.channel || link.socket.readyState !== link.socket.OPEN) return;
    const frame = await link.channel.encrypt({ v: 1, ...payload });
    if (invalidFixture) {
      const bytes = decodeBase64(frame.ciphertext);
      bytes[0] ^= 1;
      frame.ciphertext = encodeBase64(bytes);
    }
    if (active === link && !stopped && link.socket.readyState === link.socket.OPEN)
      link.socket.send(JSON.stringify(frame));
  }

  return {
    connect,
    send,
    async sendText(sessionId, clientMessageId, text) {
      const request = { type: 'sendText', sessionId, clientMessageId, text };
      outbox.set(clientMessageId, request);
      await send(request);
    },
    state() {
      return { events, frames, connects, handshakeStatus };
    },
    close() {
      stopped = true;
      clearTimeout(retryTimer);
      active?.socket.terminate();
    },
  };
}
