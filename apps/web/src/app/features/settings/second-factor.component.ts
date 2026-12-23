import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { AccountSecurity, NewRecoveryCodes, SecondFactorSetup } from '@dainas/shared-types';
import { CloudApiError } from '@dainas/cloud-sdk';
import qrcode from 'qrcode-generator';
import { CloudStateService } from '../../core/cloud-state.service';
import { DialogComponent } from '../files/dialog.component';
import { RecoveryCodesComponent } from './recovery-codes.component';

@Component({
  selector: 'app-second-factor',
  standalone: true,
  imports: [FormsModule, RouterLink, DialogComponent, RecoveryCodesComponent],
  template: `
    <div class="page-stack">
      <div>
        <h1>Second factor</h1>
        <p class="page-subtitle">
          {{ setup() && status()?.secondFactor ? 'Set up a new authenticator app. The old one stops working when you finish.' : 'With it, a stolen password alone does not open your account.' }}
        </p>
      </div>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      @if (setup(); as s) {
        <form class="page-stack" (ngSubmit)="finish()">
          <div class="steps">
            <section class="surface-card stack">
              <h2>1. Scan this with an authenticator app</h2>
              @let q = qr();
              <svg class="qr" role="img" aria-label="QR code for your authenticator app" [attr.viewBox]="'0 0 ' + q.size + ' ' + q.size" shape-rendering="crispEdges">
                <rect width="100%" height="100%" fill="#fff" />
                <path [attr.d]="q.path" fill="#000" />
              </svg>
              <p class="page-subtitle">No camera? Type: <span class="mono" id="second-factor-secret">{{ spaced(s.secret) }}</span></p>
              <h2><label for="app-code">2. Enter the code it shows</label></h2>
              <input id="app-code" name="app-code" type="text" inputmode="numeric" class="form-input" autocomplete="one-time-code" [(ngModel)]="code" required />
            </section>
            <section class="surface-card stack">
              <h2>3. Save your recovery codes</h2>
              <app-recovery-codes [codes]="s.recoveryCodes" [(saved)]="saved" />
            </section>
          </div>
          <div class="buttons">
            <button type="submit" class="btn btn-primary" [disabled]="!saved() || busy()">Finish</button>
            <button type="button" class="btn btn-secondary" (click)="leaveSetup()">Cancel</button>
          </div>
        </form>
      } @else if (newCodes(); as codes) {
        <section class="surface-card stack narrow">
          <h2>New recovery codes</h2>
          <p>The old ones work until you press "Use these codes".</p>
          <app-recovery-codes [codes]="codes.recoveryCodes" [(saved)]="saved" />
          <div class="buttons">
            <button type="button" class="btn btn-primary" [disabled]="!saved() || busy()" (click)="useCodes()">Use these codes</button>
            <button type="button" class="btn btn-secondary" (click)="leaveSetup()">Cancel</button>
          </div>
        </section>
      } @else if (status(); as s) {
        <section class="surface-card stack narrow">
          @if (s.secondFactor) {
            <h2>The second factor is on</h2>
            <p>{{ s.recoveryCodesLeft }} recovery codes left.</p>
            <div class="buttons">
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="start()">Change the app</button>
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="makeCodes()">New recovery codes</button>
              <button type="button" class="btn btn-danger" (click)="asking.set(true)">Turn off</button>
            </div>
          } @else {
            <h2>The second factor is off</h2>
            <p>You need an authenticator app on your phone. When you sign in, it shows a code that changes every 30 seconds.</p>
            <div><button type="button" class="btn btn-primary" [disabled]="busy()" (click)="start()">Set it up</button></div>
          }
        </section>
      }
      <a routerLink="/settings/devices">Back to Security and devices</a>
    </div>
    @if (asking()) {
      <app-dialog heading="Turn off the second factor?" (closed)="asking.set(false)">
        <p>Then your password alone opens your account.</p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="asking.set(false)">Keep it on</button>
          <button type="button" class="btn btn-danger" (click)="stop()">Turn it off</button>
        </div>
      </app-dialog>
    }
  `,
  styles: [`
    .steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr)); gap: 1rem; align-items: start; }
    .qr { width: 12rem; height: 12rem; border-radius: 0.5rem; }
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    .mono { overflow-wrap: anywhere; }
  `]
})
export class SecondFactorComponent {
  private readonly state = inject(CloudStateService);
  readonly status = signal<AccountSecurity | null>(null);
  readonly setup = signal<SecondFactorSetup | null>(null);
  readonly newCodes = signal<NewRecoveryCodes | null>(null);
  readonly saved = signal(false);
  readonly asking = signal(false);
  readonly busy = signal(false);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  code = '';

  readonly qr = computed(() => {
    const code = qrcode(0, 'M');
    code.addData(this.setup()?.uri ?? '');
    code.make();
    const quiet = 4;
    let path = '';
    for (let y = 0; y < code.getModuleCount(); y += 1) {
      for (let x = 0; x < code.getModuleCount(); x += 1) if (code.isDark(y, x)) path += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
    return { size: code.getModuleCount() + 2 * quiet, path };
  });

  constructor() {
    void this.run(() => this.load());
  }

  private async load(): Promise<void> {
    this.status.set(await this.state.client.getSecurity());
  }

  start(): Promise<void> {
    return this.run(async () => {
      const setup = await this.state.client.startSecondFactor();
      this.code = '';
      this.saved.set(false);
      this.setup.set(setup);
    });
  }

  leaveSetup(): Promise<void> {
    this.setup.set(null);
    this.newCodes.set(null);
    // An answer may have been lost on the way: show what is really on
    return this.run(() => this.load());
  }

  finish(): Promise<void> {
    return this.run(async () => {
      await this.state.client.finishSecondFactor({ ticket: this.setup()!.ticket, code: this.code }).catch(async (err: unknown) => {
        if (!(err instanceof CloudApiError && err.code === 'EXPIRED')) throw err;
        // Too late, or done already by a first try whose answer was lost
        this.setup.set(null);
        await this.load();
        throw err;
      });
      this.setup.set(null);
      this.saved.set(false);
      await this.load();
      this.message.set({ tone: 'success', text: 'The second factor is on. From now on, signing in needs a code too.' });
    });
  }

  makeCodes(): Promise<void> {
    return this.run(async () => {
      const codes = await this.state.client.startRecoveryCodes();
      this.saved.set(false);
      this.newCodes.set(codes);
    });
  }

  useCodes(): Promise<void> {
    return this.run(async () => {
      await this.state.client.finishRecoveryCodes(this.newCodes()!.ticket);
      this.newCodes.set(null);
      await this.load();
      this.message.set({ tone: 'success', text: 'The new recovery codes are in use. The old ones no longer work.' });
    });
  }

  stop(): Promise<void> {
    this.asking.set(false);
    return this.run(async () => {
      await this.state.client.stopSecondFactor();
      await this.load();
      this.message.set({ tone: 'success', text: 'The second factor is off.' });
    });
  }

  spaced(secret: string): string {
    return secret.match(/.{1,4}/g)!.join(' ');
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
