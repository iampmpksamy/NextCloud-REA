import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationStart, Router } from '@angular/router';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { answerWithPasskey } from '../../core/passkeys';
import { DialogComponent } from '../files/dialog.component';

/** Lies over the page. The action that asked for it continues afterwards. */
@Component({
  selector: 'app-confirm',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, DialogComponent],
  template: `
    @if (state.confirming(); as c) {
      <app-dialog heading="Confirm it is you" (closed)="c.done(false)">
        <form (ngSubmit)="confirm()">
          <p>This changes who can reach your files or this server. Confirm once more; it counts for 10 minutes.</p>
          <input type="text" name="confirm-username" autocomplete="username" [value]="state.user()?.username" hidden readonly />
          <div class="form-field">
            <label for="confirm-password">Password</label>
            <input id="confirm-password" name="confirm-password" type="password" class="form-input" autocomplete="current-password" [(ngModel)]="password" required />
          </div>
          @if (c.secondFactor) {
            <div class="form-field">
              <label for="confirm-code">Code from your authenticator app</label>
              <input id="confirm-code" name="confirm-code" type="text" class="form-input" autocomplete="one-time-code" [(ngModel)]="code" required />
            </div>
          }
          @if (c.passkey) {
            <div><button type="button" class="btn btn-secondary btn-sm" [disabled]="busy()" (click)="confirm(true)"><dainas-icon name="key" /> Use a passkey</button></div>
          }
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="c.done(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">Confirm</button>
          </div>
        </form>
      </app-dialog>
    }
  `
})
export class ConfirmComponent {
  readonly state = inject(CloudStateService);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  password = '';
  code = '';

  constructor() {
    // The action belongs to the page that is being left, so it must not run any more
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((e) => {
        if (e instanceof NavigationStart) this.state.confirming()?.done(false);
      });
  }

  async confirm(withPasskey = false): Promise<void> {
    const question = this.state.confirming();
    this.busy.set(true);
    this.error.set(null);
    try {
      const client = this.state.client;
      await client.confirm(
        withPasskey ? await answerWithPasskey(client) : { password: this.password, ...(question?.secondFactor ? { code: this.code } : {}) }
      );
      question?.done(true);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.password = '';
      this.code = '';
      this.busy.set(false);
    }
  }
}
