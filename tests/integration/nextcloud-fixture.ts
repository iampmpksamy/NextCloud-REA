import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface NextcloudFixtureHandle {
  baseUrl: string;
  revokedTokens: string[];
  /** Makes app password revocation answer with this status, or work again with null. */
  setRevocationStatusOverride(status: number | null): void;
  approvePendingFlow(
    loginToken: string,
    loginName: string,
    appPassword: string,
    overrideServerUrl?: string
  ): void;
  setPropfindStatusOverride(status: number | null): void;
  close(): Promise<void>;
}

interface FixtureNode {
  name: string;
  isDirectory: boolean;
  size: number;
  mimeType: string;
  etag: string;
  id: string;
  lastModified: string;
}

const USER_CREDENTIALS: Record<string, { secret: string; userId: string }> = {
  alice: { secret: 'alice-secret-token', userId: 'alice' },
  bob: { secret: 'bob-secret-token', userId: 'bob' },
  'eve@example.com': { secret: 'eve-secret-token', userId: 'eve-uid-42' }
};

/** Carol signs in with an ordinary account password; everybody else uses app passwords. */
const ACCOUNT_PASSWORD = { username: 'carol', secret: 'carol-account-password' };
export const ISSUED_APP_PASSWORD = 'issued-by-getapppassword';
USER_CREDENTIALS[ACCOUNT_PASSWORD.username] = { secret: ACCOUNT_PASSWORD.secret, userId: 'carol' };

const USER_FILES: Record<string, Record<string, FixtureNode[]>> = {
  'eve-uid-42': {
    '/': [
      {
        name: 'LdapWorkspace.txt',
        isDirectory: false,
        size: 320,
        mimeType: 'text/plain',
        etag: 'file-eve-1',
        id: '3001',
        lastModified: 'Sat, 28 Nov 2026 05:00:00 GMT'
      }
    ]
  },
  alice: {
    '/': [
      {
        name: 'Documents',
        isDirectory: true,
        size: 0,
        mimeType: 'httpd/unix-directory',
        etag: 'dir-docs-1',
        id: '1001',
        lastModified: 'Thu, 26 Nov 2026 09:00:00 GMT'
      },
      {
        name: 'AliceNotes.md',
        isDirectory: false,
        size: 1420,
        mimeType: 'text/markdown',
        etag: 'file-alice-1',
        id: '1002',
        lastModified: 'Thu, 27 Nov 2026 11:20:00 GMT'
      }
    ],
    '/Documents': [
      {
        name: 'Projects',
        isDirectory: true,
        size: 0,
        mimeType: 'httpd/unix-directory',
        etag: 'dir-proj-1',
        id: '1003',
        lastModified: 'Thu, 26 Nov 2026 09:15:00 GMT'
      },
      {
        name: 'Roadmap-M01.pdf',
        isDirectory: false,
        size: 48200,
        mimeType: 'application/pdf',
        etag: 'file-road-1',
        id: '1004',
        lastModified: 'Fri, 27 Nov 2026 14:10:00 GMT'
      }
    ],
    '/Documents/Projects': [
      {
        name: 'Architecture.txt',
        isDirectory: false,
        size: 512,
        mimeType: 'text/plain',
        etag: 'file-arch-1',
        id: '1005',
        lastModified: 'Sat, 28 Nov 2026 04:00:00 GMT'
      }
    ]
  },
  bob: {
    '/': [
      {
        name: 'BobPrivate.pdf',
        isDirectory: false,
        size: 9200,
        mimeType: 'application/pdf',
        etag: 'file-bob-1',
        id: '2001',
        lastModified: 'Fri, 27 Nov 2026 16:00:00 GMT'
      }
    ]
  }
};

function parseBasicAuth(header?: string): { username: string; password: string } | null {
  if (!header || !header.startsWith('Basic ')) return null;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const idx = decoded.indexOf(':');
  if (idx < 0) return null;
  return { username: decoded.slice(0, idx), password: decoded.slice(idx + 1) };
}

function renderMultistatusXml(
  loginName: string,
  reqPath: string,
  nodes: FixtureNode[],
  depth: string
): string {
  const davBase = `/remote.php/dav/files/${encodeURIComponent(loginName)}`;
  const responses: string[] = [];

  const cleanReq = reqPath === '/' ? '/' : `/${reqPath.replace(/^\/+|\/+$/g, '')}`;
  const reqHref = cleanReq === '/' ? `${davBase}/` : `${davBase}${cleanReq}/`;

  if (depth === '1') {
    responses.push(`
      <d:response>
        <d:href>${reqHref}</d:href>
        <d:propstat>
          <d:prop>
            <d:displayname>${cleanReq === '/' ? '' : cleanReq.split('/').pop()}</d:displayname>
            <d:resourcetype><d:collection/></d:resourcetype>
            <oc:id>root-${cleanReq}</oc:id>
          </d:prop>
          <d:status>HTTP/1.1 200 OK</d:status>
        </d:propstat>
      </d:response>`);
  }

  for (const node of nodes) {
    const childPath = cleanReq === '/' && depth === '1'
      ? `/${encodeURIComponent(node.name)}`
      : depth === '0'
        ? cleanReq
            .split('/')
            .filter(Boolean)
            .map((s) => encodeURIComponent(s))
            .join('/')
        : `${cleanReq
            .split('/')
            .filter(Boolean)
            .map((s) => encodeURIComponent(s))
            .join('/')}/${encodeURIComponent(node.name)}`;

    const href =
      depth === '0'
        ? `${davBase}/${childPath}${node.isDirectory ? '/' : ''}`
        : cleanReq === '/'
          ? `${davBase}/${encodeURIComponent(node.name)}${node.isDirectory ? '/' : ''}`
          : `${davBase}/${childPath}${node.isDirectory ? '/' : ''}`;

    responses.push(`
      <d:response>
        <d:href>${href}</d:href>
        <d:propstat>
          <d:prop>
            <d:displayname>${node.name}</d:displayname>
            <d:getcontenttype>${node.mimeType}</d:getcontenttype>
            <d:getlastmodified>${node.lastModified}</d:getlastmodified>
            <d:getetag>"${node.etag}"</d:getetag>
            ${node.isDirectory ? '<d:resourcetype><d:collection/></d:resourcetype>' : '<d:resourcetype/>'}
            <oc:id>${node.id}</oc:id>
            <oc:size>${node.size}</oc:size>
            <oc:permissions>${node.isDirectory ? 'RGDNVCK' : 'RGDNVW'}</oc:permissions>
            <oc:owner-id>${loginName}</oc:owner-id>
            <oc:owner-display-name>${loginName.toUpperCase()}</oc:owner-display-name>
            <nc:has-preview>false</nc:has-preview>
          </d:prop>
          <d:status>HTTP/1.1 200 OK</d:status>
        </d:propstat>
      </d:response>`);
  }

  return `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  ${responses.join('\n')}
</d:multistatus>`;
}

export async function startNextcloudFixtureServer(): Promise<NextcloudFixtureHandle> {
  const flows = new Map<
    string,
    { pollToken: string; creds?: { server: string; loginName: string; appPassword: string } }
  >();
  const revokedTokens: string[] = [];
  const dynamicAppPasswords = new Map<string, string>();
  let propfindStatusOverride: number | null = null;
  let revocationStatusOverride: number | null = null;
  let baseUrl = '';

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');

      if (req.method === 'GET' && url.pathname === '/status.php') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            installed: true,
            maintenance: false,
            needsDbUpgrade: false,
            version: '35.0.3.2',
            versionstring: '35.0.3',
            edition: '',
            productname: 'Nextcloud',
            extendedSupport: false
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/index.php/login/v2') {
        const token = `poll_${Math.random().toString(36).slice(2, 12)}`;
        const loginToken = `login_${Math.random().toString(36).slice(2, 12)}`;
        flows.set(loginToken, { pollToken: token });
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            poll: { token, endpoint: `${baseUrl}/index.php/login/v2/poll` },
            login: `${baseUrl}/login/v2/flow/${loginToken}`
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/index.php/login/v2/poll') {
        const params = new URLSearchParams(bodyStr);
        const pollToken = params.get('token');
        const match = Array.from(flows.values()).find((f) => f.pollToken === pollToken);
        if (!match || !match.creds) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end('[]');
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(match.creds));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/ocs/v2.php/cloud/capabilities') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ocs: {
              meta: { status: 'ok', statuscode: 200 },
              data: {
                capabilities: {
                  core: {
                    pollinterval: 60,
                    'webdav-root': 'remote.php/webdav',
                    'can-create-app-token': true
                  },
                  files: { bigfilechunking: true },
                  files_sharing: { api_enabled: true },
                  dav: { chunking: '1.0' }
                }
              }
            }
          })
        );
        return;
      }

      const auth = parseBasicAuth(req.headers['authorization']);
      const matchedUser = auth ? USER_CREDENTIALS[auth.username] : undefined;
      const dynamicUserId = auth ? dynamicAppPasswords.get(auth.password) : undefined;
      const resolvedUserId =
        auth &&
        ((matchedUser &&
          matchedUser.secret === auth.password &&
          !revokedTokens.includes(auth.password) &&
          matchedUser.userId) ||
          (dynamicUserId && !revokedTokens.includes(auth.password) && dynamicUserId))
          ? ((matchedUser && matchedUser.secret === auth.password ? matchedUser.userId : dynamicUserId) as string)
          : null;

      if (!auth || !resolvedUserId) {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ message: 'Unauthorized' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/ocs/v2.php/cloud/user') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ocs: {
              meta: { status: 'ok', statuscode: 200 },
              data: {
                id: resolvedUserId,
                'display-name': `${resolvedUserId.toUpperCase()} Synthetic`,
                email: `${resolvedUserId}@fixture.local`,
                quota: { used: 1048576, total: 10737418240 }
              }
            }
          })
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/ocs/v2.php/core/getapppassword') {
        res.setHeader('Content-Type', 'application/json');
        if (auth.password !== ACCOUNT_PASSWORD.secret) {
          res.statusCode = 403;
          res.end(JSON.stringify({ ocs: { meta: { status: 'failure', statuscode: 403 }, data: [] } }));
          return;
        }
        dynamicAppPasswords.set(ISSUED_APP_PASSWORD, resolvedUserId);
        res.end(JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 200 }, data: { apppassword: ISSUED_APP_PASSWORD } } }));
        return;
      }

      if (req.method === 'DELETE' && url.pathname === '/ocs/v2.php/core/apppassword') {
        if (revocationStatusOverride !== null) {
          res.statusCode = revocationStatusOverride;
          res.end();
          return;
        }
        revokedTokens.push(auth.password);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 200 }, data: [] } }));
        return;
      }

      if (req.method === 'PROPFIND' && url.pathname.startsWith(`/remote.php/dav/files/${resolvedUserId}`)) {
        if (propfindStatusOverride !== null) {
          res.statusCode = propfindStatusOverride;
          res.end();
          return;
        }
        const rawSub = decodeURIComponent(
          url.pathname.slice(`/remote.php/dav/files/${resolvedUserId}`.length)
        );
        const normPath = rawSub.replace(/\/+$/, '') || '/';
        const depth = String(req.headers['depth'] ?? '1');
        const userTree = USER_FILES[resolvedUserId] ?? {};

        if (depth === '1') {
          const children = userTree[normPath];
          if (!children) {
            res.statusCode = 404;
            res.end();
            return;
          }
          res.statusCode = 207;
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          res.end(renderMultistatusXml(resolvedUserId, normPath, children, '1'));
          return;
        }

        // Depth: 0
        if (normPath === '/') {
          res.statusCode = 207;
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          res.end(
            renderMultistatusXml(
              resolvedUserId,
              '/',
              [
                {
                  name: 'All Files',
                  isDirectory: true,
                  size: 0,
                  mimeType: 'httpd/unix-directory',
                  etag: 'root',
                  id: 'root',
                  lastModified: 'Thu, 26 Nov 2026 09:00:00 GMT'
                }
              ],
              '0'
            )
          );
          return;
        }

        const parentParts = normPath.split('/').filter(Boolean);
        const targetName = parentParts.pop()!;
        const parentKey = parentParts.length ? `/${parentParts.join('/')}` : '/';
        const found = (userTree[parentKey] ?? []).find((n) => n.name === targetName);
        if (!found) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.statusCode = 207;
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.end(renderMultistatusXml(resolvedUserId, normPath, [found], '0'));
        return;
      }

      res.statusCode = 404;
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    revokedTokens,
    setRevocationStatusOverride(status: number | null) {
      revocationStatusOverride = status;
    },
    approvePendingFlow(
      loginToken: string,
      loginName: string,
      appPassword: string,
      overrideServerUrl?: string
    ) {
      const entry = flows.get(loginToken);
      if (entry) {
        dynamicAppPasswords.set(appPassword, USER_CREDENTIALS[loginName]?.userId ?? loginName);
        entry.creds = { server: overrideServerUrl ?? baseUrl, loginName, appPassword };
      }
    },
    setPropfindStatusOverride(status: number | null) {
      propfindStatusOverride = status;
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
