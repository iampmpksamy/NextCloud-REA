import { Component, OnInit, inject, signal } from '@angular/core';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-diagnostics',
  standalone: true,
  imports: [StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Connection Diagnostics</h1>
          <p class="page-subtitle">
            API gateway health, security posture, and redacted connection probe log.
          </p>
        </div>
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          [disabled]="loading()"
          (click)="reload()"
        >
          {{ loading() ? 'Checking…' : 'Run Check' }}
        </button>
      </div>

      @if (errorMessage()) {
        <div class="alert-banner" data-tone="error" role="alert">
          <span>{{ errorMessage() }}</span>
        </div>
      }

      @if (state.diagnostics(); as diag) {
        <section class="surface-card">
          <dl class="kv-list">
            <div class="kv-item">
              <dt>API Version</dt>
              <dd class="mono">{{ diag.apiVersion }}</dd>
            </div>
            <div class="kv-item">
              <dt>Metadata Store</dt>
              <dd>{{ diag.databaseMode }} ({{ diag.databaseConnected ? 'connected' : 'disconnected' }})</dd>
            </div>
            <div class="kv-item">
              <dt>SSRF Guard</dt>
              <dd>{{ diag.ssrfProtectionEnabled ? 'Enabled' : 'Disabled' }}</dd>
            </div>
            <div class="kv-item">
              <dt>TLS Verification</dt>
              <dd>{{ diag.tlsVerificationEnabled ? 'Strictly Enforced' : 'Disabled' }}</dd>
            </div>
          </dl>
        </section>

        <section class="surface-card">
          <h2 class="events-title">Recent Redacted Probe Events</h2>
          @if (diag.recentEvents.length === 0) {
            <p class="page-subtitle">No discovery or authentication probes recorded yet.</p>
          } @else {
            <div class="events-list">
              @for (ev of diag.recentEvents; track ev.id) {
                <div class="event-row">
                  <div class="event-meta">
                    <dainas-status-badge [tone]="ev.ok ? 'success' : 'danger'">
                      {{ ev.ok ? 'OK' : 'ERR' }}
                    </dainas-status-badge>
                    <strong class="mono">{{ ev.eventType }}</strong>
                    <span class="mono muted">{{ ev.targetOrigin }}</span>
                  </div>
                  <div class="event-detail">
                    <span>{{ ev.summary }}</span>
                    <span class="mono muted">{{ ev.latencyMs }} ms</span>
                  </div>
                </div>
              }
            </div>
          }
        </section>
      }
    </div>
  `,
  styles: [
    `
      .events-title {
        margin: 0 0 0.75rem;
        font-size: 1rem;
      }
      .events-list {
        display: flex;
        flex-direction: column;
        gap: 0.6rem;
      }
      .event-row {
        padding: 0.7rem;
        border-radius: var(--dainas-radius-sm);
        background: var(--dainas-bg-subtle);
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        font-size: 0.84rem;
      }
      .event-meta,
      .event-detail {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }
      .muted {
        color: var(--dainas-text-muted);
      }
    `
  ]
})
export class DiagnosticsComponent implements OnInit {
  readonly state = inject(CloudStateService);
  readonly loading = signal(false);
  readonly errorMessage = signal<string | null>(null);

  ngOnInit(): void {
    void this.reload();
  }

  async reload(): Promise<void> {
    this.errorMessage.set(null);
    this.loading.set(true);
    try {
      await this.state.loadDiagnostics();
    } catch (err) {
      this.errorMessage.set(this.state.formatErrorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }
}
