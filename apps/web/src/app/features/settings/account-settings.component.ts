import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { EmptyStateComponent, StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-account-settings',
  standalone: true,
  imports: [RouterLink, StatusBadgeComponent, EmptyStateComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Account Settings</h1>
          <p class="page-subtitle">Manage your active 6DAiNAS Cloud session and credential revocation.</p>
        </div>
      </div>

      @if (logoutNotice()) {
        <div class="alert-banner" data-tone="success" role="status">
          <span>{{ logoutNotice() }}</span>
        </div>
      }

      @if (state.session(); as sess) {
        <section class="surface-card account-card">
          <div class="account-head">
            <div>
              <h2>{{ sess.displayName }}</h2>
              <p class="page-subtitle mono">{{ sess.loginName }} · {{ sess.serverUrl }}</p>
            </div>
            <dainas-status-badge tone="success" [dot]="true">Authenticated</dainas-status-badge>
          </div>

          <dl class="kv-list">
            <div class="kv-item">
              <dt>User ID</dt>
              <dd class="mono">{{ sess.userId }}</dd>
            </div>
            <div class="kv-item">
              <dt>Email</dt>
              <dd>{{ sess.email || 'Not exposed by server' }}</dd>
            </div>
            <div class="kv-item">
              <dt>Auth Method</dt>
              <dd class="mono">{{ sess.authMethod }}</dd>
            </div>
            <div class="kv-item">
              <dt>Session Expires</dt>
              <dd>{{ formatDate(sess.expiresAt) }}</dd>
            </div>
          </dl>

          <div class="account-actions">
            <button
              type="button"
              class="btn btn-danger"
              [disabled]="busy()"
              (click)="signOut()"
            >
              {{ busy() ? 'Signing out…' : 'Sign Out & Revoke Session' }}
            </button>
            <a routerLink="/settings/appearance" class="btn btn-secondary">Theme & Appearance</a>
          </div>
        </section>
      } @else {
        <dainas-empty-state
          title="No active account session"
          description="Sign in to inspect your account details or revoke an App Password session."
        >
          <a routerLink="/auth" class="btn btn-primary">Sign In</a>
        </dainas-empty-state>
      }
    </div>
  `,
  styles: [
    `
      .account-card {
        display: flex;
        flex-direction: column;
        gap: 1rem;
      }
      .account-head {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        flex-wrap: wrap;
        gap: 0.75rem;
      }
      .account-head h2 {
        margin: 0;
      }
      .account-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.65rem;
      }
    `
  ]
})
export class AccountSettingsComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);

  readonly busy = signal(false);
  readonly logoutNotice = signal<string | null>(null);

  async signOut(): Promise<void> {
    this.busy.set(true);
    try {
      const res = await this.state.logout();
      this.logoutNotice.set(res.message);
      await this.router.navigateByUrl('/auth');
    } finally {
      this.busy.set(false);
    }
  }

  formatDate(iso: string): string {
    return new Date(iso).toLocaleString();
  }
}
