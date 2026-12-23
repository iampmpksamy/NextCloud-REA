import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type { DeviceKind } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

const SYSTEMS: Record<DeviceKind, string> = {
  web: 'Browser',
  windows: 'Windows',
  linux: 'Linux',
  macos: 'macOS',
  android: 'Android',
  ios: 'iPhone or iPad'
};

/** The app shows a code; the person confirms here that it is theirs. */
@Component({
  selector: 'app-link-device',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="start">
      <h1>Connect a device</h1>
      @if (refused()) {
        <div class="surface-card" role="status">
          <p><strong>Nothing was connected.</strong> The code no longer works.</p>
          <a routerLink="/settings/devices" class="btn btn-secondary">See all devices</a>
        </div>
      } @else if (done()) {
        <div class="surface-card" role="status">
          <p><strong>{{ device()?.name }} is connected.</strong> Return to the app; it continues by itself.</p>
          <a routerLink="/settings/devices" class="btn btn-secondary">See all devices</a>
        </div>
      } @else if (device(); as dev) {
        <div class="surface-card">
          <p>
            <strong>{{ dev.name }}</strong> ({{ systems[dev.kind] }}) wants to use your account
            <strong>{{ state.user()?.username }}</strong>. It will be able to read, change and delete your files.
          </p>
          <p class="code mono">{{ code }}</p>
          <p>Only continue if you started this yourself and the app shows the same code.</p>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
          <div class="actions">
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="approve()">Connect</button>
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="refuse()">This was not me</button>
          </div>
        </div>
      } @else {
        <form class="surface-card" (ngSubmit)="find()">
          <div class="form-field">
            <label for="device-code">Code from the app</label>
            <input id="device-code" name="device-code" type="text" class="form-input" autocomplete="off" [(ngModel)]="code" required aria-describedby="device-code-hint" />
            <span class="field-hint" id="device-code-hint">Eight letters and digits, for example ABCD-EFGH.</span>
          </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
          <button type="submit" class="btn btn-primary" [disabled]="busy()">Continue</button>
        </form>
      }
    </div>
  `,
  styles: [
    `
      .start {
        max-width: 440px;
        margin: 2rem auto;
        display: flex;
        flex-direction: column;
        gap: 1.1rem;
      }
      h1 {
        margin: 0;
        font-size: 1.6rem;
      }
      form {
        display: flex;
        flex-direction: column;
        gap: 0.9rem;
      }
      .intro {
        margin: 0;
        color: var(--dainas-text-secondary);
      }

      .code {
        font-size: 1.5rem;
        letter-spacing: 0.1em;
        text-align: center;
      }
      .actions {
        display: flex;
        gap: 0.6rem;
      }
    `
  ]
})
export class LinkDeviceComponent {
  readonly state = inject(CloudStateService);
  readonly systems = SYSTEMS;
  code = inject(ActivatedRoute).snapshot.queryParamMap.get('code') ?? '';
  readonly device = signal<{ kind: DeviceKind; name: string } | null>(null);
  readonly busy = signal(false);
  readonly done = signal(false);
  readonly refused = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    if (this.code) void this.find();
  }

  find(): Promise<void> {
    return this.run(async () => this.device.set(await this.state.client.describeDeviceLogin(this.code)));
  }

  approve(): Promise<void> {
    return this.run(async () => {
      await this.state.client.approveDeviceLogin(this.code);
      this.done.set(true);
    });
  }

  refuse(): Promise<void> {
    return this.run(async () => {
      await this.state.client.refuseDeviceLogin(this.code);
      this.refused.set(true);
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
