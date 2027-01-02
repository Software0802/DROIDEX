import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_REMOTE_ATTACHMENTS_PER_MESSAGE,
  MAX_REMOTE_UPLOAD_BYTES,
  MAX_REMOTE_UPLOADS_PER_DEVICE,
  type RemoteUploadedAttachment,
} from '../../../packages/remote/src/computerA4.js';

const MAX_DEVICE_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_FILENAME_CHARS = 200;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const IMAGE_MIME_TO_EXT = new Map<string, string>([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

const FILE_MIME_TO_EXT = new Map<string, string>([
  ['text/plain', 'txt'],
  ['text/markdown', 'md'],
  ['text/csv', 'csv'],
  ['text/xml', 'xml'],
  ['application/xml', 'xml'],
  ['application/json', 'json'],
  ['application/pdf', 'pdf'],
  ['application/zip', 'zip'],
  ['application/octet-stream', 'bin'],
]);

const BLOCKED_EXTENSIONS = new Set([
  'exe',
  'bat',
  'cmd',
  'com',
  'msi',
  'scr',
  'pif',
  'vbs',
  'vbe',
  'wsf',
  'wsh',
  'ps1',
  'dll',
  'sys',
]);

class ComputerUploadError extends Error {
  readonly code = 'upload_rejected' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ComputerUploadError';
  }
}

function normalizeMime(raw: string): string {
  const base = raw.trim().toLowerCase().split(';', 1)[0]?.trim() ?? '';
  return base === 'image/jpg' ? 'image/jpeg' : base;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates and sanitizes an uploaded filename.
 * Explicitly REJECTS path traversal (`..`), directory separators (`/` or `\`),
 * drive letters / ADS (`:`), control chars, and Windows reserved device names.
 */
function validateAndSanitizeUploadFileName(rawName: unknown): string {
  if (typeof rawName !== 'string') {
    throw new ComputerUploadError('Attachment filename must be a string.');
  }
  if (!rawName || rawName.length > MAX_FILENAME_CHARS) {
    throw new ComputerUploadError('Attachment filename is empty or too long.');
  }
  if (hasControlChars(rawName)) {
    throw new ComputerUploadError('Attachment filename contains invalid control characters.');
  }
  if (rawName.includes('/') || rawName.includes('\\')) {
    throw new ComputerUploadError('Attachment filename cannot contain path separators.');
  }
  if (rawName.includes('..')) {
    throw new ComputerUploadError('Attachment filename cannot contain path traversal sequences.');
  }
  if (rawName.includes(':')) {
    throw new ComputerUploadError('Attachment filename cannot contain drive letters or colons.');
  }
  const trimmed = rawName.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.endsWith('.')) {
    throw new ComputerUploadError('Attachment filename is invalid.');
  }
  if (WINDOWS_RESERVED_NAME.test(trimmed)) {
    throw new ComputerUploadError('Attachment filename uses a reserved system device name.');
  }
  const ext = path.extname(trimmed).slice(1).toLowerCase();
  if (ext && BLOCKED_EXTENSIONS.has(ext)) {
    throw new ComputerUploadError(`Uploading .${ext} executable files is not allowed.`);
  }
  const sanitized = trimmed
    .replace(/[^\p{L}\p{N}\p{M} .()_@-]+/gu, '-')
    .replace(/^\.+/, '')
    .trim();
  if (
    !sanitized ||
    sanitized === '.' ||
    sanitized === '..' ||
    WINDOWS_RESERVED_NAME.test(sanitized)
  ) {
    throw new ComputerUploadError('Attachment filename is invalid after sanitization.');
  }
  return sanitized.slice(0, 120);
}

function matchesImageMagic(mime: string, buf: Buffer): boolean {
  if (mime === 'image/png') {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (mime === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/gif') {
    if (buf.length < 6) return false;
    const header = buf.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (mime === 'image/webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function resolveSafeExtension(kind: 'image' | 'file', mime: string, sanitizedName: string): string {
  if (kind === 'image') {
    const ext = IMAGE_MIME_TO_EXT.get(mime);
    if (!ext) {
      throw new ComputerUploadError(`Unsupported image MIME type: ${mime}`);
    }
    return ext;
  }
  const mapped = FILE_MIME_TO_EXT.get(mime);
  if (!mapped) {
    throw new ComputerUploadError(`Unsupported file MIME type: ${mime}`);
  }
  const nameExt = path.extname(sanitizedName).slice(1).toLowerCase();
  if (nameExt && /^[a-z0-9]{1,16}$/.test(nameExt) && !BLOCKED_EXTENSIONS.has(nameExt)) {
    return nameExt;
  }
  return mapped;
}

function decodeStrictBase64(rawBase64: string, maxBytes: number): Buffer {
  const compact = rawBase64.replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !BASE64_PATTERN.test(compact)) {
    throw new ComputerUploadError('Attachment payload is not valid base64.');
  }
  const estimatedBytes = Math.floor((compact.length * 3) / 4);
  if (estimatedBytes > maxBytes + 3) {
    throw new ComputerUploadError(`Attachment exceeds the ${String(maxBytes)} byte limit.`);
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length === 0) {
    throw new ComputerUploadError('Attachment payload is empty.');
  }
  if (buffer.length > maxBytes) {
    throw new ComputerUploadError(`Attachment exceeds the ${String(maxBytes)} byte limit.`);
  }
  return buffer;
}

async function ensureControlledDir(dir: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new ComputerUploadError(
      'Controlled attachment storage directory is not a real directory.',
    );
  }
  return fs.realpath(dir);
}

interface StoredUploadRecord extends RemoteUploadedAttachment {
  deviceId: string;
  hostPath: string;
  createdAt: number;
}

interface ComputerUploadsHostOptions {
  storeDir: string;
  maxFileBytes?: number;
  maxUploadsPerDevice?: number;
  maxTotalBytesPerDevice?: number;
  now?: () => number;
}

interface UploadAttachmentInput {
  appSessionId?: string;
  kind: 'image' | 'file';
  fileName: string;
  mimeType: string;
  dataBase64: string;
  sha256?: string;
}

interface ResolvedRemoteAttachment extends RemoteUploadedAttachment {
  hostPath: string;
}

export interface ComputerUploadsHost {
  upload(deviceId: string, input: UploadAttachmentInput): Promise<RemoteUploadedAttachment>;
  resolveForSend(
    deviceId: string,
    appSessionId: string | undefined,
    attachmentIds: readonly string[],
  ): Promise<ResolvedRemoteAttachment[]>;
  verifyQueuedAttachments(value: unknown): Promise<string[]>;
  revokeDevice(deviceId: string): void;
  revokeSession(appSessionId: string): void;
  getRecordForTest?(attachmentId: string): ResolvedRemoteAttachment | undefined;
}

/**
 * Manages remote image and file uploads into a controlled, content-addressed host
 * directory (`<storeDir>/objects/<sha256>.<ext>`), preventing directory traversal,
 * MIME spoofing, oversized transfers, and cross-device/cross-session attachment theft.
 */
export function createComputerUploadsHost(
  options: ComputerUploadsHostOptions,
): ComputerUploadsHost {
  const clock = options.now ?? Date.now;
  const maxFileBytes = options.maxFileBytes ?? MAX_REMOTE_UPLOAD_BYTES;
  const maxUploadsPerDevice = options.maxUploadsPerDevice ?? MAX_REMOTE_UPLOADS_PER_DEVICE;
  const maxTotalBytesPerDevice = options.maxTotalBytesPerDevice ?? MAX_DEVICE_TOTAL_BYTES;
  const records = new Map<string, StoredUploadRecord>();

  async function ensureObjectsDir(): Promise<string> {
    const storeReal = await ensureControlledDir(options.storeDir);
    return ensureControlledDir(path.join(storeReal, 'objects'));
  }

  function deviceUsage(deviceId: string): { count: number; bytes: number } {
    let count = 0;
    let bytes = 0;
    for (const record of records.values()) {
      if (record.deviceId === deviceId) {
        count += 1;
        bytes += record.sizeBytes;
      }
    }
    return { count, bytes };
  }

  async function upload(
    deviceId: string,
    input: UploadAttachmentInput,
  ): Promise<RemoteUploadedAttachment> {
    const fileName = validateAndSanitizeUploadFileName(input.fileName);
    const mimeType = normalizeMime(input.mimeType);
    const ext = resolveSafeExtension(input.kind, mimeType, fileName);
    const buffer = decodeStrictBase64(input.dataBase64, maxFileBytes);

    if (input.kind === 'image' && !matchesImageMagic(mimeType, buffer)) {
      throw new ComputerUploadError(
        `Uploaded image content does not match declared type ${mimeType}.`,
      );
    }

    const usage = deviceUsage(deviceId);
    if (usage.count >= maxUploadsPerDevice) {
      throw new ComputerUploadError(
        `Device upload limit (${String(maxUploadsPerDevice)} files) reached.`,
      );
    }
    if (usage.bytes + buffer.length > maxTotalBytesPerDevice) {
      throw new ComputerUploadError('Device upload storage quota exceeded.');
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    if (input.sha256 && input.sha256.toLowerCase() !== sha256) {
      throw new ComputerUploadError('Uploaded attachment SHA-256 checksum mismatch.');
    }

    const objectsDir = await ensureObjectsDir();
    const objectName = `${sha256}.${ext}`;
    const targetPath = path.join(objectsDir, objectName);
    if (path.dirname(path.resolve(targetPath)) !== objectsDir) {
      throw new ComputerUploadError('Resolved attachment path escaped controlled storage.');
    }

    try {
      await fs.writeFile(targetPath, buffer, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const stat = await fs.lstat(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new ComputerUploadError('Attachment object path is occupied by a non-file.');
      }
      const existingBytes = await fs.readFile(targetPath);
      const existingHash = crypto.createHash('sha256').update(existingBytes).digest('hex');
      if (existingHash !== sha256) {
        throw new ComputerUploadError('Stored attachment integrity mismatch.');
      }
    }

    const attachmentId = `att-${crypto.randomUUID()}`;
    const entry: StoredUploadRecord = {
      attachmentId,
      deviceId,
      ...(input.appSessionId ? { appSessionId: input.appSessionId } : {}),
      hostPath: targetPath,
      fileName,
      mimeType,
      kind: input.kind,
      sizeBytes: buffer.length,
      sha256,
      createdAt: clock(),
    };
    records.set(attachmentId, entry);

    return {
      attachmentId: entry.attachmentId,
      fileName: entry.fileName,
      mimeType: entry.mimeType,
      kind: entry.kind,
      sizeBytes: entry.sizeBytes,
      sha256: entry.sha256,
      ...(entry.appSessionId ? { appSessionId: entry.appSessionId } : {}),
    };
  }

  async function resolveForSend(
    deviceId: string,
    appSessionId: string | undefined,
    attachmentIds: readonly string[],
  ): Promise<ResolvedRemoteAttachment[]> {
    if (attachmentIds.length > MAX_REMOTE_ATTACHMENTS_PER_MESSAGE) {
      throw new ComputerUploadError(
        `At most ${String(MAX_REMOTE_ATTACHMENTS_PER_MESSAGE)} attachments can be sent in one message.`,
      );
    }
    const objectsDir = await ensureObjectsDir();
    const resolved: ResolvedRemoteAttachment[] = [];
    for (const attachmentId of attachmentIds) {
      const record = records.get(attachmentId);
      if (!record || record.deviceId !== deviceId) {
        throw new ComputerUploadError('Referenced attachment was not found or is not authorized.');
      }
      if (record.appSessionId && appSessionId && record.appSessionId !== appSessionId) {
        throw new ComputerUploadError('Referenced attachment belongs to a different session.');
      }
      const stat = await fs.lstat(record.hostPath).catch(() => null);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        throw new ComputerUploadError('Stored attachment is missing or invalid.');
      }
      const realPath = await fs.realpath(record.hostPath);
      if (path.dirname(realPath) !== objectsDir) {
        throw new ComputerUploadError('Stored attachment escaped controlled storage.');
      }
      const bytes = await fs.readFile(realPath);
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      if (digest !== record.sha256) {
        throw new ComputerUploadError('Stored attachment failed integrity verification.');
      }
      resolved.push({
        attachmentId: record.attachmentId,
        fileName: record.fileName,
        mimeType: record.mimeType,
        kind: record.kind,
        sizeBytes: record.sizeBytes,
        sha256: record.sha256,
        ...(record.appSessionId ? { appSessionId: record.appSessionId } : {}),
        hostPath: realPath,
      });
    }
    return resolved;
  }

  async function verifyQueuedAttachments(value: unknown): Promise<string[]> {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REMOTE_ATTACHMENTS_PER_MESSAGE) throw new ComputerUploadError('Stored attachments are invalid.');
    const objectsDir = await ensureObjectsDir();
    const paths: string[] = [];
    for (const item of value) {
      if (!item || typeof item !== 'object' || typeof item.hostPath !== 'string' || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256) || !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 1 || item.sizeBytes > maxFileBytes) throw new ComputerUploadError('Stored attachment metadata is invalid.');
      if (path.dirname(path.resolve(item.hostPath)) !== objectsDir || !path.basename(item.hostPath).startsWith(`${item.sha256}.`)) throw new ComputerUploadError('Stored attachment escaped controlled storage.');
      const stat = await fs.lstat(item.hostPath).catch(() => null);
      if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size !== item.sizeBytes) throw new ComputerUploadError('Stored attachment is missing or invalid.');
      const realPath = await fs.realpath(item.hostPath);
      if (path.dirname(realPath) !== objectsDir) throw new ComputerUploadError('Stored attachment escaped controlled storage.');
      const bytes = await fs.readFile(realPath);
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== item.sha256) throw new ComputerUploadError('Stored attachment failed integrity verification.');
      paths.push(realPath);
    }
    return paths;
  }

  function revokeDevice(deviceId: string): void {
    for (const [id, record] of records) {
      if (record.deviceId === deviceId) records.delete(id);
    }
  }

  function revokeSession(appSessionId: string): void {
    for (const [id, record] of records) {
      if (record.appSessionId === appSessionId) records.delete(id);
    }
  }

  return {
    upload,
    resolveForSend,
    verifyQueuedAttachments,
    revokeDevice,
    revokeSession,
    getRecordForTest(attachmentId: string): ResolvedRemoteAttachment | undefined {
      const record = records.get(attachmentId);
      if (!record) return undefined;
      return {
        attachmentId: record.attachmentId,
        fileName: record.fileName,
        mimeType: record.mimeType,
        kind: record.kind,
        sizeBytes: record.sizeBytes,
        sha256: record.sha256,
        ...(record.appSessionId ? { appSessionId: record.appSessionId } : {}),
        hostPath: record.hostPath,
      };
    },
  };
}
