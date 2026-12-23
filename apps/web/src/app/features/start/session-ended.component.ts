import { Component, ElementRef, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';

/** Lies over the page that was open, so signing in again continues in the same place. */
@Component({
  selector: 'app-session-ended',
  standalone: true,
  imports: [FormsModule],
  template: `
    <dialog #box class="dialog" aria-labelledby="session-ended-title" (close)="state.sessionEnded.set(false)">
      @if (state.sessionEnded()) {
      <form (ngSubmit)="signIn()">
        <h2 id="session-ended-title">Your session ended</h2>
        <p>Enter the password of <strong>{{ state.user()?.username }}</strong> to continue on this page.</p>
        <div class="form-field">
          <label for="again-password">Password</label>
          <input id="again-password" name="again" type="password" class="form-input" autocomplete="current-password" [(ngModel)]="password" required />
        </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="leave()">Sign out</button>
          <button type="submit" class="btn btn-primary" [disabled]="busy()">Sign in again</button>
        </div>
      </form>
      }
    </dialog>
  `
})
export class SessionEndedComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  password = '';
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const dialog = this.box().nativeElement;
      if (this.state.sessionEnded() && !dialog.open) dialog.showModal();
      if (!this.state.sessionEnded() && dialog.open) dialog.close();
    });
  }

  async signIn(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.state.apply(await this.state.client.login({ username: this.state.user()!.username, password: this.password }));
      // Leave and return, so that the page asks for its data again
      const here = this.router.url;
      await this.router.navigateByUrl('/settings/release', { skipLocationChange: true });
      await this.router.navigateByUrl(here);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.password = '';
      this.busy.set(false);
    }
  }

  async leave(): Promise<void> {
    await this.state.logout().catch(() => undefined);
    this.state.user.set(null);
    this.state.sessionEnded.set(false);
    await this.router.navigateByUrl('/sign-in');
  }
}
