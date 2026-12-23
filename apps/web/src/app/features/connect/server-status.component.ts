import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { EmptyStateComponent, StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-server-status',
  standalone: true,
  imports: [RouterLink, StatusBadgeComponent, EmptyStateComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Server Validation & Connection Status</h1>
          <p class="page-subtitle">
            Real-time compatibility and capability inspection from <code>/status.php</code> and OCS.
          </p>
        </div>
        <a routerLink="/connect" class="btn btn-secondary btn-sm">Change Server</a>
      </div>

      @if (state.discoveredServer(); as srv) {
        <section class="surface-card status-panel">
          <div class="status-head">
            <div>
              <h2>{{ srv.status.productName }} {{ srv.status.versionString }}</h2>
              <p class="mono url-line">{{ srv.normalizedUrl }}</p>
            </div>
            <div class="badge-row">
              <dainas-status-badge [tone]="srv.status.installed && !srv.status.maintenance ? 'success' : 'warning'" [dot]="true">
                {{ srv.status.maintenance ? 'Maintenance Mode' : srv.status.installed ? 'Ready' : 'Not Installed' }}
              </dainas-status-badge>
              <dainas-status-badge [tone]="srv.tlsVerified ? 'success' : 'warning'">
                {{ srv.tlsVerified ? 'TLS Verified' : 'LAN HTTP' }}
              </dainas-status-badge>
            </div>
          </div>

          <dl class="kv-list">
            <div class="kv-item">
              <dt>Latency</dt>
              <dd>{{ srv.latencyMs }} ms</dd>
            </div>
            <div class="kv-item">
              <dt>Version</dt>
              <dd class="mono">{{ srv.status.version }}</dd>
            </div>
            <div class="kv-item">
              <dt>WebDAV Root</dt>
              <dd class="mono">{{ srv.capabilities?.webdavRoot ?? 'remote.php/webdav' }}</dd>
            </div>
            <div class="kv-item">
              <dt>Network Class</dt>
              <dd>{{ srv.isPrivateLan ? 'Private LAN / Staging' : 'Public HTTPS' }}</dd>
            </div>
          </dl>

          @if (srv.capabilities?.enabledModules?.length) {
            <div class="caps-section">
              <h3>Discovered OCS Capabilities</h3>
              <div class="caps-chips">
                @for (mod of srv.capabilities!.enabledModules; track mod) {
                  <dainas-status-badge tone="neutral">{{ mod }}</dainas-status-badge>
                }
              </div>
            </div>
          }

          @if (!srv.tlsVerified) {
            <div class="alert-banner" data-tone="warning" role="status">
              <span>This connection is not encrypted. Anyone on this network could read your app password and files. Use HTTPS if you can.</span>
            </div>
          }

          <div class="status-actions">
            <a routerLink="/auth" class="btn btn-primary">Authenticate Account</a>
            <a routerLink="/settings/diagnostics" class="btn btn-secondary">Open Diagnostics</a>
          </div>
        </section>
      } @else {
        <dainas-empty-state
          title="No server validated yet"
          description="Connect to a self-hosted Nextcloud URL first to inspect TLS status, server version, and capabilities."
        >
          <a routerLink="/connect" class="btn btn-primary">Configure Server URL</a>
        </dainas-empty-state>
      }
    </div>
  `,
  styles: [
    `
      .status-panel {
        display: flex;
        flex-direction: column;
        gap: 1.1rem;
      }
      .status-head {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 0.75rem;
        align-items: flex-start;
      }
      .status-head h2 {
        margin: 0;
        font-size: 1.15rem;
      }
      .url-line {
        margin: 0.2rem 0 0;
        font-size: 0.82rem;
        color: var(--dainas-text-secondary);
        word-break: break-all;
      }
      .badge-row,
      .caps-chips,
      .status-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .caps-section h3 {
        margin: 0 0 0.5rem;
        font-size: 0.875rem;
        color: var(--dainas-text-secondary);
      }
    `
  ]
})
export class ServerStatusComponent {
  readonly state = inject(CloudStateService);
}
