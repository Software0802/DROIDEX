// Must mirror EXTENSION_BY_MIME in electron/attachments.cjs: at Original
// fidelity the pasted bytes are persisted untouched, so anything outside this
// list would be rejected at save time. Module-private: the public check is
// isPersistableMime below.
const PERSISTABLE_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// What Chromium can draw. Any other picture, such as an iPhone's HEIC, is attached as a plain file.
const DRAWABLE_IMAGE_MIMES = [
  ...PERSISTABLE_IMAGE_MIMES,
  'image/avif',
  'image/bmp',
  'image/svg+xml',
];

export function isDrawableImage(file: Blob): boolean {
  return DRAWABLE_IMAGE_MIMES.includes(file.type);
}

/** Reads the MIME type of a data URL, or undefined when it is not one. */
export function dataUrlMime(dataUrl: string): string | undefined {
  return /^data:([^;,]+)/.exec(dataUrl)?.[1];
}

/** True when the desktop attachment store can persist this MIME type as-is. */
export function isPersistableMime(mime: string | undefined): boolean {
  return mime !== undefined && PERSISTABLE_IMAGE_MIMES.includes(mime);
}
