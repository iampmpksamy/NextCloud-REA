import { Component, ElementRef, OnDestroy, effect, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';

/** Lies over the page that was open, so signing in again continues in the same place. */
@Component({
  selector: 'app-session-ended',
  standalone: true,
  template: `
    <dialog #box aria-labelledby="session-ended-title" (close)="onClosed()">
      <h2 id="session-ended-title">Your session ended</h2>
      <p>Sign in again to continue on this page.</p>
      @if (state.session(); as sess) {
        <p class="account">
          <span>Account</span> <strong>{{ sess.loginName }} at {{ host(sess.serverUrl) }}</strong>
        </p>
      }

      <div aria-live="polite">
        @if (state.activeLoginFlow(); as flow) {
          <p>
            Approve access on your server's page. This page continues by itself.
            <a [href]="flow.loginUrl" target="_blank" rel="noopener noreferrer">Open the page again</a>
          </p>
        }
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
      </div>

      <div class="actions">
        <button type="button" class="btn btn-secondary" (click)="useAnother()">Use another account</button>
        <button type="button" class="btn btn-secondary" (click)="signOut()">Sign out</button>
        <button type="button" class="btn btn-primary" [disabled]="waiting()" (click)="signInAgain()">
          {{ waiting() ? 'Waiting for approval…' : 'Sign in again' }}
        </button>
      </div>
    </dialog>
  `,
  styles: [
    `
      dialog {
        width: min(500px, calc(100vw - 2rem));
        padding: 1.5rem;
        border: 1px solid var(--dainas-border-subtle);
        border-radius: var(--dainas-radius-lg);
        background: var(--dainas-bg-surface);
        color: var(--dainas-text-primary);
        box-shadow: var(--dainas-shadow-md);
      }
      dialog::backdrop {
        background: rgba(9, 14, 23, 0.5);
      }
      h2 {
        margin: 0;
        font-size: 1.25rem;
      }
      p {
        margin: 0.6rem 0;
        color: var(--dainas-text-secondary);
        overflow-wrap: anywhere;
      }
      .account strong {
        color: var(--dainas-text-primary);
        margin-left: 0.5rem;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 0.5rem;
        margin-top: 1rem;
      }
      .actions :first-child {
        margin-right: auto;
      }
    `
  ]
})
export class SessionEndedComponent implements OnDestroy {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  readonly waiting = signal(false);
  readonly error = signal<string | null>(null);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => {
      const dialog = this.box().nativeElement;
      if (this.state.sessionEnded() && !dialog.open) dialog.showModal();
      if (!this.state.sessionEnded() && dialog.open) dialog.close();
    });
  }

  ngOnDestroy(): void {
    this.stop();
  }

  host(url: string): string {
    return new URL(url).host;
  }

  /** Also reached with Escape. The page stays readable; the next request asks again. */
  onClosed(): void {
    this.stop();
    this.error.set(null);
    this.state.sessionEnded.set(false);
  }

  async signInAgain(): Promise<void> {
    const before = this.state.session();
    if (!before) return;
    this.error.set(null);
    this.waiting.set(true);
    try {
      const flow = await this.state.startLoginFlow(before.serverUrl, before.allowPrivateLan);
      window.open(flow.loginUrl, '_blank', 'noopener,noreferrer');
      this.timer = setInterval(() => void this.poll(before.serverUrl, before.userId), 2500);
    } catch (err) {
      this.fail(this.state.formatErrorMessage(err));
    }
  }

  private async poll(serverUrl: string, userId: string): Promise<void> {
    try {
      const result = await this.state.pollLoginFlow();
      if (result === 'expired') this.fail('The request ran out. Sign in again.');
      if (result !== 'authenticated') return;
      this.stop();
      const now = this.state.session();
      const target = now?.userId === userId && now.serverUrl === serverUrl ? this.router.url : '/dashboard';
      // Leave and return, so the page asks for its data again
      await this.router.navigateByUrl('/welcome', { skipLocationChange: true });
      await this.router.navigateByUrl(target);
    } catch (err) {
      this.fail(this.state.formatErrorMessage(err));
    }
  }

  async useAnother(): Promise<void> {
    this.box().nativeElement.close();
    await this.router.navigateByUrl('/connect');
  }

  async signOut(): Promise<void> {
    try {
      await this.state.logout();
      await this.router.navigateByUrl('/auth');
    } catch (err) {
      this.fail(this.state.formatErrorMessage(err));
    }
  }

  private fail(message: string): void {
    this.stop();
    this.error.set(message);
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.waiting.set(false);
    this.state.activeLoginFlow.set(null);
  }
}
