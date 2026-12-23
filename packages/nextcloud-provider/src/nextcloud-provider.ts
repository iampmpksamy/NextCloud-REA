import {
  type CloudStorageProvider,
  type ProviderAuthenticatedUser,
  type ProviderCredentials,
  type ProviderDiscoveryResult,
  type ProviderLoginFlowPollResult,
  type ProviderLoginFlowStart,
  type ProviderRequestPolicy
} from '@dainas/cloud-sdk';
import {
  NextcloudStatusSchema,
  type AuthMethod,
  type CloudFileItem,
  type FileListingResponse,
  type ServerCapabilitiesSummary
} from '@dainas/shared-types';
import { safeHttpRequest } from './safe-http';
import {
  ProviderNetworkError,
  validateAndResolveTarget,
  type LookupAllFn
} from './ssrf-guard';
import {
  buildBreadcrumbs,
  buildWebDavUrl,
  getParentPath,
  normalizeWebDavFolderPath,
  parseWebDavMultistatus,
  PROPFIND_BODY_XML
} from './webdav';

const USER_AGENT = '6DAiNAS-Cloud/0.1.0 (Nextcloud-Compatible-Client)';

function parseJsonSafe<T>(raw: string, contextLabel: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ProviderNetworkError(
      'UPSTREAM_ERROR',
      `Target ${contextLabel} endpoint did not return valid JSON. Verify this is a compatible Nextcloud server.`,
      502
    );
  }
}

function parseOcsCapabilities(json: unknown): ServerCapabilitiesSummary {
  const root = json as {
    ocs?: {
      data?: {
        capabilities?: {
          core?: {
            pollinterval?: number;
            'webdav-root'?: string;
            'can-create-app-token'?: boolean;
          };
          theming?: { name?: string; color?: string };
          files_sharing?: { api_enabled?: boolean };
          [k: string]: unknown;
        };
      };
    };
  };

  const caps = root?.ocs?.data?.capabilities;
  const core = caps?.core;
  const enabledModules = caps ? Object.keys(caps).filter((k) => Boolean(caps[k])) : [];

  return {
    webdavRoot: core?.['webdav-root'] ?? 'remote.php/webdav',
    pollIntervalSeconds: typeof core?.pollinterval === 'number' ? core.pollinterval : 60,
    themingName: caps?.theming?.name,
    themingColor: caps?.theming?.color,
    filesSharingEnabled: Boolean(caps?.files_sharing?.api_enabled),
    canCreateAppToken: core?.['can-create-app-token'],
    enabledModules
  };
}

export class NextcloudProvider implements CloudStorageProvider {
  readonly id = 'nextcloud';

  constructor(private readonly lookupAll?: LookupAllFn) {}

  async discoverServer(
    serverUrl: string,
    policy: ProviderRequestPolicy
  ): Promise<ProviderDiscoveryResult> {
    const validated = await validateAndResolveTarget(serverUrl, policy, this.lookupAll);
    const statusUrl = `${validated.normalizedOrigin}${validated.basePath}/status.php`;

    const statusRes = await safeHttpRequest({
      method: 'GET',
      url: statusUrl,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      },
      policy,
      lookupAll: this.lookupAll
    });

    if (statusRes.status < 200 || statusRes.status >= 300) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `Server did not return a valid Nextcloud /status.php response (HTTP ${statusRes.status}).`,
        502,
        statusRes.status
      );
    }

    let rawStatus: Record<string, unknown>;
    try {
      rawStatus = parseJsonSafe<Record<string, unknown>>(statusRes.body, '/status.php');
    } catch {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        'Target /status.php endpoint did not return JSON. Verify this is a Nextcloud server.',
        502
      );
    }

    const parsedStatus = NextcloudStatusSchema.safeParse({
      installed: Boolean(rawStatus['installed']),
      maintenance: Boolean(rawStatus['maintenance']),
      needsDbUpgrade: Boolean(rawStatus['needsDbUpgrade']),
      version: String(rawStatus['version'] ?? ''),
      versionString: String(rawStatus['versionstring'] ?? rawStatus['version'] ?? ''),
      edition: String(rawStatus['edition'] ?? ''),
      productName: String(rawStatus['productname'] ?? 'Nextcloud'),
      extendedSupport: Boolean(rawStatus['extendedSupport'] ?? false)
    });

    if (!parsedStatus.success || !parsedStatus.data.version) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        'Incompatible Nextcloud status payload returned by server.',
        502
      );
    }

    let capabilities: ServerCapabilitiesSummary | undefined;
    try {
      const capRes = await safeHttpRequest({
        method: 'GET',
        url: `${validated.normalizedOrigin}${validated.basePath}/ocs/v2.php/cloud/capabilities?format=json`,
        headers: {
          Accept: 'application/json',
          'OCS-APIRequest': 'true',
          'User-Agent': USER_AGENT
        },
        policy,
        lookupAll: this.lookupAll
      });
      if (capRes.status >= 200 && capRes.status < 300) {
        capabilities = parseOcsCapabilities(JSON.parse(capRes.body));
      }
    } catch {
      // Unauthenticated capabilities may be restricted on hardened instances.
    }

    return {
      normalizedUrl: `${validated.normalizedOrigin}${validated.basePath}`,
      tlsVerified: statusRes.tlsVerified,
      isPrivateLan: statusRes.isPrivateLan,
      latencyMs: statusRes.latencyMs,
      status: parsedStatus.data,
      capabilities
    };
  }

  async startLoginFlow(
    serverUrl: string,
    policy: ProviderRequestPolicy
  ): Promise<ProviderLoginFlowStart> {
    const validated = await validateAndResolveTarget(serverUrl, policy, this.lookupAll);
    const res = await safeHttpRequest({
      method: 'POST',
      url: `${validated.normalizedOrigin}${validated.basePath}/index.php/login/v2`,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      },
      policy,
      lookupAll: this.lookupAll
    });

    if (res.status < 200 || res.status >= 300) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `Login Flow v2 is unavailable on this Nextcloud server (HTTP ${res.status}).`,
        502,
        res.status
      );
    }

    const payload = parseJsonSafe<{
      login?: string;
      poll?: { endpoint?: string; token?: string };
    }>(res.body, '/index.php/login/v2');

    if (!payload.login || !payload.poll?.endpoint || !payload.poll?.token) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        'Server returned an incomplete Login Flow v2 initialization payload.',
        502
      );
    }

    const loginTarget = await validateAndResolveTarget(payload.login, policy, this.lookupAll);
    const pollTarget = await validateAndResolveTarget(payload.poll.endpoint, policy, this.lookupAll);
    if (
      loginTarget.normalizedOrigin !== validated.normalizedOrigin ||
      pollTarget.normalizedOrigin !== validated.normalizedOrigin
    ) {
      throw new ProviderNetworkError(
        'SSRF_BLOCKED',
        'Login Flow v2 returned endpoints outside the configured Nextcloud server origin.',
        403
      );
    }

    return {
      loginUrl: payload.login,
      pollEndpoint: payload.poll.endpoint,
      pollToken: payload.poll.token
    };
  }

  async pollLoginFlow(
    pollEndpoint: string,
    pollToken: string,
    policy: ProviderRequestPolicy
  ): Promise<ProviderLoginFlowPollResult> {
    const body = new URLSearchParams({ token: pollToken }).toString();
    const res = await safeHttpRequest({
      method: 'POST',
      url: pollEndpoint,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT
      },
      body,
      policy,
      lookupAll: this.lookupAll
    });

    if (res.status === 404) {
      return { completed: false };
    }

    if (res.status < 200 || res.status >= 300) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `Login Flow v2 polling failed (HTTP ${res.status}).`,
        502,
        res.status
      );
    }

    const data = parseJsonSafe<{
      server?: string;
      loginName?: string;
      appPassword?: string;
    }>(res.body, 'Login Flow v2 poll');

    if (!data.server || !data.loginName || !data.appPassword) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        'Login Flow v2 response missing credentials.',
        502
      );
    }

    return {
      completed: true,
      serverUrl: data.server,
      loginName: data.loginName,
      appPassword: data.appPassword
    };
  }

  async verifyCredentials(
    serverUrl: string,
    username: string,
    secret: string,
    authMethod: AuthMethod,
    policy: ProviderRequestPolicy
  ): Promise<ProviderAuthenticatedUser> {
    const validated = await validateAndResolveTarget(serverUrl, policy, this.lookupAll);
    const basicToken = Buffer.from(`${username}:${secret}`, 'utf8').toString('base64');
    const authHeaders = {
      Accept: 'application/json',
      'OCS-APIRequest': 'true',
      Authorization: `Basic ${basicToken}`,
      'User-Agent': USER_AGENT
    };

    const userRes = await safeHttpRequest({
      method: 'GET',
      url: `${validated.normalizedOrigin}${validated.basePath}/ocs/v2.php/cloud/user?format=json`,
      headers: authHeaders,
      policy,
      lookupAll: this.lookupAll
    });

    if (userRes.status === 401 || userRes.status === 403) {
      throw new ProviderNetworkError(
        'UNAUTHORIZED',
        'Authentication rejected by Nextcloud server. Check username, password, or App Password.',
        401,
        userRes.status
      );
    }

    if (userRes.status < 200 || userRes.status >= 300) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `Unable to verify user profile via OCS (HTTP ${userRes.status}).`,
        502,
        userRes.status
      );
    }

    if (authMethod === 'app_password') {
      await this.requireAppPassword(`${validated.normalizedOrigin}${validated.basePath}`, username, authHeaders, policy);
    }

    const userJson = parseJsonSafe<{
      ocs?: {
        data?: {
          id?: string;
          'display-name'?: string;
          displayname?: string;
          email?: string | null;
          quota?: { used?: number; total?: number };
        };
      };
    }>(userRes.body, '/ocs/v2.php/cloud/user');

    const userData = userJson?.ocs?.data;
    const resolvedUserId = userData?.id || username;

    const capRes = await safeHttpRequest({
      method: 'GET',
      url: `${validated.normalizedOrigin}${validated.basePath}/ocs/v2.php/cloud/capabilities?format=json`,
      headers: authHeaders,
      policy,
      lookupAll: this.lookupAll
    });

    let capabilities: ServerCapabilitiesSummary = {
      webdavRoot: 'remote.php/webdav',
      pollIntervalSeconds: 60,
      filesSharingEnabled: false,
      enabledModules: []
    };
    if (capRes.status >= 200 && capRes.status < 300) {
      try {
        capabilities = parseOcsCapabilities(
          parseJsonSafe(capRes.body, '/ocs/v2.php/cloud/capabilities')
        );
      } catch {
        // Non-JSON capabilities fallback keeps basic webdavRoot usable on non-standard proxies
      }
    }

    // Confirm WebDAV endpoint responds 207/2xx using canonical Nextcloud userId path and original loginName credential
    const davCheck = await safeHttpRequest({
      method: 'PROPFIND',
      url: buildWebDavUrl(validated.normalizedOrigin, validated.basePath, resolvedUserId, '/'),
      headers: {
        Authorization: `Basic ${basicToken}`,
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
        'User-Agent': USER_AGENT
      },
      body: PROPFIND_BODY_XML,
      policy,
      lookupAll: this.lookupAll
    });

    if (davCheck.status === 401 || davCheck.status === 403) {
      throw new ProviderNetworkError('UNAUTHORIZED', 'WebDAV access denied for account.', 401, davCheck.status);
    }

    if (davCheck.status !== 207 && (davCheck.status < 200 || davCheck.status >= 300)) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `WebDAV verification failed (HTTP ${davCheck.status}).`,
        502,
        davCheck.status
      );
    }

    return {
      userId: resolvedUserId,
      loginName: username,
      displayName: userData?.['display-name'] || userData?.displayname || resolvedUserId,
      email: userData?.email ?? null,
      quotaUsedBytes: typeof userData?.quota?.used === 'number' ? userData.quota.used : null,
      quotaTotalBytes: typeof userData?.quota?.total === 'number' ? userData.quota.total : null,
      authMethod,
      capabilities
    };
  }

  /**
   * Nextcloud refuses to issue an app password to a request that already uses one. If it issues one,
   * the person typed their account password: the new app password is deleted and sign-in is refused.
   */
  private async requireAppPassword(
    baseUrl: string,
    username: string,
    authHeaders: Record<string, string>,
    policy: ProviderRequestPolicy
  ): Promise<void> {
    const res = await safeHttpRequest({
      method: 'GET',
      url: `${baseUrl}/ocs/v2.php/core/getapppassword?format=json`,
      headers: authHeaders,
      policy,
      lookupAll: this.lookupAll
    });
    if (res.status === 403) return;
    if (res.status < 200 || res.status >= 300) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `The server did not confirm that this is an app password (HTTP ${res.status}). Use browser sign-in instead.`,
        502,
        res.status
      );
    }
    const issued = parseJsonSafe<{ ocs?: { data?: { apppassword?: string } } }>(
      res.body,
      '/ocs/v2.php/core/getapppassword'
    )?.ocs?.data?.apppassword;
    if (issued) {
      await safeHttpRequest({
        method: 'DELETE',
        url: `${baseUrl}/ocs/v2.php/core/apppassword`,
        headers: {
          ...authHeaders,
          Authorization: `Basic ${Buffer.from(`${username}:${issued}`, 'utf8').toString('base64')}`
        },
        policy,
        lookupAll: this.lookupAll
      }).catch(() => undefined);
    }
    throw new ProviderNetworkError(
      'APP_PASSWORD_REQUIRED',
      'This is your account password. Use browser sign-in, or create an app password in your Nextcloud security settings.',
      400
    );
  }

  async revokeSessionSecret(
    credentials: ProviderCredentials,
    policy: ProviderRequestPolicy
  ): Promise<{ revokedUpstream: boolean; retryable: boolean; reason?: string }> {
    try {
      const validated = await validateAndResolveTarget(credentials.serverUrl, policy, this.lookupAll);
      const basicToken = Buffer.from(`${credentials.loginName}:${credentials.secret}`, 'utf8').toString('base64');
      const res = await safeHttpRequest({
        method: 'DELETE',
        url: `${validated.normalizedOrigin}${validated.basePath}/ocs/v2.php/core/apppassword`,
        headers: {
          Accept: 'application/json',
          'OCS-APIRequest': 'true',
          Authorization: `Basic ${basicToken}`,
          'User-Agent': USER_AGENT
        },
        policy,
        lookupAll: this.lookupAll
      });

      if (res.status >= 200 && res.status < 300) {
        return { revokedUpstream: true, retryable: false };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          revokedUpstream: false,
          retryable: false,
          reason: 'Session terminated. The app password was no longer valid on your server.'
        };
      }
      return {
        revokedUpstream: false,
        retryable: true,
        reason: `Upstream app password revocation returned HTTP ${res.status}; local session cleared.`
      };
    } catch (err) {
      return {
        revokedUpstream: false,
        retryable: true,
        reason: err instanceof Error ? err.message : 'Upstream revocation failed; local session cleared.'
      };
    }
  }

  async listDirectory(
    credentials: ProviderCredentials,
    folderPath: string,
    policy: ProviderRequestPolicy
  ): Promise<FileListingResponse> {
    const validated = await validateAndResolveTarget(credentials.serverUrl, policy, this.lookupAll);
    const normalizedPath = normalizeWebDavFolderPath(folderPath);
    const davOwner = credentials.userId || credentials.loginName;
    const targetUrl = buildWebDavUrl(
      validated.normalizedOrigin,
      validated.basePath,
      davOwner,
      normalizedPath
    );
    const basicToken = Buffer.from(`${credentials.loginName}:${credentials.secret}`, 'utf8').toString('base64');

    const res = await safeHttpRequest({
      method: 'PROPFIND',
      url: targetUrl,
      headers: {
        Authorization: `Basic ${basicToken}`,
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
        'User-Agent': USER_AGENT
      },
      body: PROPFIND_BODY_XML,
      policy,
      lookupAll: this.lookupAll
    });

    if (res.status === 401 || res.status === 403) {
      throw new ProviderNetworkError('UNAUTHORIZED', 'Nextcloud WebDAV session expired or unauthorized.', 401, res.status);
    }

    if (res.status !== 207 && (res.status < 200 || res.status >= 300)) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `WebDAV PROPFIND failed for "${normalizedPath}" (HTTP ${res.status}).`,
        res.status === 404 ? 404 : 502,
        res.status
      );
    }

    const items = parseWebDavMultistatus(res.body, davOwner, normalizedPath, '1');
    return {
      path: normalizedPath,
      parentPath: getParentPath(normalizedPath),
      breadcrumbs: buildBreadcrumbs(normalizedPath),
      items,
      fetchedAt: new Date().toISOString(),
      readOnly: true,
      source: 'webdav'
    };
  }

  async getItemDetails(
    credentials: ProviderCredentials,
    itemPath: string,
    policy: ProviderRequestPolicy
  ): Promise<CloudFileItem> {
    const validated = await validateAndResolveTarget(credentials.serverUrl, policy, this.lookupAll);
    const normalizedPath = normalizeWebDavFolderPath(itemPath);
    const davOwner = credentials.userId || credentials.loginName;
    const targetUrl = buildWebDavUrl(
      validated.normalizedOrigin,
      validated.basePath,
      davOwner,
      normalizedPath
    );
    const basicToken = Buffer.from(`${credentials.loginName}:${credentials.secret}`, 'utf8').toString('base64');

    const res = await safeHttpRequest({
      method: 'PROPFIND',
      url: targetUrl,
      headers: {
        Authorization: `Basic ${basicToken}`,
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
        'User-Agent': USER_AGENT
      },
      body: PROPFIND_BODY_XML,
      policy,
      lookupAll: this.lookupAll
    });

    if (res.status === 401 || res.status === 403) {
      throw new ProviderNetworkError('UNAUTHORIZED', 'WebDAV authorization rejected.', 401, res.status);
    }

    if (res.status !== 207 && (res.status < 200 || res.status >= 300)) {
      throw new ProviderNetworkError(
        'UPSTREAM_ERROR',
        `Unable to read item details for "${normalizedPath}" (HTTP ${res.status}).`,
        res.status === 404 ? 404 : 502,
        res.status
      );
    }

    const items = parseWebDavMultistatus(res.body, davOwner, normalizedPath, '0');
    const first = items[0];
    if (!first) {
      throw new ProviderNetworkError('UPSTREAM_ERROR', `WebDAV item "${normalizedPath}" was not found.`, 404);
    }
    return first;
  }
}
