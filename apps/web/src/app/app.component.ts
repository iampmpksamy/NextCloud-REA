import { Component, ElementRef, HostListener, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DainasBrandMarkComponent, DainasIconComponent, type IconName, StatusBadgeComponent } from '@dainas/ui';
import { filter, map } from 'rxjs';
import type { AccountSummary } from '@dainas/shared-types';
import { CloudStateService } from './core/cloud-state.service';
import { SessionEndedComponent } from './features/auth/session-ended.component';

interface NavItem {
  icon: IconName;
  label: string;
  link: string;
}

const MAIN_NAV: NavItem[] = [
  { icon: 'home', label: 'Home', link: '/dashboard' },
  { icon: 'files', label: 'Files', link: '/files' }
];
const SETTINGS_NAV: NavItem[] = [
  { icon: 'user', label: 'Account', link: '/settings/account' },
  { icon: 'sun', label: 'Appearance', link: '/settings/appearance' },
  { icon: 'shield', label: 'Security and devices', link: '/settings/devices' },
  { icon: 'activity', label: 'Diagnostics', link: '/settings/diagnostics' },
  { icon: 'info', label: 'Release status', link: '/settings/release' }
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    DainasBrandMarkComponent,
    DainasIconComponent,
    SessionEndedComponent,
    StatusBadgeComponent
  ],
  template: `
    <a class="skip-link" href="#main-content">Skip to main content</a>

    <div class="app-shell">
      <header class="topbar">
        <div class="topbar-left">
          @if (state.isAuthenticated()) {
            <button
              type="button"
              class="menu-toggle"
              [attr.aria-expanded]="mobileNavOpen()"
              aria-controls="primary-sidebar"
              aria-label="Toggle navigation menu"
              (click)="toggleMobileNav()"
            >
              <dainas-icon [name]="mobileNavOpen() ? 'close' : 'menu'" [size]="18" />
            </button>
          }

          <a
            [routerLink]="state.isAuthenticated() ? '/dashboard' : '/welcome'"
            class="brand-link"
            (click)="closeMobileNav()"
          >
            <dainas-brand-mark [compact]="true" />
            <span class="brand-text"><strong>6DAiNAS Cloud</strong></span>
          </a>
        </div>

        <div class="topbar-right">
          @if (state.isOffline()) {
            <dainas-status-badge tone="danger" [dot]="true">Offline</dainas-status-badge>
          } @else if (state.sessionEnded()) {
            <dainas-status-badge tone="warning">Signed out</dainas-status-badge>
          } @else if (state.isAuthenticated()) {
            <dainas-status-badge tone="success">Connected</dainas-status-badge>
          }

          @if (state.session(); as sess) {
            <div class="account">
              <button
                type="button"
                class="avatar-button"
                aria-controls="account-menu"
                [attr.aria-expanded]="accountMenuOpen()"
                [attr.aria-label]="'Account menu, ' + sess.displayName"
                (click)="accountMenuOpen.set(!accountMenuOpen())"
              >
                <span class="avatar" aria-hidden="true">{{ initials(sess.displayName) }}</span>
              </button>
              @if (accountMenuOpen()) {
                <div id="account-menu" class="account-menu">
                  <ul aria-label="Accounts on this browser">
                    @for (acc of state.accounts(); track acc.id) {
                      <li>
                        <button
                          type="button"
                          class="account-row"
                          [class.current]="acc.current"
                          [attr.aria-current]="acc.current ? 'true' : null"
                          (click)="chooseAccount(acc)"
                        >
                          <span class="avatar" aria-hidden="true">{{ initials(acc.displayName) }}</span>
                          <span class="account-text">
                            <strong>{{ acc.displayName }}</strong>
                            @if (acc.state === 'ready') {
                              <small>{{ acc.loginName }}, {{ host(acc.serverUrl) }}</small>
                            } @else {
                              <small class="again">Sign in again to use it</small>
                            }
                          </span>
                          @if (acc.current) {
                            <dainas-icon name="check" [size]="18" />
                          }
                        </button>
                      </li>
                    }
                  </ul>
                  @if (menuError()) {
                    <p class="menu-error" role="alert">{{ menuError() }}</p>
                  }
                  <hr />
                  <a routerLink="/connect" (click)="accountMenuOpen.set(false)">
                    <dainas-icon name="plus" /> Add account
                  </a>
                  <a routerLink="/settings/account" (click)="accountMenuOpen.set(false)">
                    <dainas-icon name="settings" /> Settings
                  </a>
                  <button type="button" (click)="signOut()"><dainas-icon name="logout" /> Sign out</button>
                </div>
              }
            </div>
          } @else {
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              (click)="cycleTheme()"
              [attr.aria-label]="'Switch theme (current: ' + state.theme() + ')'"
            >
              Theme: {{ state.theme() }}
            </button>
          }
        </div>
      </header>

      <div class="shell-body">
        @if (mobileNavOpen()) {
          <div class="drawer-backdrop" (click)="closeMobileNav()" aria-hidden="true"></div>
        }

        @if (state.session(); as sess) {
          <aside
            id="primary-sidebar"
            class="sidebar"
            [class.open]="mobileNavOpen()"
            aria-label="Primary navigation"
          >
            <nav [attr.aria-label]="inSettings() ? 'Settings' : 'Workspace'">
              @if (inSettings()) {
                <a routerLink="/files" (click)="closeMobileNav()">
                  <dainas-icon name="arrowl" /> Back to files
                </a>
                <div class="nav-label">Settings</div>
              }
              @for (item of inSettings() ? settingsNav : mainNav; track item.link) {
                <a
                  [routerLink]="item.link"
                  routerLinkActive="active"
                  ariaCurrentWhenActive="page"
                  (click)="closeMobileNav()"
                >
                  <dainas-icon [name]="item.icon" /> {{ item.label }}
                </a>
              }
            </nav>

            @if (sess.quotaUsedBytes !== null && sess.quotaUsedBytes !== undefined && sess.quotaTotalBytes) {
              <div class="quota">
                <span>{{ gigabytes(sess.quotaUsedBytes) }} of {{ gigabytes(sess.quotaTotalBytes) }} GB used</span>
                <progress [value]="sess.quotaUsedBytes" [max]="sess.quotaTotalBytes" aria-label="Storage used"></progress>
              </div>
            }
          </aside>
        }

        <main id="main-content" class="main-content" tabindex="-1">
          @if (state.isOffline()) {
            <div class="alert-banner" data-tone="warning" role="status">
              <span>You appear to be offline. Live Nextcloud discovery and WebDAV browsing require network access.</span>
            </div>
          }
          <router-outlet />
        </main>
      </div>

      <footer class="app-footer" aria-label="Application footer">
        <span>6DAiNAS Cloud</span>
        <span>Your Data. Your AI. Your Cloud.</span>
      </footer>
      <app-session-ended />
    </div>
  `,
  styles: [
    `
      .skip-link {
        position: absolute;
        left: -9999px;
        top: 0;
        background: var(--dainas-accent);
        color: var(--dainas-text-on-accent);
        padding: 0.6rem 1rem;
        z-index: 100;
        border-radius: 0 0 8px 0;
      }
      .skip-link:focus {
        left: 0;
      }
      .app-shell {
        min-height: 100vh;
        display: flex;
        flex-direction: column;
      }
      .topbar {
        height: 58px;
        padding: 0 1rem;
        background: var(--dainas-bg-surface);
        border-bottom: 1px solid var(--dainas-border-subtle);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        position: sticky;
        top: 0;
        z-index: 45;
      }
      .topbar-left {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        min-width: 0;
        flex: 1 1 auto;
      }
      .topbar-right {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        flex-shrink: 0;
        white-space: nowrap;
      }
      .menu-toggle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 36px;
        height: 36px;
        flex-shrink: 0;
        border-radius: var(--dainas-radius-sm);
        border: 1px solid var(--dainas-border-subtle);
        background: var(--dainas-bg-subtle);
        color: var(--dainas-text-primary);
        cursor: pointer;
        font-size: 1rem;
      }
      .brand-link {
        display: inline-flex;
        align-items: center;
        gap: 0.55rem;
        text-decoration: none;
        color: var(--dainas-text-primary);
        min-width: 0;
        max-width: 100%;
      }
      .brand-text {
        display: flex;
        flex-direction: column;
        line-height: 1.15;
        min-width: 0;
        overflow: hidden;
      }
      .brand-text strong {
        font-size: 0.95rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .shell-body {
        flex: 1;
        display: flex;
        min-width: 0;
        position: relative;
      }
      .sidebar {
        width: 244px;
        flex-shrink: 0;
        background: var(--dainas-bg-surface);
        border-right: 1px solid var(--dainas-border-subtle);
        padding: 1rem 0.75rem;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 1rem;
      }
      .nav-label {
        padding: 0.75rem 0.7rem 0.35rem;
        font-size: 0.72rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--dainas-text-muted);
      }
      nav a {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        padding: 0.5rem 0.7rem;
        border-radius: var(--dainas-radius-sm);
        color: var(--dainas-text-secondary);
        text-decoration: none;
        font-size: 0.875rem;
        font-weight: 500;
      }
      nav a:hover {
        background: var(--dainas-bg-subtle);
        color: var(--dainas-text-primary);
      }
      nav a.active {
        background: var(--dainas-accent-tint);
        color: var(--dainas-accent);
        font-weight: 600;
      }
      .quota {
        padding: 0 0.7rem;
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        font-size: 0.78rem;
        color: var(--dainas-text-secondary);
      }
      progress {
        width: 100%;
        height: 6px;
        accent-color: var(--dainas-accent);
      }
      .account {
        position: relative;
      }
      .avatar-button {
        display: inline-flex;
        padding: 2px;
        border: 0;
        border-radius: 999px;
        background: none;
        cursor: pointer;
      }
      .avatar {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        flex-shrink: 0;
        border-radius: 999px;
        background: var(--dainas-accent-tint);
        color: var(--dainas-accent);
        font-size: 0.78rem;
        font-weight: 600;
      }
      .account-menu {
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        width: min(320px, calc(100vw - 1rem));
        max-height: calc(100vh - 80px);
        overflow-y: auto;
        padding: 0.5rem;
        border: 1px solid var(--dainas-border-strong);
        border-radius: var(--dainas-radius-lg);
        background: var(--dainas-bg-surface);
        box-shadow: var(--dainas-shadow-md);
        white-space: normal;
      }
      .account-menu ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .account-menu hr {
        border: 0;
        border-top: 1px solid var(--dainas-border-subtle);
        margin: 0.4rem 0;
      }
      .account-menu a,
      .account-menu button {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        width: 100%;
        min-height: 40px;
        padding: 0.45rem 0.6rem;
        border: 0;
        border-radius: var(--dainas-radius-sm);
        background: none;
        color: var(--dainas-text-primary);
        font: inherit;
        font-size: 0.875rem;
        text-align: left;
        text-decoration: none;
        cursor: pointer;
      }
      .account-menu a:hover,
      .account-menu button:hover {
        background: var(--dainas-bg-hover);
      }
      .account-menu .current {
        background: var(--dainas-accent-tint);
      }
      .account-text {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .account-text small {
        color: var(--dainas-text-secondary);
      }
      .account-text .again {
        color: var(--dainas-warning);
      }
      .menu-error {
        margin: 0.4rem 0.6rem;
        color: var(--dainas-danger);
        font-size: 0.8rem;
      }
      .main-content {
        flex: 1;
        min-width: 0;
        padding: 1.25rem;
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .app-footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.65rem 1.25rem;
        border-top: 1px solid var(--dainas-border-subtle);
        background: var(--dainas-bg-surface);
        color: var(--dainas-text-muted);
        font-size: 0.75rem;
      }
      .drawer-backdrop {
        display: none;
      }
      @media (max-width: 480px) {
        /* Also in Settings, Appearance; the product name needs the room here. */
        .topbar-right .btn {
          display: none;
        }
      }
      @media (min-width: 1024px) {
        .menu-toggle {
          display: none;
        }
      }
      @media (max-width: 1023px) {
        .sidebar {
          position: fixed;
          top: 58px;
          bottom: 0;
          left: 0;
          z-index: 40;
          transform: translateX(-100%);
          visibility: hidden; /* Not reachable with the keyboard while closed */
          transition: transform 180ms ease, visibility 180ms;
          box-shadow: var(--dainas-shadow-md);
        }
        .sidebar.open {
          transform: translateX(0);
          visibility: visible;
        }
        .drawer-backdrop {
          display: block;
          position: fixed;
          inset: 58px 0 0 0;
          background: rgba(9, 14, 23, 0.5);
          z-index: 35;
        }
      }
      @media (max-width: 639px) {
        .topbar {
          padding: 0 0.5rem;
          gap: 0.35rem;
        }
        .topbar-left,
        .topbar-right {
          gap: 0.35rem;
        }
        .menu-toggle {
          width: 30px;
          height: 30px;
          font-size: 0.88rem;
        }
        .brand-link {
          gap: 0.3rem;
        }
        .brand-text strong {
          font-size: 0.78rem;
        }
        .topbar-right .btn-sm {
          padding: 0.34rem 0.52rem;
          font-size: 0.72rem;
          white-space: nowrap;
        }
        .main-content {
          padding: 0.875rem;
        }
        .app-footer {
          padding: 0.6rem 0.875rem;
        }
      }
    `
  ]
})
export class AppComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly mainNav = MAIN_NAV;
  readonly settingsNav = SETTINGS_NAV;
  readonly mobileNavOpen = signal(false);
  readonly accountMenuOpen = signal(false);
  readonly menuError = signal<string | null>(null);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  );
  readonly inSettings = computed(() => this.url().startsWith('/settings'));

  constructor() {
    // Somebody who is still signed in does not need the welcome page.
    let checked = false;
    effect(() => {
      if (checked || !this.state.isAuthenticated()) return;
      checked = true;
      if (this.url() === '/welcome') void this.router.navigateByUrl('/dashboard', { replaceUrl: true });
    });
  }

  toggleMobileNav(): void {
    this.mobileNavOpen.update((v) => !v);
  }

  closeMobileNav(): void {
    this.mobileNavOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.closeMobileNav();
    if (this.accountMenuOpen()) {
      this.accountMenuOpen.set(false);
      this.element.nativeElement.querySelector<HTMLElement>('.avatar-button')?.focus();
    }
  }

  @HostListener('document:click', ['$event.target'])
  onDocumentClick(target: EventTarget | null): void {
    if (this.accountMenuOpen() && target instanceof Element && target.isConnected && !target.closest('.account')) {
      this.accountMenuOpen.set(false);
    }
  }

  async chooseAccount(acc: AccountSummary): Promise<void> {
    this.menuError.set(null);
    if (acc.current) {
      this.accountMenuOpen.set(false);
      return;
    }
    if (acc.state === 'sign_in_again') {
      this.accountMenuOpen.set(false);
      this.state.configuredServerUrl.set(acc.serverUrl);
      await this.router.navigateByUrl('/auth');
      return;
    }
    try {
      await this.state.switchAccount(acc.id);
      this.accountMenuOpen.set(false);
      // Leave first, so an open page cannot keep data of the previous account
      await this.router.navigateByUrl('/welcome', { skipLocationChange: true });
      await this.router.navigateByUrl('/dashboard');
    } catch (err) {
      this.menuError.set(this.state.formatErrorMessage(err));
      await this.state.loadAccounts();
    }
  }

  async signOut(): Promise<void> {
    this.menuError.set(null);
    try {
      await this.state.logout();
      this.accountMenuOpen.set(false);
      await this.router.navigateByUrl('/auth');
    } catch (err) {
      this.menuError.set(this.state.formatErrorMessage(err));
    }
  }

  initials(name: string): string {
    const words = name.trim().split(/\s+/);
    return ((words[0]?.[0] ?? '?') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '')).toUpperCase();
  }

  host(url: string): string {
    return new URL(url).host;
  }

  gigabytes(bytes: number): string {
    return (bytes / 1024 ** 3).toFixed(1);
  }

  cycleTheme(): void {
    const order = ['light', 'dark', 'system'] as const;
    const idx = order.indexOf(this.state.theme());
    const next = order[(idx + 1) % order.length] ?? 'light';
    void this.state.setTheme(next);
  }
}
