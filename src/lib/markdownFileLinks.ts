import {
  decodeUriPath,
  fileImageReference,
  localImageFilePath,
  workspaceFilePath,
} from './localImage';
import { namesASiteHost, stripFileLineSuffix } from './prosePaths';

// The local file an absolute destination names, by its path on disk: file://
// parsing already decoded its URL pathname; absolute and ~-paths are still
// markdown destinations and remain URI-encoded until here.
function localPath(destination: string): string | null {
  const path = localImageFilePath(destination);
  return path === null || /^file:\/\//i.test(destination) ? path : decodeUriPath(path);
}

/** The picture on disk that a markdown image shows, or null when it is not a local one. */
export function markdownImageReference(src: string): string | null {
  const path = localPath(src);
  return path === null ? null : fileImageReference(path);
}

// A markdown destination that names a workspace file, or null when it is a web
// link/anchor instead. Citations may carry `:line[:column]`; Review opens the
// containing file rather than a filename with that suffix in it.
export function markdownFileLinkPath(
  href: string,
  workspaceRoot: string | undefined,
): string | null {
  // In markdown a leading // is a protocol-relative web URL, not a POSIX path.
  if (href.startsWith('//')) return null;
  const direct = localPath(href);
  if (direct !== null) return stripFileLineSuffix(direct);
  const relative = workspaceFilePath(href, workspaceRoot);
  return relative === null ? null : stripFileLineSuffix(relative);
}

// A destination written without its scheme but led by a host
// (`example.com/docs`) is a web page, not a workspace file.
export function schemelessSiteUrl(href: string): string | null {
  const host = href.split(/[/?#]/, 1)[0];
  return namesASiteHost(host) ? `https://${href}` : null;
}

const LOCAL_HTML_FILE = /\.html?$/i;

interface SplitReference {
  pathPart: string;
  search: string;
  hash: string;
}

interface ParsedLocalHtml {
  filePath: string;
  search: string;
  hash: string;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function decodeUriSegments(value: string): string {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, (sequence) => decodeUriPath(sequence));
}

function escapeInvalidPercents(value: string): string {
  return value.replace(/%(?![0-9a-f]{2})/gi, '%25');
}

function splitQueryAndHash(reference: string): SplitReference {
  const hashIndex = reference.indexOf('#');
  const beforeHash = hashIndex >= 0 ? reference.slice(0, hashIndex) : reference;
  const hash = hashIndex >= 0 ? reference.slice(hashIndex) : '';
  const queryIndex = beforeHash.indexOf('?');
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const search = queryIndex >= 0 ? beforeHash.slice(queryIndex) : '';
  return { pathPart, search, hash };
}

function normalizeQueryAndHash(search: string, hash: string): { search: string; hash: string } {
  const probe = new URL('file:///probe');
  if (search) probe.search = search;
  if (hash) probe.hash = hash;
  return { search: probe.search, hash: probe.hash };
}

// A local HTML page on this computer, excluding UNC/network paths (`//host/...`
// or `\\host\...`), which must never be handed to the browser opener.
function isLocalHtmlFilePath(path: string): boolean {
  if (!LOCAL_HTML_FILE.test(path)) return false;
  if (path.startsWith('//') || path.startsWith('\\\\')) return false;
  return path.startsWith('/') || path.startsWith('~/') || /^[a-z]:[\\/]/i.test(path);
}

function encodeLocalPathSegments(filePath: string): string {
  const slashed = filePath.replaceAll('\\', '/');
  const prefixed = /^[a-z]:\//i.test(slashed) ? `/${slashed}` : slashed;
  return prefixed
    .split('/')
    .map((segment, index) =>
      index === 1 && /^[a-z]:$/i.test(segment) ? segment : encodeURIComponent(segment),
    )
    .join('/');
}

function buildLocalHtmlTarget(filePath: string, search: string, hash: string): string {
  if (filePath.startsWith('~/')) {
    const encodedRelative = filePath
      .slice(2)
      .replaceAll('\\', '/')
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `~/${encodedRelative}${search}${hash}`;
  }
  const url = new URL(`file://${encodeLocalPathSegments(filePath)}`);
  if (search) url.search = search;
  if (hash) url.hash = hash;
  return url.href;
}

function parseFileUrlLocalHtml(href: string): ParsedLocalHtml | null {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:' || parsed.username || parsed.password) return null;
  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null;
  if (/%(?:2f|5c)/i.test(parsed.pathname)) return null;
  const decoded = decodeUriSegments(parsed.pathname);
  const filePath = /^\/[a-z]:\//i.test(decoded) ? decoded.slice(1) : decoded;
  if (!filePath) return null;
  return { filePath, search: parsed.search, hash: parsed.hash };
}

function parsePathLocalHtml(
  href: string,
  workspaceRoot: string | undefined,
): ParsedLocalHtml | null {
  if (!/^[a-z]:[\\/]/i.test(href) && /^[a-z][a-z\d+.-]*:/i.test(href)) return null;
  const { pathPart, search, hash } = splitQueryAndHash(href);
  const direct = localImageFilePath(pathPart);
  const filePath =
    direct !== null
      ? decodeUriSegments(direct)
      : workspaceFilePath(escapeInvalidPercents(pathPart), workspaceRoot);
  if (filePath === null) return null;
  return { filePath, search, hash };
}

export interface LocalHtmlLink {
  filePath: string;
  target: string;
  displayTarget: string;
}

// Resolves a local HTML link destination while preserving query parameters and
// fragments so left-click, right-click, and copy share one canonical target.
export function resolveLocalHtmlLink(
  href: string,
  workspaceRoot: string | undefined,
): LocalHtmlLink | null {
  if (!href || hasControlChars(href) || href.startsWith('//') || href.startsWith('\\\\')) {
    return null;
  }
  const parsed = /^file:\/\//i.test(href)
    ? parseFileUrlLocalHtml(href)
    : parsePathLocalHtml(href, workspaceRoot);
  if (
    parsed === null ||
    hasControlChars(parsed.filePath) ||
    !isLocalHtmlFilePath(parsed.filePath)
  ) {
    return null;
  }
  const normalized = normalizeQueryAndHash(parsed.search, parsed.hash);
  const displayQuery = decodeUriSegments(normalized.search);
  const displayHash = decodeUriSegments(normalized.hash);
  return {
    filePath: parsed.filePath,
    target: buildLocalHtmlTarget(parsed.filePath, normalized.search, normalized.hash),
    displayTarget: `${parsed.filePath}${displayQuery}${displayHash}`,
  };
}
