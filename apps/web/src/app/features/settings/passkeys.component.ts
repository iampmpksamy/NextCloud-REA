import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { Passkey } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';
import { addPasskey } from '../../core/passkeys';
import { DialogComponent } from '../files/dialog.component';

@Component({
  selector: 'app-passkeys',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Passkeys</h1>
          <p class="page-subtitle">Sign in with your fingerprint, face or PIN. No password and no code needed.</p>
        </div>
        @if (available()) {
          <button type="button" class="btn btn-primary" (click)="name = ''; error.set(null); dialog.set('add')">Add a passkey</button>
        }
      </div>
      @if (available() === false) {
        <div class="alert-banner" data-tone="warning"><span>Browsers allow passkeys only if the server has a name and HTTPS. An administrator can set this up.</span></div>
      }
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      <ul class="surface-card rows" aria-label="Passkeys">
        @for (p of passkeys(); track p.id) {
          <li>
            <dainas-icon name="key" />
            <div class="text">
              <strong>{{ p.name }}</strong>
              <small>Added {{ when(p.createdAt) }} · {{ p.lastUsedAt ? 'last used ' + when(p.lastUsedAt) : 'not used yet' }}</small>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Remove ' + p.name" (click)="error.set(null); dialog.set(p)">Remove</button>
          </li>
        } @empty {
          <li class="none">{{ passkeys() ? 'No passkeys yet.' : message()?.tone === 'error' ? 'This could not be loaded.' : 'Loading…' }}</li>
        }
      </ul>
      <a routerLink="/settings/devices">Back to Security and devices</a>
    </div>
    @if (dialog(); as d) {
      <app-dialog [heading]="d === 'add' ? 'Add a passkey' : 'Remove ' + d.name + '?'" (closed)="dialog.set(null)">
        <form (ngSubmit)="d === 'add' ? add() : remove(d)">
          @if (d === 'add') {
            <div class="form-field">
              <label for="passkey-name">Name</label>
              <input id="passkey-name" name="passkey-name" type="text" class="form-input" autocomplete="off" maxlength="80" [(ngModel)]="name" required aria-describedby="passkey-name-hint" />
              <span class="field-hint" id="passkey-name-hint">For example "My phone". Your browser asks for the rest.</span>
            </div>
          } @else {
            <p>It no longer opens your account. Delete it on the device too.</p>
          }
          @if (error()) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
          }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="dialog.set(null)">Cancel</button>
            <button type="submit" class="btn" [class.btn-primary]="d === 'add'" [class.btn-danger]="d !== 'add'" [disabled]="busy()">{{ d === 'add' ? 'Continue' : 'Remove' }}</button>
          </div>
        </form>
      </app-dialog>
    }
  `
})
export class PasskeysComponent {
  private readonly state = inject(CloudStateService);
  readonly passkeys = signal<Passkey[] | null>(null);
  readonly available = signal<boolean | null>(null);
  readonly dialog = signal<'add' | Passkey | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly when = formatWhen;
  name = '';

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [items, security] = await Promise.all([this.state.client.listPasskeys(), this.state.client.getSecurity()]);
      this.passkeys.set(items);
      this.available.set(security.passkeysAvailable && 'PublicKeyCredential' in window);
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  add(): Promise<void> {
    return this.run(() => addPasskey(this.state.client, this.name), 'The passkey is ready.');
  }

  remove(p: Passkey): Promise<void> {
    return this.run(() => this.state.client.removePasskey(p.id), `${p.name} is removed.`);
  }

  private async run(action: () => Promise<void>, done: string): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
      this.message.set({ tone: 'success', text: done });
      this.dialog.set(null);
      await this.load();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
