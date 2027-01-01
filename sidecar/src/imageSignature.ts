// The first bytes of the image formats the app can show, so bytes that are not
// an image are reported instead of written out as a file nothing can open. A RIFF
// container is only WebP when it says so at offset 8; the same header fronts
// WAV and AVI.
const SIGNATURES: { extension: string; bytes: number[]; at?: number }[] = [
  { extension: '.png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { extension: '.jpg', bytes: [0xff, 0xd8, 0xff] },
  { extension: '.gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { extension: '.webp', bytes: [0x52, 0x49, 0x46, 0x46] },
  { extension: '.webp', bytes: [0x57, 0x45, 0x42, 0x50], at: 8 },
];

// The longer side in pixels of a PNG, JPEG, GIF or WebP, or 0 when its header is cut
// short or damaged.
export function imageLongestSide(bytes: Buffer): number {
  const type = imageExtension(bytes);
  if (type === '.png' && bytes.length >= 24)
    return Math.max(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (type === '.gif' && bytes.length >= 10)
    return Math.max(bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  if (type === '.webp' && bytes.length >= 30) {
    const chunk = bytes.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return 1 + Math.max(bytes.readUIntLE(24, 3), bytes.readUIntLE(27, 3));
    if (chunk === 'VP8L') {
      const bits = bytes.readUInt32LE(21);
      return 1 + Math.max(bits & 0x3fff, (bits >>> 14) & 0x3fff);
    }
    return Math.max(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
  }
  if (type !== '.jpg') return 0;
  // A JPEG states its size in a start-of-frame segment, behind any metadata.
  for (let at = 2; at + 9 <= bytes.length && bytes[at] === 0xff; ) {
    const marker = bytes.readUInt8(at + 1);
    if (marker === 0xff) at += 1;
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return Math.max(bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 7));
    else at += 2 + bytes.readUInt16BE(at + 2);
  }
  return 0;
}

// The extension the bytes themselves call for, or undefined when they are not
// an image this build can show.
export function imageExtension(bytes: Buffer): string | undefined {
  const matches = (signature: (typeof SIGNATURES)[number]) =>
    signature.bytes.every((byte, index) => bytes[(signature.at ?? 0) + index] === byte);
  const riff = SIGNATURES.find((signature) => signature.at === undefined && matches(signature));
  if (riff?.extension !== '.webp') return riff?.extension;
  // RIFF alone is a container, not a picture.
  return SIGNATURES.some((signature) => signature.at === 8 && matches(signature))
    ? '.webp'
    : undefined;
}
