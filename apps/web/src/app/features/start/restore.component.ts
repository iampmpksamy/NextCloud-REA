import { Component, type OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { FoundBackup, RestoredAccess } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatFull } from '../../core/format';

type Step = 'loading' | 'code' | 'choose' | 'running' | 'other-browser' | 'access';

/** A new server takes over a backup. Afterwards the same browser looks at who may still come in. */
@Component({
  selector: 'app-restore',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="start" [class.wide]="step() === 'access'">
      <h1>{{ step() === 'access' ? 'Who may still have access?' : 'Restore from a backup' }}</h1>
      @switch (step()) {
        @case ('code') {
          <p class="page-subtitle">For an empty server. Connect the backup disk to this machine first, or name the S3 storage, as described in docs/INSTALL.md under "Backup".</p>
          <form class="surface-card stack" (ngSubmit)="look()">
            <div class="form-field">
              <label for="restore-code">Setup code of this machine</label>
              <input id="restore-code" name="restore-code" type="text" class="form-input" autocomplete="off" [(ngModel)]="code" required aria-describedby="restore-code-hint" />
              <span class="field-hint" id="restore-code-hint">Find it with: docker compose logs api</span>
            </div>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ busy() ? 'Looking…' : 'Look for backups' }}</button>
          </form>
          <a routerLink="/setup">Set up a new server instead</a>
        }
        @case ('choose') {
          <form class="surface-card stack" (ngSubmit)="start()">
            <div class="form-field">
              <label for="restore-name">Backup</label>
              <select id="restore-name" name="restore-name" class="form-input" [(ngModel)]="name">
                @for (b of found(); track b.name; let first = $first) {
                  <option [value]="b.name">{{ when(b.createdAt) }}{{ first ? ', the newest' : '' }}, key {{ b.keyNumber }}</option>
                }
              </select>
            </div>
            <div class="form-field">
              <label for="restore-key">Recovery key {{ keyNumber() }}</label>
              <input id="restore-key" name="restore-key" type="text" class="form-input" autocomplete="off" spellcheck="false" [(ngModel)]="recoveryKey" required aria-describedby="restore-key-hint" />
              <span class="field-hint" id="restore-key-hint">Six groups of four letters and digits.</span>
            </div>
            <p class="page-subtitle">Every file is checked before the server opens. No old device stays signed in.</p>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">Check and restore</button>
          </form>
          <button type="button" class="btn btn-secondary" (click)="step.set('code')">Back</button>
        }
        @case ('running') {
          <div class="surface-card" role="status"><p><strong>The backup is being restored.</strong> {{ progress() }}</p><p class="page-subtitle">You may leave this page open. It goes on by itself.</p></div>
        }
        @case ('other-browser') {
          <p class="page-subtitle">This server was restored from a backup and is not open yet. Go on in the browser that started the restore, or take over here.</p>
          <form class="surface-card stack" (ngSubmit)="takeOver()">
            <div class="form-field">
              <label for="restore-code">New setup code</label>
              <input id="restore-code" name="restore-code" type="text" class="form-input" autocomplete="off" [(ngModel)]="code" required aria-describedby="restore-code-hint" />
              <span class="field-hint" id="restore-code-hint">Find it with: docker compose logs api. The last one counts.</span>
            </div>
            <div class="form-field">
              <label for="restore-key">Recovery key</label>
              <input id="restore-key" name="restore-key" type="text" class="form-input" autocomplete="off" spellcheck="false" [(ngModel)]="recoveryKey" required />
            </div>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">Continue here</button>
          </form>
        }
        @case ('access') {
          @if (access(); as a) {
            <p class="page-subtitle">The files are back and checked. Until you finish this page, nobody can sign in. Rights that were withdrawn after {{ when(a.backupFrom) }} are not known here.</p>
            <form class="stack" (ngSubmit)="open()">
              <ul class="surface-card rows" aria-label="People">
                @for (p of a.people; track p.username) {
                  <li>
                    <div class="text">
                      <strong>{{ p.displayName }}</strong>
                      <small>{{ p.username }} · {{ p.role === 'admin' ? 'Administrator' : 'Member' }}{{ p.workspaces.length ? ' · ' + p.workspaces.join(', ') : '' }}</small>
                    </div>
                    @if (p.disabled) {
                      <span class="page-subtitle">Disabled</span>
                    } @else {
                      <label class="check"><input type="checkbox" [name]="'keep-' + p.username" [checked]="!off().has(p.username)" [disabled]="p.username === administrator" (change)="toggle(p.username)" /> Keep<span class="sr"> {{ p.displayName }}</span></label>
                    }
                  </li>
                }
              </ul>
              @if (a.shares.length) {
                <section class="surface-card stack">
                  <h2>Shared items</h2>
                  <p class="page-subtitle">These people can open them again as soon as they sign in. Public links have ended.</p>
                  <ul class="shares">
                    @for (s of a.shares; track $index) {
                      <li>“{{ s.item }}” of {{ s.by }}: {{ s.to }}, can {{ s.rights }}</li>
                    }
                  </ul>
                </section>
              }
              <section class="surface-card stack">
                <div class="form-field">
                  <label for="open-admin">Your account</label>
                  <select id="open-admin" name="open-admin" class="form-input" [ngModel]="administrator" (ngModelChange)="choose($event)">
                    @for (p of admins(); track p.username) {
                      <option [value]="p.username">{{ p.displayName }}</option>
                    }
                  </select>
                </div>
                <div class="form-field">
                  <label for="open-password">New password for this account</label>
                  <input id="open-password" name="open-password" type="password" class="form-input" autocomplete="new-password" minlength="10" [(ngModel)]="password" required aria-describedby="open-password-hint" />
                  <span class="field-hint" id="open-password-hint">At least 10 characters. Second factor, passkeys and mail address of this account are removed.</span>
                </div>
                <label class="check"><input type="checkbox" name="ask-everybody" [(ngModel)]="askEverybody" /> Ask everybody for a new password, and remove passkeys and mail addresses (recommended)</label>
                <button type="submit" class="btn btn-primary" [disabled]="busy()">Open the server</button>
              </section>
            </form>
          }
        }
      }
      @if (error()) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
      }
    </div>
  `,
  styles: ['.shares { margin: 0; padding-left: 1.2rem; max-height: 14rem; overflow: auto; } h2 { margin: 0; font-size: 1.05rem; } .wide { max-width: 720px; } .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }']
})
export class RestoreComponent implements OnDestroy {
  private readonly cloud = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly step = signal<Step>('loading');
  readonly found = signal<FoundBackup[]>([]);
  readonly access = signal<RestoredAccess | null>(null);
  readonly off = signal<ReadonlySet<string>>(new Set());
  readonly progress = signal('');
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly admins = computed(() => this.access()?.people.filter((p) => p.role === 'admin') ?? []);
  readonly when = formatFull;
  code = '';
  name = '';
  recoveryKey = '';
  administrator = '';
  password = '';
  askEverybody = true;
  private left = false;

  constructor() {
    void this.follow(true);
  }

  ngOnDestroy(): void {
    this.left = true;
  }

  keyNumber(): string {
    return String(this.found().find((b) => b.name === this.name)?.keyNumber ?? '');
  }

  /** Finds out where this browser is. After a reload it goes on there. */
  private async follow(first = false): Promise<void> {
    let trouble = 0;
    while (!this.left) {
      try {
        const now = await this.cloud.client.getRestoreProgress();
        trouble = 0;
        if (now.state === 'restored') return await this.showAccess();
        if (now.state === 'failed') {
          this.error.set(now.text);
          return this.step.set(this.found().length ? 'choose' : 'code');
        }
        this.step.set('running');
        this.progress.set(now.text ?? '');
      } catch (err) {
        if (err instanceof CloudApiError && err.code === 'OTHER_BROWSER') {
          const { restored } = await this.cloud.client.getSetupState().catch(() => ({ restored: false }));
          return this.step.set(restored ? 'other-browser' : 'code');
        }
        // While the database is replaced, the server may not answer for a moment
        trouble += 1;
        if (first || trouble > 40) {
          this.error.set(this.cloud.errorText(err));
          return this.step.set('code');
        }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  look(): Promise<void> {
    return this.run(async () => {
      const found = await this.cloud.client.lookForBackups(this.code);
      if (!found.length) return this.error.set('No backup was found. Is the backup disk connected, or the S3 storage named, in the file .env?');
      this.found.set(found);
      this.name = found[0]!.name;
      this.step.set('choose');
    });
  }

  start(): Promise<void> {
    return this.run(async () => {
      await this.cloud.client.startRestore({ code: this.code, name: this.name, recoveryKey: this.recoveryKey });
      this.step.set('running');
      void this.follow();
    });
  }

  takeOver(): Promise<void> {
    return this.run(async () => {
      await this.cloud.client.continueRestore({ code: this.code, recoveryKey: this.recoveryKey });
      await this.showAccess();
    });
  }

  private async showAccess(): Promise<void> {
    const access = await this.cloud.client.getRestoredAccess();
    this.access.set(access);
    this.recoveryKey = '';
    this.administrator = this.admins()[0]?.username ?? '';
    this.step.set('access');
  }

  choose(username: string): void {
    this.administrator = username;
    this.off.update((all) => new Set([...all].filter((u) => u !== username)));
  }

  toggle(username: string): void {
    this.off.update((all) => {
      const next = new Set(all);
      if (!next.delete(username)) next.add(username);
      return next;
    });
  }

  open(): Promise<void> {
    return this.run(async () => {
      await this.cloud.client.openServer({ administrator: this.administrator, password: this.password, disable: [...this.off()], askEverybody: this.askEverybody });
      await this.router.navigateByUrl('/sign-in');
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
    } catch (err) {
      // After an interruption there is a new code in the log
      if (err instanceof CloudApiError && err.code === 'WRONG_SETUP_CODE' && this.step() === 'choose') this.step.set('code');
      this.error.set(this.cloud.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
