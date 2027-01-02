import { Injectable, computed, signal } from '@angular/core';
import { CloudApiError, DainasCloudClient } from '@dainas/cloud-sdk';
import type { DensityMode, FilesView, Region, SessionStatus, Space, ThemeMode, UserSummary } from '@dainas/shared-types';
import { recall, remember } from './browser-store';
import { setRegion } from './format';

const THEME_STORAGE_KEY = 'dainas_theme';

@Injectable({ providedIn: 'root' })
export class CloudStateService {
  readonly client = new DainasCloudClient('/api/v1');

  readonly isOffline = signal(!navigator.onLine);
  /** The server refused the session this page was using. The page stays; a dialog offers to sign in again. */
  readonly sessionEnded = signal(false);
  /** Somebody else signed in in another tab. Nothing on this page may be used any more. */
  readonly accountChanged = signal(false);
  /** The code of a page could not be fetched, for example because the server was updated. */
  readonly pageMissing = signal(false);
  /** A risky action waits until the person has confirmed who they are. */
  readonly confirming = signal<{ secondFactor: boolean; passkey: boolean; done: (ok: boolean) => void } | null>(null);
  readonly user = signal<UserSummary | null>(null);
  /** The personal space and all workspaces of this person. */
  readonly spaces = signal<Space[]>([]);
  /** The workspace whose files were open last. Null: the personal space. */
  readonly workspaceId = signal<string | null>(null);
  readonly space = computed(() => {
    const id = this.workspaceId();
    return this.spaces().find((s) => (id ? s.id === id : s.kind === 'personal')) ?? null;
  });
  readonly isAuthenticated = computed(() => this.user() !== null);
  readonly isAdmin = computed(() => this.user()?.role === 'admin');

  /** A choice about the look of the pages did not reach the account. */
  readonly choiceLost = signal(false);

  private waiting: Promise<boolean> | null = null;
  private resume: ((signedIn: boolean) => void) | null = null;

  readonly theme = signal<ThemeMode>(this.readStoredTheme());
  readonly region = signal<Region>('system');
  readonly density = signal<DensityMode>('comfortable');
  readonly filesView = signal<FilesView>('list');

  private loading: Promise<'signed-in' | 'signed-out' | 'setup' | 'restored'> | null = null;

  constructor() {
    this.client.onSessionEnded = () => {
      if (!this.user()) return Promise.resolve(false);
      this.sessionEnded.set(true);
      this.waiting ??= new Promise((resolve) => (this.resume = resolve));
      return this.waiting;
    };
    this.client.onAccountChanged = () => this.accountChanged.set(true);
    this.client.onConfirmNeeded = (ways) =>
      new Promise((resolve) => {
        const question = {
          ...ways,
          done: (ok: boolean) => {
            // A late answer must not take away the next question
            if (this.confirming() === question) this.confirming.set(null);
            resolve(ok);
          }
        };
        this.confirming.set(question);
      });
    window.addEventListener('online', () => this.isOffline.set(false));
    window.addEventListener('offline', () => this.isOffline.set(true));
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.applyTheme());
    this.applyTheme();
  }

  /** Asked by the router before the first page. Later calls use what is known. */
  whoIsThere(): Promise<'signed-in' | 'signed-out' | 'setup' | 'restored'> {
    if (this.user()) return Promise.resolve('signed-in');
    this.loading ??= (async () => {
      try {
        this.apply(await this.client.getSession());
        if (this.user()) return 'signed-in' as const;
        const setup = await this.client.getSetupState();
        return setup.needed ? ('setup' as const) : setup.restored ? ('restored' as const) : ('signed-out' as const);
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  apply(status: SessionStatus): void {
    if (!status.authenticated || !status.user) return;
    const before = this.user();
    if (before && before.id !== status.user.id) {
      this.endWaiting(false);
      this.accountChanged.set(true);
      return;
    }
    this.user.set(status.user);
    void this.refreshSpaces().catch(() => undefined);
    this.endWaiting(true);
    if (status.preferences) {
      this.density.set(status.preferences.density);
      this.filesView.set(status.preferences.filesView);
      this.region.set(status.preferences.region);
      setRegion(status.preferences.region);
      this.showTheme(status.preferences.theme);
    }
  }

  /** Requests that wait for a new sign-in go on, or give up. */
  endWaiting(signedIn: boolean): void {
    this.sessionEnded.set(false);
    this.resume?.(signedIn);
    this.waiting = this.resume = null;
  }

  /** After anything that changes how much is stored. */
  async refreshAccount(): Promise<void> {
    const [user] = await Promise.all([this.client.getAccount(), this.refreshSpaces()]);
    this.user.set(user);
  }

  async refreshSpaces(): Promise<void> {
    this.spaces.set(await this.client.listSpaces());
  }

  /** Address of the files or the trash of a space. */
  linkTo(spaceId: string | null, page: 'files' | 'trash' = 'files'): string {
    return spaceId ? `/w/${spaceId}/${page}` : `/${page}`;
  }

  async logout(): Promise<void> {
    await this.client.logout();
    this.confirming()?.done(false);
    this.user.set(null);
    this.spaces.set([]);
    this.workspaceId.set(null);
    this.endWaiting(false);
  }

  setTheme(theme: ThemeMode): void {
    this.showTheme(theme);
    this.savePreferences();
  }

  setDensity(density: DensityMode): void {
    this.density.set(density);
    this.savePreferences();
  }

  setFilesView(view: FilesView): void {
    this.filesView.set(view);
    this.savePreferences();
  }

  chooseRegion(region: Region): void {
    this.region.set(region);
    setRegion(region);
    this.savePreferences();
  }

  private saves = 0;
  /** The page already shows the choice. All of them are sent, so the last answer counts for all. */
  savePreferences(): void {
    if (!this.user()) return;
    const save = (this.saves += 1);
    this.client.savePreferences({ theme: this.theme(), density: this.density(), region: this.region(), filesView: this.filesView() }).then(
      () => save === this.saves && this.choiceLost.set(false),
      () => save === this.saves && this.choiceLost.set(true)
    );
  }

  errorText(err: unknown): string {
    if (err instanceof CloudApiError) return err.message;
    if (err instanceof Error && ['NotAllowedError', 'AbortError'].includes(err.name)) return 'No passkey was used. Try again, or choose another way.';
    if (err instanceof Error && err.name === 'InvalidStateError') return 'This device already has a passkey for your account.';
    if (err instanceof TypeError) return 'The server cannot be reached. Check your connection and try again.';
    return 'Something went wrong. Try again.';
  }

  private readStoredTheme(): ThemeMode {
    const raw = recall(THEME_STORAGE_KEY);
    return raw === 'light' || raw === 'dark' ? raw : 'system';
  }

  private showTheme(theme: ThemeMode): void {
    this.theme.set(theme);
    remember(THEME_STORAGE_KEY, theme); // So that the next start does not flash
    this.applyTheme();
  }

  private applyTheme(): void {
    const dark = this.theme() === 'dark' || (this.theme() === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
}
