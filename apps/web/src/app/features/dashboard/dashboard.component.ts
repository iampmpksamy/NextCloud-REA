import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { EmptyStateComponent, StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [RouterLink, StatusBadgeComponent, EmptyStateComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Home</h1>
          <p class="page-subtitle">Workspace overview and active connection status.</p>
        </div>
        @if (state.session()) {
          <a routerLink="/files" class="btn btn-primary">Browse Files</a>
        }
      </div>

      @if (state.session(); as sess) {
        <section class="card-grid" aria-label="Active workspace summary">
          <article class="surface-card">
            <div class="card-top">
              <h2>Connected Account</h2>
              <dainas-status-badge tone="success" [dot]="true">Active</dainas-status-badge>
            </div>
            <p class="metric-main">{{ sess.displayName }}</p>
            <p class="page-subtitle mono">{{ sess.loginName }} · {{ sess.authMethod }}</p>
          </article>

          <article class="surface-card">
            <div class="card-top">
              <h2>Server Backend</h2>
              <dainas-status-badge tone="accent">Nextcloud</dainas-status-badge>
            </div>
            <p class="metric-main">{{ sess.serverProductName }} {{ sess.serverVersion }}</p>
            <p class="page-subtitle mono url-break">{{ sess.serverUrl }}</p>
          </article>

          <article class="surface-card">
            <div class="card-top">
              <h2>Storage Quota</h2>
              <dainas-status-badge tone="neutral">Read-Only M01</dainas-status-badge>
            </div>
            <p class="metric-main">{{ quotaDisplay() }}</p>
            <p class="page-subtitle">Authoritative storage remains on Nextcloud (ADR-004).</p>
          </article>
        </section>
      } @else {
        <dainas-empty-state
          title="Connect your cloud account"
          description="Authenticate with a Nextcloud server to unlock your live dashboard and read-only WebDAV explorer."
        >
          <a routerLink="/connect" class="btn btn-primary">Connect Server</a>
          <a routerLink="/auth" class="btn btn-secondary">Sign In</a>
        </dainas-empty-state>
      }

      <section class="surface-card">
        <div class="card-top">
          <h2>6DAiNAS Ecosystem Modules (Roadmap Preview)</h2>
          <a routerLink="/settings/release" class="btn btn-secondary btn-sm">Release status</a>
        </div>
        <p class="page-subtitle">
          Only Milestone 01 features are active. Deferred capabilities are listed honestly below without fake controls.
        </p>
        <div class="roadmap-mini-grid">
          <div class="mini-mod active-mod">
            <strong>Cloud Drive (Read-Only)</strong>
            <dainas-status-badge tone="success">Active M01</dainas-status-badge>
          </div>
          <div class="mini-mod">
            <strong>Desktop Sync (Windows / Linux)</strong>
            <dainas-status-badge tone="neutral">Planned M04</dainas-status-badge>
          </div>
          <div class="mini-mod">
            <strong>Mobile & Tablets</strong>
            <dainas-status-badge tone="neutral">Planned M05</dainas-status-badge>
          </div>
          <div class="mini-mod">
            <strong>Office, Calendar & Mail</strong>
            <dainas-status-badge tone="neutral">Planned M06</dainas-status-badge>
          </div>
          <div class="mini-mod">
            <strong>Cloud Talk & Calls</strong>
            <dainas-status-badge tone="neutral">Planned M07</dainas-status-badge>
          </div>
          <div class="mini-mod">
            <strong>6DAiNAS AI Assistant</strong>
            <dainas-status-badge tone="neutral">Contract M08</dainas-status-badge>
          </div>
        </div>
      </section>
    </div>
  `,
  styles: [
    `
      .card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        margin-bottom: 0.5rem;
      }
      .card-top h2 {
        margin: 0;
        font-size: 0.95rem;
      }
      .metric-main {
        margin: 0.15rem 0;
        font-size: 1.2rem;
        font-weight: 700;
      }
      .url-break {
        word-break: break-all;
      }
      .roadmap-mini-grid {
        margin-top: 0.85rem;
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
        gap: 0.65rem;
      }
      .mini-mod {
        padding: 0.75rem;
        border-radius: var(--dainas-radius-sm);
        background: var(--dainas-bg-subtle);
        border: 1px solid var(--dainas-border-subtle);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        font-size: 0.85rem;
      }
      .active-mod {
        border-color: var(--dainas-accent);
      }
    `
  ]
})
export class DashboardComponent {
  readonly state = inject(CloudStateService);

  readonly quotaDisplay = computed(() => {
    const sess = this.state.session();
    if (!sess || sess.quotaUsedBytes == null) return 'Reported by server on browse';
    const mb = (sess.quotaUsedBytes / (1024 * 1024)).toFixed(1);
    if (sess.quotaTotalBytes && sess.quotaTotalBytes > 0) {
      const totalGb = (sess.quotaTotalBytes / (1024 * 1024 * 1024)).toFixed(2);
      return `${mb} MB used of ${totalGb} GB`;
    }
    return `${mb} MB used`;
  });
}
