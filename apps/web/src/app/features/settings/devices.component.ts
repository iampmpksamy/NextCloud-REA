import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { DeviceSummary, RevocationResult } from '@dainas/shared-types';
import { DainasIconComponent, EmptyStateComponent, StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

const DAY = 24 * 60 * 60 * 1000;
const UNUSED_AFTER_DAYS = 21;

@Component({
  selector: 'app-devices',
  standalone: true,
  imports: [RouterLink, DainasIconComponent, EmptyStateComponent, StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Security and devices</h1>
          <p class="page-subtitle">Browsers and devices that can reach your files through 6DAiNAS Cloud.</p>
        </div>
      </div>

      @if (state.session(); as sess) {
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <div aria-live="polite">
          @if (notice()) {
            <div class="alert-banner" [attr.data-tone]="noticeTone()"><span>{{ notice() }}</span></div>
          }
        </div>

        <ul class="surface-card device-list" aria-label="Signed-in devices">
          @for (dev of devices(); track dev.id) {
            <li>
              <dainas-icon [name]="dev.kind === 'web' ? 'globe' : isPhone(dev) ? 'mobile' : 'monitor'" />
              <div class="device-text">
                <strong>{{ dev.name }}</strong>
                <small>
                  {{ dev.current ? 'In use now' : 'Last used ' + when(dev.lastSeenAt) }} ·
                  {{ dev.authMethod === 'login_flow_v2' ? 'Browser sign-in' : 'App password' }}
                </small>
              </div>
              @if (dev.current) {
                <dainas-status-badge tone="accent">This device</dainas-status-badge>
              } @else if (dev.state === 'revoking') {
                <dainas-status-badge tone="warning">Waiting for your server</dainas-status-badge>
              } @else if (confirming() === dev.id) {
                <div class="confirm" role="group" [attr.aria-label]="'Revoke ' + dev.name + '?'">
                  <button type="button" class="btn btn-danger btn-sm" [disabled]="busy()" (click)="revoke(dev)">
                    Yes, revoke
                  </button>
                  <button type="button" class="btn btn-secondary btn-sm" (click)="confirming.set(null)">Keep</button>
                </div>
              } @else {
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  [attr.aria-label]="'Revoke ' + dev.name"
                  (click)="confirming.set(dev.id)"
                >
                  Revoke
                </button>
              }
            </li>
          } @empty {
            <li>{{ loading() ? 'Loading…' : 'No devices to show.' }}</li>
          }
        </ul>

        @for (dev of unused(); track dev.id) {
          <div class="alert-banner" data-tone="warning">
            <span>{{ dev.name }} has not been used for {{ daysSince(dev.lastSeenAt) }} days.</span>
          </div>
        }

        <section class="surface-card rows">
          <div class="row">
            <div>
              <h2>Second factor</h2>
              <p class="page-subtitle">Managed by your server.</p>
            </div>
            <a class="btn btn-secondary btn-sm" [href]="securityPage(sess.serverUrl)" target="_blank" rel="noopener noreferrer">
              Open server
            </a>
          </div>
          <div class="row">
            <div>
              <h2>Sign out everywhere else</h2>
              <p class="page-subtitle">
                {{ others().length ? 'Ends every session in the list except this one.' : 'No other browser or device is signed in.' }}
              </p>
            </div>
            @if (confirming() === 'others') {
              <div class="confirm" role="group" aria-label="Sign out everywhere else?">
                <button type="button" class="btn btn-danger btn-sm" [disabled]="busy()" (click)="revokeOthers()">
                  Yes, sign out {{ others().length }}
                </button>
                <button type="button" class="btn btn-secondary btn-sm" (click)="confirming.set(null)">Keep</button>
              </div>
            } @else {
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                [disabled]="!others().length"
                (click)="confirming.set('others')"
              >
                Sign out {{ others().length || '' }}
              </button>
            }
          </div>
        </section>
      } @else {
        <dainas-empty-state title="Not signed in" description="Sign in to see your devices.">
          <a routerLink="/auth" class="btn btn-primary">Sign In</a>
        </dainas-empty-state>
      }
    </div>
  `,
  styles: [
    `
      .device-list {
        list-style: none;
        margin: 0;
        padding: 0.25rem 1.25rem;
      }
      .device-list li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem 0.85rem;
        padding: 0.85rem 0;
      }
      .device-list li + li,
      .row + .row {
        border-top: 1px solid var(--dainas-border-subtle);
      }
      dainas-icon {
        color: var(--dainas-text-muted);
      }
      .device-text {
        display: flex;
        flex-direction: column;
        flex: 1 1 11rem;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .device-text small {
        color: var(--dainas-text-muted);
        font-size: 0.8rem;
      }
      .confirm {
        display: flex;
        gap: 0.5rem;
      }
      .rows {
        padding: 0.25rem 1.25rem;
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.9rem 0;
      }
      .row h2 {
        margin: 0;
        font-size: 0.95rem;
      }
    `
  ]
})
export class DevicesComponent {
  readonly state = inject(CloudStateService);

  readonly devices = signal<DeviceSummary[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly confirming = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly noticeTone = signal<'success' | 'warning'>('success');

  readonly others = computed(() => this.devices().filter((d) => !d.current && d.state === 'active'));
  readonly unused = computed(() => this.others().filter((d) => this.daysSince(d.lastSeenAt) >= UNUSED_AFTER_DAYS));

  constructor() {
    // After a reload the session arrives a moment later than the page.
    effect(() => {
      if (this.state.isAuthenticated()) untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.devices.set(await this.state.client.listDevices());
    } catch (err) {
      this.error.set(this.state.formatErrorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  revoke(dev: DeviceSummary): Promise<void> {
    return this.run(() => this.state.client.revokeDevice(dev.id), `${dev.name} is signed out.`);
  }

  revokeOthers(): Promise<void> {
    return this.run(() => this.state.client.revokeOtherDevices(), 'All other browsers and devices are signed out.');
  }

  private async run(action: () => Promise<RevocationResult>, done: string): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      const { pending } = await action();
      this.noticeTone.set(pending ? 'warning' : 'success');
      this.notice.set(
        pending
          ? `${done} Your server could not be reached to cancel ${pending === 1 ? 'its app password' : `${pending} app passwords`}; this is retried automatically.`
          : done
      );
    } catch (err) {
      this.error.set(this.state.formatErrorMessage(err));
    } finally {
      this.confirming.set(null);
      this.busy.set(false);
      await this.load();
    }
  }

  isPhone(dev: DeviceSummary): boolean {
    return dev.kind === 'android' || dev.kind === 'ios';
  }

  daysSince(iso: string): number {
    return Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  }

  when(iso: string): string {
    const d = new Date(iso);
    const today = new Date().toDateString() === d.toDateString();
    return today
      ? `today ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
      : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  securityPage(serverUrl: string): string {
    return `${serverUrl.replace(/\/+$/, '')}/index.php/settings/user/security`;
  }
}
