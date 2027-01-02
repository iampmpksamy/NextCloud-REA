import type {
  AccountSecurity,
  AddMember,
  AddPasskey,
  AppPassword,
  AdminUpdateWorkspace,
  AdminUser,
  AdminWorkspace,
  Archive,
  AuditEvent,
  BackupOverview,
  BackupSettings,
  Batch,
  BatchResult,
  ChangePassword,
  CompleteUpload,
  Confirm,
  ContinueRestore,
  CopyChange,
  CopyDetails,
  CreatedShare,
  CreateFolder,
  CreateShare,
  CreateUser,
  CreateWorkspace,
  DeviceKind,
  DeviceSummary,
  FileItem,
  DecideVersions,
  FileLock,
  TwoVersions,
  FileVersion,
  FolderListing,
  FoundBackup,
  Job,
  LoginRequest,
  Mailbox,
  MailboxInput,
  MailChange,
  MailFolders,
  MailLetter,
  MailList,
  MailMessage,
  MailOpenSending,
  MailPlace,
  MailAttached,
  OfficeKinds, OfficeSession, MailSending,
  JoinedTalkCall, JoinTalkCall, NewTalkMessage, NewTalkRoom, SentTalkMessage, TalkCall, TalkEntry, TalkMessage, TalkPage, TalkRoom,
  Board, BoardCard, BoardEntry, BoardList, ChangeCard, NewCard,
  MailSettings,
  MailSettingsInput,
  NewPassword,
  NewRecoveryCodes,
  OpenServer,
  OtherAccount,
  NewAppPassword,
  Passkey,
  PasskeyRequest,
  PasskeySignIn,
  Reach,
  NotificationList,
  NotificationSettingChange,
  ReadNotifications,
  RecentItem,
  ItemDetails,
  NotificationSettings,
  RecoverUser,
  PublicLink,
  PublicListing,
  RemoveUser,
  ReplaceServer,
  RestoredAccess,
  RestoreProgress,
  RoadmapItem,
  Search,
  AssignTags,
  CreateTag,
  Tag,
  TagRef,
  SearchHit,
  SearchResults,
  ServerInfo,
  SyncChanges,
  SyncScope,
  SecondFactor,
  SecondFactorSetup,
  ServerStatus,
  SessionStatus,
  SetupProgress,
  SetupRequest,
  SetupState,
  SetupStep,
  Share,
  Sharee,
  SharePolicy,
  SignInOptions,
  Space,
  SpaceRole,
  StartRestore,
  StartUpload,
  StructuredErrorResponse,
  TrashItem,
  UpdateNode,
  UpdateShare,
  UpdateUser,
  UnfinishedUpload,
  UploadState,
  UserPreferences,
  UserSummary,
  Workspace,
  AppOpens,
  ActivityList,
  ActivityQuery,
  NoteItem,
  Timeline,
  TimelineQuery,
  ChangeCollection,
  ChangeContact,
  ContactDetails,
  ContactEntry,
  CreateContact,
  ChangeEvent,
  ChangeTask,
  Collection,
  CollectionKind,
  CreateCollection,
  CreateEvent,
  CreateTask,
  EventDetails,
  EventList,
  RemoveEvent,
  Task
} from '@dainas/shared-types';

import { Sha256 } from './sha256';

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
/** Most that the server takes in one request, see BatchSchema. */
const ITEMS_AT_ONCE = 100;
const RETRY_DELAYS_MS = [1000, 3000, 8000, 20_000];

/** Ends early when the work is stopped. */
const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });

const FILE_CHANGED = 'This file was changed on your device while it was being uploaded. Try again to send it as it is now.';

/** Worth another try with the same data. A full disk or a refusal is not. */
export function isTemporary(err: unknown): boolean {
  if (!(err instanceof CloudApiError)) return err instanceof TypeError; // No connection
  if (err.code === 'TOO_MANY_UPLOADS') return false; // Waiting alone does not help
  return err.code === 'UPLOAD_BUSY' || err.code === 'INTERRUPTED' || err.statusCode === 429 || (err.statusCode >= 500 && err.statusCode !== 507);
}

const inSpace = (spaceId: string | null) => (spaceId ? `?space=${encodeURIComponent(spaceId)}` : '');

export interface AuditQuery {
  before?: number;
  action?: string;
  failed?: boolean;
  search?: string;
}
const auditQuery = (filter: AuditQuery) =>
  new URLSearchParams(
    Object.entries(filter)
      .filter(([, value]) => value !== undefined && value !== '' && value !== false)
      .map(([name, value]): [string, string] => [name, String(value)])
  ).toString();

/** Give this as the reason when a signal is aborted: the server keeps what it has. */
export const PAUSED = 'paused';

/** What is known about an upload between two attempts. Use a new one for each file. */
export class UploadMemory {
  /** On the server. Null: it has not begun, or has to begin again. */
  constructor(
    public id: string | null = null,
    /** Taken from a list, which can be old: somebody may have finished it since, and deleted the file. */
    public fromList = false
  ) {}
}

/** Another try with the same file cannot help. The text is for people. */
export class UploadError extends Error {}

/** `crypto.randomUUID` does not exist on pages without HTTPS. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Quick, and good enough to notice an accident. The server compares the real checksum. */
function fingerprint(bytes: Uint8Array): number {
  const words = new Uint32Array(bytes.buffer, 0, bytes.length >> 2);
  let [a, b] = [bytes.length, 0x9e3779b9];
  // Not `for … of`: with this many numbers it takes several times as long
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]!;
    a = Math.imul(a ^ w, 0x01000193);
    b = Math.imul(b ^ (w >>> 15) ^ a, 0x85ebca6b);
  }
  for (let i = words.length * 4; i < bytes.length; i += 1) a = Math.imul(a ^ bytes[i]!, 0x01000193);
  return (a ^ (b >>> 13)) >>> 0;
}

export interface UploadOptions {
  /** Goes on with an earlier attempt, and remembers this one. */
  memory?: UploadMemory;
  /** Reading what the server already has, for the checksum. After a reload that can take a moment. */
  onReading?: (bytes: number, of: number) => void;
  /** Needed for the top folder of a workspace. */
  spaceId?: string | null;
  parentId: string | null;
  name?: string;
  /** Version of the file that this upload replaces. */
  replaces?: string;
  /** New content for exactly this file, together with `replaces`. Name and folder stay. */
  fileId?: string;
  onProgress?: (sentBytes: number) => void;
  signal?: AbortSignal;
  /** Asked when the name is taken. Return how to settle it, or null to give up. */
  onConflict?: (existing: FileItem) => Promise<{ name?: string; replaces?: string } | null>;
}

const placeQuery = (p: MailPlace) => new URLSearchParams({ folder: p.folder, validity: String(p.validity), uid: String(p.uid) }).toString();

export class DainasCloudClient {
  constructor(private readonly baseUrl = '/api/v1') {}

  private csrfToken: string | undefined;
  /** The person this page shows. Sent along, so that nothing lands in the account of somebody else. */
  private accountId: string | undefined;
  /**
   * Called when the server no longer accepts the session that this page was using. Resolves to true once
   * the same person has signed in again; then the request is repeated, and the page keeps what was typed.
   */
  onSessionEnded: (() => Promise<boolean>) | undefined;
  /** Called when somebody else has signed in in another tab. What this page shows is no longer theirs. */
  onAccountChanged: (() => void) | undefined;

  /** Set on the page "Add account": the accounts that are signed in stay signed in. */
  addingAccount = false;
  /** Called before a risky action. Resolves to true after the person has confirmed, then the action is repeated. */
  onConfirmNeeded: ((ways: { secondFactor: boolean; passkey: boolean }) => Promise<boolean>) | undefined;
  private confirming: Promise<boolean> | null = null;

  private async request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    try {
      return await this.send<T>(path, method, body, signal);
    } catch (err) {
      if (!(err instanceof CloudApiError)) throw err;
      if (err.code === 'SESSION_REQUIRED' && this.onSessionEnded && (await this.onSessionEnded())) {
        return this.send<T>(path, method, body, signal);
      }
      if (err.code === 'ACCOUNT_CHANGED') this.onAccountChanged?.();
      if (err.code === 'CONFIRM_SIGN_IN' && this.onConfirmNeeded) {
        const ways = { secondFactor: err.details?.['secondFactor'] === true, passkey: err.details?.['passkey'] === true };
        // Several requests at once ask only one question
        this.confirming ??= this.onConfirmNeeded(ways).finally(() => (this.confirming = null));
        if (await this.confirming) return this.send<T>(path, method, body, signal);
      }
      if (err.code !== 'CSRF_INVALID') throw err;
      // Another tab signed in again, so the token changed. The same person may simply go on.
      const now = await this.send<SessionStatus>('/auth/session', 'GET');
      if (now.user && now.user.id !== this.accountId) {
        this.onAccountChanged?.();
        throw err;
      }
      this.csrfToken = now.csrfToken ?? this.csrfToken;
      return this.send<T>(path, method, body, signal);
    }
  }

  private look<T>(path: string, quietly = false): Promise<T> {
    return quietly ? this.send(path, 'GET', undefined, undefined, true) : this.request(path);
  }

  private async send<T>(path: string, method: string, body?: unknown, signal?: AbortSignal, quietly = false): Promise<T> {
    const headers: Record<string, string> = {};
    if (method !== 'GET' && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken;
    if (this.accountId) headers['X-Account'] = this.accountId;
    if (quietly) headers['X-Quiet'] = '1';
    if (this.addingAccount) headers['X-Add-Account'] = '1';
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
    const adding = this.addingAccount; // As it was when the request began
    const status = await answer;
    // The page still shows the other person. It must not act for the new one before it is loaded again.
    if (adding) return status;
    this.csrfToken = status.csrfToken ?? this.csrfToken;
    if (status.user) this.accountId = status.user.id;
    return status;
  }

  // ── Sign-in ──
  getSetupState(): Promise<SetupState> {
    return this.request('/setup');
  }
  // ── A new server takes over a backup ──
  async lookForBackups(code: string): Promise<FoundBackup[]> {
    return (await this.request<{ items: FoundBackup[] }>('/setup/restore/look', 'POST', { code })).items;
  }
  startRestore(input: StartRestore): Promise<void> {
    return this.request('/setup/restore', 'POST', input);
  }
  getRestoreProgress(): Promise<RestoreProgress> {
    return this.request('/setup/restore');
  }
  continueRestore(input: ContinueRestore): Promise<void> {
    return this.request('/setup/restore/continue', 'POST', input);
  }
  getRestoredAccess(): Promise<RestoredAccess> {
    return this.request('/setup/restore/access');
  }
  openServer(input: OpenServer): Promise<void> {
    return this.request('/setup/restore/open', 'POST', input);
  }
  setup(input: SetupRequest): Promise<SessionStatus> {
    return this.remember(this.send('/setup', 'POST', input));
  }
  login(input: LoginRequest): Promise<SessionStatus> {
    return this.remember(this.send('/auth/login', 'POST', input));
  }
  sendSecondFactor(input: SecondFactor): Promise<SessionStatus> {
    return this.remember(this.send('/auth/second-factor', 'POST', input));
  }
  /** After a password that came from an administrator. */
  sendFirstPassword(input: NewPassword): Promise<SessionStatus> {
    return this.remember(this.send('/auth/first-password', 'POST', input));
  }
  async listOtherAccounts(): Promise<OtherAccount[]> {
    return (await this.request<{ items: OtherAccount[] }>('/accounts')).items;
  }
  /** Load the page again afterwards: everything on it belongs to the other account. */
  activateAccount(id: string): Promise<SessionStatus> {
    return this.request(`/accounts/${encodeURIComponent(id)}/activate`, 'POST');
  }
  getSignInOptions(): Promise<SignInOptions> {
    return this.request('/auth/options');
  }
  askForPasskey(): Promise<PasskeyRequest> {
    return this.request('/auth/passkey/start', 'POST');
  }
  signInWithPasskey(input: PasskeySignIn): Promise<SessionStatus> {
    return this.remember(this.send('/auth/passkey/finish', 'POST', input));
  }
  confirm(input: Confirm): Promise<void> {
    return this.request('/auth/confirm', 'POST', input);
  }
  requestPasswordReset(account: string): Promise<void> {
    return this.request('/auth/password-reset', 'POST', { account });
  }
  completePasswordReset(input: NewPassword): Promise<void> {
    return this.request('/auth/password-reset/complete', 'POST', input);
  }
  getSession(): Promise<SessionStatus> {
    return this.remember(this.send('/auth/session', 'GET'));
  }
  async logout(): Promise<void> {
    await this.request('/auth/logout', 'POST');
    this.accountId = undefined;
  }

  // ── Account and devices ──
  getAccount(): Promise<UserSummary> {
    return this.request('/account');
  }
  renameAccount(displayName: string): Promise<UserSummary> {
    return this.request('/account', 'PATCH', { displayName });
  }
  changePassword(input: ChangePassword): Promise<void> {
    return this.request('/account/password', 'POST', input);
  }
  getSecurity(): Promise<AccountSecurity> {
    return this.request('/account/security');
  }
  startSecondFactor(): Promise<SecondFactorSetup> {
    return this.request('/account/second-factor', 'POST');
  }
  finishSecondFactor(input: SecondFactor): Promise<void> {
    return this.request('/account/second-factor/finish', 'POST', input);
  }
  stopSecondFactor(): Promise<void> {
    return this.request('/account/second-factor', 'DELETE');
  }
  startRecoveryCodes(): Promise<NewRecoveryCodes> {
    return this.request('/account/recovery-codes', 'POST');
  }
  finishRecoveryCodes(ticket: string): Promise<void> {
    return this.request('/account/recovery-codes/finish', 'POST', { ticket });
  }
  async listPasskeys(): Promise<Passkey[]> {
    return (await this.request<{ items: Passkey[] }>('/account/passkeys')).items;
  }
  startPasskey(): Promise<PasskeyRequest> {
    return this.request('/account/passkeys/start', 'POST');
  }
  addPasskey(input: AddPasskey): Promise<void> {
    return this.request('/account/passkeys', 'POST', input);
  }
  removePasskey(id: string): Promise<void> {
    return this.request(`/account/passkeys/${encodeURIComponent(id)}`, 'DELETE');
  }
  async listAppPasswords(): Promise<AppPassword[]> {
    return (await this.request<{ items: AppPassword[] }>('/account/app-passwords')).items;
  }
  /** The password is in this answer only. */
  createAppPassword(name: string, opens: AppOpens = 'files'): Promise<NewAppPassword> {
    return this.request('/account/app-passwords', 'POST', { name, opens });
  }
  removeAppPassword(id: string): Promise<void> {
    return this.request(`/account/app-passwords/${encodeURIComponent(id)}`, 'DELETE');
  }
  /** Sends a code to the new address. Null removes the address at once. */
  changeEmail(email: string | null): Promise<void> {
    return this.request('/account/email', 'POST', { email });
  }
  confirmEmail(code: string): Promise<void> {
    return this.request('/account/email/confirm', 'POST', { code });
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

  refuseDeviceLogin(code: string): Promise<void> {
    return this.request(`/devices/login/${encodeURIComponent(code)}`, 'DELETE');
  }

  // ── Files ──
  /** Without a folder: the top folder of the space. Without a space: the personal one. */
  listFolder(folderId: string | null, spaceId: string | null = null): Promise<FolderListing> {
    return this.request(folderId ? `/files?folder=${encodeURIComponent(folderId)}` : `/files${inSpace(spaceId)}`);
  }
  createFolder(input: CreateFolder): Promise<FileItem> {
    return this.request('/files/folders', 'POST', input);
  }
  updateItem(id: string, change: UpdateNode): Promise<FileItem> {
    return this.request(`/files/${encodeURIComponent(id)}`, 'PATCH', change);
  }
  /** With a version: only while the file still has this content. */
  trashItem(id: string, versionId?: string): Promise<void> {
    return this.request(`/files/${encodeURIComponent(id)}${versionId ? `?version=${encodeURIComponent(versionId)}` : ''}`, 'DELETE');
  }
  /** Any number of items. `onProgress` tells how many are done. */
  async batch(input: Batch, onProgress?: (done: number) => void): Promise<BatchResult[]> {
    const results: BatchResult[] = [];
    for (let i = 0; i < input.ids.length; i += ITEMS_AT_ONCE) {
      const part = { ...input, ids: input.ids.slice(i, i + ITEMS_AT_ONCE) };
      try {
        results.push(...(await this.request<{ items: BatchResult[] }>('/files/batch', 'POST', part)).items);
      } catch (err) {
        if (!results.length) throw err;
        // Some are done already, and that has to be told
        const error = err instanceof CloudApiError ? { code: err.code, message: err.message } : { code: 'NO_ANSWER', message: 'The server did not answer. Look whether this one is done.' };
        return [...results, ...input.ids.slice(i).map((id) => ({ id, item: null, error }))];
      }
      onProgress?.(results.length);
    }
    return results;
  }
  /** Several items, or a folder with everything inside, as one ZIP file. Open `archiveUrl` with the answer. */
  startArchive(ids: string[]): Promise<Archive> {
    return this.request('/files/archive', 'POST', { ids });
  }
  archiveUrl(token: string): string {
    return `${this.baseUrl}/files/archive/${encodeURIComponent(token)}`;
  }
  search(query: Search): Promise<SearchResults> {
    const given = Object.entries(query).filter(([, value]) => value !== undefined && value !== '');
    return this.request(`/search?${new URLSearchParams(given.map(([name, value]): [string, string] => [name, String(value)])).toString()}`);
  }
  /** Of the personal files and all workspaces. For the items of one: `search({ tag })`. */
  async listTags(): Promise<Tag[]> {
    return (await this.request<{ items: Tag[] }>('/tags')).items;
  }
  createTag(input: CreateTag): Promise<TagRef> {
    return this.request('/tags', 'POST', input);
  }
  renameTag(id: string, name: string): Promise<TagRef> {
    return this.request(`/tags/${encodeURIComponent(id)}`, 'PATCH', { name });
  }
  deleteTag(id: string): Promise<void> {
    return this.request(`/tags/${encodeURIComponent(id)}`, 'DELETE');
  }
  /** Any number of items of one space. */
  async assignTags(input: AssignTags): Promise<void> {
    for (let i = 0; i < input.ids.length; i += 1000) await this.request('/tags/assign', 'POST', { ...input, ids: input.ids.slice(i, i + 1000) });
  }
  /** What was changed or given last, wherever this person can open it. */
  async listRecent(): Promise<RecentItem[]> {
    return (await this.request<{ items: RecentItem[] }>('/recent')).items;
  }
  getDetails(id: string): Promise<ItemDetails> {
    return this.request(`/files/${encodeURIComponent(id)}/details`);
  }
  // ── Calendars, tasks and contacts ──

  async listCollections(kind: CollectionKind): Promise<Collection[]> {
    return (await this.request<{ items: Collection[] }>(`/${kind}`)).items;
  }
  createCollection(kind: CollectionKind, input: CreateCollection): Promise<Collection> {
    return this.request(`/${kind}`, 'POST', input);
  }
  changeCollection(kind: CollectionKind, id: string, input: ChangeCollection): Promise<Collection> {
    return this.request(`/${kind}/${encodeURIComponent(id)}`, 'PATCH', input);
  }
  /** With everything that is inside. There is no trash for it. */
  removeCollection(kind: CollectionKind, id: string): Promise<void> {
    return this.request(`/${kind}/${encodeURIComponent(id)}`, 'DELETE');
  }
  /** Every date of every event in this time, sorted. Moments in UTC; the zone says where a day begins. */
  listEvents(from: string, to: string, zone: string): Promise<EventList> {
    return this.request(`/events?${new URLSearchParams({ from, to, zone })}`);
  }
  getEvent(id: string, occurrence: string | null, zone: string): Promise<EventDetails> {
    return this.request(`/events/${encodeURIComponent(id)}?${new URLSearchParams({ zone, ...(occurrence ? { occurrence } : {}) })}`);
  }
  createEvent(input: CreateEvent): Promise<EventDetails> {
    return this.request('/events', 'POST', input);
  }
  changeEvent(id: string, input: ChangeEvent): Promise<EventDetails> {
    return this.request(`/events/${encodeURIComponent(id)}`, 'PUT', input);
  }
  removeEvent(id: string, input: RemoveEvent): Promise<void> {
    return this.request(`/events/${encodeURIComponent(id)}`, 'DELETE', input);
  }
  /** Everything that is open, and what was done in the last 30 days. */
  listTasks(zone: string): Promise<{ items: Task[]; incomplete: boolean }> {
    return this.request(`/tasks?${new URLSearchParams({ zone })}`);
  }
  createTask(input: CreateTask): Promise<Task> {
    return this.request('/tasks', 'POST', input);
  }
  changeTask(id: string, input: ChangeTask): Promise<Task> {
    return this.request(`/tasks/${encodeURIComponent(id)}`, 'PUT', input);
  }
  removeTask(id: string, version: string): Promise<void> {
    return this.request(`/tasks/${encodeURIComponent(id)}`, 'DELETE', { version });
  }

  listContacts(): Promise<{ items: ContactEntry[]; incomplete: boolean }> {
    return this.request('/contacts');
  }
  getContact(id: string): Promise<ContactDetails> {
    return this.request(`/contacts/${encodeURIComponent(id)}`);
  }
  createContact(input: CreateContact): Promise<ContactDetails> {
    return this.request('/contacts', 'POST', input);
  }
  changeContact(id: string, input: ChangeContact): Promise<ContactDetails> {
    return this.request(`/contacts/${encodeURIComponent(id)}`, 'PUT', input);
  }
  removeContact(id: string, version: string): Promise<void> {
    return this.request(`/contacts/${encodeURIComponent(id)}`, 'DELETE', { version });
  }

  // ── Mail ──

  listMailboxes(): Promise<Mailbox[]> {
    return this.request('/mail/accounts');
  }
  /** Asks both servers, and stores nothing. With an id: with the stored password, if none is given. */
  testMailbox(input: MailboxInput, id?: string): Promise<void> {
    return this.request(id ? `/mail/accounts/${encodeURIComponent(id)}/test` : '/mail/accounts/test', 'POST', input);
  }
  connectMailbox(input: MailboxInput): Promise<{ id: string }> {
    return this.request('/mail/accounts', 'POST', input);
  }
  changeMailbox(id: string, input: MailboxInput): Promise<void> {
    return this.request(`/mail/accounts/${encodeURIComponent(id)}`, 'PUT', input);
  }
  removeMailbox(id: string): Promise<void> {
    return this.request(`/mail/accounts/${encodeURIComponent(id)}`, 'DELETE');
  }
  /** `quietly`: asked by the page itself, see `listNotifications` */
  mailFolders(box: string, quietly = false): Promise<MailFolders> {
    return this.look(`/mail/accounts/${encodeURIComponent(box)}/folders`, quietly);
  }
  /** The newest mails, or those before the one with the number `before`. */
  listMail(box: string, folder: string, options: { search?: string; before?: number; validity?: number; quietly?: boolean } = {}): Promise<MailList> {
    const query = new URLSearchParams({ folder });
    for (const [name, value] of Object.entries(options)) if (value) query.set(name, String(value));
    return this.look(`/mail/accounts/${encodeURIComponent(box)}/messages?${query}`, options.quietly);
  }
  readMail(box: string, place: MailPlace, images = false): Promise<MailMessage> {
    return this.request(`/mail/accounts/${encodeURIComponent(box)}/message?${placeQuery(place)}${images ? '&images=1' : ''}`);
  }
  mailPartUrl(box: string, place: MailPlace, part: number): string {
    return `${this.baseUrl}/mail/accounts/${encodeURIComponent(box)}/part?${placeQuery(place)}&part=${part}`;
  }
  async readMailPart(box: string, place: MailPlace, part: number): Promise<Blob> {
    const res = await fetch(this.mailPartUrl(box, place, part), { credentials: 'same-origin', headers: this.accountId ? { 'X-Account': this.accountId } : {} });
    if (res.ok) return res.blob();
    const err = (await res.json().catch(() => undefined)) as Partial<StructuredErrorResponse> | undefined;
    throw new CloudApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? 'This attachment could not be loaded.');
  }
  /** `erased`: it did not go to the trash, but is gone. */
  changeMail(box: string, change: MailChange): Promise<{ erased: boolean }> {
    return this.request(`/mail/accounts/${encodeURIComponent(box)}/change`, 'POST', change);
  }
  saveMailDraft(box: string, letter: MailLetter): Promise<{ place: MailPlace; attachments: MailAttached[]; savedAt: string }> {
    return this.request(`/mail/accounts/${encodeURIComponent(box)}/drafts`, 'POST', letter);
  }
  /** It leaves after some seconds. Until then it can be called back. Without `place` the server had it already. */
  /** Refused if the draft was changed elsewhere, see `MailLetter.form`. */
  discardMailDraft(box: string, draft: { id: string; form: string; known: MailPlace | null }): Promise<void> {
    return this.request(`/mail/accounts/${encodeURIComponent(box)}/discard`, 'POST', draft);
  }
  sendMail(box: string, letter: MailLetter): Promise<{ sending: MailSending; place?: MailPlace; attachments?: MailAttached[] }> {
    return this.request(`/mail/accounts/${encodeURIComponent(box)}/send`, 'POST', letter);
  }
  /** Everything of this person that is on its way or did not arrive, also from before the page was loaded */
  async openMailSendings(): Promise<MailOpenSending[]> {
    return (await this.request<{ sendings: MailOpenSending[] }>('/mail/sending')).sendings;
  }
  mailSending(id: string): Promise<{ sending: MailSending; place: MailPlace | null }> {
    return this.request(`/mail/sending/${encodeURIComponent(id)}`);
  }
  /** How it ended is not listed any more. A mail that is still on its way is not touched. */
  mailHeard(id: string): Promise<void> {
    return this.request(`/mail/sending/${encodeURIComponent(id)}/heard`, 'POST');
  }
  /** Says what became of it: it may have left a moment before. */
  async callBackMail(id: string): Promise<MailSending> {
    return (await this.request<{ sending: MailSending }>(`/mail/sending/${encodeURIComponent(id)}`, 'DELETE')).sending;
  }

  // ── Boards ── Every change gives back the whole board, as it is then.
  async listBoards(): Promise<BoardEntry[]> {
    return (await this.request<{ items: BoardEntry[] }>('/boards')).items;
  }
  /** Without `spaceId`: in the personal space. */
  createBoard(input: { name: string; spaceId?: string }): Promise<Board> {
    return this.request('/boards', 'POST', input);
  }
  /** `state`: what the page has. Undefined: nothing has changed since. `quietly`: asked by the page itself, see `listNotifications` */
  async getBoard(id: string, state?: string, quietly = false): Promise<Board | undefined> {
    return this.look(`/boards/${encodeURIComponent(id)}${state ? `?state=${encodeURIComponent(state)}` : ''}`, quietly);
  }
  renameBoard(id: string, name: string): Promise<Board> {
    return this.request(`/boards/${encodeURIComponent(id)}`, 'PATCH', { name });
  }
  /** With everything on it. There is no trash for it. */
  removeBoard(id: string): Promise<void> {
    return this.request(`/boards/${encodeURIComponent(id)}`, 'DELETE');
  }
  createBoardList(board: string, name: string): Promise<Board> {
    return this.request(`/boards/${encodeURIComponent(board)}/lists`, 'POST', { name });
  }
  /** `before`: another list, or null for the end. */
  changeBoardList(board: string, id: string, input: { name?: string; done?: boolean; before?: string | null }): Promise<Board> {
    return this.request(`/boards/${encodeURIComponent(board)}/lists/${encodeURIComponent(id)}`, 'PATCH', input);
  }
  /** With the cards that the person knows about. If there are others by now, nothing is deleted. */
  removeBoardList(board: string, list: BoardList): Promise<Board> {
    return this.request(`/boards/${encodeURIComponent(board)}/lists/${encodeURIComponent(list.id)}`, 'DELETE', { versions: list.cards.map((c) => c.version) });
  }
  createCard(board: string, input: NewCard): Promise<Board> {
    return this.request(`/boards/${encodeURIComponent(board)}/cards`, 'POST', input);
  }
  getCard(id: string): Promise<{ id: string; notes: string; version: string }> {
    return this.request(`/cards/${encodeURIComponent(id)}`);
  }
  changeCard(id: string, input: ChangeCard): Promise<Board> {
    return this.request(`/cards/${encodeURIComponent(id)}`, 'PATCH', input);
  }
  /** `before`: another card of that list, or null for the end. */
  moveCard(id: string, list: string, before: string | null): Promise<Board> {
    return this.request(`/cards/${encodeURIComponent(id)}`, 'PATCH', { list, before });
  }
  removeCard(card: BoardCard): Promise<Board> {
    return this.request(`/cards/${encodeURIComponent(card.id)}?version=${card.version}`, 'DELETE');
  }

  // ── Talk ──
  /** The one with the newest message first. `quietly`: asked by the page itself, see `listNotifications` */
  async listTalkRooms(quietly = false): Promise<TalkEntry[]> {
    return (await this.look<{ items: TalkEntry[] }>('/talk/rooms', quietly)).items;
  }
  getTalkRoom(id: string, quietly = false): Promise<TalkRoom> {
    return this.look(`/talk/rooms/${encodeURIComponent(id)}`, quietly);
  }
  /** With one person there is only one: then it is that one. */
  openTalkRoom(input: NewTalkRoom): Promise<TalkRoom> {
    return this.request('/talk/rooms', 'POST', input);
  }
  renameTalkRoom(id: string, name: string): Promise<TalkRoom> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}`, 'PATCH', { name });
  }
  /** A group, for everybody, with everything that was written in it. */
  removeTalkRoom(id: string): Promise<void> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}`, 'DELETE');
  }
  addToTalkRoom(id: string, people: string[]): Promise<TalkRoom> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}/people`, 'POST', { people });
  }
  /** Oneself: leaves the group. */
  /** Oneself: leaves the group, or puts a conversation of two away until the next message */
  removeFromTalkRoom(id: string, person: string): Promise<void> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}/people/${encodeURIComponent(person)}`, 'DELETE');
  }
  /** The newest ones, those before a number, or what has changed since a mark. */
  listTalkMessages(id: string, which: { before?: number; since?: number } = {}, quietly = false): Promise<TalkPage> {
    const query = new URLSearchParams(Object.entries(which).map(([name, value]) => [name, String(value)]));
    return this.look(`/talk/rooms/${encodeURIComponent(id)}/messages${query.size ? `?${query}` : ''}`, quietly);
  }
  sendTalkMessage(id: string, message: NewTalkMessage): Promise<SentTalkMessage> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}/messages`, 'POST', message);
  }
  removeTalkMessage(id: string, message: string): Promise<TalkMessage> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}/messages/${encodeURIComponent(message)}`, 'DELETE');
  }
  talkSeen(id: string, number: number): Promise<void> {
    // Said by the page itself, so it is no sign that somebody is using it
    return this.send(`/talk/rooms/${encodeURIComponent(id)}/seen`, 'PUT', { number }, undefined, true);
  }
  /** Calls in the conversations of this person, also those that ring. */
  async listTalkCalls(): Promise<TalkCall[]> {
    return (await this.look<{ items: TalkCall[] }>('/talk/calls', true)).items;
  }
  /** Begins a call, or joins the one that is there. */
  joinTalkCall(id: string, input: JoinTalkCall): Promise<JoinedTalkCall> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}/call`, 'POST', input);
  }
  /** Also while the page is being closed. */
  async leaveTalkCall(id: string, peer: string): Promise<void> {
    await fetch(`${this.baseUrl}/talk/rooms/${encodeURIComponent(id)}/call/people/${encodeURIComponent(peer)}`, {
      method: 'DELETE',
      keepalive: true,
      credentials: 'same-origin',
      headers: { ...(this.csrfToken ? { 'X-CSRF-Token': this.csrfToken } : {}), ...(this.accountId ? { 'X-Account': this.accountId } : {}) }
    });
  }
  declineTalkCall(id: string): Promise<void> {
    return this.request(`/talk/rooms/${encodeURIComponent(id)}/call/decline`, 'POST');
  }

  /** Opens one line to `/talk/signaling`, within half a minute: shown there as the second protocol, after `dainas-talk`. */
  async talkTicket(): Promise<string> {
    return (await this.look<{ ticket: string }>('/talk/ticket', true)).ticket;
  }

  // ── Office ──
  /** `quietly`: asked by the page itself, see `listNotifications` */
  async officeKinds(quietly = false): Promise<OfficeKinds['kinds']> {
    return (await this.look<OfficeKinds>('/office', quietly)).kinds;
  }
  openInOffice(file: string): Promise<OfficeSession> {
    return this.request('/office/session', 'POST', { file });
  }

  // ── Other views of the files ──

  listNotes(): Promise<{ items: NoteItem[]; incomplete: boolean }> {
    return this.request('/notes');
  }
  /** Photos and videos, the newest first. `after` is `next` of the part before. */
  photoTimeline(query: TimelineQuery): Promise<Timeline> {
    return this.request(`/photos/timeline?${new URLSearchParams(query as Record<string, string>)}`);
  }
  listMedia(type: 'audio' | 'video', offset = 0): Promise<{ items: SearchHit[]; hasMore: boolean }> {
    return this.request(`/media?${new URLSearchParams({ type, offset: String(offset) })}`);
  }
  listActivity(query: ActivityQuery): Promise<ActivityList> {
    return this.request(`/activity?${new URLSearchParams(query as Record<string, string>)}`);
  }
  getItem(id: string): Promise<FileItem> {
    return this.request(`/files/${encodeURIComponent(id)}`);
  }
  /** The text of a small file, with the state that it belongs to. Null: it is no text in UTF-8. */
  async readText(id: string): Promise<{ item: FileItem; text: string | null }> {
    for (let tries = 0; ; tries += 1) {
      const item = await this.getItem(id);
      const res = await fetch(this.downloadUrl(id), { credentials: 'same-origin', cache: 'no-cache', headers: this.accountId ? { 'X-Account': this.accountId } : {} });
      if (!res.ok) throw new CloudApiError(res.status, 'NOT_READ', 'This file could not be loaded.');
      const data = await res.arrayBuffer();
      // Changed between the two requests: once more, or a later save would go over what nobody has seen
      if (!res.headers.get('etag')?.includes(item.sha256!)) {
        if (tries < 3) continue;
        throw new CloudApiError(409, 'NOT_READ', 'This file is being changed at the moment. Try again.');
      }
      try {
        return { item, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) };
      } catch {
        return { item, text: null };
      }
    }
  }

  async listFavourites(): Promise<SearchHit[]> {
    return (await this.request<{ items: SearchHit[] }>('/favourites')).items;
  }
  setFavourite(id: string, on: boolean): Promise<void> {
    return this.request(`/files/${encodeURIComponent(id)}/favourite`, on ? 'PUT' : 'DELETE');
  }
  /** A small picture, if `hasPreview` says that there may be one. The version makes a page load it again after a change. */
  previewUrl(item: Pick<FileItem, 'id' | 'versionId'>): string {
    return `${this.baseUrl}/files/${encodeURIComponent(item.id)}/preview?v=${item.versionId ?? ''}`;
  }
  /** For showing it inside a page. */
  pdfUrl(id: string): string {
    return `${this.baseUrl}/files/${encodeURIComponent(id)}/pdf`;
  }
  downloadUrl(id: string): string {
    return `${this.baseUrl}/files/${encodeURIComponent(id)}/content`;
  }
  /** Files with two versions side by side, where somebody has to choose. */
  listConflicts(): Promise<{ items: TwoVersions[]; total: number }> {
    return this.request('/conflicts');
  }
  getConflict(id: string): Promise<TwoVersions> {
    return this.request(`/conflicts/${encodeURIComponent(id)}`);
  }
  /** Answers with what lies there now: one file, or both. */
  async decideVersions(id: string, decision: DecideVersions): Promise<FileItem[]> {
    return (await this.request<{ items: FileItem[] }>(`/conflicts/${encodeURIComponent(id)}/resolve`, 'POST', decision)).items;
  }
  /** Nobody else can write until the lock ends. Again: it lasts longer. */
  lockFile(id: string, minutes: number): Promise<FileLock> {
    return this.request(`/files/${encodeURIComponent(id)}/lock`, 'PUT', { minutes });
  }
  /** The lock of somebody else needs a reason, which that person reads. */
  endLock(id: string, reason?: string): Promise<void> {
    return this.request(`/files/${encodeURIComponent(id)}/lock`, 'DELETE', reason ? { reason } : {});
  }
  async listVersions(id: string): Promise<FileVersion[]> {
    return (await this.request<{ items: FileVersion[] }>(`/files/${encodeURIComponent(id)}/versions`)).items;
  }
  /** The version that is current now stays in the list. */
  restoreVersion(id: string, versionId: string): Promise<FileItem> {
    return this.request(`/files/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`, 'POST');
  }
  versionUrl(id: string, versionId: string): string {
    return `${this.baseUrl}/files/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/content`;
  }
  async listTrash(spaceId: string | null = null): Promise<TrashItem[]> {
    return (await this.request<{ items: TrashItem[] }>(`/trash${inSpace(spaceId)}`)).items;
  }
  /** Without a folder: back to where it was. If that is gone, FOLDER_GONE. Null: the top folder. */
  restoreItem(id: string, parentId?: string | null): Promise<FileItem> {
    return this.request(`/trash/${encodeURIComponent(id)}/restore`, 'POST', parentId === undefined ? {} : { parentId });
  }
  deleteForGood(id: string): Promise<{ deleted: number }> {
    return this.request(`/trash/${encodeURIComponent(id)}`, 'DELETE');
  }
  emptyTrash(spaceId: string | null = null): Promise<{ deleted: number }> {
    return this.request(`/trash${inSpace(spaceId)}`, 'DELETE');
  }

  // ── Sharing ──
  async listShares(view: 'with-me' | 'by-me' | 'links'): Promise<Share[]> {
    return (await this.request<{ items: Share[] }>(`/shares?view=${view}`)).items;
  }
  /** Everything that gives others access to this item, also through a folder above it. */
  async listSharesOf(itemId: string): Promise<Share[]> {
    return (await this.request<{ items: Share[] }>(`/shares?item=${encodeURIComponent(itemId)}`)).items;
  }
  createShare(input: CreateShare): Promise<CreatedShare> {
    return this.request('/shares', 'POST', input);
  }
  updateShare(id: string, change: UpdateShare): Promise<Share> {
    return this.request(`/shares/${encodeURIComponent(id)}`, 'PATCH', change);
  }
  endShare(id: string): Promise<void> {
    return this.request(`/shares/${encodeURIComponent(id)}`, 'DELETE');
  }
  async findSharees(words: string): Promise<Sharee[]> {
    return (await this.request<{ items: Sharee[] }>(`/sharees?q=${encodeURIComponent(words)}`)).items;
  }
  getSharePolicy(): Promise<SharePolicy> {
    return this.request('/shares/policy');
  }
  saveSharePolicy(policy: SharePolicy): Promise<SharePolicy> {
    return this.request('/admin/sharing', 'PUT', policy);
  }

  // ── For devices that keep files in step ──
  getServerInfo(): Promise<ServerInfo> {
    return this.request('/server-info');
  }
  async listSyncScopes(): Promise<SyncScope[]> {
    return (await this.request<{ items: SyncScope[] }>('/sync/scopes')).items;
  }
  /** One page. Without a cursor it begins with everything that is there. */
  getChanges(scope: Pick<SyncScope, 'type' | 'id'>, cursor: string | null = null): Promise<SyncChanges> {
    const query = new URLSearchParams({ [scope.type === 'space' ? 'space' : 'item']: scope.id, ...(cursor ? { cursor } : {}) });
    return this.request(`/sync/changes?${query.toString()}`);
  }

  // ── Public links, without an account ──
  getPublicLink(token: string): Promise<PublicLink> {
    return this.request(`/public/${encodeURIComponent(token)}`);
  }
  unlockPublicLink(token: string, password: string): Promise<void> {
    return this.request(`/public/${encodeURIComponent(token)}/unlock`, 'POST', { password });
  }
  listPublicFolder(token: string, folderId: string): Promise<PublicListing> {
    return this.request(`/public/${encodeURIComponent(token)}/files?folder=${encodeURIComponent(folderId)}`);
  }
  publicContentUrl(token: string, id: string): string {
    return `${this.baseUrl}/public/${encodeURIComponent(token)}/files/${encodeURIComponent(id)}/content`;
  }
  publicPdfUrl(token: string, id: string): string {
    return `${this.baseUrl}/public/${encodeURIComponent(token)}/files/${encodeURIComponent(id)}/pdf`;
  }
  publicArchiveUrl(token: string, id: string): string {
    return `${this.baseUrl}/public/${encodeURIComponent(token)}/files/${encodeURIComponent(id)}/archive`;
  }

  // ── Workspaces ──
  async listSpaces(): Promise<Space[]> {
    return (await this.request<{ items: Space[] }>('/spaces')).items;
  }
  createWorkspace(input: CreateWorkspace): Promise<Workspace> {
    return this.request('/workspaces', 'POST', input);
  }
  getWorkspace(id: string): Promise<Workspace> {
    return this.request(`/workspaces/${encodeURIComponent(id)}`);
  }
  renameWorkspace(id: string, name: string): Promise<Workspace> {
    return this.request(`/workspaces/${encodeURIComponent(id)}`, 'PATCH', { name });
  }
  deleteWorkspace(id: string): Promise<void> {
    return this.request(`/workspaces/${encodeURIComponent(id)}`, 'DELETE');
  }
  addMember(id: string, input: AddMember): Promise<Workspace> {
    return this.request(`/workspaces/${encodeURIComponent(id)}/members`, 'POST', input);
  }
  changeMember(id: string, userId: string, role: SpaceRole): Promise<Workspace> {
    return this.request(`/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, 'PUT', { role });
  }
  /** Also for leaving. */
  removeMember(id: string, userId: string): Promise<void> {
    return this.request(`/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, 'DELETE');
  }

  /**
   * Sends a file in chunks. After a lost connection it continues where the server stopped. If the
   * server stays away, what it has already received stays there until the upload expires.
   */
  async upload(file: File, options: UploadOptions): Promise<FileItem | null> {
    const { signal, onProgress } = options;
    const start: StartUpload = {
      ...(options.spaceId ? { spaceId: options.spaceId } : {}),
      parentId: options.parentId,
      name: options.name ?? file.name,
      size: file.size,
      modifiedAt: new Date(file.lastModified).toISOString(),
      ...(options.replaces ? { replaces: options.replaces } : {}),
      ...(options.fileId ? { fileId: options.fileId } : {})
    };
    const memory = options.memory ?? new UploadMemory();
    const url = () => `/uploads/${encodeURIComponent(memory.id!)}`;
    let answered = false;
    const cancel = async () => {
      const [address, sure] = [url(), answered];
      memory.id = null;
      const remove = () => this.patiently(() => this.request(address, 'DELETE')).then(() => true, () => false);
      if ((await remove()) || sure) return;
      // The request that begins it may still be on its way
      await pause(2000);
      await remove();
    };
    let upload: UploadState;
    try {
      // Gone on the server, for example after a week: from the beginning, without a word
      const known = memory.id
        ? await this.patiently(() => this.request<UploadState>(url(), 'GET', undefined, signal), signal).catch((err: unknown) => {
            if (err instanceof CloudApiError && err.statusCode === 404) return null;
            throw err;
          })
        : null;
      const over = Boolean(known?.finished && memory.fromList);
      if (over) memory.id = null;
      else if (known && known.size !== file.size) throw new UploadError('This is not the same file.');
      memory.fromList = false;
      memory.id ??= newId();
      upload = (over ? null : known) ?? (await this.patiently(() => this.request<UploadState>('/uploads', 'POST', { ...start, id: memory.id! }, signal), signal));
      answered = true;
    } catch (err) {
      if (signal?.aborted && signal.reason !== PAUSED && memory.id) await cancel();
      throw err;
    }
    const chunkSize = Math.min(CHUNK_BYTES, upload.maxChunkBytes);

    /*
     * The checksum is made of the whole file in every attempt, also of what the server has already.
     * Kept from an earlier attempt it would be wrong: if the file was changed in between, the server
     * would hold a mixture, and the checksum would describe exactly this mixture.
     */
    const sum = new Sha256();
    let hashed = 0;
    const read = async (from: number, to: number): Promise<Uint8Array> => {
      signal?.throwIfAborted();
      const bytes = new Uint8Array(await file.slice(from, to).arrayBuffer());
      if (bytes.length !== to - from) throw new DOMException('Shorter than when it was chosen', 'NotReadableError');
      return bytes;
    };
    const pieces: Array<{ from: number; to: number; print: number }> = [];
    const hashUpTo = async (end: number, tell = false) => {
      while (hashed < end) {
        const part = await read(hashed, Math.min(end, hashed + chunkSize));
        sum.update(part);
        pieces.push({ from: hashed, to: hashed + part.length, print: fingerprint(part) });
        hashed += part.length;
        if (tell) options.onReading?.(hashed, end);
      }
    };
    /**
     * Some browsers go on reading when a file is overwritten while it is being sent. If every piece is
     * still what it was, then at this moment the whole file is exactly what was sent.
     */
    const mustBeUnchanged = async () => {
      if (pieces.length < 2) return;
      for (const { from, to, print } of pieces) {
        if (fingerprint(await read(from, to)) !== print) throw new UploadError(FILE_CHANGED);
        options.onReading?.(to, file.size);
      }
      onProgress?.(file.size);
    };

    try {
      let received = upload.received;
      onProgress?.(received);
      if (received) {
        await hashUpTo(received, true);
        onProgress?.(received);
      }
      let failures = 0; // In a row, without any progress
      while (received < file.size) {
        const end = Math.min(file.size, received + chunkSize);
        await hashUpTo(end);
        let now = received;
        try {
          now = (await this.request<UploadState>(`${url()}?offset=${received}`, 'PUT', file.slice(received, end), signal)).received;
        } catch (err) {
          const wrongPosition = err instanceof CloudApiError && err.code === 'WRONG_OFFSET';
          if (signal?.aborted || failures >= RETRY_DELAYS_MS.length || !(wrongPosition || isTemporary(err))) throw err;
          await pause(RETRY_DELAYS_MS[failures]!, signal);
          failures += 1;
          // The bytes may have arrived although the answer did not
          now = await this.request<UploadState>(url(), 'GET', undefined, signal).then(
            (s) => s.received,
            () => received
          );
        }
        if (now > received) failures = 0;
        received = now;
        onProgress?.(received);
      }
      await hashUpTo(file.size);
      await mustBeUnchanged();
      const sha256 = sum.hex();

      let settle: Omit<CompleteUpload, 'sha256'> = {};
      for (;;) {
        try {
          // Can be repeated: the server gives the same answer again if the first one got lost.
          return await this.patiently(() => this.request<FileItem>(`${url()}/complete`, 'POST', { ...settle, sha256 }, signal), signal);
        } catch (err) {
          const existing = err instanceof CloudApiError ? (err.details?.['existing'] as FileItem | undefined) : undefined;
          if (!existing || !options.onConflict) throw err;
          const answer = await options.onConflict(existing);
          if (!answer) {
            await cancel();
            return null;
          }
          settle = answer;
        }
      }
    } catch (err) {
      if (signal?.aborted && signal.reason === PAUSED) throw err;
      // No room at the moment: what has arrived stays, or a full disk would cost hours
      const full = err instanceof CloudApiError && err.statusCode === 507;
      // Signed out: it goes on after the next sign-in
      const signedOut = err instanceof CloudApiError && err.code === 'SESSION_REQUIRED';
      if (signal?.aborted || !(isTemporary(err) || full || signedOut)) await cancel();
      throw err;
    }
  }

  /** Repeats after temporary failures, for about half a minute. */
  private async patiently<T>(attempt: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let failures = 0; ; failures += 1) {
      try {
        return await attempt();
      } catch (err) {
        if (signal?.aborted || failures >= RETRY_DELAYS_MS.length || !isTemporary(err)) throw err;
        await pause(RETRY_DELAYS_MS[failures]!, signal);
      }
    }
  }

  /** Begun in a browser and not finished. */
  async listUnfinishedUploads(): Promise<UnfinishedUpload[]> {
    return (await this.request<{ items: UnfinishedUpload[] }>('/uploads')).items;
  }
  cancelUpload(id: string): Promise<void> {
    return this.patiently(() => this.request(`/uploads/${encodeURIComponent(id)}`, 'DELETE'));
  }

  // ── Notifications ──
  /** `quietly`: asked by the page itself. It does not count as use, and nobody is asked to sign in for it. */
  listNotifications(quietly = false): Promise<NotificationList> {
    return this.look('/notifications', quietly);
  }
  readNotifications(which: ReadNotifications): Promise<void> {
    return this.request('/notifications/read', 'POST', which);
  }
  removeNotification(id: string): Promise<void> {
    return this.request(`/notifications/${encodeURIComponent(id)}`, 'DELETE');
  }
  getNotificationSettings(): Promise<NotificationSettings> {
    return this.request('/notifications/settings');
  }
  saveNotificationSetting(setting: NotificationSettingChange): Promise<NotificationSettings> {
    return this.request('/notifications/settings', 'PUT', setting);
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
  recoverUser(id: string, input: RecoverUser): Promise<void> {
    return this.request(`/admin/users/${encodeURIComponent(id)}/recover`, 'POST', input);
  }
  removeUser(id: string, input: RemoveUser): Promise<void> {
    return this.request(`/admin/users/${encodeURIComponent(id)}`, 'DELETE', input);
  }
  /** `from` is the address in the browser. */
  getSetupProgress(from: string): Promise<SetupProgress> {
    return this.request(`/setup/checks?from=${encodeURIComponent(from)}&clock=${Date.now()}`);
  }
  saveSetupStep(step: SetupStep, from: string, reach?: Reach): Promise<SetupProgress> {
    return this.request(`/setup/steps/${step}`, 'PUT', { from, clock: Date.now(), ...(reach ? { reach } : {}) });
  }

  // ── Backup ──
  getBackups(): Promise<BackupOverview> {
    return this.request('/admin/backups');
  }
  getJob(id: string): Promise<Job> {
    return this.request(`/admin/backups/jobs/${encodeURIComponent(id)}`);
  }
  startBackup(): Promise<Job> {
    return this.request('/admin/backups', 'POST');
  }
  checkBackup(name: string): Promise<Job> {
    return this.request(`/admin/backups/${encodeURIComponent(name)}/check`, 'POST');
  }
  /** Restores a backup beside the running server. */
  startCopy(name: string): Promise<Job> {
    return this.request('/admin/restores', 'POST', { name });
  }
  getCopy(side: 'copy' | 'replaced'): Promise<CopyDetails> {
    return this.request(`/admin/restores/${side}`);
  }
  getCopyChanges(side: 'copy' | 'replaced'): Promise<{ items: CopyChange[]; total: number }> {
    return this.request(`/admin/restores/${side}/changes`);
  }
  /** `confirm` is the name of the server, typed by the person. */
  replaceServer(side: 'copy' | 'replaced', input: ReplaceServer): Promise<Job> {
    return this.request(`/admin/restores/${side}/promote`, 'POST', input);
  }
  deleteCopy(side: 'copy' | 'replaced', madeAt: string | null): Promise<Job> {
    return this.request(`/admin/restores/${side}`, 'DELETE', { madeAt });
  }
  saveBackupSettings(input: BackupSettings): Promise<BackupOverview> {
    return this.request('/admin/backups/settings', 'PUT', input);
  }
  useBackupDisk(continueOld = false): Promise<Job> {
    return this.request('/admin/backups/disk', 'POST', { continueOld });
  }
  newRecoveryKey(): Promise<{ number: number; key: string }> {
    return this.request('/admin/backups/recovery-key', 'POST');
  }
  confirmRecoveryKey(lastGroup: string): Promise<void> {
    return this.request('/admin/backups/recovery-key/confirm', 'POST', { code: lastGroup });
  }

  // ── Connection check. Each one throws when it fails. ──
  checkHealth(signal: AbortSignal): Promise<{ status: string; version: string; storage: boolean }> {
    return this.request('/health', 'GET', undefined, signal);
  }
  async checkSession(signal: AbortSignal): Promise<void> {
    await this.request('/account', 'GET', undefined, signal);
  }
  async checkFiles(signal: AbortSignal): Promise<void> {
    await this.request('/files', 'GET', undefined, signal);
  }
  /** Sends bytes that are thrown away again. Returns the seconds the bytes took. */
  async checkUpload(bytes: number, signal: AbortSignal): Promise<number> {
    const { id } = await this.request<UploadState>('/uploads', 'POST', { parentId: null, name: 'connection-check.tmp', size: bytes }, signal);
    try {
      const from = performance.now();
      await this.request(`/uploads/${id}?offset=0`, 'PUT', new Blob([new Uint8Array(bytes)]), signal);
      return (performance.now() - from) / 1000;
    } finally {
      await this.patiently(() => this.request(`/uploads/${id}`, 'DELETE')).catch(() => undefined);
    }
  }
  async listAllWorkspaces(): Promise<AdminWorkspace[]> {
    return (await this.request<{ items: AdminWorkspace[] }>('/admin/workspaces')).items;
  }
  updateWorkspace(id: string, change: AdminUpdateWorkspace): Promise<void> {
    return this.request(`/admin/workspaces/${encodeURIComponent(id)}`, 'PATCH', change);
  }
  async getMailSettings(): Promise<MailSettings | null> {
    return (await this.request<{ settings: MailSettings | null }>('/admin/mail')).settings;
  }
  async saveMailSettings(input: MailSettingsInput): Promise<MailSettings | null> {
    return (await this.request<{ settings: MailSettings | null }>('/admin/mail', 'PUT', input)).settings;
  }
  sendTestMail(to: string): Promise<void> {
    return this.request('/admin/mail/test', 'POST', { to });
  }
  async confirmTestMail(code: string): Promise<MailSettings | null> {
    return (await this.request<{ settings: MailSettings | null }>('/admin/mail/confirm', 'POST', { code })).settings;
  }
  async listAudit(filter: AuditQuery = {}): Promise<AuditEvent[]> {
    return (await this.request<{ items: AuditEvent[] }>(`/admin/audit?${auditQuery(filter)}`)).items;
  }
  auditExportUrl(filter: AuditQuery): string {
    return `${this.baseUrl}/admin/audit/export?${auditQuery(filter)}`;
  }
  getServerStatus(): Promise<ServerStatus> {
    return this.request('/admin/status');
  }

  async getRoadmap(): Promise<RoadmapItem[]> {
    return (await this.request<{ items: RoadmapItem[] }>('/roadmap')).items;
  }
}
