import type {
  AdminUser,
  AuditEvent,
  ChangePassword,
  CompleteUpload,
  CreateFolder,
  CreateUser,
  DeviceKind,
  DeviceSummary,
  FileItem,
  FolderListing,
  LoginRequest,
  RoadmapItem,
  ServerStatus,
  SessionStatus,
  SetupRequest,
  StartUpload,
  StructuredErrorResponse,
  TrashItem,
  UpdateNode,
  UpdateUser,
  UploadState,
  UserPreferences,
  UserSummary
} from '@dainas/shared-types';

export class CloudApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CloudApiError';
  }
}

const CHUNK_BYTES = 8 * 1024 * 1024;
const RETRY_DELAYS_MS = [1000, 3000, 8000, 20_000];

export interface UploadOptions {
  parentId: string | null;
  name?: string;
  /** Version of the file that this upload replaces. */
  replaces?: string;
  onProgress?: (sentBytes: number) => void;
  signal?: AbortSignal;
  /** Asked when the name is taken. Return how to settle it, or null to give up. */
  onConflict?: (existing: FileItem) => Promise<CompleteUpload | null>;
}

export class DainasCloudClient {
  constructor(private readonly baseUrl = '/api/v1') {}

  private csrfToken: string | undefined;
  /** Called when the server no longer accepts the session that this page was using. */
  onSessionEnded: (() => void) | undefined;

  private async request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    try {
      return await this.send<T>(path, method, body, signal);
    } catch (err) {
      if (err instanceof CloudApiError && err.code === 'SESSION_REQUIRED') this.onSessionEnded?.();
      // Another tab signed in again, so the token changed. Fetch the new one and try once more.
      if (!(err instanceof CloudApiError) || err.code !== 'CSRF_INVALID') throw err;
      await this.getSession();
      return this.send<T>(path, method, body, signal);
    }
  }

  private async send<T>(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {};
    if (method !== 'GET' && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken;
    const raw = body instanceof Blob;
    if (body !== undefined) headers['Content-Type'] = raw ? 'application/octet-stream' : 'application/json';
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
      ...(signal ? { signal } : {})
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined; // An error page of a proxy
    }
    if (!res.ok) {
      const err = parsed as Partial<StructuredErrorResponse> | undefined;
      throw new CloudApiError(
        res.status,
        err?.code ?? `HTTP_${res.status}`,
        err?.message ?? `The server answered with an error (${res.status}).`,
        err?.details
      );
    }
    return parsed as T;
  }

  private async remember(answer: Promise<SessionStatus>): Promise<SessionStatus> {
    const status = await answer;
    this.csrfToken = status.csrfToken ?? this.csrfToken;
    return status;
  }

  // ── Sign-in ──
  isSetupNeeded(): Promise<{ needed: boolean }> {
    return this.request('/setup');
  }
  setup(input: SetupRequest): Promise<SessionStatus> {
    return this.remember(this.send('/setup', 'POST', input));
  }
  login(input: LoginRequest): Promise<SessionStatus> {
    return this.remember(this.send('/auth/login', 'POST', input));
  }
  getSession(): Promise<SessionStatus> {
    return this.remember(this.send('/auth/session', 'GET'));
  }
  logout(): Promise<void> {
    return this.request('/auth/logout', 'POST');
  }

  // ── Account and devices ──
  getAccount(): Promise<UserSummary> {
    return this.request('/account');
  }
  changePassword(input: ChangePassword): Promise<void> {
    return this.request('/account/password', 'POST', input);
  }
  savePreferences(input: UserPreferences): Promise<UserPreferences> {
    return this.request('/account/preferences', 'PUT', input);
  }
  async listDevices(): Promise<DeviceSummary[]> {
    return (await this.request<{ items: DeviceSummary[] }>('/devices')).items;
  }
  revokeDevice(id: string): Promise<void> {
    return this.request(`/devices/${encodeURIComponent(id)}`, 'DELETE');
  }
  revokeOtherDevices(): Promise<void> {
    return this.request('/devices/revoke-others', 'POST');
  }
  describeDeviceLogin(code: string): Promise<{ kind: DeviceKind; name: string }> {
    return this.request(`/devices/login/${encodeURIComponent(code)}`);
  }
  approveDeviceLogin(code: string): Promise<void> {
    return this.request(`/devices/login/${encodeURIComponent(code)}/approve`, 'POST');
  }

  // ── Files ──
  listFolder(folderId: string | null): Promise<FolderListing> {
    return this.request(folderId ? `/files?folder=${encodeURIComponent(folderId)}` : '/files');
  }
  createFolder(input: CreateFolder): Promise<FileItem> {
    return this.request('/files/folders', 'POST', input);
  }
  updateItem(id: string, change: UpdateNode): Promise<FileItem> {
    return this.request(`/files/${encodeURIComponent(id)}`, 'PATCH', change);
  }
  trashItem(id: string): Promise<void> {
    return this.request(`/files/${encodeURIComponent(id)}`, 'DELETE');
  }
  downloadUrl(id: string): string {
    return `${this.baseUrl}/files/${encodeURIComponent(id)}/content`;
  }
  async listTrash(): Promise<TrashItem[]> {
    return (await this.request<{ items: TrashItem[] }>('/trash')).items;
  }
  restoreItem(id: string): Promise<FileItem> {
    return this.request(`/trash/${encodeURIComponent(id)}/restore`, 'POST');
  }
  deleteForGood(id: string): Promise<{ deleted: number }> {
    return this.request(`/trash/${encodeURIComponent(id)}`, 'DELETE');
  }
  emptyTrash(): Promise<{ deleted: number }> {
    return this.request('/trash', 'DELETE');
  }

  /** Sends a file in chunks. After a lost connection it continues where the server stopped. */
  async upload(file: File, options: UploadOptions): Promise<FileItem | null> {
    const { signal, onProgress } = options;
    const start: StartUpload = {
      parentId: options.parentId,
      name: options.name ?? file.name,
      size: file.size,
      modifiedAt: new Date(file.lastModified).toISOString(),
      ...(options.replaces ? { replaces: options.replaces } : {})
    };
    const upload = await this.request<UploadState>('/uploads', 'POST', start, signal);
    const url = `/uploads/${upload.id}`;
    try {
      let received = 0;
      let failures = 0;
      while (received < file.size) {
        try {
          const chunk = file.slice(received, received + Math.min(CHUNK_BYTES, upload.maxChunkBytes));
          received = (await this.request<UploadState>(`${url}?offset=${received}`, 'PUT', chunk, signal)).received;
          failures = 0;
          onProgress?.(received);
        } catch (err) {
          const lasting = err instanceof CloudApiError && err.statusCode < 500 && err.code !== 'WRONG_OFFSET' && err.code !== 'UPLOAD_BUSY';
          if (lasting || signal?.aborted || failures >= RETRY_DELAYS_MS.length) throw err;
          await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[failures]));
          failures += 1;
          received = await this.request<UploadState>(url, 'GET', undefined, signal).then(
            (s) => s.received,
            () => received
          );
        }
      }
      let settle: CompleteUpload = {};
      for (;;) {
        try {
          return await this.request<FileItem>(`${url}/complete`, 'POST', settle, signal);
        } catch (err) {
          const existing = err instanceof CloudApiError ? (err.details?.['existing'] as FileItem | undefined) : undefined;
          if (!existing || !options.onConflict) throw err;
          const answer = await options.onConflict(existing);
          if (!answer) {
            await this.request(url, 'DELETE').catch(() => undefined);
            return null;
          }
          settle = answer;
        }
      }
    } catch (err) {
      await this.request(url, 'DELETE').catch(() => undefined);
      throw err;
    }
  }

  // ── Administration ──
  async listUsers(): Promise<AdminUser[]> {
    return (await this.request<{ items: AdminUser[] }>('/admin/users')).items;
  }
  createUser(input: CreateUser): Promise<UserSummary> {
    return this.request('/admin/users', 'POST', input);
  }
  updateUser(id: string, change: UpdateUser): Promise<UserSummary> {
    return this.request(`/admin/users/${encodeURIComponent(id)}`, 'PATCH', change);
  }
  async listAudit(before?: number): Promise<AuditEvent[]> {
    return (await this.request<{ items: AuditEvent[] }>(`/admin/audit${before ? `?before=${before}` : ''}`)).items;
  }
  getServerStatus(): Promise<ServerStatus> {
    return this.request('/admin/status');
  }

  async getRoadmap(): Promise<RoadmapItem[]> {
    return (await this.request<{ items: RoadmapItem[] }>('/roadmap')).items;
  }
}
