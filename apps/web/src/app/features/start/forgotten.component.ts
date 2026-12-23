import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-forgotten',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="start">
      <h1>Forgotten password</h1>
      @if (byMail() === false) {
        <div class="surface-card stack">
          <p>This server cannot send mail. An administrator of this server can set a new password for you.</p>
          <p>You are the only administrator? Then run this on the server machine:</p>
          <code class="mono">docker compose exec api node apps/api/dist/maintenance.js reset-account</code>
        </div>
      } @else if (sent()) {
        <div class="alert-banner" data-tone="success" role="status">
          <span>If the account exists and has a mail address, a link is on its way. It works once, for 30 minutes.</span>
        </div>
      } @else if (byMail()) {
        <form class="surface-card stack" (ngSubmit)="send()">
          <div class="form-field">
            <label for="forgotten-account">Username or mail address</label>
            <input id="forgotten-account" name="forgotten-account" type="text" class="form-input" autocomplete="username" [(ngModel)]="account" required />
          </div>
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <button type="submit" class="btn btn-primary" [disabled]="busy()">Send a link</button>
        </form>
      } @else if (error()) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
      }
      <a routerLink="/sign-in">Back to sign in</a>
    </div>
  `
})
export class ForgottenComponent {
  private readonly state = inject(CloudStateService);
  readonly byMail = signal<boolean | null>(null);
  readonly sent = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  account = '';

  constructor() {
    void this.state.client.getSignInOptions().then(
      (o) => this.byMail.set(o.passwordMail),
      (err: unknown) => this.error.set(this.state.errorText(err))
    );
  }

  async send(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.state.client.requestPasswordReset(this.account);
      this.sent.set(true);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
