import {
  type AccountSummary,
  type AiCapabilityStatus,
  type CloudFileItem,
  type CredentialsAuthRequest,
  type DeviceSummary,
  type DiagnosticsResponse,
  type FileListingResponse,
  type LoginFlowPollResponse,
  type LoginFlowStartRequest,
  type LoginFlowStartResponse,
  type PublicConfig,
  type RevocationResult,
  type RoadmapMilestoneItem,
  type ServerDiscoverRequest,
  type ServerDiscoverResponse,
  type SessionStatusResponse,
  type StructuredErrorResponse,
  type UserPreferences
} from '@dainas/shared-types';

export class CloudApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly requestId?: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CloudApiError';
  }
}

export class DainasCloudClient {
  constructor(private readonly baseUrl = '/api/v1') {}

  private csrfToken: string | undefined;
  /** Called when the server no longer accepts the session that this page was using. */
  onSessionEnded: (() => void) | undefined;

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    try {
      return await this.send<T>(path, init);
    } catch (err) {
      // Another tab signed in again, so the token changed. Fetch the new one and try once more.
      if (err instanceof CloudApiError && err.statusCode === 401 && !path.startsWith('/auth/')) {
        this.onSessionEnded?.();
      }
      if (!(err instanceof CloudApiError) || err.code !== 'CSRF_INVALID') throw err;
      await this.getSession();
      return this.send<T>(path, init);
    }
  }

  private remember<T extends { csrfToken?: string }>(res: T): T {
    this.csrfToken = res.csrfToken ?? this.csrfToken;
    return res;
  }

  private async send<T>(path: string, init: RequestInit): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.csrfToken && init.method && init.method !== 'GET') {
      headers.set('X-CSRF-Token', this.csrfToken);
    }
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      credentials: 'include'
    });

    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as unknown) : undefined;

    if (!res.ok) {
      const err = parsed as Partial<StructuredErrorResponse> | undefined;
      throw new CloudApiError(
        res.status,
        err?.code ?? `HTTP_${res.status}`,
        err?.message ?? `Request failed with status ${res.status}`,
        err?.requestId,
        err?.details
      );
    }

    return parsed as T;
  }

  getHealth(): Promise<{ status: string; version: string; database: { mode: string; connected: boolean } }> {
    return this.request('/health');
  }

  getPublicConfig(): Promise<PublicConfig> {
    return this.request('/config/public');
  }

  getRoadmap(): Promise<{ items: RoadmapMilestoneItem[] }> {
    return this.request('/roadmap');
  }

  getAiCapabilities(): Promise<AiCapabilityStatus> {
    return this.request('/ai/capabilities');
  }

  discoverServer(payload: ServerDiscoverRequest): Promise<ServerDiscoverResponse> {
    return this.request('/servers/discover', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  startLoginFlow(payload: LoginFlowStartRequest): Promise<LoginFlowStartResponse> {
    return this.request('/auth/login-flow/start', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  async pollLoginFlow(flowId: string): Promise<LoginFlowPollResponse> {
    return this.remember(
      await this.request<LoginFlowPollResponse>('/auth/login-flow/poll', {
        method: 'POST',
        body: JSON.stringify({ flowId })
      })
    );
  }

  async signInWithCredentials(payload: CredentialsAuthRequest): Promise<SessionStatusResponse> {
    return this.remember(
      await this.request<SessionStatusResponse>('/auth/credentials', {
        method: 'POST',
        body: JSON.stringify(payload)
      })
    );
  }

  async getSession(): Promise<SessionStatusResponse> {
    return this.remember(await this.send<SessionStatusResponse>('/auth/session', {}));
  }

  logout(): Promise<{ loggedOut: boolean; revokedUpstream: boolean; message: string }> {
    return this.request('/auth/logout', { method: 'POST' });
  }

  async listAccounts(): Promise<AccountSummary[]> {
    return (await this.request<{ items: AccountSummary[] }>('/accounts')).items;
  }

  async activateAccount(id: string): Promise<SessionStatusResponse> {
    return this.remember(
      await this.request<SessionStatusResponse>(`/accounts/${encodeURIComponent(id)}/activate`, { method: 'POST' })
    );
  }

  async listDevices(): Promise<DeviceSummary[]> {
    return (await this.request<{ items: DeviceSummary[] }>('/devices')).items;
  }

  revokeDevice(id: string): Promise<RevocationResult> {
    return this.request(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  revokeOtherDevices(): Promise<RevocationResult> {
    return this.request('/devices/revoke-others', { method: 'POST' });
  }

  listFiles(folderPath = '/'): Promise<FileListingResponse> {
    return this.request(`/files?path=${encodeURIComponent(folderPath)}`);
  }

  getFileDetails(itemPath: string): Promise<{ item: CloudFileItem }> {
    return this.request(`/files/details?path=${encodeURIComponent(itemPath)}`);
  }

  getPreferences(): Promise<UserPreferences> {
    return this.request('/preferences');
  }

  updatePreferences(prefs: UserPreferences): Promise<UserPreferences> {
    return this.request('/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs)
    });
  }

  getDiagnostics(): Promise<DiagnosticsResponse> {
    return this.request('/diagnostics');
  }
}
