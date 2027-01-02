import { randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  createHostHello,
  finishHostHello,
  fingerprint,
  isRecord,
  publicKey,
  randomNonce,
  verifyIdentity,
  type Identity,
  type SecureChannel,
} from '../../../packages/remote/src/crypto.js';
import type {
  PairedComputer,
  PairingRequest,
  SharedChat,
} from '../../../packages/remote/src/computers.js';
import { INVITE_LIFETIME, makeInvite, type ComputerAddress } from './invite.js';
import type { SessionPush, SharedHistory } from './sharedSessions.js';
import { handleFor, PROTOCOL, secureSender, SOCKET_PATH, socketMessages, textFrames } from './wire.js';

type Send = ReturnType<typeof secureSender>;
type Watch = { id: string; request: string; cursor?: string };
type Peer = {
  socket: WebSocket;
  send?: Send;
  id?: string;
  pending?: PairedComputer;
  watch?: Watch;
};

interface Options {
  name: string;
  pin: string;
  identity: Identity;
  devices: PairedComputer[];
  save: (devices: PairedComputer[]) => Promise<void>;
  history: (id: string, cursor?: string) => Promise<SharedHistory>;
  changed: () => void;
}

export class ComputerHost {
  private readonly peers = new Set<Peer>();
  private readonly devices = new Map<string, PairedComputer>();
  private readonly server = createServer((_request, response) => response.writeHead(404).end());
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 65_536 });
  private enabled = false;
  private chats = new Map<string, SharedChat>();
  private revision = 0;
  private invitation?: { token: string; timer: NodeJS.Timeout; expiresAt: number };
  private pending?: PairingRequest & { peer: Peer };
  private writes = Promise.resolve();
  private closed = false;

  constructor(private readonly options: Options) {
    for (const device of options.devices) this.devices.set(device.id, device);
    this.server.on('upgrade', (request, networkSocket, head) => {
      if (
        this.closed ||
        this.peers.size >= 24 ||
        request.url !== SOCKET_PATH ||
        request.headers.origin !== undefined
      ) {
        networkSocket.destroy();
        return;
      }
      if (request.headers['sec-websocket-protocol'] !== PROTOCOL) {
        networkSocket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n');
        return;
      }
      this.sockets.handleUpgrade(request, networkSocket, head, (socket) => this.accept(socket));
    });
  }

  async listen(port: number): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve();
      });
    });
    return (this.server.address() as AddressInfo).port;
  }

  snapshot() {
    const pending = this.pending;
    return {
      devices: [...this.devices.values()],
      pending: pending ? { id: pending.id, name: pending.name, code: pending.code } : undefined,
    };
  }

  invite(address: Omit<ComputerAddress, 'pin' | 'name'>): string {
    if (!this.enabled || this.closed) throw new Error('Turn on Remote access to create an invite.');
    this.clearInvite('expired');
    const token = randomNonce();
    const timer = setTimeout(() => this.clearInvite('expired'), INVITE_LIFETIME);
    timer.unref();
    this.invitation = { token, timer, expiresAt: Date.now() + INVITE_LIFETIME };
    return makeInvite({ ...address, token, pin: this.options.pin, name: this.options.name });
  }

  private clearInvite(reason: string): void {
    clearTimeout(this.invitation?.timer);
    this.invitation = undefined;
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    this.options.changed();
    void this.end(pending.peer, reason);
  }

  private async end(peer: Peer, reason: string): Promise<void> {
    await peer.send?.({ type: 'refused', reason });
    peer.socket.close();
  }

  private accept(socket: WebSocket): void {
    const peer: Peer = { socket };
    this.peers.add(peer);
    const timeout = setTimeout(() => socket.terminate(), 12_000);
    timeout.unref();
    const handle = handleFor(this.options.pin);
    const hello = createHostHello(handle, this.options.identity);
    let channel: SecureChannel | undefined;
    socket.once('close', () => {
      clearTimeout(timeout);
      this.peers.delete(peer);
      if (this.pending?.peer === peer) {
        this.pending = undefined;
        this.options.changed();
      }
    });
    socketMessages(socket, async (value) => {
      if (!channel) {
        channel = await finishHostHello(handle, await hello, value);
        if (!this.peers.has(peer)) return;
        peer.send = secureSender(socket, channel);
        return;
      }
      const message = await channel.decrypt(value);
      if (!this.peers.has(peer) || !isRecord(message)) return;
      if (peer.id) {
        if (this.devices.has(peer.id)) await this.request(peer, message);
      } else if (!peer.pending) {
        await this.authenticate(peer, channel, message);
        clearTimeout(timeout);
      }
    });
    void hello
      .then(({ hello: message }) => {
        if (this.peers.has(peer)) socket.send(JSON.stringify(message));
      })
      .catch(() => socket.terminate());
  }

  private async authenticate(peer: Peer, channel: SecureChannel, message: Record<string, unknown>) {
    if (
      message.type !== 'auth' ||
      typeof message.name !== 'string' ||
      message.name.length > 80 ||
      typeof message.signature !== 'string' ||
      message.signature.length !== 86
    ) {
      peer.socket.terminate();
      return;
    }
    const key = publicKey(message.publicKey);
    const valid = await verifyIdentity(key, channel.challenge, message.signature);
    if (!valid || !this.peers.has(peer)) {
      peer.socket.terminate();
      return;
    }
    const id = await fingerprint(key);
    if (!this.peers.has(peer) || this.closed) return;
    const saved = this.devices.get(id);
    if (message.token === undefined) {
      if (!saved) await this.end(peer, 'revoked');
      else {
        saved.lastSeenAt = Date.now();
        this.options.changed();
        await this.authorize(peer, saved);
      }
      return;
    }
    if (
      !this.enabled ||
      !this.invitation ||
      this.invitation.expiresAt <= Date.now() ||
      message.token !== this.invitation.token
    ) {
      await this.end(peer, 'expired');
      return;
    }
    if (this.pending || this.devices.size >= 20) {
      await this.end(peer, 'busy');
      return;
    }
    const name = message.name.trim() || 'Mac';
    const code = String(randomInt(1_000_000)).padStart(6, '0').replace(/^(...)/, '$1 ');
    peer.pending = { id, name, lastSeenAt: Date.now() };
    this.pending = { id: randomNonce(), name, code, peer };
    await peer.send?.({ type: 'waiting', name: this.options.name, code });
    if (this.pending?.peer === peer) this.options.changed();
  }

  private serialize(work: () => Promise<void>): Promise<void> {
    const job = this.writes.then(work);
    this.writes = job.catch(() => undefined);
    return job;
  }

  decide(id: string, allow: boolean): Promise<void> {
    return this.serialize(async () => {
      const pending = this.pending;
      if (pending?.id !== id || !this.enabled || !this.invitation || this.closed) return;
      const { peer } = pending;
      const device = peer.pending;
      if (!device || !this.peers.has(peer) || this.invitation.expiresAt <= Date.now()) return;
      if (!allow) {
        this.clearInvite('denied');
        return;
      }
      const invitation = this.invitation;
      const next = new Map(this.devices).set(device.id, device);
      await this.options.save([...next.values()]);
      if (this.closed || this.invitation !== invitation || this.pending !== pending || !this.enabled) {
        await this.options.save([...this.devices.values()]);
        return;
      }
      this.devices.set(device.id, device);
      this.pending = undefined;
      this.clearInvite('expired');
      this.options.changed();
      await this.authorize(peer, device);
    });
  }

  revoke(id: string): Promise<void> {
    if (!this.devices.delete(id)) return Promise.resolve();
    for (const peer of this.peers) {
      if (peer.id === id) {
        peer.id = undefined;
        peer.watch = undefined;
        void this.end(peer, 'revoked');
      }
    }
    this.options.changed();
    return this.serialize(() => this.options.save([...this.devices.values()]));
  }

  private authenticated(peer: Peer): boolean {
    return !this.closed && !!peer.id && this.devices.has(peer.id) && this.peers.has(peer);
  }

  private permitted(peer: Peer, id: string): boolean {
    return this.authenticated(peer) && this.enabled && this.chats.has(id);
  }

  private async authorize(peer: Peer, device: PairedComputer): Promise<void> {
    if (!this.peers.has(peer)) return;
    peer.id = device.id;
    peer.pending = undefined;
    await peer.send?.({ type: 'paired', name: this.options.name }, () => this.authenticated(peer));
    await this.catalog(peer);
  }

  private async catalog(peer: Peer): Promise<void> {
    if (!this.authenticated(peer)) return;
    const revision = this.revision;
    const current = () => this.authenticated(peer) && revision === this.revision;
    const send = peer.send;
    if (!send) return;
    await send({ type: 'catalog.start', paused: !this.enabled }, current);
    for (const chat of this.chats.values()) {
      if (!current()) return;
      await send({ type: 'catalog.chat', chat }, () => current() && this.permitted(peer, chat.appSessionId));
    }
    await send({ type: 'catalog.end' }, current);
  }

  private async request(peer: Peer, message: Record<string, unknown>): Promise<void> {
    if (message.type === 'unwatch') {
      peer.watch = undefined;
      return;
    }
    if (message.type !== 'watch' && message.type !== 'older') return;
    const { id, request } = message;
    if (typeof id !== 'string' || typeof request !== 'string' || request.length > 64) return;
    if (!this.permitted(peer, id)) {
      await peer.send?.({ type: 'unavailable', request }, () => this.authenticated(peer));
      return;
    }
    const cursor = peer.watch?.id === id ? peer.watch.cursor : undefined;
    if (message.type === 'older' && !cursor) return;
    const watch: Watch = { id, request };
    peer.watch = watch;
    const current = () => peer.watch === watch && this.permitted(peer, id);
    try {
      const history = await this.options.history(id, message.type === 'older' ? cursor : undefined);
      if (!current()) return;
      for (const text of history.messages) {
        for (const chunk of textFrames(text)) {
          if (!current()) return;
          await peer.send?.({ type: 'history.text', request, text: chunk }, current);
        }
      }
      watch.cursor = history.olderCursor;
      await peer.send?.({ type: 'history.end', request, older: !!watch.cursor }, current);
    } catch {
      if (current()) await peer.send?.({ type: 'history.error', request }, current);
    }
  }

  update(update: SessionPush): void {
    if (this.closed) return;
    if (update.type === 'access') {
      this.enabled = update.enabled;
      this.chats = new Map(update.chats.map((chat) => [chat.appSessionId, chat]));
      this.revision++;
      if (!this.enabled) this.clearInvite('paused');
      for (const peer of this.peers) {
        if (peer.watch && !this.permitted(peer, peer.watch.id)) peer.watch = undefined;
        void this.catalog(peer);
      }
      return;
    }
    if (update.type === 'chat') {
      const id = update.chat.appSessionId;
      if (!this.chats.has(id)) return;
      this.chats.set(id, update.chat);
      for (const peer of this.peers) {
        if (this.permitted(peer, id))
          void peer.send?.({ type: 'chat', chat: update.chat }, () => this.permitted(peer, id));
      }
      return;
    }
    for (const peer of this.peers) {
      const watch = peer.watch;
      if (watch?.id === update.id && this.permitted(peer, update.id)) {
        for (const text of textFrames(update.text)) {
          void peer.send?.(
            { type: 'text', request: watch.request, text },
            () => peer.watch === watch && this.permitted(peer, update.id),
          );
        }
      }
    }
  }

  close(): void {
    this.closed = true;
    this.clearInvite('paused');
    for (const { socket } of this.peers) socket.terminate();
    this.sockets.close();
    this.server.close();
  }
}
