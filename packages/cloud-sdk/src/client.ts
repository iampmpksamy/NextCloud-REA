import {
  type AiCapabilityStatus,
  type CloudFileItem,
  type CredentialsAuthRequest,
  type DiagnosticsResponse,
  type FileListingResponse,
  type LoginFlowPollResponse,
  type LoginFlowStartRequest,
  type LoginFlowStartResponse,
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

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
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

  pollLoginFlow(flowId: string): Promise<LoginFlowPollResponse> {
    return this.request('/auth/login-flow/poll', {
      method: 'POST',
      body: JSON.stringify({ flowId })
    });
  }

  signInWithCredentials(payload: CredentialsAuthRequest): Promise<SessionStatusResponse> {
    return this.request('/auth/credentials', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  getSession(): Promise<SessionStatusResponse> {
    return this.request('/auth/session');
  }

  logout(): Promise<{ loggedOut: boolean; revokedUpstream: boolean; message: string }> {
    return this.request('/auth/logout', { method: 'POST' });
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
