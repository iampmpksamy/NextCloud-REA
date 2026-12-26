import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { Reach, SetupProgress, SetupStep } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

type Step = SetupStep | 'administrator' | 'backup';
const STEPS: Array<{ id: Step; title: string }> = [
  { id: 'administrator', title: 'First administrator' },
  { id: 'machine', title: 'Check this machine' },
  { id: 'address', title: 'Address and HTTPS' },
  { id: 'storage', title: 'Storage' },
  { id: 'backup', title: 'Backup' },
  { id: 'finish', title: 'Finish' }
];
const WAYS: Array<{ id: Reach; title: string; text: string }> = [
  {
    id: 'private',
    title: 'Only in my home network or through my VPN',
    text: 'The safest start. Set WEB_BIND=0.0.0.0 so that other devices in the network can open the server, WEB_ORIGIN to its address there, and, without HTTPS, SESSION_COOKIE_SECURE=false. Passkeys need a name and HTTPS, for example from your VPN.'
  },
  {
    id: 'tunnel',
    title: 'A tunnel, no open ports',
    text: 'Point the tunnel of your provider to this server. It brings the name and the certificate. Then set WEB_ORIGIN to that name, TRUST_PROXY_HOPS=2, WEB_BIND=127.0.0.1 and SESSION_COOKIE_SECURE=true.'
  },
  {
    id: 'ports',
    title: 'Open port 443 on my router',
    text: 'Put a web server with a certificate in front, forward port 443 to it, and let your domain point to your address. Then set WEB_ORIGIN to the domain, TRUST_PROXY_HOPS=2, WEB_BIND=127.0.0.1 and SESSION_COOKIE_SECURE=true.'
  }
];

@Component({
  selector: 'app-setup-steps',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <h1>Set up your server</h1>
      <div class="layout">
        <ol class="steps" aria-label="Steps">
          @for (s of steps; track s.id; let i = $index) {
            <li [class.done]="isDone(s.id)" [attr.aria-current]="s.id === step() ? 'step' : null">
              <span class="number" aria-hidden="true">{{ isDone(s.id) ? '✓' : i + 1 }}</span> {{ s.title }}
            </li>
          }
        </ol>
        @if (progress(); as p) {
          <form class="surface-card stack" (ngSubmit)="next()">
            <h2>{{ title() }}</h2>
            @if (step() === 'address') {
              <p>People open this server at <strong class="mono">{{ p.address }}</strong></p>
              <fieldset>
                <legend>How will people reach it?</legend>
                @for (w of ways; track w.id) {
                  <label class="check"><input type="radio" name="reach" [value]="w.id" [(ngModel)]="reach" /> {{ w.title }}</label>
                  @if (reach === w.id) {
                    <p class="page-subtitle way">{{ w.text }}</p>
                  }
                }
              </fieldset>
            }
            @if (step() === 'finish') {
              <p>Your server is ready.{{ p.backupWorks ? '' : ' It stores only a small amount until its daily backup works.' }}</p>
              <ul class="plain">
                @if (!p.backupWorks) { <li><a routerLink="/admin/backup/settings">Set up the backup</a> on another disk</li> }
                <li><a routerLink="/settings/security/second-factor">Turn on your second factor</a></li>
                <li><a routerLink="/admin/mail">Set up outgoing mail</a>, so that people can replace a forgotten password</li>
                <li><a routerLink="/admin/people">Add people</a></li>
              </ul>
            }
            <ul class="checks" aria-label="Checks">
              @for (c of checks(); track c.title) {
                <li>
                  <dainas-status-badge [tone]="c.result === 'good' ? 'success' : c.result === 'warning' ? 'warning' : 'danger'">{{ c.result === 'good' ? 'Ready' : c.result === 'warning' ? 'Note' : 'Problem' }}</dainas-status-badge>
                  <div><strong>{{ c.title }}</strong><br />{{ c.detail }}</div>
                </li>
              }
            </ul>
            @if (error()) {
              <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
            }
            <div class="buttons">
              @if (position() > 0) {
                <button type="button" class="btn btn-secondary" (click)="back()">Back</button>
              }
              <a routerLink="/home" class="btn btn-secondary">Finish later</a>
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="load()">Check again</button>
              <button type="submit" class="btn btn-primary" [disabled]="busy() || blocked() || (step() === 'address' && !reach)">{{ step() === 'finish' ? 'Finish' : 'Continue' }}</button>
            </div>
          </form>
        } @else if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
      </div>
    </div>
  `,
  styles: [`
    .layout { display: grid; grid-template-columns: minmax(12rem, 15rem) minmax(0, 40rem); gap: 1.5rem; align-items: start; }
    @media (max-width: 760px) { .layout { grid-template-columns: minmax(0, 1fr); } }
    .steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.7rem; color: var(--dainas-text-secondary); }
    .steps li { display: flex; gap: 0.6rem; align-items: center; }
    .steps li[aria-current] { color: var(--dainas-text-primary); font-weight: 700; }
    .number { width: 1.6rem; height: 1.6rem; border-radius: 50%; display: grid; place-items: center; font-size: 0.8rem; background: var(--dainas-bg-subtle); border: 1px solid var(--dainas-border-subtle); }
    li[aria-current] .number { background: var(--dainas-accent); color: var(--dainas-text-on-accent); }
    fieldset { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
    legend { font-weight: 600; padding: 0 0 0.4rem; }
    .way { margin: 0 0 0.3rem 1.6rem; }
    .checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.8rem; }
    .checks li { display: flex; gap: 0.75rem; align-items: flex-start; overflow-wrap: anywhere; }
    .plain { margin: 0; padding-left: 1.2rem; }
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
  `]
})
export class SetupStepsComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly steps = STEPS;
  readonly ways = WAYS;
  private readonly order: SetupStep[] = ['machine', 'address', 'storage', 'finish'];
  readonly progress = signal<SetupProgress | null>(null);
  readonly step = signal<SetupStep>('machine');
  readonly position = computed(() => this.order.indexOf(this.step()));
  readonly title = computed(() => STEPS.find((s) => s.id === this.step())!.title);
  readonly checks = computed(() => this.progress()?.checks.filter((c) => c.step === this.step()) ?? []);
  readonly blocked = computed(() => this.checks().some((c) => c.result === 'bad'));
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  reach: Reach | null = null;

  constructor() {
    void this.load().then(() => {
      const p = this.progress();
      this.reach = p?.reach ?? null;
      // Continues where the administrator stopped
      this.step.set(this.order.find((s) => !p?.done.includes(s)) ?? 'machine');
    });
  }

  isDone(step: Step): boolean {
    return step === 'administrator' || Boolean(step === 'backup' ? this.progress()?.backupWorks : this.progress()?.done.includes(step));
  }

  load(): Promise<void> {
    return this.run(async () => this.progress.set(await this.state.client.getSetupProgress(location.origin)));
  }

  back(): void {
    this.error.set(null);
    this.step.set(this.order[this.position() - 1]!);
  }

  next(): Promise<void> {
    return this.run(async () => {
      const step = this.step();
      this.progress.set(await this.state.client.saveSetupStep(step, location.origin, this.reach ?? undefined));
      if (step === 'finish') await this.router.navigateByUrl('/home');
      else this.step.set(this.order[this.position() + 1]!);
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
