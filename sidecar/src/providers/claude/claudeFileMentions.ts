import { promptFileRange, type PromptFileBlock } from '@droidex/protocol';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { ImageBlockParam } from '@anthropic-ai/sdk/resources/messages/messages.js';

import { imageExtension } from '../../imageSignature.js';
import {
  buildClaudeUserMessageContent,
  MAX_NATIVE_IMAGE_BYTES,
  type TurnAttachment,
} from '../turnAttachments.js';

// Only the sender knows which spaces (including " @") belong to a path.
export function claudeUserContent(
  prompt: string,
  cwd: string,
  attachments?: readonly TurnAttachment[],
  fileBlocks?: readonly PromptFileBlock[],
): ReturnType<typeof buildClaudeUserMessageContent> {
  if (!fileBlocks?.length) return buildClaudeUserMessageContent(prompt, attachments);
  const images: ImageBlockParam[] = [];
  const unsent: string[] = [];
  let text = '';
  let cursor = 0;
  for (const block of fileBlocks) {
    const range = promptFileRange(prompt, block);
    if (!range || range.start < cursor) continue;
    const { start, end } = range;
    text += prompt.slice(cursor, start);
    cursor = end;
    text += block.paths
      .map((path) => {
        const mention = `@${path}`;
        const file = resolve(cwd, path);
        if (!isReadable(file)) {
          unsent.push(
            `Could not read "${basename(path)}", so it was not sent. Check that the file still exists and can be opened, then attach it again.`,
          );
          return mention;
        }
        // Claude Code opens a picture a message names only up to 256 KB, and only in a message that
        // starts a turn, not one steered into it. So a picture goes with the message itself.
        const image = imageBlock(file);
        images.push(...image);
        if (image.length > 0) return mention;
        // Claude Code stops at a space outside quotes, and at "#" even inside them.
        const hasSpace = /\s/.test(path);
        if (!path.includes('#') && !(hasSpace && path.includes('"')))
          return hasSpace ? `@"${path}"` : mention;
        unsent.push(
          `Only the path of "${basename(path)}" was sent, because Claude Code cannot open a path with # or a quote mark in it. Rename the file or its folder, then attach it again.`,
        );
        return mention;
      })
      .join(' ');
  }
  text += prompt.slice(cursor);
  const built = buildClaudeUserMessageContent(text, attachments);
  const { content } = built;
  const notices = [...unsent, ...built.notices];
  const [words, ...pictures] =
    typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;
  if (images.length + pictures.length === 0) return { content, notices };
  // It opens the other files only when the message ends in its words.
  return { content: [...images, ...pictures, words], notices };
}

function isReadable(file: string): boolean {
  try {
    accessSync(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function imageBlock(path: string): ImageBlockParam[] {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_NATIVE_IMAGE_BYTES) return [];
    const bytes = readFileSync(path);
    if (bytes.length > MAX_NATIVE_IMAGE_BYTES) return [];
    const type = imageExtension(bytes)?.slice(1).replace('jpg', 'jpeg');
    if (!type) return [];
    const mediaType = `image/${type}` as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
    return [
      {
        type: 'image',
        source: { type: 'base64', media_type: mediaType, data: bytes.toString('base64') },
      },
    ];
  } catch {
    // A folder, or a file that went away since it was checked.
    return [];
  }
}
