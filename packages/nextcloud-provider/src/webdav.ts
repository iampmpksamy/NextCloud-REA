import { XMLParser } from 'fast-xml-parser';
import type { BreadcrumbSegment, CloudFileItem } from '@dainas/shared-types';
import { ProviderNetworkError } from './ssrf-guard';

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (tagName) => tagName === 'response' || tagName === 'propstat'
});

export function normalizeWebDavFolderPath(rawPath: string): string {
  if (rawPath.includes('\0')) {
    throw new ProviderNetworkError('INVALID_URL', 'Path contains invalid null bytes.', 400);
  }
  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (!normalized || normalized === '/') {
    return '/';
  }

  const segments: string[] = [];
  for (const part of normalized.split('/')) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      throw new ProviderNetworkError('INVALID_URL', 'Path traversal ("..") is not allowed.', 400);
    }
    segments.push(part);
  }

  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

export function buildBreadcrumbs(normalizedPath: string): BreadcrumbSegment[] {
  const crumbs: BreadcrumbSegment[] = [{ name: 'All Files', path: '/' }];
  if (normalizedPath === '/') {
    return crumbs;
  }
  const parts = normalizedPath.split('/').filter(Boolean);
  let acc = '';
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ name: part, path: acc });
  }
  return crumbs;
}

export function getParentPath(normalizedPath: string): string | null {
  if (normalizedPath === '/') {
    return null;
  }
  const parts = normalizedPath.split('/').filter(Boolean);
  parts.pop();
  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}

export function buildWebDavUrl(
  origin: string,
  basePath: string,
  davUserId: string,
  normalizedPath: string
): string {
  const encodedUser = encodeURIComponent(davUserId);
  const encodedSegments =
    normalizedPath === '/'
      ? ''
      : normalizedPath
          .split('/')
          .filter(Boolean)
          .map((seg) => encodeURIComponent(seg))
          .join('/');

  const suffix = encodedSegments ? `/${encodedSegments}` : '/';
  return `${origin}${basePath}/remote.php/dav/files/${encodedUser}${suffix}`;
}

interface RawPropstat {
  status?: string;
  prop?: Record<string, unknown>;
}

interface RawResponse {
  href?: string;
  propstat?: RawPropstat[];
}

function asString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extractRelativePathFromHref(href: string, davUserId: string): string {
  let pathname = href;
  try {
    if (/^https?:\/\//i.test(href)) {
      pathname = new URL(href).pathname;
    }
  } catch {
    pathname = href;
  }

  const decoded = safeDecodeUriComponent(pathname);
  const marker = `/remote.php/dav/files/${davUserId}`;
  const idx = decoded.indexOf(marker);
  const rest = idx >= 0 ? decoded.slice(idx + marker.length) : decoded;
  const trimmed = rest.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function parseSafeIsoDate(rawDate: string): string {
  if (!rawDate) return new Date(0).toISOString();
  const parsed = new Date(rawDate);
  return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
}

export function parseWebDavMultistatus(
  xmlBody: string,
  davUserId: string,
  requestedNormalizedPath: string,
  depth: '0' | '1'
): CloudFileItem[] {
  const parsed = parser.parse(xmlBody) as { multistatus?: { response?: RawResponse[] } };
  const responses = parsed?.multistatus?.response ?? [];
  const items: CloudFileItem[] = [];

  for (const entry of responses) {
    const href = asString(entry.href);
    if (!href) continue;

    const itemPath = extractRelativePathFromHref(href, davUserId);
    if (depth === '1' && itemPath === requestedNormalizedPath) {
      continue;
    }

    const propstats = entry.propstat ?? [];
    const okPropstat =
      propstats.find((ps) => asString(ps.status).includes(' 200 ')) ?? propstats[0];
    const prop = okPropstat?.prop ?? {};

    const resourceType = prop['resourcetype'];
    const isDirectory =
      typeof resourceType === 'object' &&
      resourceType !== null &&
      'collection' in (resourceType as Record<string, unknown>);

    const rawName = asString(prop['displayname']);
    const fallbackName =
      itemPath === '/' ? 'All Files' : (itemPath.split('/').filter(Boolean).pop() ?? itemPath);
    const name = rawName || fallbackName;

    const rawSize = Number.parseInt(
      asString(prop['size']) || asString(prop['getcontentlength']) || '0',
      10
    );
    const sizeBytes = Number.isNaN(rawSize) || rawSize < 0 ? 0 : rawSize;

    const etag = asString(prop['getetag']).replace(/^"|"$/g, '');
    const id = asString(prop['id']) || asString(prop['fileid']) || `${itemPath}:${etag}`;
    const mimeType = isDirectory
      ? 'httpd/unix-directory'
      : asString(prop['getcontenttype']) || 'application/octet-stream';

    const lastModified = parseSafeIsoDate(asString(prop['getlastmodified']));

    items.push({
      id,
      name,
      path: itemPath,
      isDirectory,
      sizeBytes,
      mimeType,
      etag,
      lastModified,
      permissions: asString(prop['permissions']) || (isDirectory ? 'RGDNVCK' : 'RGDNVW'),
      ownerId: asString(prop['owner-id']) || undefined,
      ownerDisplayName: asString(prop['owner-display-name']) || undefined,
      hasPreview: asString(prop['has-preview']) === 'true' || asString(prop['has-preview']) === '1',
      checksums: asString(prop['checksums']) || undefined,
      favorite: asString(prop['favorite']) === '1' || asString(prop['favorite']) === 'true'
    });
  }

  return items.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}

export const PROPFIND_BODY_XML = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:prop>
    <d:displayname />
    <d:getcontenttype />
    <d:getcontentlength />
    <d:getlastmodified />
    <d:getetag />
    <d:resourcetype />
    <oc:id />
    <oc:fileid />
    <oc:size />
    <oc:permissions />
    <oc:owner-id />
    <oc:owner-display-name />
    <oc:checksums />
    <oc:favorite />
    <nc:has-preview />
  </d:prop>
</d:propfind>`;
