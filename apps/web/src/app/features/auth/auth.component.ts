import { Component, OnDestroy, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-auth',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Sign In to Nextcloud</h1>
          <p class="page-subtitle">
            Authenticate via Nextcloud Login Flow v2 or an App Password. Credentials are never stored in browser storage.
          </p>
        </div>
        @if (state.isAuthenticated()) {
          <dainas-status-badge tone="success" [dot]="true">Authenticated</dainas-status-badge>
        }
      </div>

      <section class="surface-card auth-card">
        <div class="form-field">
          <label for="auth-server-url">Target Server URL</label>
          <input
            id="auth-server-url"
            name="authServerUrl"
            type="url"
            class="form-input"
            placeholder="https://cloud.example.com"
            [(ngModel)]="serverUrl"
            required
          />
        </div>

        <label class="checkbox-row" for="auth-allow-lan">
          <input id="auth-allow-lan" type="checkbox" [(ngModel)]="allowPrivateLan" />
          <span>Allow private LAN / Docker staging server</span>
        </label>

        @if (errorMessage()) {
          <div class="alert-banner" data-tone="error" role="alert">
            <span>{{ errorMessage() }}</span>
          </div>
        }

        <div class="auth-methods">
          <article class="method-box">
            <div class="method-header">
              <h2>Nextcloud Login Flow v2</h2>
              <dainas-status-badge tone="accent">Recommended</dainas-status-badge>
            </div>
            <p class="page-subtitle">
              Opens your Nextcloud server login page in a new window (supporting SSO & MFA) and issues a revocable App Password.
            </p>

            @if (!state.activeLoginFlow()) {
              <button
                type="button"
                class="btn btn-primary"
                [disabled]="busy()"
                (click)="beginLoginFlow()"
              >
                {{ busy() ? 'Starting flow…' : 'Start Browser Login Flow v2' }}
              </button>
            } @else {
              <div class="flow-active">
                <p class="field-hint">
                  1. Authorize access on your server:
                  <a
                    [href]="state.activeLoginFlow()!.loginUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="btn btn-secondary btn-sm"
                  >
                    Open Server Approval Page
                  </a>
                </p>
                <div class="flow-buttons">
                  <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    [disabled]="busy()"
                    (click)="pollOnce()"
                  >
                    Check Login Status Now
                  </button>
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm"
                    (click)="cancelLoginFlow()"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            }
          </article>

          <article class="method-box">
            <div class="method-header">
              <h2>App Password / Credentials</h2>
              <dainas-status-badge tone="neutral">Direct</dainas-status-badge>
            </div>
            <p class="page-subtitle">
              Ideal for automated staging servers or generated Nextcloud App Passwords.
            </p>

            <form class="cred-form" (ngSubmit)="submitCredentials()">
              <div class="form-field">
                <label for="auth-username">Username</label>
                <input
                  id="auth-username"
                  name="username"
                  type="text"
                  class="form-input"
                  [(ngModel)]="username"
                  autocomplete="username"
                  required
                />
              </div>

              <div class="form-field">
                <label for="auth-secret">App Password or Password</label>
                <input
                  id="auth-secret"
                  name="secret"
                  type="password"
                  class="form-input"
                  [(ngModel)]="secret"
                  autocomplete="current-password"
                  required
                />
              </div>

              <label class="checkbox-row" for="is-app-password">
                <input
                  id="is-app-password"
                  name="isAppPassword"
                  type="checkbox"
                  [(ngModel)]="isAppPassword"
                />
                <span>Secret is a revocable Nextcloud App Password</span>
              </label>

              <button type="submit" class="btn btn-primary" [disabled]="busy()">
                {{ busy() ? 'Signing in…' : 'Sign In & Verify WebDAV' }}
              </button>
            </form>
          </article>
        </div>

        <div class="auth-footer">
          <a routerLink="/connect" class="btn btn-secondary btn-sm">Back to Server Connection</a>
        </div>
      </section>
    </div>
  `,
  styles: [
    `
      .auth-card {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .auth-methods {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
        gap: 1rem;
      }
      .method-box {
        padding: 1rem;
        border-radius: var(--dainas-radius-md);
        border: 1px solid var(--dainas-border-subtle);
        background: var(--dainas-bg-subtle);
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      .method-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }
      .method-header h2 {
        margin: 0;
        font-size: 1rem;
      }
      .cred-form {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      .checkbox-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.84rem;
        color: var(--dainas-text-secondary);
      }
      .flow-active,
      .flow-buttons {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        align-items: center;
      }
    `
  ]
})
export class AuthComponent implements OnDestroy {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);

  serverUrl = this.state.configuredServerUrl() || this.state.discoveredServer()?.normalizedUrl || '';
  allowPrivateLan = this.state.allowPrivateLan();
  username = '';
  secret = '';
  isAppPassword = true;

  readonly busy = signal(false);
  readonly errorMessage = signal<string | null>(null);
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  ngOnDestroy(): void {
    this.stopPolling();
  }

  async beginLoginFlow(): Promise<void> {
    this.errorMessage.set(null);
    this.busy.set(true);
    try {
      const flow = await this.state.startLoginFlow(this.serverUrl, this.allowPrivateLan);
      if (typeof window !== 'undefined') {
        window.open(flow.loginUrl, '_blank', 'noopener,noreferrer');
      }
      this.stopPolling();
      this.pollTimer = setInterval(() => {
        void this.pollOnce();
      }, 2500);
    } catch (err) {
      this.errorMessage.set(this.state.formatErrorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }

  async pollOnce(): Promise<void> {
    try {
      const status = await this.state.pollLoginFlow();
      if (status === 'authenticated') {
        this.stopPolling();
        await this.router.navigateByUrl('/files');
      } else if (status === 'expired') {
        this.stopPolling();
        this.errorMessage.set('Login flow expired. Start a fresh browser approval flow.');
      }
    } catch (err) {
      this.stopPolling();
      this.errorMessage.set(this.state.formatErrorMessage(err));
    }
  }

  cancelLoginFlow(): void {
    this.stopPolling();
    this.state.activeLoginFlow.set(null);
  }

  async submitCredentials(): Promise<void> {
    this.errorMessage.set(null);
    this.busy.set(true);
    try {
      await this.state.signInWithCredentials(
        this.serverUrl,
        this.username,
        this.secret,
        this.allowPrivateLan,
        this.isAppPassword
      );
      this.secret = '';
      await this.router.navigateByUrl('/files');
    } catch (err) {
      this.errorMessage.set(this.state.formatErrorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
