import { Component, HostListener, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { DainasBrandMarkComponent, StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from './core/cloud-state.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    DainasBrandMarkComponent,
    StatusBadgeComponent
  ],
  template: `
    <a class="skip-link" href="#main-content">Skip to main content</a>

    <div class="app-shell">
      <header class="topbar">
        <div class="topbar-left">
          <button
            type="button"
            class="menu-toggle"
            [attr.aria-expanded]="mobileNavOpen()"
            aria-controls="primary-sidebar"
            aria-label="Toggle navigation menu"
            (click)="toggleMobileNav()"
          >
            <span aria-hidden="true">{{ mobileNavOpen() ? '✕' : '☰' }}</span>
          </button>

          <a routerLink="/welcome" class="brand-link" (click)="closeMobileNav()">
            <dainas-brand-mark [compact]="true" />
            <span class="brand-text">
              <strong>6DAiNAS Cloud</strong>
              <small>v0.1.0 · M01</small>
            </span>
          </a>
        </div>

        <div class="topbar-right">
          @if (state.isOffline()) {
            <dainas-status-badge tone="danger" [dot]="true">Offline</dainas-status-badge>
          } @else if (state.session(); as sess) {
            <dainas-status-badge tone="success" [dot]="true">
              {{ sess.displayName }}
            </dainas-status-badge>
          } @else if (state.discoveredServer(); as srv) {
            <dainas-status-badge tone="accent" [dot]="true">
              {{ srv.status.productName }} {{ srv.status.versionString }}
            </dainas-status-badge>
          } @else {
            <dainas-status-badge tone="neutral">Not connected</dainas-status-badge>
          }

          <button
            type="button"
            class="btn btn-secondary btn-sm"
            (click)="cycleTheme()"
            [attr.aria-label]="'Switch theme (current: ' + state.theme() + ')'"
          >
            Theme: {{ state.theme() }}
          </button>
        </div>
      </header>

      <div class="shell-body">
        @if (mobileNavOpen()) {
          <div class="drawer-backdrop" (click)="closeMobileNav()" aria-hidden="true"></div>
        }

        <aside
          id="primary-sidebar"
          class="sidebar"
          [class.open]="mobileNavOpen()"
          aria-label="Primary navigation"
        >
          <nav aria-label="Workspace sections">
            <div class="nav-group">
              <div class="nav-label">Workspace</div>
              <a routerLink="/welcome" routerLinkActive="active" (click)="closeMobileNav()">
                Welcome
              </a>
              <a routerLink="/connect" routerLinkActive="active" (click)="closeMobileNav()">
                Connect Server
              </a>
              <a routerLink="/server-status" routerLinkActive="active" (click)="closeMobileNav()">
                Server Status
              </a>
              <a routerLink="/auth" routerLinkActive="active" (click)="closeMobileNav()">
                Sign In
              </a>
              <a routerLink="/dashboard" routerLinkActive="active" (click)="closeMobileNav()">
                Dashboard
              </a>
              <a routerLink="/files" routerLinkActive="active" (click)="closeMobileNav()">
                Files (Read-Only)
              </a>
            </div>

            <div class="nav-group">
              <div class="nav-label">Settings & Health</div>
              <a
                routerLink="/settings/account"
                routerLinkActive="active"
                (click)="closeMobileNav()"
              >
                Account Settings
              </a>
              <a
                routerLink="/settings/appearance"
                routerLinkActive="active"
                (click)="closeMobileNav()"
              >
                Theme & Appearance
              </a>
              <a routerLink="/diagnostics" routerLinkActive="active" (click)="closeMobileNav()">
                Diagnostics
              </a>
              <a routerLink="/roadmap" routerLinkActive="active" (click)="closeMobileNav()">
                Ecosystem Roadmap
              </a>
            </div>
          </nav>

          <div class="sidebar-footer">
            <p class="tagline">Milestone 01 · Web Foundation</p>
          </div>
        </aside>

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
        <span>6DAiNAS Cloud · v0.1.0</span>
        <span>Your Data. Your AI. Your Cloud.</span>
      </footer>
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
        z-index: 30;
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
      .brand-text small {
        font-size: 0.7rem;
        color: var(--dainas-text-muted);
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
      .nav-group {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
        margin-bottom: 1.25rem;
      }
      .nav-label {
        padding: 0 0.65rem 0.35rem;
        font-size: 0.72rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--dainas-text-muted);
      }
      nav a {
        display: flex;
        align-items: center;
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
      .sidebar-footer {
        padding: 0.75rem 0.65rem 0;
        border-top: 1px solid var(--dainas-border-subtle);
      }
      .tagline {
        margin: 0;
        font-size: 0.75rem;
        color: var(--dainas-text-muted);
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
          transition: transform 180ms ease;
          box-shadow: var(--dainas-shadow-md);
        }
        .sidebar.open {
          transform: translateX(0);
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
        .brand-text small {
          display: none;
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
  readonly mobileNavOpen = signal(false);

  toggleMobileNav(): void {
    this.mobileNavOpen.update((v) => !v);
  }

  closeMobileNav(): void {
    this.mobileNavOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.mobileNavOpen()) {
      this.closeMobileNav();
    }
  }

  cycleTheme(): void {
    const order = ['light', 'dark', 'system'] as const;
    const idx = order.indexOf(this.state.theme());
    const next = order[(idx + 1) % order.length] ?? 'light';
    void this.state.setTheme(next);
  }
}
