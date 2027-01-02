import { Component, ElementRef, HostListener, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DainasBrandMarkComponent, DainasIconComponent, type IconName, StatusBadgeComponent } from '@dainas/ui';
import type { OtherAccount } from '@dainas/shared-types';
import { filter, map, tap } from 'rxjs';
import { CloudStateService } from './core/cloud-state.service';
import { formatBytes } from './core/format';
import { SOURCE_URL } from './core/source';
import { TransfersService } from './core/transfers.service';
import { MailSendingComponent } from './features/mail/mail-sending.component';
import { NotesService } from './features/notes/notes.service';
import { DialogComponent } from './features/files/dialog.component';
import { TransfersComponent } from './features/files/transfers.component';
import { CallBarComponent } from './features/talk/call-bar.component';
import { TalkService } from './features/talk/talk.service';
import { NotificationsComponent } from './features/notifications/notifications.component';
import { ConfirmComponent } from './features/start/confirm.component';
import { SessionEndedComponent } from './features/start/session-ended.component';

interface NavItem {
  icon: IconName;
  label: string;
  link: string;
  /** How many new things wait there */
  news?: number;
}

const SETTINGS_NAV: NavItem[] = [
  { icon: 'user', label: 'Account', link: '/settings/account' },
  { icon: 'sun', label: 'Appearance', link: '/settings/appearance' },
  { icon: 'shield', label: 'Security and devices', link: '/settings/devices' },
  { icon: 'link', label: 'Other apps', link: '/settings/apps' },
  { icon: 'mail', label: 'Mailboxes', link: '/settings/mail' },
  { icon: 'users', label: 'Workspaces', link: '/settings/workspaces' },
  { icon: 'bell', label: 'Notifications', link: '/settings/notifications' },
  { icon: 'activity', label: 'Connection check', link: '/diagnostics' },
  { icon: 'info', label: 'Release status', link: '/settings/release' }
];
const ADMIN_NAV: NavItem[] = [
  { icon: 'users', label: 'People', link: '/admin/people' },
  { icon: 'folder', label: 'Workspaces', link: '/admin/workspaces' },
  { icon: 'share', label: 'Sharing', link: '/admin/sharing' },
  { icon: 'mail', label: 'Outgoing mail', link: '/admin/mail' },
  { icon: 'archive', label: 'Backup', link: '/admin/backup' },
  { icon: 'server', label: 'Server', link: '/admin/server' },
  { icon: 'log', label: 'Audit log', link: '/admin/audit' }
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    FormsModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    DainasBrandMarkComponent,
    DainasIconComponent,
    DialogComponent,
    NotificationsComponent,
    ConfirmComponent,
    SessionEndedComponent,
    StatusBadgeComponent,
    TransfersComponent,
    MailSendingComponent,
    CallBarComponent
  ],
  template: `
    <a class="skip-link" [attr.inert]="covered()" href="#main-content">Skip to main content</a>

    <div class="app-shell">
      <header class="topbar" [attr.inert]="covered()">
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
            routerLink="/home"
            class="brand-link"
            aria-label="6DAiNAS Cloud, home"
            (click)="closeMobileNav()"
          >
            <dainas-brand-mark [compact]="true" />
            <span class="brand-text"><strong>6DAiNAS Cloud</strong></span>
          </a>
        </div>

        @if (state.isAuthenticated()) {
          <form class="search" role="search" (ngSubmit)="find()">
            <dainas-icon name="search" [size]="18" />
            <input type="search" name="q" aria-label="Search files" placeholder="Search files" maxlength="200" autocomplete="off" [(ngModel)]="words" />
          </form>
        }

        <div class="topbar-right">
          @if (state.isOffline()) {
            <dainas-status-badge tone="danger" [dot]="true">Offline</dainas-status-badge>
          } @else if (state.sessionEnded()) {
            <dainas-status-badge tone="warning">Signed out</dainas-status-badge>
          } @else if (state.isAuthenticated()) {
            <dainas-status-badge tone="success" class="fine">Connected</dainas-status-badge>
          }

          @if (state.user(); as user) {
            <app-notifications />
            <div class="account">
              <button
                type="button"
                class="avatar-button"
                aria-controls="account-menu"
                [attr.aria-expanded]="accountMenuOpen()"
                [attr.aria-label]="'Account menu, ' + user.displayName"
                (click)="toggleAccountMenu()"
              >
                <span class="avatar" aria-hidden="true">{{ initials(user.displayName) }}</span>
              </button>
              @if (accountMenuOpen()) {
                <div id="account-menu" class="account-menu">
                  <div class="who">
                    <strong>{{ user.displayName }}</strong>
                    <small>{{ user.username }}</small>
                  </div>
                  <hr />
                  @if (menuError()) {
                    <p class="menu-error" role="alert">{{ menuError() }}</p>
                  }
                  @for (s of state.spaces(); track s.id) {
                    <a [routerLink]="state.linkTo(s.kind === 'personal' ? null : s.id)" [attr.aria-current]="s.id === state.space()?.id ? 'true' : null" (click)="accountMenuOpen.set(false)">
                      <dainas-icon [name]="s.id === state.space()?.id ? 'check' : s.kind === 'personal' ? 'user' : 'users'" />
                      <span class="space-name">{{ s.kind === 'personal' ? 'My files' : s.name }}</span>
                    </a>
                  }
                  <hr />
                  @for (a of others(); track a.username) {
                      <button type="button" (click)="switchTo(a.id)">
                        <dainas-icon name="user" /> <span class="space-name">{{ a.displayName }}<small class="other">{{ a.username }}</small></span>
                      </button>
                  }
                  <a routerLink="/add-account" (click)="accountMenuOpen.set(false)"><dainas-icon name="plus" /> Add account</a>
                  <hr />
                  <a routerLink="/settings/account" (click)="accountMenuOpen.set(false)">
                    <dainas-icon name="settings" /> Settings
                  </a>
                  @if (state.isAdmin()) {
                    <a routerLink="/admin/people" (click)="accountMenuOpen.set(false)">
                      <dainas-icon name="server" /> Administration
                    </a>
                  }
                  <button type="button" (click)="signOut()"><dainas-icon name="logout" /> {{ leavesNotes() ? 'Sign out anyway' : 'Sign out of this browser' }}</button>
                </div>
              }
            </div>
          }
        </div>
      </header>

      <div class="shell-body">
        @if (mobileNavOpen()) {
          <div class="drawer-backdrop" (click)="closeMobileNav()" aria-hidden="true"></div>
        }

        @if (state.user(); as user) {
          <aside
            id="primary-sidebar"
            [attr.inert]="covered()"
            class="sidebar"
            [class.open]="mobileNavOpen()"
            aria-label="Primary navigation"
          >
            <nav [attr.aria-label]="section().label">
              @if (section().label !== 'Workspace') {
                <a [routerLink]="state.linkTo(state.workspaceId())" (click)="closeMobileNav()">
                  <dainas-icon name="arrowl" /> Back to files
                </a>
                <div class="nav-label">{{ section().label }}</div>
              }
              @for (group of section().groups; track $index) {
                @if (group.label) { <div class="nav-label space-name">{{ group.label }}</div> }
                @for (item of group.items; track item.link) {
                  <a
                    [routerLink]="item.link"
                    routerLinkActive="active"
                    ariaCurrentWhenActive="page"
                    (click)="closeMobileNav()"
                  >
                    <dainas-icon [name]="item.icon" /> {{ item.label }}
                    @if (item.news) { <span class="news">{{ item.news > 99 ? '99+' : item.news }}<span class="hidden"> new</span></span> }
                  </a>
                }
              }
            </nav>

            <div class="quota">
              @let s = state.space() ?? user;
              @if (s.quotaBytes !== null) {
                <span>{{ bytes(s.usedBytes) }} of {{ bytes(s.quotaBytes) }} used</span>
                <progress [value]="s.usedBytes" [max]="s.quotaBytes || 1" aria-label="Storage used"></progress>
              } @else {
                <span>{{ bytes(s.usedBytes) }} used</span>
              }
            </div>
          </aside>
        }

        <main id="main-content" class="main-content" tabindex="-1">
          @if (state.isOffline()) {
            <div class="alert-banner" data-tone="warning" role="status">
              <span>You appear to be offline. Changes need a connection to the server.</span>
            </div>
          }
          @if (state.pageMissing()) {
            <div class="alert-banner" data-tone="error" role="alert">
              <span>This page could not be loaded. The server was updated, or it cannot be reached.</span>
              <button type="button" class="btn btn-secondary btn-sm" (click)="reload()">Load again</button>
            </div>
          }
          @if (state.choiceLost()) {
            <div class="alert-banner" data-tone="warning" role="alert">
              <span>Your choice is shown here, but it could not be saved to your account.</span>
              <button type="button" class="btn btn-secondary btn-sm" (click)="state.savePreferences()">Save again</button>
            </div>
          }
          @if (state.isAuthenticated()) { <app-call-bar /> }
          <router-outlet />
        </main>
      </div>

      <footer class="app-footer" [attr.inert]="covered()" aria-label="Application footer">
        <span>6DAiNAS Cloud</span>
        <span>Your Data. Your AI. Your Cloud.</span>
        <a [href]="source" target="_blank" rel="noopener noreferrer">Source code (AGPL-3.0)</a>
      </footer>
      <app-transfers />
      <app-mail-sending />
      @if (state.confirming()) {
      <app-confirm />
    }
    <app-session-ended />
      @if (state.accountChanged()) {
        <app-dialog heading="Another account is open" (closed)="reload()">
          <p>Somebody else has signed in in this browser. Reload to see their files; nothing more was changed here.</p>
          <div class="dialog-actions">
            <button type="button" class="btn btn-primary" (click)="reload()">Reload</button>
          </div>
        </app-dialog>
      }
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
        flex: 1 1 0;
      }
      .search {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        flex: 0 1 360px;
        min-width: 0;
        height: 40px;
        padding: 0 0.75rem;
        border: 1px solid var(--dainas-border-control);
        border-radius: var(--dainas-radius-sm);
        background: var(--dainas-bg-canvas);
        color: var(--dainas-text-secondary);
      }
      .search:focus-within {
        outline: 2px solid var(--dainas-accent-neon);
        border-color: var(--dainas-accent);
      }
      .search input {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: 0;
        background: none;
        color: var(--dainas-text-primary);
        font: inherit;
        font-size: 0.9rem;
      }
      .topbar-right {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        flex: 1 0 0; /* As wide as the left side, so that the search is in the middle */
        justify-content: flex-end;
        white-space: nowrap;
      }
      .other {
        display: block;
        color: var(--dainas-text-muted);
        font-size: 0.78rem;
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
      .space-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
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
      .who {
        display: flex;
        flex-direction: column;
        padding: 0.4rem 0.6rem;
        overflow-wrap: anywhere;
      }
      .who small {
        color: var(--dainas-text-secondary);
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
      .menu-error {
        margin: 0.4rem 0.6rem;
        color: var(--dainas-danger);
        font-size: 0.8rem;
      }
      .news {
        margin-left: auto;
        min-width: 20px;
        padding: 0 6px;
        border-radius: 999px;
        background: var(--dainas-accent);
        color: var(--dainas-text-on-accent);
        font-size: 0.72rem;
        font-weight: 700;
        line-height: 20px;
        text-align: center;
      }
      .hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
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
      .app-footer a {
        display: inline-flex;
        align-items: center;
        min-height: 24px;
        color: inherit;
      }
      .drawer-backdrop {
        display: none;
      }
      @media (max-width: 480px) {
        /* Also in Settings, Appearance; the product name needs the room here. */
        .topbar-right .btn,
        .topbar-right .fine {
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
        /* Here the search needs the room */
        .brand-text {
          display: none;
        }
        .topbar-left,
        .topbar-right {
          flex: 0 0 auto;
        }
        .search {
          flex: 1 1 auto;
          height: 36px;
          padding: 0 0.5rem;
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
  private readonly talk = inject(TalkService);
  private readonly transfers = inject(TransfersService);
  private readonly notes = inject(NotesService);
  readonly leavesNotes = signal(false);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly source = SOURCE_URL;
  words = '';
  /** The next person at this browser must not see what the last one was looking for. */
  private readonly forget = effect(() => {
    if (this.state.user()) return;
    this.words = '';
    this.others.set([]);
  });
  readonly mobileNavOpen = signal(false);
  readonly others = signal<OtherAccount[]>([]);
  readonly accountMenuOpen = signal(false);
  readonly menuError = signal<string | null>(null);
  readonly bytes = formatBytes;

  /** The page of a call lies over everything else. Then nobody gets into what is behind it with the keyboard. */
  readonly covered = computed(() => (/^\/talk\/[^/]+\/call$/.test(this.url()) ? '' : null));
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      tap(() => this.state.pageMissing.set(false)),
      map((e) => e.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  );
  readonly section = computed((): { label: string; groups: Array<{ label?: string; items: NavItem[] }> } => {
    if (/^\/(settings|diagnostics)/.test(this.url())) return { label: 'Settings', groups: [{ items: SETTINGS_NAV }] };
    if (this.url().startsWith('/admin')) return { label: 'Administration', groups: [{ items: ADMIN_NAV }] };
    const id = this.state.workspaceId();
    const drive: NavItem[] = [
      { icon: 'files', label: 'Files', link: this.state.linkTo(id) },
      { icon: 'share', label: 'Shared', link: '/shared' },
      { icon: 'star', label: 'Favourites', link: '/favourites' },
      { icon: 'image', label: 'Photos', link: '/photos' },
      { icon: 'music', label: 'Media', link: '/media' },
      { icon: 'trash', label: 'Trash', link: this.state.linkTo(id, 'trash') }
    ];
    const work: NavItem[] = [
      { icon: 'chat', label: 'Talk', link: '/talk', news: this.talk.unread() },
      { icon: 'mail', label: 'Mail', link: '/mail' },
      { icon: 'calendar', label: 'Calendar', link: '/calendar' },
      { icon: 'contact', label: 'Contacts', link: '/contacts' },
      { icon: 'note', label: 'Notes', link: '/notes' },
      { icon: 'tasks', label: 'Tasks', link: '/tasks' },
      { icon: 'board', label: 'Boards', link: '/boards' }
    ];
    return {
      label: 'Workspace',
      groups: [{ items: [{ icon: 'home', label: 'Home', link: '/home' }] }, { label: (id && this.state.space()?.name) || 'Drive', items: drive }, { label: 'Work', items: work }]
    };
  });

  find(): void {
    const q = this.words.trim();
    if (q) void this.router.navigate(['/search'], { queryParams: { q } });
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

  reload(): void {
    location.reload();
  }

  toggleAccountMenu(): void {
    this.accountMenuOpen.update((open) => !open);
    this.menuError.set(null);
    this.leavesNotes.set(false);
    if (this.accountMenuOpen()) void this.state.client.listOtherAccounts().then((a) => this.others.set(a), () => undefined);
  }

  async switchTo(id: string): Promise<void> {
    if (this.transfers.busy()) return this.menuError.set('Wait until your uploads are finished, or cancel them.');
    try {
      await this.state.client.activateAccount(id);
      location.assign('/home'); // Nothing of this account may stay on the page
    } catch (err) {
      this.menuError.set(this.state.errorText(err));
      this.others.set(await this.state.client.listOtherAccounts().catch(() => []));
    }
  }

  async signOut(): Promise<void> {
    if (this.transfers.busy()) return this.menuError.set('Wait until your uploads are finished, or cancel them.');
    const warned = this.leavesNotes();
    this.menuError.set(null);
    if (!(await this.notes.settle()) && !warned) {
      this.leavesNotes.set(true);
      return this.menuError.set('A note is not stored on the server yet. If you sign out now, its text stays in this browser, where others who use it could read it. It is sent when you sign in here and open Notes.');
    }
    this.leavesNotes.set(false);
    try {
      await this.state.logout();
      this.accountMenuOpen.set(false);
      await this.router.navigateByUrl('/sign-in');
    } catch (err) {
      this.menuError.set(this.state.errorText(err));
    }
  }

  initials(name: string): string {
    const words = name.trim().split(/\s+/);
    return ((words[0]?.[0] ?? '?') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '')).toUpperCase();
  }
}
