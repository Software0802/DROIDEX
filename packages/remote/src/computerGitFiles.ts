import { isRecord } from './crypto';

export const COMPUTER_REMOTE_MAX_TEXT_FILE_BYTES = 1 * 1024 * 1024;
export const COMPUTER_REMOTE_MAX_DIFF_BYTES = 512 * 1024;
export const COMPUTER_REMOTE_MAX_STAGE_PATHS = 500;

export type ComputerGitFilesErrorCode =
  | 'path_not_authorized'
  | 'not_a_repo'
  | 'file_not_found'
  | 'binary_file'
  | 'file_too_large'
  | 'permission_denied'
  | 'git_identity_missing'
  | 'nothing_to_commit'
  | 'detached_head'
  | 'no_remote'
  | 'git_error'
  | 'gh_unavailable'
  | 'gh_error';

export type ComputerRemoteGitChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'type'
  | 'untracked'
  | 'conflicted';

export type ComputerRemoteGitDiffMode =
  | 'unstaged'
  | 'staged'
  | 'uncommitted'
  | 'branch'
  | 'worktree';

export type ComputerRemoteGitFileSection =
  | 'staged'
  | 'unstaged'
  | 'untracked'
  | 'conflicted'
  | 'branch';

export interface ComputerRemoteGitFileEntry {
  path: string;
  oldPath: string | null;
  status: ComputerRemoteGitChangeStatus;
  section: ComputerRemoteGitFileSection;
  additions: number;
  deletions: number;
  isBinary: boolean;
  isTooLarge: boolean;
  sizeBytes: number | null;
}

export interface ComputerRemoteGitIdentity {
  name: string | null;
  email: string | null;
}

export interface ComputerRemoteGitStatusResult {
  workspacePath: string;
  isRepo: boolean;
  repoRoot: string | null;
  branch: string | null;
  detached: boolean;
  headOid: string | null;
  headShort: string | null;
  upstream: string | null;
  baseRef: string | null;
  defaultBranch: string | null;
  ahead: number;
  behind: number;
  remotes: string[];
  isGitHub: boolean;
  gitIdentity: ComputerRemoteGitIdentity;
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
    branchChanged: number;
  };
  staged: ComputerRemoteGitFileEntry[];
  unstaged: ComputerRemoteGitFileEntry[];
  untracked: ComputerRemoteGitFileEntry[];
  conflicted: ComputerRemoteGitFileEntry[];
  branchBase: string | null;
  branchFiles: ComputerRemoteGitFileEntry[];
  truncated?: boolean;
}

export interface ComputerRemoteGitDiffResult {
  workspacePath: string;
  repoRoot: string;
  mode: ComputerRemoteGitDiffMode;
  baseRef: string | null;
  mergeBase: string | null;
  path: string | null;
  oldPath: string | null;
  status: ComputerRemoteGitChangeStatus | null;
  isBinary: boolean;
  isTooLarge: boolean;
  truncated: boolean;
  totalBytes: number;
  diff: string;
  files: ComputerRemoteGitFileEntry[];
}

export interface ComputerRemoteGitBranchDiffResult {
  workspacePath: string;
  repoRoot: string;
  branch: string | null;
  headOid: string | null;
  baseRef: string | null;
  mergeBase: string | null;
  ahead: number;
  behind: number;
  path: string | null;
  oldPath: string | null;
  isBinary: boolean;
  isTooLarge: boolean;
  truncated: boolean;
  totalBytes: number;
  diff: string;
  files: ComputerRemoteGitFileEntry[];
}

export type ComputerRemoteFileEol = 'lf' | 'crlf' | 'mixed' | 'none';
export type ComputerRemoteFileEncoding = 'utf-8' | 'utf-8-bom' | 'binary';

export interface ComputerRemoteFileVersion {
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface ComputerRemoteFileReadResult {
  workspacePath: string;
  relativePath: string;
  exists: boolean;
  editable: boolean;
  isBinary: boolean;
  isTooLarge: boolean;
  maxBytes: number;
  sizeBytes: number;
  mtimeMs: number;
  encoding: ComputerRemoteFileEncoding | null;
  eol: ComputerRemoteFileEol | null;
  content: string | null;
  version: ComputerRemoteFileVersion | null;
  reason?: 'binary_file' | 'file_too_large';
}

export interface ComputerRemoteFileWriteConflictCurrent {
  exists: boolean;
  sha256: string | null;
  sizeBytes: number | null;
  mtimeMs: number | null;
  isBinary: boolean;
  isTooLarge: boolean;
}

export type ComputerRemoteFileWriteResult =
  | {
      ok: true;
      workspacePath: string;
      relativePath: string;
      encoding: 'utf-8' | 'utf-8-bom';
      eol: ComputerRemoteFileEol;
      version: ComputerRemoteFileVersion;
    }
  | {
      ok: false;
      code: 'CONFLICT';
      reason: 'modified' | 'deleted' | 'already_exists';
      message: string;
      workspacePath: string;
      relativePath: string;
      expectedHash: string | null;
      current: ComputerRemoteFileWriteConflictCurrent;
    };

export interface ComputerRemoteGitStageResult {
  ok: true;
  workspacePath: string;
  repoRoot: string;
  stagedPaths: string[];
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
}

export interface ComputerRemoteGitCommitResult {
  ok: true;
  workspacePath: string;
  repoRoot: string;
  oid: string;
  shortOid: string;
  authorName: string;
  authorEmail: string;
  committerName: string;
  committerEmail: string;
  subject: string;
  signedOffBy: string | null;
  signoffs: string[];
}

export interface ComputerRemoteGitPullResult {
  ok: true;
  workspacePath: string;
  repoRoot: string;
  remote: string;
  branch: string;
  headBefore: string | null;
  headAfter: string | null;
  updated: boolean;
  output: string;
}

export interface ComputerRemoteGitPushResult {
  ok: true;
  workspacePath: string;
  repoRoot: string;
  remote: string;
  branch: string;
  upstream: string | null;
  headOid: string | null;
  output: string;
}

export interface ComputerRemoteGitCreatePrResult {
  ok: true;
  workspacePath: string;
  repoRoot: string;
  head: string;
  base: string | null;
  draft: boolean;
  url: string | null;
  number: number | null;
  title: string;
}

export type ComputerGitFilesClientMessage =
  | {
      type: 'git.status';
      requestId: string;
      workspacePath: string;
      baseRef?: string;
      appSessionId?: string;
    }
  | {
      type: 'git.diff';
      requestId: string;
      workspacePath: string;
      mode: ComputerRemoteGitDiffMode;
      path?: string;
      oldPath?: string | null;
      baseRef?: string;
      ignoreWhitespace?: boolean;
      maxBytes?: number;
      appSessionId?: string;
    }
  | {
      type: 'git.branchDiff';
      requestId: string;
      workspacePath: string;
      baseRef?: string;
      path?: string;
      oldPath?: string | null;
      ignoreWhitespace?: boolean;
      maxBytes?: number;
      appSessionId?: string;
    }
  | {
      type: 'file.read';
      requestId: string;
      workspacePath: string;
      relativePath: string;
      appSessionId?: string;
    }
  | {
      type: 'file.write';
      requestId: string;
      workspacePath: string;
      relativePath: string;
      content: string;
      expectedHash: string | null;
      createNew?: boolean;
      appSessionId?: string;
    }
  | {
      type: 'git.stage';
      requestId: string;
      workspacePath: string;
      paths?: string[];
      all?: boolean;
      appSessionId?: string;
    }
  | {
      type: 'git.unstage';
      requestId: string;
      workspacePath: string;
      paths?: string[];
      all?: boolean;
      appSessionId?: string;
    }
  | {
      type: 'git.commit';
      requestId: string;
      workspacePath: string;
      message: string;
      all?: boolean;
      signoff?: boolean;
      appSessionId?: string;
    }
  | {
      type: 'git.pull';
      requestId: string;
      workspacePath: string;
      remote?: string;
      branch?: string;
      rebase?: boolean;
      ffOnly?: boolean;
      appSessionId?: string;
    }
  | {
      type: 'git.push';
      requestId: string;
      workspacePath: string;
      remote?: string;
      setUpstream?: boolean;
      force?: boolean;
      allowDefaultBranch?: boolean;
      appSessionId?: string;
    }
  | {
      type: 'git.createPr';
      requestId: string;
      workspacePath: string;
      title: string;
      body?: string;
      base?: string;
      head?: string;
      draft?: boolean;
      appSessionId?: string;
    };

export type ComputerGitFilesHostMessage =
  | { type: 'git.status.result'; requestId: string; result: ComputerRemoteGitStatusResult }
  | { type: 'git.diff.result'; requestId: string; result: ComputerRemoteGitDiffResult }
  | { type: 'git.branchDiff.result'; requestId: string; result: ComputerRemoteGitBranchDiffResult }
  | { type: 'file.read.result'; requestId: string; result: ComputerRemoteFileReadResult }
  | { type: 'file.write.result'; requestId: string; result: ComputerRemoteFileWriteResult }
  | { type: 'git.stage.result'; requestId: string; result: ComputerRemoteGitStageResult }
  | { type: 'git.unstage.result'; requestId: string; result: ComputerRemoteGitStageResult }
  | { type: 'git.commit.result'; requestId: string; result: ComputerRemoteGitCommitResult }
  | { type: 'git.pull.result'; requestId: string; result: ComputerRemoteGitPullResult }
  | { type: 'git.push.result'; requestId: string; result: ComputerRemoteGitPushResult }
  | { type: 'git.createPr.result'; requestId: string; result: ComputerRemoteGitCreatePrResult };

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_PATH_CHARS = 4_096;
const MAX_REF_CHARS = 256;
const MAX_WIRE_WRITE_CHARS = 4 * 1024 * 1024;
const MAX_COMMIT_MESSAGE_CHARS = 65_536;
const MAX_PR_TITLE_CHARS = 512;
const MAX_PR_BODY_CHARS = 128 * 1024;
const MAX_WIRE_STAGE_PATHS = 1_000;
const MAX_WIRE_DIFF_BYTES = 2 * 1024 * 1024;

const GIT_FILES_ERROR_CODES = new Set<string>([
  'path_not_authorized',
  'not_a_repo',
  'file_not_found',
  'binary_file',
  'file_too_large',
  'permission_denied',
  'git_identity_missing',
  'nothing_to_commit',
  'detached_head',
  'no_remote',
  'git_error',
  'gh_unavailable',
  'gh_error',
]);

const GIT_FILES_CLIENT_TYPES = new Set<string>([
  'git.status',
  'git.diff',
  'git.branchDiff',
  'file.read',
  'file.write',
  'git.stage',
  'git.unstage',
  'git.commit',
  'git.pull',
  'git.push',
  'git.createPr',
]);

const GIT_FILES_HOST_TYPES = new Set<string>([
  'git.status.result',
  'git.diff.result',
  'git.branchDiff.result',
  'file.read.result',
  'file.write.result',
  'git.stage.result',
  'git.unstage.result',
  'git.commit.result',
  'git.pull.result',
  'git.push.result',
  'git.createPr.result',
]);

const DIFF_MODES = new Set<ComputerRemoteGitDiffMode>([
  'unstaged',
  'staged',
  'uncommitted',
  'branch',
  'worktree',
]);

const CHANGE_STATUSES = new Set<ComputerRemoteGitChangeStatus>([
  'added',
  'modified',
  'deleted',
  'renamed',
  'copied',
  'type',
  'untracked',
  'conflicted',
]);

const FILE_SECTIONS = new Set<ComputerRemoteGitFileSection>([
  'staged',
  'unstaged',
  'untracked',
  'conflicted',
  'branch',
]);

export function isComputerGitFilesErrorCode(value: unknown): value is ComputerGitFilesErrorCode {
  return typeof value === 'string' && GIT_FILES_ERROR_CODES.has(value);
}

export function isComputerGitFilesClientMessageType(type: string): boolean {
  return GIT_FILES_CLIENT_TYPES.has(type);
}

export function isComputerGitFilesHostMessageType(type: string): boolean {
  return GIT_FILES_HOST_TYPES.has(type);
}

function validRequestId(value: unknown): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new Error('Invalid request ID.');
  }
  return value;
}

function validBoundedString(value: unknown, maxChars: number, label: string): string {
  if (typeof value !== 'string' || value.length > maxChars) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function validNonEmptyString(value: unknown, maxChars: number, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxChars) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function optionalBoundedString(
  value: unknown,
  maxChars: number,
  label: string,
): string | undefined {
  if (value === undefined) return undefined;
  return validBoundedString(value, maxChars, label);
}

function optionalNullableString(
  value: unknown,
  maxChars: number,
  label: string,
): string | null | undefined {
  if (value === undefined || value === null) return value;
  return validBoundedString(value, maxChars, label);
}

function optionalSessionId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new Error('Invalid session ID.');
  }
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) < 0x20) throw new Error('Invalid session ID.');
  }
  return value;
}

function optionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error(`Invalid ${label}.`);
  return value;
}

function optionalMaxBytes(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_WIRE_DIFF_BYTES
  ) {
    throw new Error('Invalid maxBytes.');
  }
  return value;
}

function optionalStringArray(
  value: unknown,
  maxItems: number,
  maxItemChars: number,
  label: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new Error(`Invalid ${label}.`);
  }
  return value.map((item) => validBoundedString(item, maxItemChars, label));
}

function nonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function nullableNonNegativeInt(value: unknown, label: string): number | null {
  if (value === null) return null;
  return nonNegativeInt(value, label);
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`Invalid ${label}.`);
  return value;
}

function parseGitFileEntry(value: unknown): ComputerRemoteGitFileEntry {
  if (
    !isRecord(value) ||
    typeof value.path !== 'string' ||
    (value.oldPath !== null && typeof value.oldPath !== 'string') ||
    typeof value.status !== 'string' ||
    !CHANGE_STATUSES.has(value.status as ComputerRemoteGitChangeStatus) ||
    typeof value.section !== 'string' ||
    !FILE_SECTIONS.has(value.section as ComputerRemoteGitFileSection) ||
    typeof value.isBinary !== 'boolean' ||
    typeof value.isTooLarge !== 'boolean'
  ) {
    throw new Error('Invalid git file entry.');
  }
  return {
    path: value.path,
    oldPath: value.oldPath,
    status: value.status as ComputerRemoteGitChangeStatus,
    section: value.section as ComputerRemoteGitFileSection,
    additions: nonNegativeInt(value.additions, 'additions'),
    deletions: nonNegativeInt(value.deletions, 'deletions'),
    isBinary: value.isBinary,
    isTooLarge: value.isTooLarge,
    sizeBytes: nullableNonNegativeInt(value.sizeBytes, 'sizeBytes'),
  };
}

function parseFileEntryList(value: unknown, label: string): ComputerRemoteGitFileEntry[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label}.`);
  return value.map(parseGitFileEntry);
}

function parseFileVersion(value: unknown): ComputerRemoteFileVersion {
  if (
    !isRecord(value) ||
    typeof value.sha256 !== 'string' ||
    typeof value.mtimeMs !== 'number' ||
    !Number.isFinite(value.mtimeMs)
  ) {
    throw new Error('Invalid file version.');
  }
  return {
    sha256: value.sha256,
    sizeBytes: nonNegativeInt(value.sizeBytes, 'sizeBytes'),
    mtimeMs: value.mtimeMs,
  };
}

function isFileEol(value: unknown): value is ComputerRemoteFileEol {
  return value === 'lf' || value === 'crlf' || value === 'mixed' || value === 'none';
}

function isFileEncoding(value: unknown): value is ComputerRemoteFileEncoding {
  return value === 'utf-8' || value === 'utf-8-bom' || value === 'binary';
}

export function parseComputerGitFilesClientMessage(
  value: Record<string, unknown>,
): ComputerGitFilesClientMessage {
  switch (value.type) {
    case 'git.status': {
      const baseRef = optionalBoundedString(value.baseRef, MAX_REF_CHARS, 'baseRef');
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'git.status',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        ...(baseRef !== undefined ? { baseRef } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'git.diff': {
      if (
        typeof value.mode !== 'string' ||
        !DIFF_MODES.has(value.mode as ComputerRemoteGitDiffMode)
      ) {
        throw new Error('Invalid git diff mode.');
      }
      const filePath = optionalBoundedString(value.path, MAX_PATH_CHARS, 'path');
      const oldPath = optionalNullableString(value.oldPath, MAX_PATH_CHARS, 'oldPath');
      const baseRef = optionalBoundedString(value.baseRef, MAX_REF_CHARS, 'baseRef');
      const ignoreWhitespace = optionalBoolean(value.ignoreWhitespace, 'ignoreWhitespace');
      const maxBytes = optionalMaxBytes(value.maxBytes);
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'git.diff',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        mode: value.mode as ComputerRemoteGitDiffMode,
        ...(filePath !== undefined ? { path: filePath } : {}),
        ...(oldPath !== undefined ? { oldPath } : {}),
        ...(baseRef !== undefined ? { baseRef } : {}),
        ...(ignoreWhitespace !== undefined ? { ignoreWhitespace } : {}),
        ...(maxBytes !== undefined ? { maxBytes } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'git.branchDiff': {
      const baseRef = optionalBoundedString(value.baseRef, MAX_REF_CHARS, 'baseRef');
      const filePath = optionalBoundedString(value.path, MAX_PATH_CHARS, 'path');
      const oldPath = optionalNullableString(value.oldPath, MAX_PATH_CHARS, 'oldPath');
      const ignoreWhitespace = optionalBoolean(value.ignoreWhitespace, 'ignoreWhitespace');
      const maxBytes = optionalMaxBytes(value.maxBytes);
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'git.branchDiff',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        ...(baseRef !== undefined ? { baseRef } : {}),
        ...(filePath !== undefined ? { path: filePath } : {}),
        ...(oldPath !== undefined ? { oldPath } : {}),
        ...(ignoreWhitespace !== undefined ? { ignoreWhitespace } : {}),
        ...(maxBytes !== undefined ? { maxBytes } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'file.read': {
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'file.read',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        relativePath: validBoundedString(value.relativePath, MAX_PATH_CHARS, 'relativePath'),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'file.write': {
      if (value.expectedHash !== null && typeof value.expectedHash !== 'string') {
        throw new Error('Invalid expectedHash.');
      }
      if (typeof value.expectedHash === 'string' && value.expectedHash.length > 128) {
        throw new Error('Invalid expectedHash.');
      }
      const createNew = optionalBoolean(value.createNew, 'createNew');
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'file.write',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        relativePath: validBoundedString(value.relativePath, MAX_PATH_CHARS, 'relativePath'),
        content: validBoundedString(value.content, MAX_WIRE_WRITE_CHARS, 'content'),
        expectedHash: value.expectedHash,
        ...(createNew !== undefined ? { createNew } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'git.stage':
    case 'git.unstage': {
      const paths = optionalStringArray(value.paths, MAX_WIRE_STAGE_PATHS, MAX_PATH_CHARS, 'paths');
      const all = optionalBoolean(value.all, 'all');
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: value.type,
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        ...(paths !== undefined ? { paths } : {}),
        ...(all !== undefined ? { all } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'git.commit': {
      const all = optionalBoolean(value.all, 'all');
      const signoff = optionalBoolean(value.signoff, 'signoff');
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'git.commit',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        message: validBoundedString(value.message, MAX_COMMIT_MESSAGE_CHARS, 'message'),
        ...(all !== undefined ? { all } : {}),
        ...(signoff !== undefined ? { signoff } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'git.pull': {
      const remote = optionalBoundedString(value.remote, MAX_REF_CHARS, 'remote');
      const branch = optionalBoundedString(value.branch, MAX_REF_CHARS, 'branch');
      const rebase = optionalBoolean(value.rebase, 'rebase');
      const ffOnly = optionalBoolean(value.ffOnly, 'ffOnly');
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'git.pull',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        ...(remote !== undefined ? { remote } : {}),
        ...(branch !== undefined ? { branch } : {}),
        ...(rebase !== undefined ? { rebase } : {}),
        ...(ffOnly !== undefined ? { ffOnly } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'git.push': {
      const remote = optionalBoundedString(value.remote, MAX_REF_CHARS, 'remote');
      const setUpstream = optionalBoolean(value.setUpstream, 'setUpstream');
      const force = optionalBoolean(value.force, 'force');
      const allowDefaultBranch = optionalBoolean(value.allowDefaultBranch, 'allowDefaultBranch');
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'git.push',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        ...(remote !== undefined ? { remote } : {}),
        ...(setUpstream !== undefined ? { setUpstream } : {}),
        ...(force !== undefined ? { force } : {}),
        ...(allowDefaultBranch !== undefined ? { allowDefaultBranch } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    case 'git.createPr': {
      const body = optionalBoundedString(value.body, MAX_PR_BODY_CHARS, 'body');
      const base = optionalBoundedString(value.base, MAX_REF_CHARS, 'base');
      const head = optionalBoundedString(value.head, MAX_REF_CHARS, 'head');
      const draft = optionalBoolean(value.draft, 'draft');
      const appSessionId = optionalSessionId(value.appSessionId);
      return {
        type: 'git.createPr',
        requestId: validRequestId(value.requestId),
        workspacePath: validNonEmptyString(value.workspacePath, MAX_PATH_CHARS, 'workspacePath'),
        title: validBoundedString(value.title, MAX_PR_TITLE_CHARS, 'title'),
        ...(body !== undefined ? { body } : {}),
        ...(base !== undefined ? { base } : {}),
        ...(head !== undefined ? { head } : {}),
        ...(draft !== undefined ? { draft } : {}),
        ...(appSessionId !== undefined ? { appSessionId } : {}),
      };
    }
    default:
      throw new Error('Unsupported git/files remote command.');
  }
}

export function parseComputerGitFilesHostMessage(
  value: Record<string, unknown>,
): ComputerGitFilesHostMessage {
  const requestId = validRequestId(value.requestId);
  if (!isRecord(value.result)) {
    throw new Error('Invalid git/files host result.');
  }
  const r = value.result;
  switch (value.type) {
    case 'git.status.result': {
      if (
        typeof r.workspacePath !== 'string' ||
        typeof r.isRepo !== 'boolean' ||
        typeof r.detached !== 'boolean' ||
        typeof r.isGitHub !== 'boolean' ||
        !Array.isArray(r.remotes) ||
        !r.remotes.every((item) => typeof item === 'string') ||
        !isRecord(r.gitIdentity) ||
        !isRecord(r.counts)
      ) {
        throw new Error('Invalid git.status.result payload.');
      }
      return {
        type: 'git.status.result',
        requestId,
        result: {
          workspacePath: r.workspacePath,
          isRepo: r.isRepo,
          repoRoot: nullableString(r.repoRoot, 'repoRoot'),
          branch: nullableString(r.branch, 'branch'),
          detached: r.detached,
          headOid: nullableString(r.headOid, 'headOid'),
          headShort: nullableString(r.headShort, 'headShort'),
          upstream: nullableString(r.upstream, 'upstream'),
          baseRef: nullableString(r.baseRef, 'baseRef'),
          defaultBranch: nullableString(r.defaultBranch, 'defaultBranch'),
          ahead: nonNegativeInt(r.ahead, 'ahead'),
          behind: nonNegativeInt(r.behind, 'behind'),
          remotes: r.remotes,
          isGitHub: r.isGitHub,
          gitIdentity: {
            name: nullableString(r.gitIdentity.name, 'gitIdentity.name'),
            email: nullableString(r.gitIdentity.email, 'gitIdentity.email'),
          },
          counts: {
            staged: nonNegativeInt(r.counts.staged, 'counts.staged'),
            unstaged: nonNegativeInt(r.counts.unstaged, 'counts.unstaged'),
            untracked: nonNegativeInt(r.counts.untracked, 'counts.untracked'),
            conflicted: nonNegativeInt(r.counts.conflicted, 'counts.conflicted'),
            branchChanged: nonNegativeInt(r.counts.branchChanged, 'counts.branchChanged'),
          },
          staged: parseFileEntryList(r.staged, 'staged'),
          unstaged: parseFileEntryList(r.unstaged, 'unstaged'),
          untracked: parseFileEntryList(r.untracked, 'untracked'),
          conflicted: parseFileEntryList(r.conflicted, 'conflicted'),
          branchBase: nullableString(r.branchBase, 'branchBase'),
          branchFiles: parseFileEntryList(r.branchFiles, 'branchFiles'),
          ...(typeof r.truncated === 'boolean' ? { truncated: r.truncated } : {}),
        },
      };
    }
    case 'git.diff.result': {
      if (
        typeof r.workspacePath !== 'string' ||
        typeof r.repoRoot !== 'string' ||
        typeof r.mode !== 'string' ||
        !DIFF_MODES.has(r.mode as ComputerRemoteGitDiffMode) ||
        (r.status !== null &&
          (typeof r.status !== 'string' ||
            !CHANGE_STATUSES.has(r.status as ComputerRemoteGitChangeStatus))) ||
        typeof r.isBinary !== 'boolean' ||
        typeof r.isTooLarge !== 'boolean' ||
        typeof r.truncated !== 'boolean' ||
        typeof r.diff !== 'string'
      ) {
        throw new Error('Invalid git.diff.result payload.');
      }
      return {
        type: 'git.diff.result',
        requestId,
        result: {
          workspacePath: r.workspacePath,
          repoRoot: r.repoRoot,
          mode: r.mode as ComputerRemoteGitDiffMode,
          baseRef: nullableString(r.baseRef, 'baseRef'),
          mergeBase: nullableString(r.mergeBase, 'mergeBase'),
          path: nullableString(r.path, 'path'),
          oldPath: nullableString(r.oldPath, 'oldPath'),
          status: r.status as ComputerRemoteGitChangeStatus | null,
          isBinary: r.isBinary,
          isTooLarge: r.isTooLarge,
          truncated: r.truncated,
          totalBytes: nonNegativeInt(r.totalBytes, 'totalBytes'),
          diff: r.diff,
          files: parseFileEntryList(r.files, 'files'),
        },
      };
    }
    case 'git.branchDiff.result': {
      if (
        typeof r.workspacePath !== 'string' ||
        typeof r.repoRoot !== 'string' ||
        typeof r.isBinary !== 'boolean' ||
        typeof r.isTooLarge !== 'boolean' ||
        typeof r.truncated !== 'boolean' ||
        typeof r.diff !== 'string'
      ) {
        throw new Error('Invalid git.branchDiff.result payload.');
      }
      return {
        type: 'git.branchDiff.result',
        requestId,
        result: {
          workspacePath: r.workspacePath,
          repoRoot: r.repoRoot,
          branch: nullableString(r.branch, 'branch'),
          headOid: nullableString(r.headOid, 'headOid'),
          baseRef: nullableString(r.baseRef, 'baseRef'),
          mergeBase: nullableString(r.mergeBase, 'mergeBase'),
          ahead: nonNegativeInt(r.ahead, 'ahead'),
          behind: nonNegativeInt(r.behind, 'behind'),
          path: nullableString(r.path, 'path'),
          oldPath: nullableString(r.oldPath, 'oldPath'),
          isBinary: r.isBinary,
          isTooLarge: r.isTooLarge,
          truncated: r.truncated,
          totalBytes: nonNegativeInt(r.totalBytes, 'totalBytes'),
          diff: r.diff,
          files: parseFileEntryList(r.files, 'files'),
        },
      };
    }
    case 'file.read.result': {
      if (
        typeof r.workspacePath !== 'string' ||
        typeof r.relativePath !== 'string' ||
        typeof r.exists !== 'boolean' ||
        typeof r.editable !== 'boolean' ||
        typeof r.isBinary !== 'boolean' ||
        typeof r.isTooLarge !== 'boolean' ||
        typeof r.mtimeMs !== 'number' ||
        !Number.isFinite(r.mtimeMs) ||
        (r.encoding !== null && !isFileEncoding(r.encoding)) ||
        (r.eol !== null && !isFileEol(r.eol)) ||
        (r.content !== null && typeof r.content !== 'string') ||
        (r.reason !== undefined && r.reason !== 'binary_file' && r.reason !== 'file_too_large')
      ) {
        throw new Error('Invalid file.read.result payload.');
      }
      return {
        type: 'file.read.result',
        requestId,
        result: {
          workspacePath: r.workspacePath,
          relativePath: r.relativePath,
          exists: r.exists,
          editable: r.editable,
          isBinary: r.isBinary,
          isTooLarge: r.isTooLarge,
          maxBytes: nonNegativeInt(r.maxBytes, 'maxBytes'),
          sizeBytes: nonNegativeInt(r.sizeBytes, 'sizeBytes'),
          mtimeMs: r.mtimeMs,
          encoding: r.encoding,
          eol: r.eol,
          content: r.content,
          version: r.version === null ? null : parseFileVersion(r.version),
          ...(r.reason !== undefined ? { reason: r.reason } : {}),
        },
      };
    }
    case 'file.write.result': {
      if (r.ok === true) {
        if (
          typeof r.workspacePath !== 'string' ||
          typeof r.relativePath !== 'string' ||
          (r.encoding !== 'utf-8' && r.encoding !== 'utf-8-bom') ||
          !isFileEol(r.eol)
        ) {
          throw new Error('Invalid file.write.result success payload.');
        }
        return {
          type: 'file.write.result',
          requestId,
          result: {
            ok: true,
            workspacePath: r.workspacePath,
            relativePath: r.relativePath,
            encoding: r.encoding,
            eol: r.eol,
            version: parseFileVersion(r.version),
          },
        };
      }
      if (
        r.ok === false &&
        r.code === 'CONFLICT' &&
        (r.reason === 'modified' || r.reason === 'deleted' || r.reason === 'already_exists') &&
        typeof r.message === 'string' &&
        typeof r.workspacePath === 'string' &&
        typeof r.relativePath === 'string' &&
        (r.expectedHash === null || typeof r.expectedHash === 'string') &&
        isRecord(r.current) &&
        typeof r.current.exists === 'boolean' &&
        typeof r.current.isBinary === 'boolean' &&
        typeof r.current.isTooLarge === 'boolean' &&
        (r.current.mtimeMs === null ||
          (typeof r.current.mtimeMs === 'number' && Number.isFinite(r.current.mtimeMs)))
      ) {
        return {
          type: 'file.write.result',
          requestId,
          result: {
            ok: false,
            code: 'CONFLICT',
            reason: r.reason,
            message: r.message,
            workspacePath: r.workspacePath,
            relativePath: r.relativePath,
            expectedHash: r.expectedHash,
            current: {
              exists: r.current.exists,
              sha256: nullableString(r.current.sha256, 'current.sha256'),
              sizeBytes: nullableNonNegativeInt(r.current.sizeBytes, 'current.sizeBytes'),
              mtimeMs: r.current.mtimeMs,
              isBinary: r.current.isBinary,
              isTooLarge: r.current.isTooLarge,
            },
          },
        };
      }
      throw new Error('Invalid file.write.result payload.');
    }
    case 'git.stage.result':
    case 'git.unstage.result': {
      if (
        r.ok !== true ||
        typeof r.workspacePath !== 'string' ||
        typeof r.repoRoot !== 'string' ||
        !Array.isArray(r.stagedPaths) ||
        !r.stagedPaths.every((item) => typeof item === 'string') ||
        !isRecord(r.counts)
      ) {
        throw new Error(`Invalid ${value.type} payload.`);
      }
      return {
        type: value.type,
        requestId,
        result: {
          ok: true,
          workspacePath: r.workspacePath,
          repoRoot: r.repoRoot,
          stagedPaths: r.stagedPaths,
          counts: {
            staged: nonNegativeInt(r.counts.staged, 'counts.staged'),
            unstaged: nonNegativeInt(r.counts.unstaged, 'counts.unstaged'),
            untracked: nonNegativeInt(r.counts.untracked, 'counts.untracked'),
            conflicted: nonNegativeInt(r.counts.conflicted, 'counts.conflicted'),
          },
        },
      };
    }
    case 'git.commit.result': {
      if (
        r.ok !== true ||
        typeof r.workspacePath !== 'string' ||
        typeof r.repoRoot !== 'string' ||
        typeof r.oid !== 'string' ||
        typeof r.shortOid !== 'string' ||
        typeof r.authorName !== 'string' ||
        typeof r.authorEmail !== 'string' ||
        typeof r.committerName !== 'string' ||
        typeof r.committerEmail !== 'string' ||
        typeof r.subject !== 'string' ||
        !Array.isArray(r.signoffs) ||
        !r.signoffs.every((item) => typeof item === 'string')
      ) {
        throw new Error('Invalid git.commit.result payload.');
      }
      return {
        type: 'git.commit.result',
        requestId,
        result: {
          ok: true,
          workspacePath: r.workspacePath,
          repoRoot: r.repoRoot,
          oid: r.oid,
          shortOid: r.shortOid,
          authorName: r.authorName,
          authorEmail: r.authorEmail,
          committerName: r.committerName,
          committerEmail: r.committerEmail,
          subject: r.subject,
          signedOffBy: nullableString(r.signedOffBy, 'signedOffBy'),
          signoffs: r.signoffs,
        },
      };
    }
    case 'git.pull.result': {
      if (
        r.ok !== true ||
        typeof r.workspacePath !== 'string' ||
        typeof r.repoRoot !== 'string' ||
        typeof r.remote !== 'string' ||
        typeof r.branch !== 'string' ||
        typeof r.updated !== 'boolean' ||
        typeof r.output !== 'string'
      ) {
        throw new Error('Invalid git.pull.result payload.');
      }
      return {
        type: 'git.pull.result',
        requestId,
        result: {
          ok: true,
          workspacePath: r.workspacePath,
          repoRoot: r.repoRoot,
          remote: r.remote,
          branch: r.branch,
          headBefore: nullableString(r.headBefore, 'headBefore'),
          headAfter: nullableString(r.headAfter, 'headAfter'),
          updated: r.updated,
          output: r.output,
        },
      };
    }
    case 'git.push.result': {
      if (
        r.ok !== true ||
        typeof r.workspacePath !== 'string' ||
        typeof r.repoRoot !== 'string' ||
        typeof r.remote !== 'string' ||
        typeof r.branch !== 'string' ||
        typeof r.output !== 'string'
      ) {
        throw new Error('Invalid git.push.result payload.');
      }
      return {
        type: 'git.push.result',
        requestId,
        result: {
          ok: true,
          workspacePath: r.workspacePath,
          repoRoot: r.repoRoot,
          remote: r.remote,
          branch: r.branch,
          upstream: nullableString(r.upstream, 'upstream'),
          headOid: nullableString(r.headOid, 'headOid'),
          output: r.output,
        },
      };
    }
    case 'git.createPr.result': {
      if (
        r.ok !== true ||
        typeof r.workspacePath !== 'string' ||
        typeof r.repoRoot !== 'string' ||
        typeof r.head !== 'string' ||
        typeof r.draft !== 'boolean' ||
        typeof r.title !== 'string' ||
        (r.number !== null && (typeof r.number !== 'number' || !Number.isSafeInteger(r.number)))
      ) {
        throw new Error('Invalid git.createPr.result payload.');
      }
      return {
        type: 'git.createPr.result',
        requestId,
        result: {
          ok: true,
          workspacePath: r.workspacePath,
          repoRoot: r.repoRoot,
          head: r.head,
          base: nullableString(r.base, 'base'),
          draft: r.draft,
          url: nullableString(r.url, 'url'),
          number: r.number,
          title: r.title,
        },
      };
    }
    default:
      throw new Error('Unsupported git/files host message.');
  }
}
