import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  buildBreadcrumbs,
  buildWebDavUrl,
  getParentPath,
  NextcloudProvider,
  normalizeWebDavFolderPath,
  parseWebDavMultistatus
} from '@dainas/nextcloud-provider';
import {
  AiCapabilityStatusSchema,
  redactSensitiveData,
  redactString
} from '@dainas/shared-types';
import { DAINAS_TOKENS } from '@dainas/design-tokens';

describe('WebDAV path utilities and XML parser', () => {
  it('normalizes folder paths and blocks path traversal', () => {
    expect(normalizeWebDavFolderPath('')).toBe('/');
    expect(normalizeWebDavFolderPath('/Documents/2026/')).toBe('/Documents/2026');
    expect(() => normalizeWebDavFolderPath('/Documents/../etc')).toThrow(/traversal/i);
    expect(() => normalizeWebDavFolderPath('/bad\0path')).toThrow(/null/i);
  });

  it('builds breadcrumbs, parent paths, and safe encoded WebDAV URLs', () => {
    expect(buildBreadcrumbs('/Documents/Tax 2026')).toEqual([
      { name: 'All Files', path: '/' },
      { name: 'Documents', path: '/Documents' },
      { name: 'Tax 2026', path: '/Documents/Tax 2026' }
    ]);
    expect(getParentPath('/')).toBeNull();
    expect(getParentPath('/Documents/Tax 2026')).toBe('/Documents');
    expect(buildWebDavUrl('https://cloud.example.com', '', 'alice', '/Documents/Tax 2026')).toBe(
      'https://cloud.example.com/remote.php/dav/files/alice/Documents/Tax%202026'
    );
  });

  it('parses SabreDAV multistatus XML with folders sorted first and skips current folder at depth 1', () => {
    const xml = `<?xml version="1.0"?>
      <d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
        <d:response>
          <d:href>/remote.php/dav/files/alice/</d:href>
          <d:propstat>
            <d:prop>
              <d:resourcetype><d:collection/></d:resourcetype>
              <oc:id>00000001root</oc:id>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
        <d:response>
          <d:href>/remote.php/dav/files/alice/Notes.md</d:href>
          <d:propstat>
            <d:prop>
              <d:displayname>Notes.md</d:displayname>
              <d:getcontenttype>text/markdown</d:getcontenttype>
              <d:getlastmodified>Thu, 26 Nov 2026 10:00:00 GMT</d:getlastmodified>
              <d:getetag>"etag-file-1"</d:getetag>
              <d:resourcetype/>
              <oc:id>102</oc:id>
              <oc:size>2048</oc:size>
              <oc:permissions>RGDNVW</oc:permissions>
              <oc:owner-id>alice</oc:owner-id>
              <oc:owner-display-name>Alice User</oc:owner-display-name>
              <nc:has-preview>true</nc:has-preview>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
          <d:propstat>
            <d:prop><oc:checksums/></d:prop>
            <d:status>HTTP/1.1 404 Not Found</d:status>
          </d:propstat>
        </d:response>
        <d:response>
          <d:href>/remote.php/dav/files/alice/Documents/</d:href>
          <d:propstat>
            <d:prop>
              <d:displayname>Documents</d:displayname>
              <d:getlastmodified>Thu, 26 Nov 2026 09:00:00 GMT</d:getlastmodified>
              <d:getetag>"etag-dir-1"</d:getetag>
              <d:resourcetype><d:collection/></d:resourcetype>
              <oc:id>101</oc:id>
              <oc:size>4096</oc:size>
              <oc:permissions>RGDNVCK</oc:permissions>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>`;

    const items = parseWebDavMultistatus(xml, 'alice', '/', '1');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      name: 'Documents',
      path: '/Documents',
      isDirectory: true,
      id: '101',
      etag: 'etag-dir-1'
    });
    expect(items[1]).toMatchObject({
      name: 'Notes.md',
      path: '/Notes.md',
      isDirectory: false,
      sizeBytes: 2048,
      mimeType: 'text/markdown',
      hasPreview: true,
      ownerId: 'alice'
    });
  });

  it('handles malformed getlastmodified dates and malformed percent-encoding gracefully', () => {
    const xml = `<?xml version="1.0"?>
      <d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
        <d:response>
          <d:href>/remote.php/dav/files/alice/Bad%ZZFile.txt</d:href>
          <d:propstat>
            <d:prop>
              <d:displayname>BadFile.txt</d:displayname>
              <d:getlastmodified>not-a-valid-date</d:getlastmodified>
              <d:resourcetype/>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>
      </d:multistatus>`;

    const items = parseWebDavMultistatus(xml, 'alice', '/', '1');
    expect(items).toHaveLength(1);
    expect(items[0]?.lastModified).toBe('1970-01-01T00:00:00.000Z');
    expect(items[0]?.path).toBe('/Bad%ZZFile.txt');
  });
});

describe('Shared contracts, design tokens and redaction', () => {
  it('redacts credentials in strings and nested objects', () => {
    expect(redactString('Authorization: Basic YWxpY2U6c2VjcmV0')).toBe('Authorization: Basic [REDACTED]');
    expect(redactString('https://alice:topsecret@cloud.example.com/status.php')).toBe(
      'https://[REDACTED]:[REDACTED]@cloud.example.com/status.php'
    );
    const cleaned = redactSensitiveData({
      user: 'alice',
      appPassword: 'secret-app-password',
      nested: { cookie: 'dainas_sid=123', token: 'abc' }
    });
    expect(cleaned).toEqual({
      user: 'alice',
      appPassword: '[REDACTED]',
      nested: { cookie: '[REDACTED]', token: '[REDACTED]' }
    });
  });

  it('validates M08 AI architectural contract schema and 6DAiNAS design tokens', () => {
    const parsed = AiCapabilityStatusSchema.parse({
      milestone: 'M08',
      enabled: false,
      localFirstDefault: 'ollama',
      supportedProviders: ['ollama', 'openai'],
      permissionAwareRagRequired: true,
      approvalRequiredForWrites: true
    });
    expect(parsed.enabled).toBe(false);
    expect(DAINAS_TOKENS.brand.name).toBe('6DAiNAS Cloud');
  });

  it('converts malformed non-JSON upstream responses into structured 502 UPSTREAM_ERROR', async () => {
    const htmlProxy = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>Captive Portal / Proxy HTML</body></html>');
    });
    await new Promise<void>((resolve) => htmlProxy.listen(0, '127.0.0.1', resolve));
    const port = (htmlProxy.address() as AddressInfo).port;
    const provider = new NextcloudProvider();
    const policy = { allowPrivateLan: true, allowInsecureHttpLan: true };

    try {
      await expect(
        provider.startLoginFlow(`http://127.0.0.1:${port}`, policy)
      ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 });

      await expect(
        provider.pollLoginFlow(`http://127.0.0.1:${port}/login/v2/poll`, 'tok', policy)
      ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 });

      await expect(
        provider.verifyCredentials(`http://127.0.0.1:${port}`, 'alice', 'secret', 'app_password', policy)
      ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 });
    } finally {
      await new Promise<void>((resolve) => htmlProxy.close(() => resolve()));
    }
  });
});
