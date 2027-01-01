import { promptFileRange, type PromptFileBlock } from '@droidex/protocol';
import {
  accessSync,
  closeSync,
  constants,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import { basename, resolve } from 'node:path';
import type {
  ImageBlockParam,
  TextBlockParam,
} from '@anthropic-ai/sdk/resources/messages/messages.js';

import { imageExtension, imageLongestSide } from '../../imageSignature.js';
import {
  buildClaudeUserMessageContent,
  MAX_CLAUDE_IMAGE_BYTES,
  type TurnAttachment,
} from '../turnAttachments.js';

// Claude Code opens a text file a message names up to this size.
const MAX_OPENED_TEXT_BYTES = 256 * 1024;
const PICTURE_NAME = /\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?)$/i;

interface Outgoing {
  texts: TextBlockParam[];
  images: ImageBlockParam[];
  unsent: string[];
}

// Only the sender knows which spaces (including " @") belong to a path.
export function claudeUserContent(
  prompt: string,
  cwd: string,
  attachments?: readonly TurnAttachment[],
  fileBlocks?: readonly PromptFileBlock[],
  // A Project lead has no tool to open a file with, so what it should read has to
  // come with the message. It says whether this one starts a turn or joins one.
  leadTurn?: 'start' | 'steer',
): ReturnType<typeof buildClaudeUserMessageContent> {
  if (!fileBlocks?.length) return buildClaudeUserMessageContent(prompt, attachments);
  const out: Outgoing = { texts: [], images: [], unsent: [] };
  let text = '';
  let cursor = 0;
  for (const block of fileBlocks) {
    const range = promptFileRange(prompt, block);
    if (!range || range.start < cursor) continue;
    const { start, end } = range;
    text += prompt.slice(cursor, start);
    cursor = end;
    text += block.paths.map((path) => sendFile(path, cwd, leadTurn, out)).join(' ');
  }
  text += prompt.slice(cursor);
  const built = buildClaudeUserMessageContent(text, attachments);
  const { content } = built;
  const notices = [...out.unsent, ...built.notices];
  const [words, ...pictures] =
    typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;
  const files = [...out.texts, ...out.images];
  if (files.length + pictures.length === 0) return { content, notices };
  // It opens the other files only when the message ends in its words.
  return { content: [...files, ...pictures, words], notices };
}

// Claude Code before 2.1.358 or so shrinks a picture only in a message that starts a
// turn. Steered unshrunk, one fails over 5 MB (base64), or over a side limit that drops
// once a request holds more than 20 pictures; Anthropic's vision guide calls 3000 px safe.
const MAX_STEERED_PICTURE_CHARS = 5 * 1024 * 1024;
const MAX_STEERED_PICTURE_SIDE = 3000;

export function hasOversizedPicture(
  content: ReturnType<typeof buildClaudeUserMessageContent>['content'],
): boolean {
  return (
    typeof content !== 'string' &&
    content.some(
      (block) =>
        block.type === 'image' &&
        block.source.type === 'base64' &&
        (block.source.data.length > MAX_STEERED_PICTURE_CHARS ||
          imageLongestSide(Buffer.from(block.source.data, 'base64')) > MAX_STEERED_PICTURE_SIDE),
    )
  );
}

// Adds what one attached file needs to `out`, and returns how the words name it.
function sendFile(
  path: string,
  cwd: string,
  leadTurn: 'start' | 'steer' | undefined,
  out: Outgoing,
): string {
  const mention = `@${path}`;
  const file = resolve(cwd, path);
  if (!isReadable(file)) {
    out.unsent.push(
      `Could not read "${basename(path)}", so it was not sent. Check that the file still exists and can be opened, then attach it again.`,
    );
    return mention;
  }
  // Claude Code opens a picture a message names only up to 256 KB, and only in a message
  // that starts a turn, not one steered into it. So a picture goes with the message itself,
  // and its path stays unquoted so that it is not opened a second time.
  const image = imageBlock(file);
  if (image) {
    out.images.push(image);
    return mention;
  }
  // Claude Code stops at a space outside quotes, and at "#" even inside them.
  const hasSpace = /\s/.test(path);
  const opens = !path.includes('#') && !(hasSpace && path.includes('"'));
  const quoted = opens && hasSpace ? `@"${path}"` : mention;
  if (PICTURE_NAME.test(path)) {
    out.unsent.push(
      `Only the path of "${basename(path)}" was sent, not the picture. It may be damaged, over 50 MB, or not a PNG, JPEG, GIF or WebP. Save it as one of those and attach it again.`,
    );
    return quoted;
  }
  if (leadTurn && (leadTurn === 'steer' || !opens || isOverOpenedSize(file))) {
    if (addText(path, file, out)) return mention;
  }
  if (leadTurn === 'steer') {
    out.unsent.push(
      `Only the path of "${basename(path)}" was sent, because a Project lead cannot open it while it is working. Send it again when the lead is idle.`,
    );
    return quoted;
  }
  if (!opens)
    out.unsent.push(
      `Only the path of "${basename(path)}" was sent, because Claude Code cannot open a path with # or a quote mark in it. Rename the file or its folder, then attach it again.`,
    );
  return quoted;
}

function isReadable(file: string): boolean {
  try {
    accessSync(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function imageBlock(path: string): ImageBlockParam | undefined {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_CLAUDE_IMAGE_BYTES) return;
    const bytes = readFileSync(path);
    const type = imageExtension(bytes)?.slice(1).replace('jpg', 'jpeg');
    if (!type) return;
    const mediaType = `image/${type}` as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
    return {
      type: 'image',
      source: { type: 'base64', media_type: mediaType, data: bytes.toString('base64') },
    };
  } catch {
    // A folder, or a file that went away since it was checked.
    return;
  }
}

function isOverOpenedSize(path: string): boolean {
  try {
    return statSync(path).size > MAX_OPENED_TEXT_BYTES;
  } catch {
    return false;
  }
}

// The start of a UTF-8 text file, as a reminder block: the chat and an imported
// transcript both leave those out of what the user typed.
function addText(path: string, file: string, out: Outgoing): boolean {
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return false;
    const head = Buffer.alloc(Math.min(stat.size, MAX_OPENED_TEXT_BYTES));
    const handle = openSync(file, 'r');
    try {
      readSync(handle, head);
    } finally {
      closeSync(handle);
    }
    if (head.includes(0)) return false;
    const cut = stat.size > head.length;
    // Streaming holds back a character the cut split in two.
    const words = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: cut });
    const where = cut
      ? `\n[Cut here, at line ${String(words.split('\n').length)}: these are the first 256 KB of ${String(Math.ceil(stat.size / 1024))} KB. The rest was not sent.]`
      : '';
    out.texts.push({
      type: 'text',
      text: `<system-reminder>\nContents of the attached file ${file}:\n${words}${where}\n</system-reminder>`,
    });
    if (cut)
      out.unsent.push(
        `"${basename(path)}" is too long to send whole. Claude got only its first 256 KB.`,
      );
    return true;
  } catch {
    // Not UTF-8 text, a folder, or a file that went away since it was checked.
    return false;
  }
}
