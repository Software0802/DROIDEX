import type {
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
