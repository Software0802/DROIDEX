import type { SessionLifecycle } from './SessionLifecycle.js';
import type { SessionSimulator } from './SessionSimulator.js';
import type { projectUserTurn } from './projects/projectSessionTools.js';
import { isSlashCommand } from './providers/catalog.js';
import type { TurnAttachment } from './providers/turnAttachments.js';
import type {
  ClientCommand,
  PromptFileBlock,
  ResponseFormat,
  ServerEvent,
  SessionSummary,
} from '@droidex/protocol';
import { APP_PROMPT_SUFFIX, assertValidResponseFormat, formatAppPrompt } from './appPrompt.js';
import { SIDE_CHAT_SUFFIX, formatSideChatPrompt } from './sideChatPrompt.js';
import { harnessCommand } from './providers/codex/codexTurn.js';

export interface FramedPrompt {
  text: string;
  fileBlock?: PromptFileBlock;
}

export function unsentPromptReporter(
  { appSessionId, requestId }: { appSessionId: string; requestId?: string },
  emit: (event: ServerEvent) => void,
) {
  if (!requestId) return undefined;
  return {
    onUnsent: () => {
      emit({
        type: 'error',
        code: 'session.send_failed',
        appSessionId,
        requestId,
        message: 'The message was not sent.',
        recoverable: true,
      });
    },
  };
}

/** Frame the request and shift its file list by exactly the guidance appended to it. */
export function sessionPrompt(
  summary: SessionSummary | undefined,
  text: string,
  { responseFormat, fileBlock }: { responseFormat?: ResponseFormat; fileBlock?: PromptFileBlock },
): FramedPrompt {
  // Native Codex commands must reach the harness without any formatting prefixes.
  if (summary?.provider === 'codex' && harnessCommand(text)) return { text, fileBlock };
  assertValidResponseFormat(responseFormat);
  const framed = (prompt: string, suffix: string) => ({
    text: prompt,
    fileBlock: fileBlock && { paths: fileBlock.paths, after: fileBlock.after + suffix.length },
  });
  if (responseFormat) return framed(formatAppPrompt(text), APP_PROMPT_SUFFIX);
  if (summary?.lineage?.kind === 'side')
    return framed(formatSideChatPrompt(text), SIDE_CHAT_SUFFIX);
  return { text, fileBlock };
}
/** Sends what the user wrote with what their command carries, and the simulator they look at. */
export function sendFromUser(
  lifecycle: Pick<SessionLifecycle, 'send' | 'stopCount'>,
  simulator: Pick<SessionSimulator, 'sendWithPicture'>,
  cmd: Extract<ClientCommand, { type: 'session.send' | 'design.sendPrompt' }>,
  { text: prompt, fileBlock }: FramedPrompt,
  sender: Parameters<SessionLifecycle['send']>[5],
  files: readonly TurnAttachment[] = [],
  project?: ReturnType<typeof projectUserTurn>,
): Promise<void> {
  const { appSessionId, mentions, canvasContext, withoutSimulator } = cmd;
  const stops = lifecycle.stopCount(appSessionId);
  // A harness takes a slash command by itself: a picture would only get in its way.
  const takesPicture = !withoutSimulator && !isSlashCommand(prompt);
  const ready = project?.prepare();
  const send = async (picture?: TurnAttachment) => {
    if (ready) await ready;
    // A Stop takes back whatever was about to be sent.
    if (lifecycle.stopCount(appSessionId) !== stops) {
      sender?.onUnaccepted?.();
      return;
    }
    await lifecycle.send(
      appSessionId,
      project ? project.frame(prompt) : prompt,
      mentions,
      'steerId' in cmd ? cmd.steerId : undefined,
      canvasContext,
      { ...sender, fileBlocks: fileBlock && [fileBlock] },
      picture ? [...files, picture] : files,
    );
  };
  return simulator.sendWithPicture(appSessionId, takesPicture, send, ready);
}
