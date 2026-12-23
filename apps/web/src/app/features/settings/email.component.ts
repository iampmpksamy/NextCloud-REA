import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { AccountSecurity } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-email',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page-stack narrow">
      <div>
        <h1>Mail address</h1>
        <p class="page-subtitle">For a new password if you forget yours, and for notices about your account.</p>
      </div>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      @if (status(); as s) {
        <dl class="kv-list surface-card">
          <div class="kv-item"><dt>Current address</dt><dd>{{ s.email ?? 'None' }}</dd></div>
        </dl>
        @if (!s.mailReady) {
          <div class="alert-banner" data-tone="warning"><span>This server cannot send mail yet. An administrator can set it up under Outgoing mail.</span></div>
        } @else if (sentTo(); as to) {
          <form class="surface-card stack" (ngSubmit)="confirm()">
            <p>We sent a code to <strong>{{ to }}</strong>. The address counts only after you enter it here.</p>
            <div class="form-field">
              <label for="email-code">Code</label>
              <input id="email-code" name="email-code" type="text" class="form-input" autocomplete="one-time-code" [(ngModel)]="code" required />
            </div>
            <div class="buttons">
              <button type="submit" class="btn btn-primary" [disabled]="busy()">Confirm</button>
              <button type="button" class="btn btn-secondary" (click)="sentTo.set(null)">Cancel</button>
            </div>
          </form>
        } @else {
          <form class="surface-card stack" (ngSubmit)="send()">
            <div class="form-field">
              <label for="new-email">New address</label>
              <input id="new-email" name="new-email" type="email" class="form-input" autocomplete="email" [(ngModel)]="email" required />
            </div>
            <div class="buttons">
              <button type="submit" class="btn btn-primary" [disabled]="busy()">Send a code</button>
              <button type="button" class="btn btn-secondary" (click)="code = ''; sentTo.set('your new address')">I have a code</button>
            </div>
          </form>
        }
        @if (s.email && !sentTo()) {
          <div><button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="remove()">Remove the address</button></div>
        }
      }
      <a routerLink="/settings/account">Back to Account</a>
    </div>
  `,
  styles: ['.buttons { display: flex; gap: 0.6rem; }']
})
export class EmailComponent {
  private readonly state = inject(CloudStateService);
  readonly status = signal<AccountSecurity | null>(null);
  readonly sentTo = signal<string | null>(null);
  readonly busy = signal(false);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  email = '';
  code = '';

  constructor() {
    void this.run(() => this.load());
  }

  private async load(): Promise<void> {
    this.status.set(await this.state.client.getSecurity());
  }

  send(): Promise<void> {
    return this.run(async () => {
      await this.state.client.changeEmail(this.email);
      this.code = '';
      this.sentTo.set(this.email);
    });
  }

  confirm(): Promise<void> {
    return this.run(async () => {
      await this.state.client.confirmEmail(this.code);
      this.sentTo.set(null);
      this.email = '';
      await this.load();
      this.message.set({ tone: 'success', text: 'Your mail address is confirmed.' });
    });
  }

  remove(): Promise<void> {
    return this.run(async () => {
      await this.state.client.changeEmail(null);
      await this.load();
      this.message.set({ tone: 'success', text: 'The address is removed.' });
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      await action();
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    } finally {
      this.busy.set(false);
    }
  }
}
