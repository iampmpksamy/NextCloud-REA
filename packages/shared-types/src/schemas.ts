import { z } from 'zod';

export const ThemeModeSchema = z.enum(['light', 'dark', 'system']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const DensityModeSchema = z.enum(['comfortable', 'compact']);
export type DensityMode = z.infer<typeof DensityModeSchema>;

export const ServerDiscoverRequestSchema = z.object({
  serverUrl: z.string().trim().min(1).max(2048),
  allowPrivateLan: z.boolean().optional().default(false)
});
export type ServerDiscoverRequest = z.infer<typeof ServerDiscoverRequestSchema>;

export const NextcloudStatusSchema = z.object({
  installed: z.boolean(),
  maintenance: z.boolean(),
  needsDbUpgrade: z.boolean(),
  version: z.string(),
  versionString: z.string(),
  edition: z.string().default(''),
  productName: z.string().default('Nextcloud'),
  extendedSupport: z.boolean().optional().default(false)
});
export type NextcloudStatus = z.infer<typeof NextcloudStatusSchema>;

export const ServerCapabilitiesSummarySchema = z.object({
  webdavRoot: z.string().default('remote.php/webdav'),
  pollIntervalSeconds: z.number().int().nonnegative().default(60),
  themingName: z.string().optional(),
  themingColor: z.string().optional(),
  filesSharingEnabled: z.boolean().default(false),
  canCreateAppToken: z.boolean().optional(),
  enabledModules: z.array(z.string()).default([])
});
export type ServerCapabilitiesSummary = z.infer<typeof ServerCapabilitiesSummarySchema>;

export const ServerDiscoverResponseSchema = z.object({
  normalizedUrl: z.string().url(),
  reachable: z.boolean(),
  tlsVerified: z.boolean(),
  isPrivateLan: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  status: NextcloudStatusSchema,
  capabilities: ServerCapabilitiesSummarySchema.optional(),
  checkedAt: z.string()
});
export type ServerDiscoverResponse = z.infer<typeof ServerDiscoverResponseSchema>;

export const LoginFlowStartRequestSchema = z.object({
  serverUrl: z.string().trim().min(1).max(2048),
  allowPrivateLan: z.boolean().optional().default(false)
});
export type LoginFlowStartRequest = z.infer<typeof LoginFlowStartRequestSchema>;

export const LoginFlowStartResponseSchema = z.object({
  flowId: z.string().min(1),
  loginUrl: z.string().url(),
  normalizedServerUrl: z.string().url(),
  expiresAt: z.string()
});
export type LoginFlowStartResponse = z.infer<typeof LoginFlowStartResponseSchema>;

export const LoginFlowPollRequestSchema = z.object({
  flowId: z.string().min(1)
});
export type LoginFlowPollRequest = z.infer<typeof LoginFlowPollRequestSchema>;

export const CredentialsAuthRequestSchema = z.object({
  serverUrl: z.string().trim().min(1).max(2048),
  username: z.string().trim().min(1).max(255),
  secret: z.string().min(1).max(1024),
  allowPrivateLan: z.boolean().optional().default(false)
});
export type CredentialsAuthRequest = z.infer<typeof CredentialsAuthRequestSchema>;

export const AuthMethodSchema = z.enum(['login_flow_v2', 'app_password']);
export type AuthMethod = z.infer<typeof AuthMethodSchema>;

export const DeviceKindSchema = z.enum(['web', 'windows', 'linux', 'macos', 'android', 'ios']);
export type DeviceKind = z.infer<typeof DeviceKindSchema>;

export const SessionSummarySchema = z.object({
  serverUrl: z.string().url(),
  serverProductName: z.string(),
  serverVersion: z.string(),
  userId: z.string(),
  loginName: z.string(),
  displayName: z.string(),
  email: z.string().nullable().optional(),
  quotaUsedBytes: z.number().nonnegative().nullable().optional(),
  quotaTotalBytes: z.number().nonnegative().nullable().optional(),
  authMethod: AuthMethodSchema,
  allowPrivateLan: z.boolean(),
  capabilities: ServerCapabilitiesSummarySchema.optional(),
  createdAt: z.string(),
  expiresAt: z.string()
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const UserPreferencesSchema = z.object({
  theme: ThemeModeSchema.default('system'),
  density: DensityModeSchema.default('comfortable'),
  updatedAt: z.string().optional()
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

export const SessionStatusResponseSchema = z.object({
  authenticated: z.boolean(),
  session: SessionSummarySchema.optional(),
  /** Send back as X-CSRF-Token with every write. */
  csrfToken: z.string().optional(),
  preferences: UserPreferencesSchema.optional()
});
export type SessionStatusResponse = z.infer<typeof SessionStatusResponseSchema>;

export const LoginFlowPollResponseSchema = z.object({
  status: z.enum(['pending', 'authenticated', 'expired']),
  session: SessionSummarySchema.optional(),
  csrfToken: z.string().optional(),
  preferences: UserPreferencesSchema.optional()
});
export type LoginFlowPollResponse = z.infer<typeof LoginFlowPollResponseSchema>;

export const AccountSummarySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  loginName: z.string(),
  serverUrl: z.string(),
  current: z.boolean(),
  state: z.enum(['ready', 'sign_in_again'])
});
export type AccountSummary = z.infer<typeof AccountSummarySchema>;

export const DeviceSummarySchema = z.object({
  id: z.string(),
  kind: DeviceKindSchema,
  name: z.string(),
  current: z.boolean(),
  authMethod: AuthMethodSchema,
  createdAt: z.string(),
  lastSeenAt: z.string(),
  /** "revoking": access has ended here, the server has not confirmed yet. */
  state: z.enum(['active', 'revoking'])
});
export type DeviceSummary = z.infer<typeof DeviceSummarySchema>;

export const DeviceLoginStartRequestSchema = LoginFlowStartRequestSchema.extend({
  deviceKind: DeviceKindSchema.exclude(['web']),
  deviceName: z.string().trim().min(1).max(80)
});
export type DeviceLoginStartRequest = z.infer<typeof DeviceLoginStartRequestSchema>;

export const DeviceLoginPollResponseSchema = z.object({
  status: z.enum(['pending', 'authenticated', 'expired']),
  session: SessionSummarySchema.optional(),
  /** Shown once. Send as "Authorization: Bearer", keep only in the system keystore. */
  deviceToken: z.string().optional(),
  /** Desktop only, for direct sync (ADR-014). Shown once. */
  upstream: z.object({ serverUrl: z.string(), loginName: z.string(), appPassword: z.string() }).optional()
});
export type DeviceLoginPollResponse = z.infer<typeof DeviceLoginPollResponseSchema>;

export const RevocationResultSchema = z.object({
  revoked: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative()
});
export type RevocationResult = z.infer<typeof RevocationResultSchema>;

export const CloudFileItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  isDirectory: z.boolean(),
  sizeBytes: z.number().int().nonnegative(),
  mimeType: z.string(),
  etag: z.string(),
  lastModified: z.string(),
  permissions: z.string(),
  ownerId: z.string().optional(),
  ownerDisplayName: z.string().optional(),
  hasPreview: z.boolean().default(false),
  checksums: z.string().optional(),
  favorite: z.boolean().default(false)
});
export type CloudFileItem = z.infer<typeof CloudFileItemSchema>;

export const BreadcrumbSegmentSchema = z.object({
  name: z.string(),
  path: z.string()
});
export type BreadcrumbSegment = z.infer<typeof BreadcrumbSegmentSchema>;

export const FileListingResponseSchema = z.object({
  path: z.string(),
  parentPath: z.string().nullable(),
  breadcrumbs: z.array(BreadcrumbSegmentSchema),
  items: z.array(CloudFileItemSchema),
  fetchedAt: z.string(),
  readOnly: z.literal(true),
  source: z.literal('webdav')
});
export type FileListingResponse = z.infer<typeof FileListingResponseSchema>;

export const PublicConfigSchema = z.object({
  suggestedReferenceServerUrl: z.string(),
  allowPrivateLanDefault: z.boolean()
});
export type PublicConfig = z.infer<typeof PublicConfigSchema>;

export const DiagnosticEventSchema = z.object({
  id: z.string(),
  eventType: z.string(),
  targetOrigin: z.string(),
  statusCode: z.number().int().nullable(),
  latencyMs: z.number().int().nonnegative(),
  ok: z.boolean(),
  summary: z.string(),
  createdAt: z.string()
});
export type DiagnosticEvent = z.infer<typeof DiagnosticEventSchema>;

export const DiagnosticsResponseSchema = z.object({
  apiVersion: z.string(),
  databaseMode: z.enum(['postgres', 'memory']),
  databaseConnected: z.boolean(),
  ssrfProtectionEnabled: z.literal(true),
  tlsVerificationEnabled: z.literal(true),
  allowPrivateLanDefault: z.boolean(),
  recentEvents: z.array(DiagnosticEventSchema)
});
export type DiagnosticsResponse = z.infer<typeof DiagnosticsResponseSchema>;

export const RoadmapMilestoneItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  targetRelease: z.string(),
  status: z.enum(['active', 'planned', 'gated']),
  summary: z.string(),
  readOnlyNotice: z.string().optional()
});
export type RoadmapMilestoneItem = z.infer<typeof RoadmapMilestoneItemSchema>;

export const StructuredErrorResponseSchema = z.object({
  code: z.string(),
  message: z.string(),
  statusCode: z.number().int(),
  requestId: z.string(),
  timestamp: z.string(),
  details: z.record(z.string(), z.unknown()).optional()
});
export type StructuredErrorResponse = z.infer<typeof StructuredErrorResponseSchema>;
