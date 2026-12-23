import { Injectable, computed, signal } from '@angular/core';
import { CloudApiError, DainasCloudClient } from '@dainas/cloud-sdk';
import type {
  AiCapabilityStatus,
  CloudFileItem,
  DensityMode,
  DiagnosticsResponse,
  FileListingResponse,
  LoginFlowStartResponse,
  RoadmapMilestoneItem,
  ServerDiscoverResponse,
  SessionSummary,
  ThemeMode
} from '@dainas/shared-types';

const THEME_STORAGE_KEY = 'dainas_theme';
const DENSITY_STORAGE_KEY = 'dainas_density';
const LAST_SERVER_KEY = 'dainas_last_server_url';

@Injectable({ providedIn: 'root' })
export class CloudStateService {
  readonly client = new DainasCloudClient('/api/v1');

  readonly isOffline = signal(typeof navigator !== 'undefined' ? !navigator.onLine : false);
  readonly apiReachable = signal<boolean | null>(null);
  readonly suggestedReferenceServerUrl = signal('');

  readonly configuredServerUrl = signal<string>(
    typeof localStorage !== 'undefined' ? (localStorage.getItem(LAST_SERVER_KEY) ?? '') : ''
  );
  readonly allowPrivateLan = signal(false);

  readonly discoveredServer = signal<ServerDiscoverResponse | null>(null);
  readonly activeLoginFlow = signal<LoginFlowStartResponse | null>(null);
  readonly session = signal<SessionSummary | null>(null);

  readonly theme = signal<ThemeMode>(this.readInitialTheme());
  readonly density = signal<DensityMode>(this.readInitialDensity());

  readonly filesListing = signal<FileListingResponse | null>(null);
  readonly selectedFile = signal<CloudFileItem | null>(null);
  readonly diagnostics = signal<DiagnosticsResponse | null>(null);
  readonly roadmap = signal<RoadmapMilestoneItem[]>([]);
  readonly aiCapabilities = signal<AiCapabilityStatus | null>(null);

  readonly isAuthenticated = computed(() => this.session() !== null);

  private mediaQuery: MediaQueryList | null = null;

  constructor() {
    this.applyThemeToDocument(this.theme());
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.isOffline.set(false));
      window.addEventListener('offline', () => this.isOffline.set(true));
      if (typeof window.matchMedia === 'function') {
        this.mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
        this.mediaQuery.addEventListener('change', () => {
          if (this.theme() === 'system') {
            this.applyThemeToDocument('system');
          }
        });
      }
    }
    void this.bootstrap();
  }

  async bootstrap(): Promise<void> {
    try {
      const pub = await this.client.getHealth();
      this.apiReachable.set(pub.status === 'ok');
    } catch {
      this.apiReachable.set(false);
    }

    try {
      const status = await this.client.getSession();
      if (status.authenticated && status.session) {
        this.session.set(status.session);
        this.configuredServerUrl.set(status.session.serverUrl);
        if (status.preferences) {
          this.theme.set(status.preferences.theme);
          this.density.set(status.preferences.density);
          this.applyThemeToDocument(status.preferences.theme);
        }
      }
    } catch {
      // Static preview or API offline: keep unauthenticated state honestly
    }

    try {
      const cfg = await this.client.getPublicConfig();
      this.suggestedReferenceServerUrl.set(cfg.suggestedReferenceServerUrl);
    } catch {
      // Optional when API offline
    }

    try {
      const rm = await this.client.getRoadmap();
      this.roadmap.set(rm.items);
    } catch {
      // Optional when API offline
    }
  }

  async discoverServer(serverUrl: string, allowPrivateLan: boolean): Promise<ServerDiscoverResponse> {
    this.configuredServerUrl.set(serverUrl.trim());
    this.allowPrivateLan.set(allowPrivateLan);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_SERVER_KEY, serverUrl.trim());
    }
    const result = await this.client.discoverServer({ serverUrl: serverUrl.trim(), allowPrivateLan });
    this.discoveredServer.set(result);
    this.apiReachable.set(true);
    return result;
  }

  async startLoginFlow(serverUrl: string, allowPrivateLan: boolean): Promise<LoginFlowStartResponse> {
    const flow = await this.client.startLoginFlow({ serverUrl, allowPrivateLan });
    this.activeLoginFlow.set(flow);
    return flow;
  }

  async pollLoginFlow(): Promise<'pending' | 'authenticated' | 'expired'> {
    const flow = this.activeLoginFlow();
    if (!flow) return 'expired';
    const res = await this.client.pollLoginFlow(flow.flowId);
    if (res.status === 'authenticated' && res.session) {
      this.session.set(res.session);
      this.activeLoginFlow.set(null);
      this.configuredServerUrl.set(res.session.serverUrl);
      if (res.preferences) {
        this.theme.set(res.preferences.theme);
        this.density.set(res.preferences.density);
        this.applyThemeToDocument(res.preferences.theme);
      }
    } else if (res.status === 'expired') {
      this.activeLoginFlow.set(null);
    }
    return res.status;
  }

  async signInWithCredentials(
    serverUrl: string,
    username: string,
    secret: string,
    allowPrivateLan: boolean
  ): Promise<SessionSummary> {
    const res = await this.client.signInWithCredentials({
      serverUrl,
      username,
      secret,
      allowPrivateLan
    });
    if (!res.authenticated || !res.session) {
      throw new Error('Authentication did not return an active session.');
    }
    this.session.set(res.session);
    this.configuredServerUrl.set(res.session.serverUrl);
    if (res.preferences) {
      this.theme.set(res.preferences.theme);
      this.density.set(res.preferences.density);
      this.applyThemeToDocument(res.preferences.theme);
    }
    return res.session;
  }

  async loadFiles(folderPath = '/'): Promise<FileListingResponse> {
    const listing = await this.client.listFiles(folderPath);
    this.filesListing.set(listing);
    return listing;
  }

  async loadFileDetails(itemPath: string): Promise<CloudFileItem> {
    const res = await this.client.getFileDetails(itemPath);
    this.selectedFile.set(res.item);
    return res.item;
  }

  async loadDiagnostics(): Promise<DiagnosticsResponse> {
    const diag = await this.client.getDiagnostics();
    this.diagnostics.set(diag);
    this.apiReachable.set(true);
    return diag;
  }

  async loadAiContract(): Promise<AiCapabilityStatus> {
    const ai = await this.client.getAiCapabilities();
    this.aiCapabilities.set(ai);
    return ai;
  }

  async logout(): Promise<{ revokedUpstream: boolean; message: string }> {
    const result = await this.client.logout();
    this.session.set(null);
    this.filesListing.set(null);
    this.selectedFile.set(null);
    this.activeLoginFlow.set(null);
    return { revokedUpstream: result.revokedUpstream, message: result.message };
  }

  async setTheme(mode: ThemeMode): Promise<void> {
    this.theme.set(mode);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    }
    this.applyThemeToDocument(mode);
    if (this.isAuthenticated()) {
      try {
        await this.client.updatePreferences({ theme: mode, density: this.density() });
      } catch {
        // Local UI update persists even if server sync momentarily fails
      }
    }
  }

  async setDensity(density: DensityMode): Promise<void> {
    this.density.set(density);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DENSITY_STORAGE_KEY, density);
    }
    if (this.isAuthenticated()) {
      try {
        await this.client.updatePreferences({ theme: this.theme(), density });
      } catch {
        // Ignore transient sync error
      }
    }
  }

  formatErrorMessage(err: unknown): string {
    if (err instanceof CloudApiError) {
      return `${err.message} (${err.code})`;
    }
    if (err instanceof Error) {
      if (err.message.includes('Failed to fetch') || err.message.includes('NetworkError')) {
        this.apiReachable.set(false);
        return 'Cannot reach 6DAiNAS Cloud API gateway (/api/v1). Start the API service or verify network connectivity.';
      }
      return err.message;
    }
    return 'An unexpected error occurred.';
  }

  private readInitialTheme(): ThemeMode {
    if (typeof localStorage === 'undefined') return 'system';
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
  }

  private readInitialDensity(): DensityMode {
    if (typeof localStorage === 'undefined') return 'comfortable';
    const raw = localStorage.getItem(DENSITY_STORAGE_KEY);
    return raw === 'compact' || raw === 'comfortable' ? raw : 'comfortable';
  }

  private applyThemeToDocument(mode: ThemeMode): void {
    if (typeof document === 'undefined') return;
    const prefersDark =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    const resolved = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
    document.documentElement.setAttribute('data-theme', resolved);
  }
}
