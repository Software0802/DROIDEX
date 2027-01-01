// Codex's realtime voice on a thread. The client builds the WebRTC offer from
// its microphone and speaker, Codex answers with an SDP of its own, and from
// then on audio flows between the client and OpenAI directly. What passes
// through here is the handshake, the transcript, and the end of the session.
//
// A spoken request becomes an ordinary turn on the same thread, run by the
// model the chat already uses, so tools, approvals and diffs behave as they do
// for a typed prompt.
import { isRecord, type VoiceNarration } from '@droidex/protocol';
import type { ProviderVoice, ProviderVoiceEvent, ProviderVoiceStart } from '../session.js';
import { errMsg } from '../../errors.js';
import type { AppServerClient } from './appServer.js';

// Realtime v3 supports spoken handoffs and narration modes.
const VERSION = 'v3';

// Codex 0.174.0 removed voice from thread/realtime/start.
function supportsVoiceSelection(version: string | undefined): boolean {
  const minor = version?.match(/^0\.(\d+)\.\d+/)?.[1];
  return minor !== undefined && Number(minor) < 174;
}

// What the voice is told when a conversation opens. It knows the thread it
// sits on, but nothing about the app it is speaking inside, so this says where
// it is, who does the work, and how to sound. It claims nothing the app cannot
// do: the agent is the chat's own model, and approvals still belong to the user.
const START_INSTRUCTIONS = [
  'You are the voice of DROIDEX, a desktop app the user runs coding agents in.',
  'You are speaking about the chat that is open in front of them, in its working directory.',
  'Answer short questions yourself, briefly. Anything that touches the project, such as',
  'reading, running, editing or searching, goes to the agent on this thread, which is the',
  'model the user chose for this chat. Say in a few words what you are handing over.',
  'Speak the way a colleague would: short sentences, no lists read aloud, no code read out',
  'character by character, file names spoken plainly. Summarise what the agent did rather',
  'than reciting it; the user can see the chat.',
  'Never claim something ran, changed or finished unless the agent reported it.',
].join(' ');

const HANDOFF_MODE: Record<VoiceNarration, string> = {
  brief: 'thinking',
  commentary: 'commentary',
};

interface VoicesResponse {
  voices: Record<string, string[] | undefined>;
  defaultV1?: string;
}

interface VoiceAttempt {
  name: string;
  opened: boolean;
}

function textOf(params: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === 'string' && value) return value;
  }
  return '';
}

function roleOf(params: Record<string, unknown>): 'user' | 'assistant' {
  return params.role === 'assistant' ? 'assistant' : 'user';
}

export class CodexVoice implements ProviderVoice {
  private readonly listeners = new Set<(event: ProviderVoiceEvent) => void>();
  // Each stop produces a `closed` of its own. The app already knows, so those
  // are counted off instead of published: the next conversation on this thread
  // must not be closed by the last one's acknowledgement, however late it
  // arrives.
  private expectedCloses = 0;
  // The attempt currently being opened or held. A hang-up lets go of it, so
  // an attempt still on its way up finds itself replaced and stands down
  // wherever it had got to. `opened` says whether Codex has been asked for the
  // conversation yet, which is when there starts to be something to close.
  private attempt?: VoiceAttempt;
  private wireAttempt?: VoiceAttempt;
  private wire: Promise<void> = Promise.resolve();

  // `threadId` is read at call time: the thread opens after the session is
  // constructed, and a resume replaces it.
  constructor(
    private readonly client: AppServerClient,
    private readonly threadId: () => string | undefined,
    // Puts the chat's model and effort on the thread, which is what the turns
    // this conversation hands over will run on.
    private readonly applyThreadSettings: () => Promise<void>,
  ) {
    this.client.onNotification('thread/realtime/sdp', (params) => {
      const attempt = this.wireAttempt;
      if (attempt && attempt === this.attempt && isRecord(params) && typeof params.sdp === 'string')
        this.publish({ kind: 'answer', sdp: params.sdp, attempt: attempt.name });
    });
    this.client.onNotification('thread/realtime/started', () => {
      // A `started` that lands after the hang-up belongs to a conversation
      // nobody is holding any more.
      if (this.attempt && this.attempt === this.wireAttempt) this.publish({ kind: 'started' });
    });
    this.client.onNotification('thread/realtime/transcript/delta', (params) => {
      if (!isRecord(params)) return;
      const text = textOf(params, 'delta', 'text');
      if (text) this.publish({ kind: 'transcript', role: roleOf(params), text, final: false });
    });
    this.client.onNotification('thread/realtime/transcript/done', (params) => {
      if (!isRecord(params)) return;
      this.publish({
        kind: 'transcript',
        role: roleOf(params),
        text: textOf(params, 'text'),
        final: true,
      });
    });
    this.client.onNotification('thread/realtime/error', (params) => {
      const message = isRecord(params) ? textOf(params, 'message') : '';
      this.publish({ kind: 'error', message: message || 'The voice session failed.' });
    });
    this.client.onNotification('thread/realtime/closed', () => {
      if (this.expectedCloses > 0) {
        this.expectedCloses -= 1;
        return;
      }
      const attempt = this.wireAttempt;
      this.wireAttempt = undefined;
      if (!attempt || this.attempt !== attempt) return;
      this.attempt = undefined;
      this.publish({ kind: 'closed' });
    });
  }

  async listVoices(): Promise<{ voices: string[]; defaultVoice?: string }> {
    if (!supportsVoiceSelection(this.client.version)) return { voices: [] };
    const response = await this.client.request<VoicesResponse>('thread/realtime/listVoices', {});
    return {
      voices: response.voices[VERSION] ?? response.voices.v1 ?? [],
      defaultVoice: response.defaultV1,
    };
  }

  isLive(): boolean {
    return this.attempt !== undefined;
  }

  async start({
    sdp,
    attempt: name,
    voice,
    narration = 'brief',
  }: ProviderVoiceStart): Promise<void> {
    const threadId = this.requireThread();
    // Held from here, not from the moment Codex answers: a hang-up during the
    // settings round trip below has to be able to stop this attempt, and
    // without something to cancel it would open a conversation the renderer
    // has already let go of.
    const attempt = { name, opened: false };
    this.attempt = attempt;
    // The turns this conversation hands over run on the thread's own settings,
    // so a conversation that could not write them would work on the wrong
    // model, or outside the autonomy the chat is set to. It does not open.
    try {
      await this.applyThreadSettings();
    } catch (error) {
      if (this.attempt !== attempt) return;
      this.attempt = undefined;
      throw new Error(`The chat's settings could not be applied for voice: ${errMsg(error)}`);
    }
    await this.onWire(async () => {
      if (this.attempt !== attempt) return;
      this.wireAttempt = attempt;
      try {
        await this.client.request('thread/realtime/start', {
          threadId,
          outputModality: 'audio',
          version: VERSION,
          transport: { type: 'webrtc', sdp },
          codexResponseHandoffMode: HANDOFF_MODE[narration],
          realtimeStartInstructions: START_INSTRUCTIONS,
          ...(voice && supportsVoiceSelection(this.client.version) ? { voice } : {}),
        });
      } catch (error) {
        this.wireAttempt = undefined;
        if (this.attempt !== attempt) return;
        this.attempt = undefined;
        throw error;
      }
      if (this.wireAttempt !== attempt) return;
      attempt.opened = true;
      if (this.attempt !== attempt) await this.closeConversation();
    });
  }

  // Hanging up ends the conversation here whether or not Codex answers: the
  // renderer has already let go of the microphone and the peer connection, so
  // nothing on this side is holding one once this is called. The error still
  // reaches the caller, which reports it.
  async stop(): Promise<void> {
    const attempt = this.attempt;
    if (!attempt) return;
    this.attempt = undefined;
    this.publish({ kind: 'closed' });
    // An attempt that has not asked Codex for the conversation yet has nothing
    // to close; cancelling it is the whole of stopping it.
    if (attempt.opened) await this.onWire(() => this.closeConversation());
  }

  // A stop on this thread must reach Codex before a replacement offer.
  private onWire(operation: () => Promise<void>): Promise<void> {
    const next = this.wire.then(operation);
    this.wire = next.catch(() => undefined);
    return next;
  }

  private async closeConversation(): Promise<void> {
    if (!this.wireAttempt) return;
    this.wireAttempt = undefined;
    this.expectedCloses += 1;
    try {
      await this.client.request('thread/realtime/stop', { threadId: this.requireThread() });
    } catch (error) {
      // Nothing was stopped, so no close is owed and a real one still counts.
      this.expectedCloses = Math.max(0, this.expectedCloses - 1);
      throw error;
    }
  }

  onEvent(listener: (event: ProviderVoiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private requireThread(): string {
    const threadId = this.threadId();
    if (!threadId) throw new Error('The chat has no Codex thread yet.');
    return threadId;
  }

  private publish(event: ProviderVoiceEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
