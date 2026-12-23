import type {
  AuthMethod,
  CloudFileItem,
  FileListingResponse,
  NextcloudStatus,
  RoadmapMilestoneItem,
  ServerCapabilitiesSummary
} from '@dainas/shared-types';

export interface ProviderRequestPolicy {
  allowPrivateLan: boolean;
  allowInsecureHttpLan?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface ProviderDiscoveryResult {
  normalizedUrl: string;
  tlsVerified: boolean;
  isPrivateLan: boolean;
  latencyMs: number;
  status: NextcloudStatus;
  capabilities?: ServerCapabilitiesSummary;
}

export interface ProviderLoginFlowStart {
  loginUrl: string;
  pollEndpoint: string;
  pollToken: string;
}

export interface ProviderLoginFlowPollResult {
  completed: boolean;
  serverUrl?: string;
  loginName?: string;
  appPassword?: string;
}

export interface ProviderAuthenticatedUser {
  userId: string;
  loginName: string;
  displayName: string;
  email: string | null;
  quotaUsedBytes: number | null;
  quotaTotalBytes: number | null;
  authMethod: AuthMethod;
  capabilities: ServerCapabilitiesSummary;
}

export interface ProviderCredentials {
  serverUrl: string;
  userId?: string;
  loginName: string;
  secret: string;
  webdavRoot?: string;
  authMethod: AuthMethod;
}

export interface CloudStorageProvider {
  readonly id: string;
  discoverServer(serverUrl: string, policy: ProviderRequestPolicy): Promise<ProviderDiscoveryResult>;
  startLoginFlow(serverUrl: string, policy: ProviderRequestPolicy): Promise<ProviderLoginFlowStart>;
  pollLoginFlow(
    pollEndpoint: string,
    pollToken: string,
    policy: ProviderRequestPolicy
  ): Promise<ProviderLoginFlowPollResult>;
  verifyCredentials(
    serverUrl: string,
    username: string,
    secret: string,
    authMethod: AuthMethod,
    policy: ProviderRequestPolicy
  ): Promise<ProviderAuthenticatedUser>;
  revokeSessionSecret(
    credentials: ProviderCredentials,
    policy: ProviderRequestPolicy
  ): Promise<{ revokedUpstream: boolean; retryable: boolean; reason?: string }>;
  listDirectory(
    credentials: ProviderCredentials,
    folderPath: string,
    policy: ProviderRequestPolicy
  ): Promise<FileListingResponse>;
  getItemDetails(
    credentials: ProviderCredentials,
    itemPath: string,
    policy: ProviderRequestPolicy
  ): Promise<CloudFileItem>;
}

export const DAINAS_ROADMAP_ITEMS: readonly RoadmapMilestoneItem[] = [
  {
    id: 'M01',
    title: 'Foundation & Reference Engineering',
    targetRelease: 'v0.1.0',
    status: 'active',
    summary: 'Server discovery, Nextcloud auth, read-only WebDAV files, diagnostics & theme system.'
  },
  {
    id: 'M02',
    title: 'Authentication, Identity & Tenancy',
    targetRelease: 'v0.2.0',
    status: 'planned',
    summary: 'Multi-account switching, device management, MFA flows & workspace RBAC.',
    readOnlyNotice: 'Deferred to Milestone 02'
  },
  {
    id: 'M03',
    title: 'Cloud Drive Read/Write & Sharing',
    targetRelease: 'v0.3.0',
    status: 'planned',
    summary: 'Chunked uploads, rename/move/copy, trash recovery, version history & OCS sharing.',
    readOnlyNotice: 'Read-only in M01; mutations launch in Milestone 03'
  },
  {
    id: 'M04',
    title: 'Windows & Linux Desktop Sync',
    targetRelease: 'v0.4.0',
    status: 'planned',
    summary: 'Tauri 2 desktop client with Rust background sync worker & SQLite journal.',
    readOnlyNotice: 'Sync contracts crate active; native desktop app deferred to M04'
  },
  {
    id: 'M05',
    title: 'Android, iOS & Tablet Clients',
    targetRelease: 'v0.5.0',
    status: 'planned',
    summary: 'Capacitor mobile/tablet apps with native credential vault & camera auto-upload.',
    readOnlyNotice: 'Deferred to Milestone 05'
  },
  {
    id: 'M06',
    title: 'Productivity, Office & Media',
    targetRelease: 'v0.6.0',
    status: 'planned',
    summary: 'Collabora/ONLYOFFICE, CalDAV, CardDAV, Mail, Notes, Photos & Kanban Boards.',
    readOnlyNotice: 'Deferred to Milestone 06'
  },
  {
    id: 'M07',
    title: 'Cloud Talk & Collaboration',
    targetRelease: 'v0.7.0',
    status: 'planned',
    summary: '1:1 & group chat, WebRTC audio/video calling, screen sharing & notifications.',
    readOnlyNotice: 'Deferred to Milestone 07'
  },
  {
    id: 'M08',
    title: '6DAiNAS Personal & Business AI',
    targetRelease: 'v0.8.0',
    status: 'planned',
    summary: 'Local Ollama & opt-in external LLMs, ACL-filtered pgvector RAG & approval-gated tools.',
    readOnlyNotice: 'Contracts defined; AI assistant launches in Milestone 08'
  },
  {
    id: 'M09',
    title: 'App Ecosystem & Automation',
    targetRelease: 'v0.9.0',
    status: 'planned',
    summary: 'Signed extension manifests, permission scopes, webhooks & workflow automation.',
    readOnlyNotice: 'Deferred to Milestone 09'
  },
  {
    id: 'M10',
    title: 'Self-Hosted Admin & NAS Integration',
    targetRelease: 'v0.10.0',
    status: 'planned',
    summary: 'Setup wizard, HTTPS/Cloudflare guides, NAS mounts, backups & rollback.',
    readOnlyNotice: 'Deferred to Milestone 10'
  },
  {
    id: 'M11',
    title: 'Independent 6DAiNAS Server Gate',
    targetRelease: 'v0.11.0',
    status: 'gated',
    summary: 'Architecture decision gate for standalone PostgreSQL/blob server & migration utility.',
    readOnlyNotice: 'Requires separate ADR approval in Milestone 11'
  },
  {
    id: 'M12',
    title: 'Production Release & Distribution',
    targetRelease: 'v1.0.0',
    status: 'planned',
    summary: 'Full security/a11y audit, code signing, store packaging & production release.',
    readOnlyNotice: 'Deferred to Milestone 12'
  }
];
