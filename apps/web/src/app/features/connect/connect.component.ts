import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-connect',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Connect to a Self-Hosted Server</h1>
          <p class="page-subtitle">
            Enter your Nextcloud server URL. 6DAiNAS Cloud validates TLS, server status, and OCS capabilities.
          </p>
        </div>
        <dainas-status-badge tone="accent">SSRF Guard Active</dainas-status-badge>
      </div>

      <form class="surface-card connect-form" (ngSubmit)="onValidate()">
        <div class="form-field">
          <label for="server-url-input">Server URL</label>
          <input
            id="server-url-input"
            name="serverUrl"
            type="url"
            class="form-input"
            placeholder="https://cloud.example.com"
            [(ngModel)]="serverUrl"
            required
            autocomplete="url"
          />
          <span class="field-hint">
            Any compatible Nextcloud HTTPS URL is supported.
            @if (state.suggestedReferenceServerUrl()) {
              Suggested:
              <button type="button" class="link-chip" (click)="fillSuggestion()">
                {{ state.suggestedReferenceServerUrl() }}
              </button>
            }
          </span>
        </div>

        <label class="checkbox-row" for="allow-lan-toggle">
          <input
            id="allow-lan-toggle"
            name="allowPrivateLan"
            type="checkbox"
            [(ngModel)]="allowPrivateLan"
          />
          <span>
            Allow administrator-configured private LAN or local Docker staging server (RFC1918 / localhost)
          </span>
        </label>

        @if (errorMessage()) {
          <div class="alert-banner" data-tone="error" role="alert">
            <span>{{ errorMessage() }}</span>
          </div>
        }

        <div class="form-actions">
          <button type="submit" class="btn btn-primary" [disabled]="loading()">
            {{ loading() ? 'Validating server…' : 'Validate & Discover Server' }}
          </button>
          @if (state.discoveredServer()) {
            <a routerLink="/server-status" class="btn btn-secondary">View Last Status</a>
            <a routerLink="/auth" class="btn btn-secondary">Proceed to Sign In</a>
          }
        </div>
      </form>
    </div>
  `,
  styles: [
    `
      .connect-form {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .checkbox-row {
        display: flex;
        align-items: flex-start;
        gap: 0.6rem;
        font-size: 0.875rem;
        color: var(--dainas-text-secondary);
        cursor: pointer;
      }
      .checkbox-row input {
        margin-top: 0.2rem;
      }
      .link-chip {
        border: none;
        background: var(--dainas-accent-tint);
        color: var(--dainas-accent);
        padding: 0.1rem 0.45rem;
        border-radius: 6px;
        cursor: pointer;
        font: inherit;
        font-weight: 600;
      }
      .form-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.65rem;
      }
    `
  ]
})
export class ConnectComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);

  serverUrl = this.state.configuredServerUrl();
  allowPrivateLan = this.state.allowPrivateLan();
  readonly loading = signal(false);
  readonly errorMessage = signal<string | null>(null);

  fillSuggestion(): void {
    this.serverUrl = this.state.suggestedReferenceServerUrl();
    this.allowPrivateLan = false;
    this.errorMessage.set(null);
  }

  async onValidate(): Promise<void> {
    this.errorMessage.set(null);
    this.loading.set(true);
    try {
      await this.state.discoverServer(this.serverUrl, this.allowPrivateLan);
      await this.router.navigateByUrl('/server-status');
    } catch (err) {
      this.errorMessage.set(this.state.formatErrorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }
}
