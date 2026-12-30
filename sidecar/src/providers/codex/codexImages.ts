// A generated image only survives a restart as a file: the transcript keeps the
// path, and the renderer loads it through the app's local image scheme. Codex
// either saved the file itself (`savedPath`) or handed back the bytes encoded in
// `result`, so this settles on one copy inside the profile either way.
import { promptFileRange, type PromptFileBlock } from '@droidex/protocol';
import { accessSync, constants, copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

import { providerSessionsDir } from '../../droidexPaths.js';
import { errMsg } from '../../errors.js';
import { imageExtension } from '../../imageSignature.js';
import { buildCodexImageInputs, type TurnAttachment } from '../turnAttachments.js';
import { resetAtMillis, UsageLimitError } from '../usageLimit.js';

export interface GeneratedImage {
  id: string;
  result: string;
  savedPath?: string | null;
  failure?: { type: string; resetsAt?: number | null } | null;
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

export type TurnMedia = ReturnType<typeof turnMedia>;

// A Project lead cannot open files through its tools. Only the composer
// knows which paths were attached and which were typed as part of the prompt.
export function turnMedia(
  prompt: string,
  cwd: string,
  attachments?: readonly TurnAttachment[],
  fileBlocks?: readonly PromptFileBlock[],
) {
  const { inputs, notices } = buildCodexImageInputs(attachments);
  if (!fileBlocks?.length) return { attachments, inputs, notices };
  let cursor = 0;
  for (const block of fileBlocks) {
    const range = promptFileRange(prompt, block);
    if (!range || range.start < cursor) continue;
    cursor = range.end;
    for (const path of block.paths) {
      if (IMAGE_EXTENSIONS.has(extname(path).toLowerCase()))
        inputs.push({ type: 'localImage', path: resolve(cwd, path) });
    }
  }
  const seen = new Set<string>();
  const images = inputs.filter((image) => {
    if (image.type === 'image') return true;
    const path = image.path;
    if (seen.has(path)) return false;
    seen.add(path);
    try {
      accessSync(path, constants.R_OK);
      if (statSync(path).isFile()) return true;
    } catch {
      // A file can disappear between attachment and delivery.
    }
    notices.push(`Could not read "${basename(path)}". Check the file and attach it again.`);
    return false;
  });
  return { attachments, inputs: images, notices };
}

// The saved file's path, or the line to show in its place when there is no
// image to show.
export function generatedImage(appSessionId: string, item: GeneratedImage): string {
  if (item.failure) return failureText(item.failure.type);
  try {
    return item.savedPath
      ? copied(appSessionId, item.savedPath, item)
      : decoded(appSessionId, item);
  } catch (error) {
    return `Could not save the generated image: ${errMsg(error)}`;
  }
}

function copied(appSessionId: string, savedPath: string, item: GeneratedImage): string {
  const extension = extname(savedPath).toLowerCase();
  const target = imagePath(
    appSessionId,
    item.id,
    IMAGE_EXTENSIONS.has(extension) ? extension : '.png',
  );
  copyFileSync(savedPath, target);
  return target;
}

function decoded(appSessionId: string, item: GeneratedImage): string {
  const bytes = Buffer.from(item.result, 'base64');
  const extension = imageExtension(bytes);
  if (!extension) return 'Codex returned no image for this request.';
  const target = imagePath(appSessionId, item.id, extension);
  writeFileSync(target, bytes);
  return target;
}

function imagePath(appSessionId: string, itemId: string, extension: string): string {
  const directory = join(providerSessionsDir(), 'images');
  mkdirSync(directory, { recursive: true });
  return join(directory, `${safe(appSessionId)}-${safe(itemId)}${extension}`);
}

// The id reaches a file name, so anything outside this set is replaced rather
// than allowed to walk out of the directory.
function safe(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
}

export function imageUsageLimit(failure: GeneratedImage['failure']): UsageLimitError | undefined {
  if (failure?.type !== 'usageLimitExceeded') return undefined;
  const resetsAt = resetAtMillis(failure.resetsAt);
  return new UsageLimitError(failureText(failure.type), resetsAt === undefined ? {} : { resetsAt });
}

function failureText(type: string): string {
  return type === 'usageLimitExceeded'
    ? 'Image generation is over its usage limit on this account.'
    : `Image generation failed (${type}).`;
}
