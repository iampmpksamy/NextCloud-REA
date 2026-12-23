import { z } from 'zod';

export const ThemeModeSchema = z.enum(['light', 'dark', 'system']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const DensityModeSchema = z.enum(['comfortable', 'compact']);
export type DensityMode = z.infer<typeof DensityModeSchema>;

export const UserPreferencesSchema = z.object({
  theme: ThemeModeSchema.default('system'),
  density: DensityModeSchema.default('comfortable')
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

// ── People ──
export const UserRoleSchema = z.enum(['admin', 'member']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const UsernameSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/, 'Use 2 to 64 letters, digits, dots, dashes or underscores.');
export const PasswordSchema = z.string().min(10, 'Use at least 10 characters.').max(200);
/** Text for people to read. PostgreSQL cannot store NUL, and other control characters only confuse. */
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // eslint-disable-next-line no-control-regex
    .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'Control characters are not allowed.');
const DisplayNameSchema = line(100);
const QuotaSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();

export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  /** Null: no limit. */
  quotaBytes: number | null;
  usedBytes: number;
}
export interface AdminUser extends UserSummary {
  disabled: boolean;
  createdAt: string;
  lastSeenAt: string | null;
}

export const SetupRequestSchema = z.object({
  code: z.string().trim().min(1).max(64),
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  password: PasswordSchema
});
export type SetupRequest = z.infer<typeof SetupRequestSchema>;

export const LoginRequestSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(200)
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const ChangePasswordSchema = z.object({ current: z.string().min(1).max(200), next: PasswordSchema });
export type ChangePassword = z.infer<typeof ChangePasswordSchema>;

export const CreateUserSchema = z.object({
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  password: PasswordSchema,
  role: UserRoleSchema.default('member'),
  quotaBytes: QuotaSchema.default(null)
});
export type CreateUser = z.input<typeof CreateUserSchema>;

export const UpdateUserSchema = z
  .object({
    displayName: DisplayNameSchema,
    role: UserRoleSchema,
    quotaBytes: QuotaSchema,
    disabled: z.boolean(),
    password: PasswordSchema
  })
  .partial();
export type UpdateUser = z.infer<typeof UpdateUserSchema>;

export interface SessionStatus {
  authenticated: boolean;
  user?: UserSummary;
  /** Send back as X-CSRF-Token with every write. */
  csrfToken?: string;
  preferences?: UserPreferences;
}

// ── Devices ──
export const DeviceKindSchema = z.enum(['web', 'windows', 'linux', 'macos', 'android', 'ios']);
export type DeviceKind = z.infer<typeof DeviceKindSchema>;

export interface DeviceSummary {
  id: string;
  kind: DeviceKind;
  name: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
}

export const DeviceLoginStartSchema = z.object({
  kind: DeviceKindSchema.exclude(['web']),
  name: line(80)
});
export type DeviceLoginStart = z.infer<typeof DeviceLoginStartSchema>;

export interface DeviceLoginStarted {
  /** Only the app knows this one. */
  pollToken: string;
  /** The person compares this with what the web page shows. */
  userCode: string;
  approveUrl: string;
  expiresAt: string;
  pollIntervalSeconds: number;
}
export const DeviceLoginPollSchema = z.object({ pollToken: z.string().min(1).max(100) });
export interface DeviceLoginPolled {
  status: 'pending' | 'approved' | 'expired';
  /** Returned once. Send as "Authorization: Bearer"; keep it in the system keystore. */
  deviceToken?: string;
  user?: UserSummary;
}

// ── Files ──
export const FileNameSchema = z
  .string()
  .transform((s) => s.normalize('NFC'))
  .refine((s) => s.length > 0 && new TextEncoder().encode(s).length <= 255, 'Names have 1 to 255 bytes.')
  .refine((s) => s !== '.' && s !== '..', 'This name is reserved.')
  // eslint-disable-next-line no-control-regex
  .refine((s) => !/[/\\\u0000-\u001f\u007f]/.test(s), 'Names cannot contain / \\ or control characters.');
const IdSchema = z.uuid();
/** Null is the top folder. */
const ParentSchema = IdSchema.nullable();

export const CreateFolderSchema = z.object({ parentId: ParentSchema, name: FileNameSchema });
export type CreateFolder = z.input<typeof CreateFolderSchema>;

export const UpdateNodeSchema = z
  .object({ name: FileNameSchema, parentId: ParentSchema })
  .partial()
  .refine((v) => v.name !== undefined || v.parentId !== undefined, 'Nothing to change.');
export type UpdateNode = z.input<typeof UpdateNodeSchema>;

export const StartUploadSchema = z.object({
  parentId: ParentSchema,
  name: FileNameSchema,
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  modifiedAt: z.iso
    .datetime()
    .refine((s) => Date.parse(s) >= Date.UTC(1601, 0, 1), 'This date is too far in the past.')
    .optional(),
  /** Version the uploader last saw. The upload becomes its successor, or is refused if it changed. */
  replaces: IdSchema.optional()
});
export type StartUpload = z.input<typeof StartUploadSchema>;

export const CompleteUploadSchema = z.object({
  /** Checksum of the whole file, computed by the sender. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/, 'Send the SHA-256 checksum of the file.'),
  /** Settle a name conflict without sending the file again. */
  name: FileNameSchema.optional(),
  replaces: IdSchema.optional()
});
export type CompleteUpload = z.input<typeof CompleteUploadSchema>;

export interface UploadState {
  id: string;
  /** Bytes the server holds. Continue from here after an interruption. */
  received: number;
  size: number;
  maxChunkBytes: number;
}

export interface FileItem {
  id: string;
  parentId: string | null;
  name: string;
  kind: 'file' | 'folder';
  size: number;
  mimeType: string | null;
  /** Changes with every new content. */
  versionId: string | null;
  sha256: string | null;
  createdAt: string;
  modifiedAt: string;
}
export interface FolderListing {
  /** From the top folder down to this one, which is last. Empty for the top folder. */
  path: Array<{ id: string; name: string }>;
  items: FileItem[];
}
export interface TrashItem extends FileItem {
  trashedAt: string;
  /** Where it was, for display. */
  from: string;
}

export interface SyncChange extends FileItem {
  revision: number;
  /** In the trash or gone. Applies to everything inside a folder. */
  deleted: boolean;
}
export interface SyncChanges {
  changes: SyncChange[];
  /** Pass as "since" next time. */
  cursor: number;
  hasMore: boolean;
}

// ── Administration ──
export interface AuditEvent {
  id: number;
  at: string;
  user: string | null;
  action: string;
  target: string | null;
}
export interface ServerStatus {
  version: string;
  users: number;
  storedBytes: number;
  freeBytes: number;
  /** Most that this version stores in total. */
  limitBytes: number;
}

export interface RoadmapItem {
  id: string;
  title: string;
  status: 'done' | 'active' | 'planned';
  summary: string;
}

export interface StructuredErrorResponse {
  code: string;
  message: string;
  statusCode: number;
  requestId: string;
  timestamp: string;
  details?: Record<string, unknown>;
}
