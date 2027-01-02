import { z } from 'zod';

export const ThemeModeSchema = z.enum(['light', 'dark', 'system']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const DensityModeSchema = z.enum(['comfortable', 'compact']);
export type DensityMode = z.infer<typeof DensityModeSchema>;

/** How dates and numbers look. The text itself is English. */
export const RegionSchema = z.enum(['system', 'en-GB', 'en-IN', 'en-US']);
export type Region = z.infer<typeof RegionSchema>;

export const FilesViewSchema = z.enum(['list', 'grid']);
export type FilesView = z.infer<typeof FilesViewSchema>;

/** What somebody can be told about. More kinds come together with what they are about. */
export const NOTICE_KINDS = ['share', 'workspace', 'lock', 'backup'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
interface NotificationBase {
  id: string;
  createdAt: string;
  read: boolean;
  /** Who did it. Null: the server, or somebody who was removed. */
  by: string | null;
}
export type Notification =
  | (NotificationBase & {
      kind: 'share';
      shareId: string;
      item: { id: string; name: string; kind: 'file' | 'folder' };
      rights: 'view' | 'edit';
      /** The workspace that it was shared with. */
      through: string | null;
    })
  | (NotificationBase & { kind: 'workspace'; workspace: { id: string; name: string } })
  | (NotificationBase & { kind: 'backup'; title: string; text: string })
  /** Somebody ended the lock that this person had on a file. */
  | (NotificationBase & { kind: 'lock'; item: { id: string; name: string }; reason: string });
export interface NotificationList {
  items: Notification[];
  unread: number;
}
/** These, or everything up to a moment: that of the newest one somebody has seen. */
export const ReadNotificationsSchema = z
  .strictObject({ ids: z.array(z.uuid()).max(100), until: z.iso.datetime() })
  .partial()
  .refine((v) => (v.ids === undefined) !== (v.until === undefined), 'Send ids or until.');
export type ReadNotifications = z.input<typeof ReadNotificationsSchema>;
/** Only what changes, so that two open pages do not undo each other. */
export const NotificationSettingsSchema = z
  .strictObject({ kind: z.enum(NOTICE_KINDS), inApp: z.boolean().optional(), mail: z.boolean().optional() })
  .refine((v) => v.inApp !== undefined || v.mail !== undefined, 'Nothing to change.');
export type NotificationSettingChange = z.infer<typeof NotificationSettingsSchema>;
export interface NotificationSetting {
  kind: NoticeKind;
  inApp: boolean;
  mail: boolean;
}
export interface NotificationSettings {
  kinds: NotificationSetting[];
  /** The server can send mail. */
  mailWorks: boolean;
  /** This person has a mail address. */
  hasAddress: boolean;
}

export const UserPreferencesSchema = z.object({
  region: RegionSchema.default('system'),
  theme: ThemeModeSchema.default('system'),
  density: DensityModeSchema.default('comfortable'),
  filesView: FilesViewSchema.default('list')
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
  email: string | null;
  secondFactor: boolean;
  /** Names only. */
  workspaces: string[];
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

export const ChangePasswordSchema = z.object({
  current: z.string().min(1).max(200),
  next: PasswordSchema,
  /** For somebody who suspects that a stranger was in the account. */
  removePasskeys: z.boolean().default(false),
  removeAppPasswords: z.boolean().default(false),
  removeEmail: z.boolean().default(false)
});
export type ChangePassword = z.input<typeof ChangePasswordSchema>;

// ── Proving who you are ──
const TicketSchema = z.string().min(1).max(100);
const CodeSchema = z.string().trim().min(1).max(40);
/** What the browser answers for a passkey. Its content is checked by the passkey library. */
const PasskeyAnswerSchema = z.looseObject({ id: z.string().min(1).max(2000) });
/** Six digits from the authenticator app, or a recovery code. */
export const SecondFactorSchema = z.object({ ticket: TicketSchema, code: CodeSchema });
export type SecondFactor = z.infer<typeof SecondFactorSchema>;
export const TicketOnlySchema = z.object({ ticket: TicketSchema });
/** Shown once. The old codes work until `finish`. */
export interface NewRecoveryCodes {
  ticket: string;
  recoveryCodes: string[];
}
export const PasskeySignInSchema = z.object({ ticket: TicketSchema, answer: PasskeyAnswerSchema });
export interface PasskeySignIn {
  ticket: string;
  answer: unknown;
}
export const ConfirmSchema = z.union([
  PasskeySignInSchema,
  z.object({ password: z.string().min(1).max(200), code: CodeSchema.optional() })
]);
export type Confirm = PasskeySignIn | { password: string; code?: string };
export const AddPasskeySchema = z.object({ ticket: TicketSchema, name: line(80), answer: PasskeyAnswerSchema });
export interface AddPasskey extends PasskeySignIn {
  name: string;
}
export interface PasskeyRequest {
  ticket: string;
  /** For the passkey functions of the browser. */
  options: unknown;
}
export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface SignInOptions {
  passkeys: boolean;
  /** A forgotten password can be replaced with a link by mail. */
  passwordMail: boolean;
}
export interface AccountSecurity {
  email: string | null;
  secondFactor: boolean;
  recoveryCodesLeft: number;
  passkeys: number;
  /** False where the browser does not allow them: without HTTPS, or with a bare IP address. */
  passkeysAvailable: boolean;
  mailReady: boolean;
}
/** Shown once. Active only after `finish` with a code from the app. */
export interface SecondFactorSetup {
  ticket: string;
  secret: string;
  uri: string;
  recoveryCodes: string[];
}

const EmailSchema = z.email('Enter a mail address like name@example.com.').max(254);
export const ChangeEmailSchema = z.object({ email: EmailSchema.nullable() });
export const CodeOnlySchema = z.object({ code: CodeSchema });
export const PasswordResetSchema = z.object({ account: z.string().trim().min(1).max(254) });
export const NewPasswordSchema = z.object({ token: TicketSchema, password: PasswordSchema });
export type NewPassword = z.infer<typeof NewPasswordSchema>;

export const MailSettingsSchema = z.object({
  host: z.string().trim().regex(/^[a-zA-Z0-9.:-]{1,253}$/, 'Enter a host name like smtp.example.com.'),
  port: z.number().int().min(1).max(65_535),
  encryption: z.enum(['tls', 'starttls']),
  username: line(254).nullable(),
  /** Left out: the stored one stays, as long as it goes to the same server. */
  password: z.string().min(1).max(500).optional(),
  sender: EmailSchema
});
export type MailSettingsInput = z.infer<typeof MailSettingsSchema>;
export interface MailSettings {
  host: string;
  port: number;
  encryption: 'tls' | 'starttls';
  username: string | null;
  sender: string;
  hasPassword: boolean;
  /** A test message arrived with these settings. */
  verified: boolean;
}
export const MailTestSchema = z.object({ to: EmailSchema });

export const CreateUserSchema = z.object({
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  password: PasswordSchema,
  role: UserRoleSchema.default('member'),
  quotaBytes: QuotaSchema.default(null)
});
export type CreateUser = z.input<typeof CreateUserSchema>;

/** No password here: taking over an account has its own route, which tells the person. */
export const UpdateUserSchema = z
  .strictObject({
    displayName: DisplayNameSchema,
    role: UserRoleSchema,
    quotaBytes: QuotaSchema,
    disabled: z.boolean()
  })
  .partial();
export type UpdateUser = z.infer<typeof UpdateUserSchema>;
/** For somebody who cannot sign in any more. */
export const RecoverUserSchema = z.union([z.strictObject({ password: PasswordSchema }), z.strictObject({ secondFactor: z.literal('off') })]);
export type RecoverUser = z.infer<typeof RecoverUserSchema>;
/** What happens to the personal files. Workspace files stay where they are. */
export const RemoveUserSchema = z.union([
  z.strictObject({ files: z.literal('give'), to: z.string().trim().min(1).max(64), quotaBytes: QuotaSchema.optional() }),
  z.strictObject({ files: z.literal('delete'), confirm: z.string().trim().max(64) })
]);
export type RemoveUser = z.infer<typeof RemoveUserSchema>;
export const UpdateAccountSchema = z.strictObject({ displayName: DisplayNameSchema });

/** Accounts that are signed in in this browser, besides the one in use. */
export interface OtherAccount {
  id: string;
  username: string;
  displayName: string;
}

// ── Backup ──
export type JobKind = 'use_disk' | 'list' | 'create' | 'check' | 'restore' | 'copy' | 'test_copy' | 'delete_copy' | 'replace';
export interface Job {
  id: string;
  kind: JobKind;
  state: 'queued' | 'running' | 'done' | 'failed';
  progress: string | null;
  error: string | null;
  result: Record<string, unknown> | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface BackupSummary {
  name: string;
  keyNumber: number;
  createdAt: string;
  /** Empty where the key of this backup is not known to the server. */
  files: number | null;
  bytes: number | null;
  seconds: number | null;
  unreadable: number | null;
  checkedAt: string | null;
  damaged: number | null;
}
export interface BackupOverview {
  enabled: boolean;
  hour: number;
  timeZone: string | null;
  next: string | null;
  disk: boolean;
  /** Where backups go, or would go. The label names S3 storage. Null: the worker has never run. */
  place: { kind: 'disk' | 's3'; label: string } | null;
  key: { number: number; confirmed: boolean } | null;
  lastGood: string | null;
  lastError: string | null;
  /** This server was restored, and the backups of the old one can be continued. */
  previous: boolean;
  /** Files on the disk that the database does not know, if there are more than a crash explains. */
  unknownFiles: number;
  /** The most important trouble, in words. */
  problem: string | null;
  /** No complete backup for more than 48 hours. */
  late: boolean;
  running: Job | null;
  backups: BackupSummary[];
  /** A backup that was restored beside the running server. */
  copy: { state: 'making' | 'ready' | 'deleting'; backupFrom: string } | null;
  /** The server as it was before a copy replaced it. */
  replaced: { state: 'making' | 'ready' | 'deleting'; at: string } | null;
  /** The last time a backup was restored completely, by the clock or by hand. */
  restoreTest: { at: string; ok: boolean; text: string | null } | null;
}

// ── A backup beside the running server ──
export const StartCopySchema = z.strictObject({ name: z.string().max(60) });
/** `madeAt` as the page showed it, so that nobody acts on another copy than the one they saw. */
export const ReplaceServerSchema = z.strictObject({ confirm: z.string().max(260), madeAt: z.string().max(40).nullable(), acceptMissing: z.number().int().min(0).default(0) });
export type ReplaceServer = z.input<typeof ReplaceServerSchema>;
export const DeleteCopySchema = z.strictObject({ madeAt: z.string().max(40).nullable() });
export interface CopyConsequences {
  /** Files and folders added, changed or moved since. They would be gone from the server. */
  changes: number;
  changedBy: number;
  /** Files that were deleted since and come back. */
  returning: number;
  /** Items in the trash: added since, so they would be gone, and those that come back into the trash. */
  trash: { added: number; returning: number };
  /** Files that come back to a place where these people were added since. */
  newReaders: Array<{ space: string; files: number; people: string[] }>;
  /** Files that people reach through a share then, and do not reach now. */
  sharedAgain: Array<{ item: string; files: number; people: string[] }>;
  /** Public links that end. */
  links: number;
  /** Names of files that cannot be opened in this copy. */
  missingFiles: string[];
  /** What stays as it is now. */
  withdrawn: { disabled: number; removed: number; administrators: number; passwords: number; memberships: number };
  /** Workspaces that were deleted since. Without an owner, whoever replaces the server becomes it. */
  workspaces: Array<{ name: string; owners: string[] }>;
  /** Removed since, with files that come back. Their accounts stay disabled. */
  removedPeople: string[];
}
export interface CopyDetails {
  side: 'copy' | 'replaced';
  /** 'making' or 'deleting' while nothing is running: it was interrupted. */
  state: 'making' | 'ready' | 'deleting';
  backupFrom: string;
  madeAt: string | null;
  files: number;
  bytes: number;
  people: number;
  seconds: number;
  repaired: number;
  /** Files of this state that cannot be opened, because they are damaged everywhere. */
  missing: number;
  /** The same for the running server, when this copy was made. */
  missingOnServer: number;
  consequences: CopyConsequences | null;
  /** To be typed before the server is replaced. */
  serverName: string;
  running: Job | null;
}
export interface CopyChange {
  path: string;
  kind: 'file' | 'folder';
  what: 'new' | 'changed' | 'moved';
  at: string;
  person: string | null;
  /** Null: the personal files of this person. */
  space: string | null;
}
const isTimeZone = (zone: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }));
  } catch {
    return false;
  }
};
export const BackupSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  hour: z.number().int().min(0).max(23),
  timeZone: z.string().max(100).refine(isTimeZone, 'This time zone is not known.')
});
export type BackupSettings = z.infer<typeof BackupSettingsSchema>;

export const UseDiskSchema = z.object({ continueOld: z.boolean().default(false) });

/** Restoring onto a new server. The code proves access to its log, the key opens the backup. */
export const LookForBackupsSchema = z.strictObject({ code: z.string().trim().min(1).max(64) });
export const StartRestoreSchema = z.strictObject({ code: z.string().trim().min(1).max(64), name: z.string().max(60), recoveryKey: z.string().max(60) });
export type StartRestore = z.infer<typeof StartRestoreSchema>;
export const ContinueRestoreSchema = z.strictObject({ code: z.string().trim().min(1).max(64), recoveryKey: z.string().max(60) });
export type ContinueRestore = z.infer<typeof ContinueRestoreSchema>;
export interface FoundBackup {
  name: string;
  keyNumber: number;
  createdAt: string;
}
export interface RestoreProgress {
  state: 'running' | 'failed' | 'restored';
  text: string | null;
}
export interface RestoredAccess {
  backupFrom: string;
  people: Array<{ username: string; displayName: string; role: UserRole; disabled: boolean; workspaces: string[] }>;
  /** Files and folders that are shared with somebody. Public links have ended. */
  shares: Array<{ item: string; by: string; to: string; rights: 'view' | 'edit' }>;
}
export const OpenServerSchema = z.strictObject({
  administrator: z.string().min(1).max(64),
  password: PasswordSchema,
  disable: z.array(z.string().max(64)).max(10_000),
  askEverybody: z.boolean()
});
export type OpenServer = z.infer<typeof OpenServerSchema>;
export interface SetupState {
  needed: boolean;
  /** Restored from a backup, and waiting for the review of who may still come in. */
  restored: boolean;
}

// ── First steps of the administrator ──
export const SetupStepSchema = z.enum(['machine', 'address', 'storage', 'finish']);
export type SetupStep = z.infer<typeof SetupStepSchema>;
export const ReachSchema = z.enum(['ports', 'tunnel', 'private']);
export type Reach = z.infer<typeof ReachSchema>;
export const SaveStepSchema = z.object({ from: z.string().max(300), clock: z.number().optional(), reach: ReachSchema.optional() });
export interface SetupCheck {
  step: SetupStep;
  result: 'good' | 'warning' | 'bad';
  title: string;
  detail: string;
}
export interface SetupProgress {
  done: SetupStep[];
  finished: boolean;
  reach: Reach | null;
  address: string;
  checks: SetupCheck[];
  /** People can rely on the daily backup, so there is no limit any more. */
  backupWorks: boolean;
}

export interface SessionStatus {
  authenticated: boolean;
  /** The password was right, but a code is needed too. Send this with the code. */
  secondFactor?: { ticket: string };
  /** The password came from somebody else and has to be replaced first. Send this with the new one. */
  firstPassword?: { ticket: string };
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
  /** Refused: somebody pressed "This was not me". */
  status: 'pending' | 'approved' | 'expired' | 'refused';
  /** Returned once. Send as "Authorization: Bearer"; keep it in the system keystore. */
  deviceToken?: string;
  user?: UserSummary;
}

const IdSchema = z.uuid().transform((id) => id.toLowerCase());

// ── Spaces ──
export const SpaceRoleSchema = z.enum(['owner', 'manager', 'member']);
/** Owners decide everything, managers also invite members and delete for good, members work with the files. */
export type SpaceRole = z.infer<typeof SpaceRoleSchema>;
export const WorkspaceKindSchema = z.enum(['business', 'family']);
export type SpaceKind = 'personal' | z.infer<typeof WorkspaceKindSchema>;

/** Where files live: the personal space of somebody, or a workspace. */
export interface Space {
  id: string;
  kind: SpaceKind;
  name: string;
  /** Of the person who asks. */
  role: SpaceRole;
  /** Null: no limit. */
  quotaBytes: number | null;
  usedBytes: number;
}
export interface WorkspaceMember {
  userId: string;
  username: string;
  displayName: string;
  role: SpaceRole;
  disabled: boolean;
  since: string;
}
export interface Workspace extends Space {
  members: WorkspaceMember[];
}
export interface AdminWorkspace {
  id: string;
  kind: SpaceKind;
  name: string;
  quotaBytes: number | null;
  usedBytes: number;
  members: number;
  /** Names of the enabled owners. Empty: nobody can manage it. */
  owners: string[];
}
export const CreateWorkspaceSchema = z.object({ name: line(100), kind: WorkspaceKindSchema });
export type CreateWorkspace = z.infer<typeof CreateWorkspaceSchema>;
export const UpdateWorkspaceSchema = z.object({ name: line(100) });
export const AddMemberSchema = z.object({ username: z.string().trim().min(1).max(64), role: SpaceRoleSchema.default('member') });
export type AddMember = z.input<typeof AddMemberSchema>;
export const ChangeMemberSchema = z.object({ role: SpaceRoleSchema });
export const AdminUpdateWorkspaceSchema = z
  .object({ quotaBytes: QuotaSchema, owner: z.string().trim().min(1).max(64) })
  .partial()
  .refine((v) => v.quotaBytes !== undefined || v.owner !== undefined, 'Nothing to change.');
export type AdminUpdateWorkspace = z.infer<typeof AdminUpdateWorkspaceSchema>;

/** What a device may keep in step: each space, and each file or folder that was shared with this person. */
export type SyncScope =
  | {
      type: 'space';
      /** For GET /sync/changes?space= */
      id: string;
      kind: SpaceKind;
      name: string;
      role: SpaceRole;
      /** Grows with every change. Ask for changes when it is higher than the one of the last answer. */
      revision: number;
    }
  | {
      type: 'share';
      /** The shared file or folder, for GET /sync/changes?item= */
      id: string;
      kind: 'file' | 'folder';
      name: string;
      rights: ShareRights;
      by: string;
      /** Not told: it would show how busy the owner is elsewhere. */
      revision: null;
    };

// ── Files ──
export const FileNameSchema = z
  .string()
  .transform((s) => s.normalize('NFC'))
  .refine((s) => s.length > 0 && new TextEncoder().encode(s).length <= 255, 'Names have 1 to 255 bytes.')
  .refine((s) => s !== '.' && s !== '..', 'This name is reserved.')
  // eslint-disable-next-line no-control-regex
  .refine((s) => !/[/\\\u0000-\u001f\u007f]/.test(s), 'Names cannot contain / \\ or control characters.');
/** Null is the top folder. */
const ParentSchema = IdSchema.nullable();
/** Matters for the top folder only; any other folder knows its space. Missing: the personal one. */
const SpaceIdSchema = IdSchema.optional();

export const CreateFolderSchema = z.object({ spaceId: SpaceIdSchema, parentId: ParentSchema, name: FileNameSchema });
export type CreateFolder = z.input<typeof CreateFolderSchema>;

/** Only what is named is compared. */
export const ExpectedSchema = z.strictObject({ name: FileNameSchema, parentId: IdSchema.nullable(), versionId: IdSchema }).partial();
export type Expected = z.infer<typeof ExpectedSchema>;
export const UpdateNodeSchema = z
  .object({
    name: FileNameSchema,
    parentId: ParentSchema,
    /** With parentId null: the top folder of this space. The item gets a new ID in another space. */
    spaceId: IdSchema,
    /** What the sender believes the item to be. If it is something else by now, nothing happens. */
    expected: ExpectedSchema
  })
  .partial()
  .refine((v) => v.spaceId === undefined || v.parentId !== undefined, 'Send parentId together with spaceId.')
  .refine((v) => v.name !== undefined || v.parentId !== undefined, 'Nothing to change.');
export type UpdateNode = z.input<typeof UpdateNodeSchema>;

/** Without parentId: back to where it was. If that is gone, 409 FOLDER_GONE, and somebody has to choose. Null: the top folder. */
export const RestoreItemSchema = z.strictObject({ parentId: ParentSchema.optional() });

/** When the name is taken: refuse, so that somebody can be asked; put a number behind it; or send the other one to the trash. */
export const TakenSchema = z.enum(['ask', 'number', 'replace']);
export type Taken = z.infer<typeof TakenSchema>;
export const MOST_PER_BATCH = 100;
export const BatchSchema = z
  .strictObject({
    action: z.enum(['move', 'copy', 'trash']),
    ids: z.array(IdSchema).min(1).max(MOST_PER_BATCH).transform((ids) => [...new Set(ids)]),
    /** Where to. With parentId null: the top folder of this space, or of the personal one. */
    parentId: ParentSchema.optional(),
    spaceId: SpaceIdSchema,
    taken: TakenSchema.default('ask'),
    /** With `replace`: for each item the one that somebody was asked about. If another one is there now, it is asked again. */
    replaces: z.record(z.string(), IdSchema).optional()
  })
  .refine((b) => b.action === 'trash' || b.parentId !== undefined, 'Say where to.');
export type Batch = z.input<typeof BatchSchema>;
/** For each item: what became of it, or why nothing happened. The others are not held up. */
export interface BatchResult {
  id: string;
  item: FileItem | null;
  /** `existing`: what has the name now. */
  error: { code: string; message: string; existing?: string } | null;
}

export const StartArchiveSchema = z.strictObject({ ids: z.array(IdSchema).min(1).max(1000).transform((ids) => [...new Set(ids)]) });
/** Fetch it with a GET within ten minutes. */
export interface Archive {
  token: string;
  name: string;
  files: number;
  bytes: number;
}

export const SearchTypeSchema = z.enum(['folder', 'document', 'image', 'video', 'audio', 'archive']);
export type SearchType = z.infer<typeof SearchTypeSchema>;
export const SearchSchema = z.object({
  /** Only with this tag. Then the words can be left out. */
  tag: IdSchema.optional(),
  /** All of these words have to be in the name, or all inside the file. There, the beginning of a word is enough. */
  q: z.string().trim().max(200).refine((s) => !s.includes('\0'), 'This sign cannot be searched.').transform((s) => s.normalize('NFC')).default(''),
  type: SearchTypeSchema.optional(),
  /** Changed within this many days. */
  days: z.coerce.number().int().min(1).max(36_500).optional(),
  /** `mine`: the personal files, `shared`: what others have shared, or the ID of a workspace. */
  where: z.union([z.enum(['mine', 'shared']), IdSchema]).optional(),
  offset: z.coerce.number().int().min(0).max(2_000_000).default(0)
}).refine((s) => s.q !== '' || s.tag !== undefined, { message: 'Type what you look for.', path: ['q'] });
export type Search = z.input<typeof SearchSchema>;
export interface SearchHit extends FileItem {
  /** Empty when it was shared by somebody else. */
  space: Pick<Space, 'id' | 'kind' | 'name'> | null;
  by: string | null;
  /** From the top down, as far as this person may see. The item itself is not among them. */
  folders: Array<{ id: string; name: string }>;
  /** Not the name fits, but what is written in the file. */
  inside?: boolean;
}
/** Changed last, or given to this person last. */
export interface RecentItem extends SearchHit {
  last: {
    what: 'changed' | 'shared';
    at: string;
    /** Null: unknown, or nobody that a guest should hear about. */
    who: { id: string; displayName: string } | null;
  };
}

const LONGEST_ENDING = 32;
/**
 * "Plan (conflicted copy my laptop 2026-12-28 101500).txt": the name of the first version and the device, or null.
 * The sync program gives these names; the rule is the same in crates/sync-contracts.
 */
export function splitConflictName(name: string): { name: string; device: string } | null {
  const dot = name.lastIndexOf('.');
  const at = dot > 0 && new TextEncoder().encode(name.slice(dot)).length <= LONGEST_ENDING ? dot : name.length;
  const m = /^(.+) \(conflicted copy (.+) \d{4}-\d{2}-\d{2} \d{6}(?: \d+)?\)$/su.exec(name.slice(0, at));
  return m && { name: m[1] + name.slice(at), device: m[2]! };
}
/** With who wrote it. Null: unknown, or nobody that a guest should hear about. */
export type OneVersion = SearchHit & { author: string | null };
/** One file was changed in two places at once, and both versions lie side by side. */
export interface TwoVersions {
  /** Of the second version. */
  id: string;
  name: string;
  /** Where the second version comes from. */
  device: string;
  copy: OneVersion;
  original: OneVersion;
}
/** The version that is not kept becomes an older version of the same file. `seen`: the versionId of both. */
export const DecideVersionsSchema = z.strictObject({
  keep: z.enum(['copy', 'original', 'both']),
  seen: z.strictObject({ copy: z.uuid(), original: z.uuid() })
});
export type DecideVersions = z.infer<typeof DecideVersionsSchema>;
export interface ItemDetails {
  /** From the top down, as far as this person may see. Without the item itself. */
  folders: Array<{ id: string; name: string }>;
  space: Pick<Space, 'id' | 'kind' | 'name'> | null;
  /** Of the personal files, or whoever shared it. In a workspace: null, it belongs to all. */
  owner: { id: string; displayName: string } | null;
  /** Of the content. Null: unknown, a folder, or not for guests. */
  changedBy: { id: string; displayName: string } | null;
  /** Of a folder: what lies inside, without older versions. */
  contents: { files: number; folders: number; bytes: number } | null;
  /** False: shared for viewing only. */
  mayEdit: boolean;
}
export interface SearchResults {
  /** First those whose name fits. */
  items: SearchHit[];
  hasMore: boolean;
  /** The server still reads new files, so some may be missing. */
  reading: boolean;
}

/** One space between words, and nothing that cannot be seen. Some scripts need two or three signs for one letter. */
const TagNameSchema = z
  .string()
  .transform((s) => s.normalize('NFC').replace(/[\u00ad\u200b\u2060\ufeff]/g, '').replace(/[ \u00a0]+/g, ' '))
  .pipe(line(100));
/** Without a space: for the personal files. */
export const CreateTagSchema = z.strictObject({ spaceId: SpaceIdSchema, name: TagNameSchema });
export type CreateTag = z.input<typeof CreateTagSchema>;
export const RenameTagSchema = z.strictObject({ name: TagNameSchema });
const tagIds = (most: number) => z.array(IdSchema).max(most).transform((ids) => [...new Set(ids)]).default([]);
/** All items and tags have to belong to the same space. */
export const AssignTagsSchema = z.strictObject({
  ids: z.array(IdSchema).min(1).max(1000).transform((ids) => [...new Set(ids)]),
  add: tagIds(20),
  remove: tagIds(200)
});
export type AssignTags = z.input<typeof AssignTagsSchema>;
export interface TagRef {
  id: string;
  name: string;
}
export interface Tag extends TagRef {
  /** Without the trash. */
  items: number;
  space: Pick<Space, 'id' | 'kind' | 'name'>;
  /** May rename and delete it, for everybody in this space. */
  canManage: boolean;
}

export const StartUploadSchema = z.object({
  /** Chosen by the sender, so that the request can be repeated when its answer got lost. */
  id: IdSchema.optional(),
  spaceId: SpaceIdSchema,
  parentId: ParentSchema,
  name: FileNameSchema,
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  modifiedAt: z.iso
    .datetime()
    .refine((s) => Date.parse(s) >= Date.UTC(1601, 0, 1), 'This date is too far in the past.')
    .optional(),
  /** Version the uploader last saw. The upload becomes its successor, or is refused if it changed. */
  replaces: IdSchema.optional(),
  /** New content for this file, which keeps its name and place. Needs `replaces`; parentId is not used. */
  fileId: IdSchema.optional()
}).refine((u) => !u.fileId || u.replaces, 'Send the version that this file has now.');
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
  /** The file is stored. Finishing once more gives the same answer. */
  finished?: boolean;
}

/** Of a browser, for example after the page was reloaded. Whoever has the file can go on with it. */
export interface UnfinishedUpload {
  id: string;
  name: string;
  size: number;
  received: number;
  /** Of the file, as the browser said it. */
  modifiedAt: string | null;
  /** As for starting an upload. Null: the own files, or a folder that somebody has shared. */
  spaceId: string | null;
  /** Null: the top folder of the space. */
  parentId: string | null;
  /** New content for this one file. */
  fileId: string | null;
  replaces: string | null;
  /** The folder, for display. */
  where: string;
  /** Something arrived a moment ago: another tab or browser is probably sending it. */
  active: boolean;
  expiresAt: string;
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
  /** Only in lists, for those who may share it: who else reaches it, also through a folder above. */
  access?: { people: number; link: boolean };
  /** Only in lists: marked by the person who asks. Not part of the changes for sync apps. */
  favourite?: boolean;
  /** Only in lists, for members of the space. */
  tags?: TagRef[];
  /** Only in lists: somebody is changing the content. */
  lock?: FileLock;
  /** Only in lists, for those who may change it: the second version of a file beside it. Nobody has decided yet. */
  secondVersion?: boolean;
}

/** Against writing only. It ends by itself unless it is renewed, and together with the session or app password it belongs to. */
export interface FileLock {
  by: { id: string; displayName: string };
  /** The browser, device or app password. */
  with: string;
  since: string;
  until: string;
  /** Taken by whoever asks, with the same browser, device or app password. */
  mine: boolean;
}
export const MOST_LOCK_MINUTES = 30;
export const TakeLockSchema = z.strictObject({ minutes: z.number().int().min(1).max(MOST_LOCK_MINUTES).default(MOST_LOCK_MINUTES) });
/** The reason is needed for the lock of somebody else. That person reads it. */
export const EndLockSchema = z.strictObject({ reason: line(300).optional() });

/** For programs that use an open standard. Each works for one app, opens only the files, and is shown once. */
/** `files`: everything in the drive. `work`: calendars, tasks and contacts. */
export const AppOpensSchema = z.enum(['files', 'work']);
export type AppOpens = z.infer<typeof AppOpensSchema>;
export const CreateAppPasswordSchema = z.strictObject({ name: line(100), opens: AppOpensSchema.default('files') });
export interface AppPassword {
  id: string;
  name: string;
  opens: AppOpens;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface NewAppPassword extends AppPassword {
  password: string;
}

const PREVIEW_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
const MOST_PREVIEW_BYTES = 100 * 1024 * 1024;
/** Whether it makes sense to ask the server for a small picture. Some of these files still have none. */
export function hasPreview(item: Pick<FileItem, 'kind' | 'mimeType' | 'size'>): boolean {
  return item.kind === 'file' && PREVIEW_TYPES.includes(item.mimeType ?? '') && item.size > 0 && item.size <= MOST_PREVIEW_BYTES;
}
export interface FolderListing {
  /** Empty when the folder was shared by somebody else. */
  space: Pick<Space, 'id' | 'kind' | 'name' | 'role'> | null;
  share: { id: string; rights: ShareRights; by: string } | null;
  /** From the top folder down to this one, which is last. Empty for the top folder. */
  path: Array<{ id: string; name: string }>;
  items: FileItem[];
}

// ── Sharing ──

export const ShareRightsSchema = z.enum(['view', 'edit']);
export type ShareRights = z.infer<typeof ShareRightsSchema>;
const LinkPasswordSchema = z.string().min(8, 'Use at least 8 characters.').max(200);
const EndSchema = z.iso.datetime().refine((s) => Date.parse(s) > Date.now(), 'Choose a date in the future.');
/** `replace`: a link that is there ends in the same moment. */
export const CreateShareSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('person'), itemId: IdSchema, userId: IdSchema, rights: ShareRightsSchema, expiresAt: EndSchema.optional() }),
  z.strictObject({ kind: z.literal('space'), itemId: IdSchema, spaceId: IdSchema, rights: ShareRightsSchema, expiresAt: EndSchema.optional() }),
  z.strictObject({ kind: z.literal('link'), itemId: IdSchema, expiresAt: EndSchema.optional(), password: LinkPasswordSchema.optional(), replace: z.boolean().optional() })
]);
export type CreateShare = z.input<typeof CreateShareSchema>;
/** Null takes the end date or the password away. */
export const UpdateShareSchema = z
  .strictObject({ rights: ShareRightsSchema, expiresAt: EndSchema.nullable(), password: LinkPasswordSchema.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change.');
export type UpdateShare = z.input<typeof UpdateShareSchema>;
export interface Share {
  id: string;
  kind: 'person' | 'space' | 'link';
  item: { id: string; name: string; kind: 'file' | 'folder'; size: number; versionId: string | null };
  /** Person or workspace. Empty for a link. */
  to: { id: string; name: string; detail: string } | null;
  rights: ShareRights;
  expiresAt: string | null;
  /** For links. */
  hasPassword: boolean;
  createdAt: string;
  by: { id: string; displayName: string };
  /** Asked for one item: this one comes from a folder above it. */
  through: { id: string; name: string } | null;
}
/** The address is given out only now. The server keeps nothing it could be made from again. */
export interface CreatedShare extends Share {
  token: string | null;
}
export interface Sharee {
  kind: 'person' | 'space';
  id: string;
  name: string;
  detail: string;
}
/** What administrators allow for links to everybody. */
export const SharePolicySchema = z.strictObject({
  links: z.boolean(),
  /** Longest time a link may live. Null: it needs no end date. */
  maxDays: z.number().int().min(1).max(3650).nullable(),
  passwordRequired: z.boolean()
});
export type SharePolicy = z.infer<typeof SharePolicySchema>;
export const UnlockLinkSchema = z.strictObject({ password: z.string().min(1).max(200) });
export type PublicLink =
  | { locked: true }
  | { locked: false; item: PublicItem; by: string; expiresAt: string | null };
export interface PublicItem {
  id: string;
  name: string;
  kind: 'file' | 'folder';
  size: number;
  modifiedAt: string;
}
export interface PublicListing {
  path: Array<{ id: string; name: string }>;
  items: PublicItem[];
}

export interface FileVersion {
  id: string;
  size: number;
  /** When this content arrived. */
  createdAt: string;
  /** Empty: the person was removed. */
  author: { id: string; displayName: string } | null;
  current: boolean;
  /** Deleted after this moment. Empty for the current one, which stays. */
  keptUntil: string | null;
}
export interface TrashItem extends FileItem {
  trashedAt: string;
  /** Where it was, for display. */
  from: string;
  /** Deleted for good then. */
  until: string;
  /** Everything inside, with older versions, but without what has its own line in the trash. */
  bytes: number;
  /** Deleted from this folder before, each with its own line. They go together with it. */
  before: { items: number; bytes: number };
  /** Null: from before this was noted, or somebody who was removed. */
  trashedBy: { id: string; displayName: string } | null;
}

/** `item: null`: in the trash, deleted, or not in this place any more. Everything inside it is gone too. */
export interface SyncChange {
  id: string;
  item: FileItem | null;
}
/**
 * Collect the pages until hasMore is false, then apply them together: a folder can come later than what lies in it.
 * Keep the new cursor only together with what was applied. Afterwards drop every item whose folder is not known: the
 * folder went away while the pages were read. An item that comes back or comes in is sent with everything inside it.
 * 404 means that the access has ended: remove the files and forget the cursor. 410: ask without a cursor and compare.
 */
export interface SyncChanges {
  changes: SyncChange[];
  /** Send it with the next request. Nothing in it can be read. */
  cursor: string;
  hasMore: boolean;
  /** Of a space: everything up to this number has been told. Null for a share, or while there is more. */
  revision: number | null;
}
/** Before anybody signs in. */
export interface ServerInfo {
  product: string;
  version: string;
  /** Another one than before: the server went back to a backup. Compare all files and delete nothing on the device. */
  generation: string;
  modules: string[];
}

// ── Administration ──
export interface AuditEvent {
  id: number;
  at: string;
  user: string | null;
  action: string;
  target: string | null;
  address: string | null;
  failed: boolean;
}
export const AuditFilterSchema = z.object({
  before: z.coerce.number().int().positive().max(1e15).optional(),
  action: z.string().max(100).optional(),
  failed: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  /** In the names, targets and addresses. */
  search: z.string().trim().max(200).optional()
});
export type AuditFilter = z.infer<typeof AuditFilterSchema>;
export interface ServerStatus {
  version: string;
  users: number;
  storedBytes: number;
  freeBytes: number;
  /** Most that the server stores in total while its daily backup does not work. Empty: no limit. */
  limitBytes: number | null;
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
